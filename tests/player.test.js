const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Lyrics = require('../web/js/lyrics.js');

function createPlayer(lyricsService, localStorage, extra) {
  const elements = {};
  const documentListeners = {};
  const streamRequests = [];
  const scrobbles = [];
  const listenSubmissions = [];
  const seekCalls = [];
  const volumeCalls = [];
  const timers = new Map();
  let nextTimerId = 0;
  let state = 'NONE';
  let now = 1700000000000;
  let randomSeed = 0;
  const RealDate = Date;
  function FixtureDate(value) { return new RealDate(value === undefined ? now : value); }
  FixtureDate.now = () => now;
  FixtureDate.prototype = RealDate.prototype;
  const math = Object.create(Math);
  math.random = () => 0;
  // <audio> simulado; play() resuelve al momento para que las pruebas sean síncronas.
  const events = {};
  const started = { then(done) { done(); return { catch() {} }; }, catch() {} };
  let position = 0;
  let volume = 1;
  const audio = {
    duration: 300,
    ended: false,
    error: null,
    set src(url) { streamRequests.push(url); position = 0; state = 'PAUSED'; },
    get currentTime() { return position; },
    set currentTime(value) { position = value; seekCalls.push(value); },
    get volume() { return volume; },
    set volume(value) { volume = value; volumeCalls.push(Math.round(value * 100)); },
    get paused() { return state !== 'PLAYING'; },
    addEventListener(name, callback) { events[name] = callback; },
    play() { state = 'PLAYING'; return started; },
    pause() { if (state === 'PLAYING') state = 'PAUSED'; },
    removeAttribute() { state = 'NONE'; },
    load() {}
  };
  const media = {
    state() { return state; },
    at(seconds) { position = seconds; events.timeupdate(); },
    end() { position = audio.duration; events.ended(); },
    rate() { return audio.playbackRate === undefined ? 1 : audio.playbackRate; },
    metadata() { if (events.loadedmetadata) events.loadedmetadata(); },
    // Un <audio> real queda en pausa al terminar; play() dispara además el evento «play».
    finish() { position = audio.duration; state = 'PAUSED'; events.ended(); },
    playEvent() { if (events.play) events.play(); },
    fail(code) { audio.error = { code }; events.error(); }
  };
  const document = {
    addEventListener(name, callback) { documentListeners[name] = callback; },
    createElement(name) {
      if (name !== 'audio') {
        return { textContent: '', className: '', offsetTop: 0 };
      }
      return audio;
    },
    getElementById(id) {
      if (!elements[id]) {
        const listeners = {};
        const classes = new Set();
        const attributes = {};
        elements[id] = {
          addEventListener(name, callback) { listeners[name] = callback; },
          dispatch(name) { if (listeners[name]) listeners[name]({ target: this }); },
          click() { if (listeners.click) listeners.click(); },
          appendChild(child) { (this.children || (this.children = [])).push(child); },
          setAttribute(name, value) { attributes[name] = String(value); },
          getAttribute(name) { return attributes[name]; },
          removeAttribute(name) { if (name === 'src') delete this.src; },
          style: { setProperty() {} },
          classList: {
            add(value) { classes.add(value); },
            remove(value) { classes.delete(value); },
            toggle(value) { if (classes.has(value)) classes.delete(value); else classes.add(value); },
            contains(value) { return classes.has(value); }
          },
          focus() {},
          hidden: true,
          textContent: '',
          children: [],
          offsetTop: 0,
          clientHeight: 100,
          scrollTop: 0,
          value: id === 'volume-control' ? '50' : '0'
        };
      }
      return elements[id];
    }
  };
  const context = {
    document,
    localStorage,
    Math: math,
    SubsonicApi: {
      shouldScrobble(position, duration) {
        return duration > 0 && position >= Math.min(duration / 2, 240);
      }
    },
    SonarisKVLyrics: lyricsService,
    Date: FixtureDate,
    crypto: { getRandomValues(bytes) { randomSeed += 1; bytes.fill(randomSeed); return bytes; } },
    setTimeout(callback, delay) {
      const id = ++nextTimerId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    Promise
  };
  Object.assign(context, extra);
  // Mismo orden de carga que en index.html.
  vm.createContext(context);
  ['quality', 'sleep-timer', 'player'].forEach((name) => {
    vm.runInContext(fs.readFileSync(require.resolve('../web/js/' + name + '.js'), 'utf8'), context);
  });
  const api = {
    streamUrl(id, options) {
      streamRequests.push({ id, options });
      return 'https://music.example.test/rest/stream.view?id=' + id;
    },
    scrobble(id, time, submission) {
      scrobbles.push({ id, time, submission });
      return Promise.resolve();
    }
  };
  context.SonarisListen = {
    submit(event) {
      listenSubmissions.push(event);
      if (result.fail) return Promise.reject(new Error('sin almacenamiento'));
      return Promise.resolve({ pending: 0 });
    }
  };
  const result = {
    context,
    api,
    player: context.SonarisKVPlayer,
    media,
    streamRequests,
    scrobbles,
    listenSubmissions,
    seekCalls,
    volumeCalls,
    audio,
    play() { this.player.play({ id: 'song-1', title: 'Test song', duration: 300 }, api); },
    playTrack(track) { this.player.play(track, api); },
    tick(positionSeconds) {
      now += 1000;
      media.at(positionSeconds);
    },
    element(id) { return elements[id]; },
    advanceClock(milliseconds) { now += milliseconds; },
    advanceTimers(delay) {
      Array.from(timers.entries()).forEach(([id, timer]) => {
        if (timer.delay > delay) return;
        timers.delete(id);
        timer.callback();
      });
    },
    dispatchDocument(name, event) {
      if (documentListeners[name]) documentListeners[name](event);
    }
  };
  return result;
}

test('tracks over twenty minutes are not sent to Sonaris Listen', () => {
  [[1200, 1], [1201, 0]].forEach(([duration, expected]) => {
    const fixture = createPlayer();
    fixture.audio.duration = duration;
    fixture.playTrack({ id: 'mix', title: 'Mix', duration });
    for (let second = 1; second <= 241; second += 1) fixture.tick(second);
    assert.equal(new Set(fixture.listenSubmissions.map(e => e.event_id)).size, expected, String(duration));
    // Navidrome la sigue contando.
    assert.equal(fixture.scrobbles.filter((entry) => entry.submission).length, 1);
  });
});

test('Listen starts at 30 seconds and Navidrome keeps its own threshold', () => {
  const fixture = createPlayer();
  fixture.play();
  assert.equal(fixture.element('playback-message').textContent, '');
  assert.equal(fixture.scrobbles.length, 1);
  assert.equal(fixture.scrobbles[0].submission, false);
  for (let second = 1; second < 30; second += 1) fixture.tick(second);
  assert.equal(fixture.scrobbles.length, 1);
  assert.equal(fixture.listenSubmissions.length, 0);
  for (let second = 30; second < 150; second += 1) fixture.tick(second);
  assert.equal(fixture.scrobbles.length, 1);
  assert.deepEqual(fixture.listenSubmissions.map(e => e.listened_seconds), [30,45,60,75,90,105,120,135]);
  fixture.tick(150);
  assert.equal(fixture.scrobbles.length, 2);
  assert.equal(fixture.scrobbles[1].id, 'song-1');
  assert.equal(fixture.scrobbles[1].time, 1700000000000);
  assert.equal(fixture.scrobbles[1].submission, true);
  assert.equal(new Set(fixture.listenSubmissions.map(e => e.event_id)).size, 1);
  assert.equal(fixture.listenSubmissions.at(-1).listened_seconds, 150);
  for (let second = 151; second < 200; second += 1) fixture.tick(second);
  assert.equal(fixture.scrobbles.length, 2);
});

test('playback notifications start hidden and disappear automatically after showing', async () => {
  const fixture = createPlayer();
  const message = fixture.element('playback-message');
  assert.equal(message.hidden, true);

  fixture.play();
  for (let second = 1; second <= 150; second += 1) fixture.tick(second);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(message.hidden, false);
  assert.equal(message.textContent, 'Escucha registrada en Navidrome');
  fixture.advanceTimers(4500);
  assert.equal(message.hidden, true);
  assert.equal(message.textContent, '');
});

test('stopping playback closes audio and ignores late time callbacks', () => {
  const fixture = createPlayer();
  fixture.play();
  fixture.player.stop();
  assert.equal(fixture.media.state(), 'NONE');
  fixture.media.at(200);
  assert.equal(fixture.scrobbles.filter((entry) => entry.submission).length, 0);
});

test('skipped audio is excluded and replayed audio adds time to the same event', () => {
  const f = createPlayer();
  f.play();
  for (let second = 1; second <= 10; second++) f.tick(second);
  f.tick(200);
  for (let second = 201; second < 220; second++) f.tick(second);
  assert.equal(f.listenSubmissions.length, 0);
  f.tick(220);
  f.tick(205);
  for (let second = 206; second <= 220; second++) f.tick(second);
  assert.deepEqual(f.listenSubmissions.map(e => e.listened_seconds), [30, 45]);
  assert.equal(f.listenSubmissions[0].event_id, f.listenSubmissions[1].event_id);
  assert.equal(f.scrobbles.length, 1);
});

test('paused audio is excluded and changing tracks saves partial progress', () => {
  const f = createPlayer();
  f.play();
  for (let second = 1; second <= 32; second++) f.tick(second);
  f.player.toggle();
  f.tick(200);
  f.player.toggle();
  for (let second = 201; second <= 211; second++) f.tick(second);
  f.playTrack({ id: 'song-2', title: 'Next', duration: 300 });
  assert.equal(f.listenSubmissions.at(-1).listened_seconds, 42);
  assert.equal(f.listenSubmissions.at(-1).track_id, 'song-1');
  assert.equal(new Set(f.listenSubmissions.map(e => e.event_id)).size, 1);
});

test('a repeated play of the same track creates a separate listen event', () => {
  const fixture = createPlayer();
  fixture.play();
  for (let second = 1; second <= 150; second += 1) fixture.tick(second);
  fixture.playTrack({ id: 'song-1', title: 'Test song', duration: 300 });
  for (let second = 1; second <= 150; second += 1) fixture.tick(second);
  assert.equal(new Set(fixture.listenSubmissions.map(e => e.event_id)).size, 2);
});

test('playback queue advances tracks in order and can be reordered or removed', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) {
      fixture.streamRequests.push({ id });
      return 'https://music.example.test/rest/stream.view?id=' + id;
    },
    scrobble() { return Promise.resolve(); }
  };
  const tracks = [
    { id: 'song-1', title: 'One', duration: 180 },
    { id: 'song-2', title: 'Two', duration: 180 },
    { id: 'song-3', title: 'Three', duration: 180 }
  ];
  fixture.player.playQueue(tracks, api, 0);
  fixture.player.moveInQueue(1, 0);
  assert.deepEqual(Array.from(fixture.player.getQueue().tracks, (track) => track.id), [
    'song-1', 'song-3', 'song-2'
  ]);
  fixture.player.next();
  assert.equal(fixture.player.getQueue().tracks[fixture.player.getQueue().index].id, 'song-3');
  fixture.player.removeFromQueue(0);
  assert.deepEqual(Array.from(fixture.player.getQueue().tracks, (track) => track.id), ['song-3']);
  assert.equal(fixture.player.getQueue().tracks[fixture.player.getQueue().index].id, 'song-3');
});

test('insertNext schedules tracks directly after the current track without interrupting playback', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  fixture.player.playQueue([
    { id: 'current', title: 'Current', duration: 300 },
    { id: 'later', title: 'Later', duration: 300 }
  ], api, 0);

  fixture.player.insertNext({ id: 'first', title: 'First', duration: 180 });
  fixture.player.insertNext({ id: 'latest', title: 'Latest', duration: 180 });

  const queue = fixture.player.getQueue();
  assert.equal(queue.tracks[queue.index].id, 'current');
  assert.deepEqual(Array.from(queue.tracks, (track) => track.id),
    ['current', 'latest', 'first', 'later']);
  assert.equal(fixture.player.getCurrentTrack().id, 'current');
});

test('shuffle plays each upcoming playlist track once and restores playlist order when disabled', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  const tracks = ['one', 'two', 'three', 'four'].map((id) => ({
    id, title: id, duration: 180
  }));
  fixture.player.playQueue(tracks, api, 1);
  fixture.player.setShuffle(true);

  const shuffled = fixture.player.getQueue();
  assert.equal(shuffled.tracks[shuffled.index].id, 'two');
  assert.deepEqual(
    Array.from(shuffled.tracks.slice(shuffled.index + 1), (track) => track.id),
    ['four', 'one', 'three']
  );
  fixture.player.next();
  fixture.player.next();
  assert.equal(fixture.player.getQueue().index, 0);

  fixture.player.setShuffle(false);
  const restored = fixture.player.getQueue();
  assert.deepEqual(Array.from(restored.tracks, (track) => track.id), ['one', 'three']);
  assert.equal(restored.tracks[restored.index].id, 'one');
});

test('turning shuffle on before starting a playlist randomizes its upcoming songs', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  const tracks = ['one', 'two', 'three', 'four'].map((id) => ({
    id, title: id, duration: 180
  }));
  fixture.player.setShuffle(true);
  fixture.player.playQueue(tracks, api, 0);

  const queue = fixture.player.getQueue();
  assert.equal(queue.tracks[queue.index].id, 'one');
  assert.deepEqual(Array.from(queue.tracks.slice(1), (track) => track.id), ['three', 'four', 'two']);
  assert.equal(new Set(queue.tracks.map((track) => track.id)).size, tracks.length);
});

test('shuffle keeps every pending collection entry and notifies the queue count', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  const tracks = Array.from({ length: 520 }, (_, index) => ({
    id: 'song-' + index, title: 'Song ' + index, duration: 180
  }));
  const visibleQueues = [];
  fixture.player.setQueueListener((pending) => visibleQueues.push(Array.from(pending, (track) => track.id)));
  fixture.player.playQueue(tracks, api, 260);
  fixture.player.setShuffle(true);

  const allPending = fixture.player.getQueue();
  assert.equal(allPending.tracks.length - 1, 519);
  assert.equal(new Set(allPending.tracks.map((track) => track.id)).size, 520);
  assert.equal(visibleQueues[visibleQueues.length - 1].length, 519);
  for (let count = 0; count < 4; count += 1) {
    fixture.player.setShuffle(false);
    assert.equal(visibleQueues[visibleQueues.length - 1].length, 259);
    fixture.player.setShuffle(true);
    const pending = visibleQueues[visibleQueues.length - 1];
    assert.equal(pending.length, 519);
    assert.equal(new Set(pending).size, 519);
  }

  fixture.player.next();
  assert.equal(visibleQueues[visibleQueues.length - 1].length, 518);
  fixture.player.addToQueue({ id: 'manual', title: 'Manual', duration: 180 });
  fixture.player.moveInQueue(0, 1);
  assert.equal(visibleQueues[visibleQueues.length - 1].length, 519);
  fixture.player.removeFromQueue(0);
  assert.equal(visibleQueues[visibleQueues.length - 1].length, 518);
  const queue = fixture.player.getQueue();
  assert.equal(visibleQueues[visibleQueues.length - 1].length, queue.tracks.length - 1);
});

test('turning shuffle off near the end respects repeat-all ordering', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  const tracks = Array.from({ length: 12 }, (_, index) => ({
    id: 'song-' + index, title: 'Song ' + index, duration: 180
  }));
  let pendingCount = -1;
  fixture.player.setQueueListener((pending) => { pendingCount = pending.length; });
  fixture.player.playQueue(tracks, api, 6);
  fixture.player.setShuffle(true);
  assert.equal(pendingCount, 11);
  fixture.player.setShuffle(false);
  assert.equal(pendingCount, 5);
  fixture.player.cycleRepeat();
  assert.equal(pendingCount, 11);
  assert.equal(pendingCount, fixture.player.getQueue().tracks.length - 1);
});
test('one shuffle click loads every item under 100, at 100 and above 500', () => {
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  [99, 100, 520].forEach((size) => {
    const fixture = createPlayer();
    const tracks = Array.from({ length: size }, (_, index) => ({
      id: 'song-' + index, title: 'Song ' + index, duration: 180
    }));
    fixture.player.playShuffledQueue(tracks, api);
    const queue = fixture.player.getQueue();
    assert.equal(queue.tracks.length, size);
    assert.equal(queue.tracks.length - 1, size - 1);
    assert.equal(new Set(queue.tracks.map((track) => track.id)).size, size);
  });
});
test('restoring an unshuffled collection keeps songs before the current track available to shuffle', () => {
  const first = createPlayer();
  const tracks = ['one', 'two', 'three', 'four', 'five'].map((id) => ({
    id, title: id, duration: 180
  }));
  let saved = null;
  first.player.setStateListener((snapshot) => { saved = snapshot; });
  first.player.playQueue(tracks, first.api, 2);
  saved = JSON.parse(JSON.stringify(saved));

  const restored = createPlayer();
  assert.equal(restored.player.restore(saved, restored.api), true);
  restored.player.setShuffle(true);
  const queue = restored.player.getQueue();
  assert.equal(queue.tracks.length - 1, 4);
  assert.equal(new Set(queue.tracks.map((track) => track.id)).size, 5);
});
test('repeat control announces playlist and single-song repeat modes', () => {
  const fixture = createPlayer();
  const repeat = fixture.element('repeat-toggle');

  fixture.player.cycleRepeat();
  assert.equal(repeat.getAttribute('aria-label'), 'Repetir playlist');
  assert.equal(repeat.getAttribute('aria-pressed'), 'true');
  fixture.player.cycleRepeat();
  assert.equal(repeat.getAttribute('aria-label'), 'Repetir canción');
  assert.equal(fixture.element('repeat-one-mark').hidden, false);
  fixture.player.cycleRepeat();
  assert.equal(repeat.getAttribute('aria-label'), 'Repetición desactivada');
  assert.equal(repeat.getAttribute('aria-pressed'), 'false');
});

test('seeking stays stable during playback updates and commits the selected position', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  fixture.player.playQueue([
    { id: 'song-1', title: 'One', duration: 300 }
  ], api, 0);
  const seek = fixture.element('seek-bar');
  seek.value = '500';
  seek.dispatch('pointerdown');
  seek.dispatch('input');
  fixture.media.at(40);
  assert.equal(seek.value, '500');
  assert.equal(fixture.element('full-seek').value, '500');
  seek.dispatch('change');

  assert.deepEqual(fixture.seekCalls, [150]);
  assert.equal(fixture.element('elapsed-time').textContent, '2:30');
  assert.equal(fixture.element('playback-time').textContent, '5:00');
});

test('seeking to a lyric timestamp converts seconds to audio seconds and respects playback locks', () => {
  const fixture = createPlayer();
  fixture.play();

  fixture.player.seekToPosition(42.35);
  assert.deepEqual(fixture.seekCalls, [42.35]);

  fixture.player.setPlaybackLocked(true);
  fixture.player.seekToPosition(80);
  assert.deepEqual(fixture.seekCalls, [42.35]);
});

test('Ritmo synchronization can seek and mirror a host pause without unlocking guest controls', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  const track = { id: 'song-ritmo', title: 'Shared track', duration: 180 };
  fixture.player.setPlaybackLocked(true);
  fixture.player.setSynchronizedPlayback(track, api, 25, false);
  assert.equal(fixture.player.getCurrentTrack().id, 'song-ritmo');
  assert.equal(fixture.media.state(), 'PAUSED');
  // Se pide ya desde el punto del anfitrión: el salto se aplica al conocer la duración.
  fixture.media.metadata();
  assert.deepEqual(fixture.seekCalls, [25]);

  fixture.player.setSynchronizedPlayback(track, api, 40, true);
  assert.equal(fixture.media.state(), 'PLAYING');
  assert.equal(fixture.seekCalls[1], 40);
  fixture.player.play({ id: 'local-track', title: 'Local track', duration: 180 }, api);
  assert.equal(fixture.player.getCurrentTrack().id, 'song-ritmo');
  assert.equal(fixture.player.isPlaybackLocked(), true);
});

test('repeat-one mode restarts the current track when playback completes', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  fixture.player.playQueue([
    { id: 'song-1', title: 'One', duration: 180 },
    { id: 'song-2', title: 'Two', duration: 180 }
  ], api, 0);
  fixture.player.cycleRepeat();
  fixture.player.cycleRepeat();
  const opensBeforeCompletion = fixture.streamRequests.length;
  fixture.media.end();
  assert.equal(fixture.streamRequests.length, opensBeforeCompletion + 1);
  assert.match(fixture.streamRequests[fixture.streamRequests.length - 1], /id=song-1/);
});

test('repeat-playlist mode loops from the last track to the start', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  fixture.player.playQueue([
    { id: 'song-1', title: 'One', duration: 180 },
    { id: 'song-2', title: 'Two', duration: 180 }
  ], api, 0);
  fixture.player.cycleRepeat();
  fixture.media.end();
  assert.equal(fixture.player.getQueue().tracks[fixture.player.getQueue().index].id, 'song-2');
  fixture.media.end();
  assert.equal(fixture.player.getQueue().index, 0);
  assert.equal(fixture.player.getCurrentTrack().id, 'song-1');
});

test('player artist and album links use the real Navidrome IDs', () => {
  const fixture = createPlayer();
  const navigations = [];
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    coverUrl(id) { return 'https://music.example.test/rest/getCoverArt.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  fixture.player.setContextHandler((type, id, name) => navigations.push({ type, id, name }));
  fixture.player.play({
    id: 'song-1',
    title: 'Linked song',
    artist: 'Linked artist',
    artistId: 'artist-42',
    album: 'Linked album',
    albumId: 'album-84',
    duration: 180
  }, api);
  fixture.element('player-artist').click();
  fixture.element('player-album').click();
  fixture.element('full-player-artist').click();
  fixture.element('full-player-album').click();
  assert.deepEqual(navigations, [
    { type: 'artist', id: 'artist-42', name: 'Linked artist' },
    { type: 'album', id: 'album-84', name: 'Linked album' },
    { type: 'artist', id: 'artist-42', name: 'Linked artist' },
    { type: 'album', id: 'album-84', name: 'Linked album' }
  ]);
  assert.equal(fixture.player.getCurrentTrack().id, 'song-1');
  assert.equal(fixture.media.state(), 'PLAYING');
});

test('cover art retries once with a fresh URL and then shows a fallback', () => {
  const fixture = createPlayer();
  const requests = [];
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    coverUrl(id, size, refresh) {
      requests.push({ id, size, refresh });
      return 'https://music.example.test/rest/getCoverArt.view?id=' + id + '&refresh=' + Boolean(refresh);
    },
    scrobble() { return Promise.resolve(); }
  };
  fixture.player.play({
    id: 'song-1',
    title: 'Covered song',
    albumId: 'album-1',
    duration: 180
  }, api);

  const cover = fixture.element('player-cover');
  assert.equal(cover.hidden, false);
  assert.equal(requests[0].id, 'album-1');
  cover.onerror();
  assert.equal(requests[2].refresh, true);
  cover.onerror();
  assert.equal(cover.src, undefined);
  assert.equal(cover.classList.contains('cover-fallback'), true);
});

test('recent track history reflects played Navidrome tracks', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  const track = { id: 'song-9', title: 'Recent song', duration: 180 };
  let recent = [];
  fixture.player.setPlaybackListener((current, tracks) => { recent = Array.from(tracks); });
  fixture.player.play(track, api);
  assert.equal(recent.map((item) => item.id).join(','), 'song-9');
});

test('lyrics are loaded automatically and synchronized to audio position', async () => {
  const requests = [];
  const lyricsService = Object.assign({}, Lyrics, {
    create() {
      return {
        get(track, api) {
          requests.push({ track, api });
          return Promise.resolve({
            syncedLyrics: '[00:01.00]First line\n[00:02.00]Second line',
            plainLyrics: '',
            instrumental: false
          });
        }
      };
    }
  });
  const fixture = createPlayer(lyricsService);
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  const song = { id: 'song-lyrics', title: 'Timed song', artist: 'Singer', duration: 180 };
  fixture.player.play(song, api);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].track, song);
  assert.equal(fixture.element('lyrics-content').children[0].textContent, 'First line');
  fixture.media.at(2.2);
  assert.equal(fixture.element('lyrics-content').children[0].className, 'lyrics-line');
  assert.equal(fixture.element('lyrics-content').children[1].className, 'lyrics-line is-current');
});

test('skipping to the end while paused does not count as a full listen', () => {
  const fixture = createPlayer();
  fixture.play();
  for (let second = 1; second <= 10; second += 1) fixture.tick(second);
  fixture.element('play-toggle').click();
  fixture.tick(290);
  fixture.element('play-toggle').click();
  fixture.tick(291);
  fixture.media.end();
  assert.equal(fixture.listenSubmissions.length, 0);
});

test('joining a synchronized track near its end does not credit the whole song', () => {
  const fixture = createPlayer();
  fixture.player.setSynchronizedPlayback(
    { id: 'song-1', title: 'Test song', duration: 300 },
    { streamUrl: () => 'stream', scrobble: () => Promise.resolve() }, 290, true);
  fixture.tick(291);
  fixture.media.end();
  assert.equal(fixture.listenSubmissions.length, 0);
});

test('failed local saves retry with the same event after Navidrome accepts the play', async () => {
  const f = createPlayer();
  f.fail = true;
  f.play();
  for (let second = 1; second <= 150; second++) f.tick(second);
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  f.fail = false;
  for (let second = 151; second <= 180; second++) f.tick(second);
  f.player.stop();
  assert.equal(f.listenSubmissions.at(-1).listened_seconds, 180);
  assert.equal(new Set(f.listenSubmissions.map(e => e.event_id)).size, 1);
  assert.equal(f.scrobbles.filter(s => s.submission).length, 1);
});

test('queuing with nothing playing and moving through the queue does not fail', () => {
  const fixture = createPlayer();
  fixture.player.addToQueue({ id: 'a', title: 'A', duration: 100 });
  fixture.player.insertNext({ id: 'b', title: 'B', duration: 100 });
  fixture.element('next-track').click();
  fixture.element('previous-track').click();
  fixture.player.removeFromQueue(0);
  fixture.player.playQueue([{ id: 'c', title: 'C', duration: 100 }], null, 0);
  assert.equal(fixture.streamRequests.length, 0);
});

function requestedParams(fixture) {
  return fixture.streamRequests.filter((request) => typeof request === 'object')
    .map((request) => JSON.parse(JSON.stringify(request.options)));
}

const flac = { id: 'flac-1', title: 'Lossless', duration: 300, suffix: 'flac', bitRate: 900 };

test('maximum quality asks for the untouched original file', () => {
  const fixture = createPlayer();
  fixture.playTrack(flac);
  assert.deepEqual(requestedParams(fixture), [{ format: 'raw' }]);
});

test('an unsupported source walks down the format ladder', () => {
  const fixture = createPlayer();
  fixture.playTrack(flac);
  fixture.media.fail(4);
  fixture.media.fail(4);
  assert.deepEqual(requestedParams(fixture).slice(1), [
    { format: 'aac', maxBitRate: 256 },
    { format: 'mp3', maxBitRate: 320 }
  ]);
});

test('AAC mode requests a transcode and seeking re-requests it from that second', () => {
  const fixture = createPlayer();
  fixture.context.SonarisQuality.update({ mode: 'aac', bitrate: 192 });
  fixture.playTrack(flac);
  fixture.player.seekToPosition(120);
  assert.deepEqual(requestedParams(fixture), [
    { format: 'aac', maxBitRate: 192 },
    { format: 'aac', maxBitRate: 192, timeOffset: 120 }
  ]);
  // El reloj de la canción suma el desplazamiento pedido al servidor.
  fixture.media.at(0);
  fixture.media.at(5);
  assert.equal(fixture.player.getPlaybackState().positionSeconds, 125);
  assert.equal(fixture.player.getPlaybackState().durationSeconds, 300);
});

test('changing quality keeps the song and the position', () => {
  const fixture = createPlayer();
  fixture.playTrack(flac);
  fixture.tick(40);
  fixture.context.SonarisQuality.update({ mode: 'aac' });
  assert.equal(fixture.player.applyQuality(), true);
  assert.deepEqual(requestedParams(fixture)[1], { format: 'aac', maxBitRate: 256, timeOffset: 40 });
  assert.equal(fixture.player.getCurrentTrack().id, 'flac-1');
  assert.equal(fixture.player.getQueue().tracks.length, 1);
  assert.equal(fixture.player.applyQuality(), false);
});

test('the sleep timer pauses playback from audio time updates even if timers never run', () => {
  const fixture = createPlayer();
  fixture.play();
  fixture.player.sleepTimer.start(1);
  fixture.tick(10);
  assert.equal(fixture.media.state(), 'PLAYING');
  fixture.advanceClock(60000);
  fixture.media.at(11);
  assert.equal(fixture.media.state(), 'PAUSED');
  assert.equal(fixture.player.sleepTimer.getState().active, false);
  fixture.player.toggle();
  assert.equal(fixture.media.state(), 'PLAYING');
});

test('an expired sleep timer does not let the next song start', () => {
  const fixture = createPlayer();
  fixture.player.playQueue([
    { id: 'a', title: 'A', duration: 300 }, { id: 'b', title: 'B', duration: 300 }
  ], fixture.api, 0);
  fixture.player.sleepTimer.start(1);
  fixture.advanceClock(61000);
  fixture.media.end();
  assert.equal(fixture.media.state(), 'PAUSED');
  assert.equal(fixture.player.getCurrentTrack().id, 'b');
  assert.equal(requestedParams(fixture).length, 1);
  fixture.player.toggle();
  assert.equal(fixture.media.state(), 'PLAYING');
});

test('stop at the end of the current song', () => {
  const fixture = createPlayer();
  fixture.player.playQueue([
    { id: 'a', title: 'A', duration: 300 }, { id: 'b', title: 'B', duration: 300 }
  ], fixture.api, 0);
  fixture.player.sleepTimer.startEndOfTrack();
  fixture.media.end();
  assert.equal(fixture.media.state(), 'PAUSED');
  assert.equal(requestedParams(fixture).length, 1);
});

test('a restored queue waits for a tap and then resumes where it was', () => {
  const first = createPlayer();
  first.player.playQueue([
    { id: 'a', title: 'A', duration: 300 }, { id: 'b', title: 'B', duration: 300 }
  ], first.api, 1);
  for (let second = 1; second <= 42; second += 1) first.tick(second);
  const saved = JSON.parse(JSON.stringify(first.player.getQueue() && {
    queue: first.player.getQueue().tracks, index: 1, position: 42, shuffle: false, repeat: 'all',
    listen: { eventId: 'event-1', seconds: 42, startedAt: 1700000000000 }
  }));
  const second = createPlayer();
  assert.equal(second.player.restore(saved, second.api), true);
  assert.equal(requestedParams(second).length, 0);
  assert.equal(second.player.getCurrentTrack().id, 'b');
  second.player.toggle();
  assert.deepEqual(requestedParams(second), [{ format: 'raw' }]);
  assert.equal(second.media.state(), 'PLAYING');
});

// play() que Safari rechaza o deja sin responder.
const rejected = (name) => ({ then() {
  return { catch(fail) { fail(Object.assign(new Error('The operation was aborted.'), { name })); } };
} });
const hanging = { then() { return { catch() {} }; } };

test('resuming and being interrupted does not show a playback error', () => {
  const fixture = createPlayer();
  fixture.play();
  fixture.player.pause();
  fixture.audio.play = () => rejected('AbortError');
  fixture.player.resume();
  assert.equal(fixture.element('playback-message').textContent, '');
});

test('a resume that never starts requests the song again from the same second', () => {
  const fixture = createPlayer();
  fixture.play();
  fixture.tick(40);
  fixture.player.pause();
  fixture.audio.play = () => hanging;
  fixture.player.resume();
  const before = requestedParams(fixture).length;
  fixture.advanceTimers(10000);
  assert.equal(requestedParams(fixture).length, before + 1);
  assert.equal(fixture.player.getPlaybackState().positionSeconds, 40);
});

test('an interruption from the system is not undone by the resume check', () => {
  const fixture = createPlayer();
  fixture.play();
  fixture.player.pause();
  fixture.audio.play = () => rejected('AbortError');
  fixture.player.resume();
  const before = requestedParams(fixture).length;
  fixture.advanceTimers(10000);
  assert.equal(requestedParams(fixture).length, before);
});

test('pausing cancels the pending resume check', () => {
  const fixture = createPlayer();
  fixture.play();
  fixture.player.pause();
  fixture.audio.play = () => hanging;
  fixture.player.resume();
  fixture.player.pause();
  const before = requestedParams(fixture).length;
  fixture.advanceTimers(10000);
  assert.equal(requestedParams(fixture).length, before);
});

test('the sleep timer also stops a song that is reconnecting', () => {
  const fixture = createPlayer();
  fixture.play();
  fixture.player.sleepTimer.start(1);
  fixture.media.fail(2);
  fixture.audio.pause();
  fixture.advanceClock(61000);
  const before = requestedParams(fixture).length;
  fixture.advanceTimers(1000);
  assert.equal(requestedParams(fixture).length, before);
  assert.equal(fixture.media.state(), 'PAUSED');
});

test('a long transcoded song survives more than three separate network cuts', () => {
  const fixture = createPlayer();
  fixture.context.SonarisQuality.update({ mode: 'aac' });
  fixture.player.playQueue([
    { id: 'long', title: 'Long', duration: 5400, suffix: 'opus' }, { id: 'b', title: 'B', duration: 300 }
  ], fixture.api, 0);
  fixture.audio.duration = 100;
  for (let cut = 0; cut < 5; cut += 1) {
    fixture.tick(1);
    fixture.tick(60);
    fixture.media.end();
  }
  assert.equal(fixture.player.getCurrentTrack().id, 'long');
});

test('a wrong Opus duration is replaced by the one from Navidrome', () => {
  const fixture = createPlayer();
  fixture.playTrack({ id: 'long', title: 'Long', duration: 5400, suffix: 'opus' });
  assert.equal(fixture.player.getPlaybackState().durationSeconds, 5400);
});

test('an Opus file never falls back to a FLAC transcode', () => {
  const fixture = createPlayer();
  fixture.audio.canPlayType = () => 'probably';
  fixture.playTrack({ id: 'o', title: 'O', duration: 5400, suffix: 'opus' });
  fixture.media.fail(3);
  assert.deepEqual(requestedParams(fixture), [{ format: 'raw' }, { format: 'aac', maxBitRate: 256 }]);
});

test('a restored song uses the quality in force when it is finally played', () => {
  const fixture = createPlayer();
  fixture.player.restore({ queue: [flac], index: 0, position: 0 }, fixture.api);
  fixture.context.SonarisQuality.update({ mode: 'aac' });
  fixture.player.toggle();
  assert.deepEqual(requestedParams(fixture), [{ format: 'aac', maxBitRate: 256 }]);
});

test('a quality change is pending until the player applies it', () => {
  const fixture = createPlayer();
  fixture.playTrack(flac);
  fixture.context.SonarisQuality.update({ mode: 'aac' });
  assert.equal(fixture.player.qualityPending(), true);
  fixture.player.applyQuality();
  assert.equal(fixture.player.qualityPending(), false);
});

test('coming back to the app runs a pending reconnection at once', () => {
  const fixture = createPlayer();
  fixture.context.document.hidden = true;
  fixture.playTrack(flac);
  fixture.media.fail(2);
  fixture.dispatchDocument('visibilitychange');
  assert.equal(requestedParams(fixture).length, 1);
  fixture.context.document.hidden = false;
  fixture.dispatchDocument('visibilitychange');
  assert.equal(requestedParams(fixture).length, 2);
});

// Tocar un verso: la posición pedida vale desde ya, aunque el audio aún no haya llegado.
const jumpSong = { id: 'jump', title: 'J', duration: 300, suffix: 'flac' };

test('a network cut right after jumping ahead does not go back to the old point (transcoded)', () => {
  const fixture = createPlayer();
  fixture.context.SonarisQuality.update({ mode: 'aac' });
  fixture.playTrack(jumpSong);
  fixture.tick(30);
  fixture.player.seekToPosition(120);
  fixture.media.fail(2);
  fixture.advanceTimers(1000);
  assert.equal(fixture.streamRequests.filter((item) => item.options).at(-1).options.timeOffset, 120);
});

test('a network cut right after jumping ahead does not go back to the old point (original file)', () => {
  const fixture = createPlayer();
  fixture.playTrack(jumpSong);
  fixture.tick(30);
  fixture.player.seekToPosition(120);
  fixture.media.fail(2);
  fixture.advanceTimers(1000);
  assert.equal(fixture.player.getPlaybackState().positionSeconds, 120);
});

test('jumping while paused moves the position at once', () => {
  const fixture = createPlayer();
  fixture.context.SonarisQuality.update({ mode: 'aac' });
  fixture.playTrack(jumpSong);
  fixture.tick(30);
  fixture.player.pause();
  fixture.player.seekToPosition(120);
  assert.equal(fixture.player.getPlaybackState().positionSeconds, 120);
  assert.equal(fixture.element('full-elapsed').textContent, '2:00');
});

test('pressing play after the last track ended starts a fresh scrobble session', () => {
  const fixture = createPlayer();
  const calls = [];
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble(id, time, submission) { calls.push(submission); return Promise.resolve(); }
  };
  fixture.player.play({ id: 'song-1', title: 'One', duration: 180 }, api);
  fixture.media.finish();
  const opens = fixture.streamRequests.length;
  calls.length = 0;
  fixture.player.toggle();
  fixture.media.playEvent();
  assert.equal(fixture.streamRequests.length, opens + 1, 'the track is loaded again');
  assert.equal(fixture.player.getCurrentTrack().id, 'song-1');
});

test('a Ritmo guest never changes speed: small gaps are tolerated and big ones jump', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  const track = { id: 'song-ritmo', title: 'Shared track', duration: 300 };
  fixture.player.setPlaybackLocked(true);
  fixture.player.setSynchronizedPlayback(track, api, 20, true);
  if (fixture.media.metadata) fixture.media.metadata();
  fixture.media.at(20);
  const jumps = fixture.seekCalls.length;
  fixture.player.setSynchronizedPlayback(track, api, 20.8, true);
  assert.equal(fixture.media.rate(), 1);
  assert.equal(fixture.seekCalls.length, jumps);
  fixture.advanceClock(9000);
  fixture.player.setSynchronizedPlayback(track, api, 120, true);
  assert.equal(fixture.seekCalls.at(-1), 120);
  assert.equal(fixture.media.rate(), 1);
});

test('network noise in the host position does not make a guest change speed all the time', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  const track = { id: 'song-ritmo', title: 'Shared track', duration: 900 };
  let seed = 11;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let elapsed = 0;
  const host = () => 100 + elapsed;
  fixture.player.setPlaybackLocked(true);
  fixture.player.setSynchronizedPlayback(track, api, host(), true);
  if (fixture.media.metadata) fixture.media.metadata();
  let position = host();
  fixture.media.at(position);
  let changes = 0;
  let last = 1;
  const jumps = fixture.seekCalls.length;
  for (let step = 1; step <= 480; step += 1) {
    fixture.advanceClock(250);
    elapsed += 0.25;
    position += 0.25 * fixture.media.rate();
    fixture.media.at(position);
    // Cada 8 s llega la posición del anfitrión con ±0,4 s de ruido de red.
    if (step % 32 === 0) fixture.player.setSynchronizedPlayback(track, api, host() + (random() * 2 - 1) * 0.4, true);
    if (fixture.media.rate() !== last) { changes += 1; last = fixture.media.rate(); }
  }
  assert.equal(changes, 0);
  assert.equal(fixture.seekCalls.length, jumps);
});

test('a Ritmo guest paused by the host is placed exactly, and resumes at the host position', () => {
  const fixture = createPlayer();
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  const track = { id: 'song-ritmo', title: 'Shared track', duration: 300 };
  fixture.player.setPlaybackLocked(true);
  fixture.player.setSynchronizedPlayback(track, api, 20, true);
  if (fixture.media.metadata) fixture.media.metadata();
  fixture.media.at(23);
  // El anfitrión pausó en 21: el invitado ya iba 2 s por delante, se coloca en el punto exacto.
  fixture.player.setSynchronizedPlayback(track, api, 21, false);
  assert.equal(fixture.media.state(), 'PAUSED');
  assert.equal(fixture.seekCalls.at(-1), 21);
  // Al reanudar el anfitrión, el invitado ya está donde toca antes de sonar.
  fixture.player.setSynchronizedPlayback(track, api, 21.4, true);
  assert.equal(fixture.seekCalls.at(-1), 21.4);
  assert.equal(fixture.media.state(), 'PLAYING');
});

test('the play state listener reports pauses and resumes so lists can mark the playing song', () => {
  const fixture = createPlayer();
  const states = [];
  const api = {
    streamUrl(id) { return 'https://music.example.test/rest/stream.view?id=' + id; },
    scrobble() { return Promise.resolve(); }
  };
  fixture.player.setPlayStateListener((playing) => states.push(playing));
  fixture.player.play({ id: 'song-1', title: 'One', duration: 180 }, api);
  states.length = 0;
  fixture.player.toggle();
  assert.equal(states.at(-1), false);
  fixture.player.toggle();
  assert.equal(states.at(-1), true);
});


test('a complete two minute song counts 120 seconds and one Navidrome play', () => {
  const f = createPlayer();
  if (f.audio) f.audio.duration = 120;
  else f.media.setDuration(120);
  f.playTrack({ id: 'two', title: 'Two', artist: 'Example', duration: 120 });
  for (let second = 1; second <= 120; second++) {
    f.tick(second);
    if (second === 59) assert.equal(f.scrobbles.filter(s => s.submission).length, 0);
    if (second === 60) assert.equal(f.scrobbles.filter(s => s.submission).length, 1);
  }
  f.media.end();
  assert.deepEqual(f.listenSubmissions.map(e => e.listened_seconds), [30,45,60,75,90,105,120]);
  assert.ok(f.listenSubmissions.every(e => e.progress && e.event_id === f.listenSubmissions[0].event_id));
  assert.equal(new Set(f.listenSubmissions.map(e => e.started_at)).size, 1);
  assert.equal(f.scrobbles.filter(s => s.submission).length, 1);
});

test('stopping after 29 seconds or jumping to the end cannot earn a listen', () => {
  const f = createPlayer();
  f.play();
  for (let second = 1; second < 30; second++) f.tick(second);
  f.media.end();
  f.player.stop();
  assert.equal(f.listenSubmissions.length, 0);
});

test('the last fraction of a minute survives a paused final timeupdate', () => {
  const f = createPlayer();
  f.audio.duration = 120;
  f.playTrack({ id: 'song', title: 'Two', duration: 120 });
  for (let second = 1; second <= 119; second++) f.tick(second);
  f.audio.ended = true;
  f.audio.pause();
  f.tick(120);
  f.media.end();
  assert.equal(f.listenSubmissions.at(-1).listened_seconds, 120);
});

test('a short song can scrobble on Navidrome before it qualifies on Listen', () => {
  const f = createPlayer();
  f.audio.duration = 40;
  f.playTrack({ id: 'short', title: 'Short', duration: 40 });
  for (let second = 1; second <= 29; second++) f.tick(second);
  f.tick(29.95);
  assert.equal(f.scrobbles.filter(s => s.submission).length, 1);
  assert.equal(f.listenSubmissions.length, 0);
  f.tick(30);
  assert.equal(f.listenSubmissions[0].listened_seconds, 30);
});

test('restoring the player continues the same event without changing an old saved listen', () => {
  for (const legacy of [false, true]) {
    const f = createPlayer();
    const listen = { eventId: 'original', seconds: 42, startedAt: 1700000000000 };
    if (legacy) listen.sent = true;
    else Object.assign(listen, { active: 42, saved: 30 });
    f.player.restore({ queue: [{ id: 'a', title: 'A', duration: 300 }], index: 0, position: 42, listen }, f.api);
    f.player.toggle();
    f.media.metadata();
    for (let second = 43; second <= 60; second++) f.tick(second);
    f.player.stop();
    if (legacy) assert.equal(f.listenSubmissions.length, 0);
    else {
      assert.equal(f.listenSubmissions.at(-1).listened_seconds, 60);
      assert.equal(f.listenSubmissions.at(-1).event_id, 'original');
    }
  }
});

test('Connect conserva colección, historial, modos, extras y escucha sin enviar URLs', () => {
  const a = createPlayer().player;
  const b = createPlayer().player;
  const api = { streamUrl: id => 'https://music.example.test/' + id, scrobble: () => Promise.resolve() };
  const tracks = Array.from({length: 501}, (_, i) => ({
    id: 'song-' + i, title: 'Canción ' + i, duration: 180, url: 'secreto'
  }));
  a.playQueue(tracks, api, 25);
  a.cycleRepeat();
  a.setShuffle(true);
  a.next();
  a.insertNext(tracks[5]);
  const data = JSON.stringify(a.connectSnapshot());
  assert.equal(data.includes('secreto'), false);
  assert.equal(b.connectStart(JSON.parse(data), api, 57), true);
  assert.equal(b.connectEvent(), a.connectEvent());
  assert.equal(JSON.stringify(b.connectSnapshot().pending), JSON.stringify(a.connectSnapshot().pending));
  assert.equal(b.connectSnapshot().repeat, 'all');
  assert.equal(b.connectSnapshot().shuffle, true);
  a.setShuffle(false);
  b.setShuffle(false);
  assert.equal(JSON.stringify(b.connectSnapshot().pending), JSON.stringify(a.connectSnapshot().pending));
  b.seekToPosition(0);
  a.previous();
  b.previous();
  assert.equal(b.getCurrentTrack().id, a.getCurrentTrack().id);
  b.setPlaybackLocked(true);
  assert.equal(b.connectStart(JSON.parse(data), api, 0), false);
});

test('Connect conserva el inicio, artista, umbrales y evento al cambiar de equipo', async () => {
  for (const cut of [1, 29, 30, 31, 149, 150, 151]) {
    const a = createPlayer();
    const b = createPlayer();
    a.playTrack({id:'s', title:'Dueto', artist:'A y B', artists:[{name:'A'}, {name:'B'}], duration:300});
    for (let t = 1; t <= cut; t++) a.tick(t);
    const saved = JSON.parse(JSON.stringify(a.player.connectSnapshot()));
    b.advanceClock(cut * 1000);
    b.player.connectStart(saved, b.api, cut, true);
    b.media.metadata();
    b.tick(cut + 1);
    assert.equal(b.scrobbles.filter(s => s.submission).length, 0);
    await Promise.resolve();
    b.player.connectFinish(saved.event, {event:saved.event, ...a.player.connectProgress()});
    for (let t = cut + 2; t <= 160; t++) b.tick(t);
    const sent = a.scrobbles.concat(b.scrobbles).filter(s => s.submission);
    assert.equal(sent.length, 1, 'Navidrome ' + cut);
    assert.equal(sent[0].time, saved.started);
    const listens = a.listenSubmissions.concat(b.listenSubmissions);
    assert.equal(listens[0].listened_seconds, 30);
    assert.ok(listens.at(-1).listened_seconds >= 150);
    assert.ok(listens.every(e => e.event_id === saved.event && e.main_artist === 'A' &&
      Date.parse(e.started_at) === saved.started));
  }
});

test('Connect vuelve a intentar un scrobble rechazado por el origen', async () => {
  const a = createPlayer();
  a.api.scrobble = () => Promise.reject(new Error('sin red'));
  a.play();
  for (let t = 1; t <= 150; t++) a.tick(t);
  const b = createPlayer();
  const saved = a.player.connectSnapshot();
  b.advanceClock(150000);
  b.player.connectStart(saved, b.api, 150, true);
  await new Promise(resolve => setImmediate(resolve));
  b.player.connectFinish(saved.event, {event:saved.event, ...a.player.connectProgress()});
  b.tick(151);
  assert.equal(b.scrobbles.filter(s => s.submission).length, 1);
});

test('Connect envía la selección sin sonar en el mando ni reenviar la orden recibida', () => {
  const f = createPlayer();
  const tracks = [{id:'a', title:'A', duration:120}, {id:'b', title:'B', duration:120}];
  const orders = [];
  f.player.setConnectRoute((songs, index, random) => {
    orders.push([songs[index].id, random]);
    return true;
  });
  f.player.playQueue(tracks, f.api, 1);
  f.player.play(tracks[0], f.api);
  f.player.playShuffledQueue(tracks, f.api, 0);
  assert.deepEqual(orders, [['b', undefined], ['a', false], ['a', true]]);
  assert.equal(f.streamRequests.length, 0);
  assert.equal(f.scrobbles.length, 0);
  assert.equal(f.listenSubmissions.length, 0);
  f.player.playHere(tracks, f.api, 1, false);
  assert.equal(f.player.getCurrentTrack().id, 'b');
  assert.equal(orders.length, 3);
});

test('Connect edita pendientes por posición sin interrumpir ni duplicar escuchas', () => {
  const f = createPlayer();
  const p = f.player;
  const tracks = Array.from({length:503}, (_, i) => ({id:String(i), title:'Tema '+i, duration:180}));
  tracks[4].coverArt = 'cover-4';
  p.playQueue(tracks, f.api, 0);
  const event = p.connectEvent();
  const requests = f.streamRequests.length;
  const before = [f.scrobbles.length, f.listenSubmissions.length];
  for (const kind of ['append', 'prepend']) {
    assert.equal(p.editQueue({kind, track:tracks[4]}, f.api), true);
  }
  assert.equal(p.queueState().count, 504);
  assert.equal(p.queuePreview(0).length, 25);
  assert.equal(p.queuePreview(0)[0].title, 'Tema 4');
  assert.equal(p.queuePreview(0)[0].cover, 'cover-4');
  assert.equal(p.queuePreview(0)[1].cover, '');
  assert.equal(p.queuePreview(500)[3].cover, 'cover-4');
  assert.equal(p.queuePreview(500)[3].title, 'Tema 4');
  const revision = p.queueState().revision;
  assert.ok(p.editQueue({kind:'move', index:0, to:1, revision}, f.api));
  assert.equal(p.editQueue({kind:'remove', index:1, revision}, f.api), false);
  assert.ok(p.editQueue({kind:'remove', index:1, revision:p.queueState().revision}, f.api));
  assert.equal(p.queueState().count, 503);
  assert.equal(p.queuePreview(0)[0].title, 'Tema 1');
  assert.equal(p.connectEvent(), event);
  assert.equal(p.getCurrentTrack().id, '0');
  assert.equal(f.streamRequests.length, requests);
  assert.deepEqual([f.scrobbles.length, f.listenSubmissions.length], before);
  assert.ok(p.editQueue({kind:'jump', index:2, revision:p.queueState().revision}, f.api));
  assert.equal(p.getCurrentTrack().id, '3');
});

test('Connect en reposo solo empieza al seleccionar una pendiente', () => {
  const f = createPlayer();
  const p = f.player;
  assert.ok(p.editQueue({kind:'append', track:{id:'a', title:'A', duration:120}}, f.api));
  assert.equal(f.streamRequests.length, 0);
  assert.equal(p.queueState().count, 1);
  assert.ok(p.editQueue({kind:'jump', index:0, revision:p.queueState().revision}, f.api));
  assert.equal(p.getCurrentTrack().id, 'a');
});
