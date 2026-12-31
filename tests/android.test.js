// El puente de audio y el reproductor juntos, con una parte nativa simulada.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const SCRIPTS = ['android', 'quality', 'sleep-timer', 'media-session', 'player'];

function setup() {
  const calls = [];
  const record = (name) => (...args) => {
    calls.push([name, ...args.map((value) => {
      try { return typeof value === 'string' && value ? JSON.parse(value) : value; } catch { return value; }
    })]);
  };
  const bridge = {
    load: record('load'), setNext: record('setNext'), play: record('play'), pause: record('pause'),
    seek: record('seek'), speed: record('speed'), connectVolume: record('connectVolume'), unload: record('unload'), copy: record('copy'),
    preload: record('preload'), holdPreload: record('holdPreload'),
    insets: () => '{"top":40,"bottom":24,"left":0,"right":0}',
    network: () => 'unmetered', version: () => '1.0.0',
    shareImage: record('shareImage'), saveImage: (data, name) => { calls.push(['saveImage', data, name]); return true; }
  };
  const elements = {};
  const element = () => ({
    addEventListener() {}, setAttribute() {}, getAttribute() {}, removeAttribute() {}, appendChild() {},
    classList: { add() {}, remove() {}, toggle() {} }, style: { setProperty() {} }, textContent: '', value: '0'
  });
  const style = {};
  const context = {
    SonarisBridge: bridge,
    navigator: {},
    document: {
      documentElement: { style: { setProperty: (name, value) => { style[name] = value; } } },
      getElementById: (id) => elements[id] || (elements[id] = element()),
      createElement: element,
      addEventListener() {}
    },
    crypto: { getRandomValues: (bytes) => bytes },
    setTimeout: () => 0,
    clearTimeout() {}
  };
  vm.createContext(context);
  SCRIPTS.forEach((name) => {
    vm.runInContext(fs.readFileSync(require.resolve('../web/js/' + name + '.js'), 'utf8'), context);
  });
  const api = {
    streamUrl: (id, options) => 'https://music.example.test/stream?id=' + id + '&' + options.format,
    coverUrl: (id, size) => 'https://music.example.test/cover?id=' + id + '&size=' + size,
    scrobble: () => Promise.resolve()
  };
  const player = context.SonarisKVPlayer;
  const last = (name) => calls.filter((call) => call[0] === name).at(-1);
  const send = (event) => context.SonarisAndroid.receive(event);
  const current = () => last('load')[1].seq;
  const state = (seq, positionSeconds, extra) => send({
    type: 'state', seq, seekAck: 99, position: positionSeconds * 1000, duration: 200000,
    ready: true, playing: true, playWhenReady: true, buffering: false, seekable: true, ...extra
  });
  const tracks = ['one', 'two', 'three'].map((id) => ({
    id, title: id.toUpperCase(), artist: 'Grupo', duration: 200, suffix: 'flac', coverArt: 'al-' + id
  }));
  return { context, calls, player, api, tracks, last, send, state, current, style,
    audio: context.SonarisAndroid.audio, playing: () => player.getCurrentTrack().id };
}

test('the next three songs of the queue are downloaded ahead, unless turned off', () => {
  const f = setup();
  const five = ['one', 'two', 'three', 'four', 'five'].map((id) => ({ id, title: id, duration: 200, suffix: 'flac' }));
  f.player.playQueue(five, f.api, 0);
  f.state(f.current(), 3);
  assert.equal(f.last('preload'), undefined);
  f.state(f.current(), 8);
  const items = f.last('preload')[1];
  assert.deepEqual(items.map((item) => item.url.match(/id=(\w+)/)[1]), ['two', 'three', 'four']);
  assert.equal(items[0].key.split('|')[0], 'two');
  f.player.stop();
  assert.equal(f.last('preload')[1].length, 0);
});

test('the system bars become CSS safe areas', () => {
  const { style } = setup();
  assert.deepEqual(style, { '--safe-top': '40px', '--safe-bottom': '24px', '--side': '16px' });
});

test('playing a song loads it natively with its notification data', () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  const item = f.last('load')[1];
  assert.equal(item.url, 'https://music.example.test/stream?id=one&raw');
  assert.equal(item.autoplay, true);
  assert.equal(item.title, 'ONE');
  assert.equal(item.artist, 'Grupo');
  assert.equal(item.durationMs, 200000);
  assert.match(item.artwork, /cover\?id=al-one&size=512/);
});

test('the next song is queued natively near the end and adopted without reloading', () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  const first = f.current();
  f.state(first, 100);
  assert.equal(f.last('setNext'), undefined);
  f.state(first, 175);
  const queued = f.last('setNext')[1];
  assert.equal(queued.url, 'https://music.example.test/stream?id=two&raw');
  assert.equal(queued.title, 'TWO');

  f.send({ type: 'transition', from: first, seq: queued.seq, position: 200000 });
  assert.equal(f.playing(), 'two');
  assert.equal(f.calls.filter((call) => call[0] === 'load').length, 1);
  assert.equal(f.calls.filter((call) => call[0] === 'unload').length, 0);
  assert.equal(f.audio.paused, false);

  // La canción encadenada sigue informando con su propio número.
  f.state(queued.seq, 4);
  assert.equal(f.player.getPlaybackState().positionSeconds, 4);
});

test('changing what comes next replaces the queued song', () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  f.state(f.current(), 175);
  f.player.removeFromQueue(0);
  assert.equal(f.last('setNext')[1].title, 'THREE');
  f.player.removeFromQueue(0);
  assert.equal(f.last('setNext')[1], '');
  f.player.cycleRepeat();
  assert.equal(f.last('setNext')[1].title, 'ONE');
});

test('stop at the end of the song leaves nothing queued natively', () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  f.state(f.current(), 175);
  f.player.sleepTimer.startEndOfTrack();
  assert.equal(f.last('setNext')[1], '');
});

test('a transition that the timer rejects stays paused and reloads on resume', () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  const first = f.current();
  f.state(first, 175);
  const queued = f.last('setNext')[1];
  // El temporizador llega después de que ExoPlayer ya hubiera cambiado.
  f.player.sleepTimer.startEndOfTrack();
  f.send({ type: 'transition', from: first, seq: queued.seq, position: 200000 });
  assert.equal(f.playing(), 'two');
  assert.equal(f.audio.paused, true);
  assert.ok(f.last('unload'));
  f.player.resume();
  assert.match(f.last('load')[1].url, /id=two/);
});

test('without a queued song the end of the track loads the next one', () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  f.send({ type: 'ended', seq: f.current(), position: 200000 });
  assert.equal(f.playing(), 'two');
  assert.match(f.last('load')[1].url, /id=two/);
});

test('events from a previous song are ignored', () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  const first = f.current();
  f.player.next();
  f.send({ type: 'ended', seq: first, position: 200000 });
  f.send({ type: 'error', seq: first, code: 2 });
  assert.equal(f.playing(), 'two');
  assert.equal(f.audio.error, null);
});

test('losing audio focus pauses the interface and notification buttons reach the player', () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  f.state(f.current(), 10);
  f.send({ type: 'interrupted', seq: f.current() });
  assert.equal(f.audio.paused, true);
  assert.equal(f.player.getPlaybackState().isPlaying, false);
  f.send({ type: 'command', name: 'play' });
  assert.equal(f.audio.paused, false);
  f.send({ type: 'command', name: 'next' });
  assert.equal(f.playing(), 'two');
  f.state(f.current(), 1);
  f.send({ type: 'command', name: 'seek', value: 42 });
  assert.equal(f.last('seek')[1], 42000);
});

test('a format the phone cannot decode moves on to the next source', () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  f.send({ type: 'error', seq: f.current(), code: 3 });
  assert.match(f.last('load')[1].url, /aac/);
});

test('resuming a restored queue starts natively at the saved second', () => {
  const f = setup();
  f.player.restore({ queue: f.tracks, index: 1, position: 73 }, f.api);
  assert.equal(f.last('load'), undefined);
  f.player.resume();
  assert.equal(f.last('load')[1].startMs, 73000);
});

test('a time update sent before a seek does not move the position back', () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  const seq = f.current();
  f.state(seq, 10, { seekAck: 0 });
  f.player.seekToPosition(120);
  f.state(seq, 11, { seekAck: 0 });
  assert.equal(f.audio.currentTime, 120);
});


test('card images go to the native share sheet and the gallery', () => {
  const { calls } = setup();
  const context = { SonarisBridge: {
    insets: () => '{"top":0,"bottom":0,"left":0,"right":0}',
    shareImage: (...args) => calls.push(['shareImage', ...args]),
    saveImage: (...args) => { calls.push(['saveImage', ...args]); return true; }
  }, navigator: {}, document: { documentElement: { style: { setProperty() {} } } } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve('../web/js/android.js'), 'utf8'), context);
  context.SonarisAndroid.shareImage('QUJD', 'a.png');
  assert.equal(context.SonarisAndroid.saveImage('QUJD', 'b.png'), true);
  assert.deepEqual(calls.slice(-2), [['shareImage', 'QUJD', 'a.png'], ['saveImage', 'QUJD', 'b.png']]);
});

test('a Ritmo guest speeds up natively a little, within limits, and a new song plays at normal speed', () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  assert.equal(f.audio.playbackRate, 1);
  f.audio.playbackRate = 1.05;
  assert.deepEqual(f.last('speed'), ['speed', 1.05]);
  f.audio.playbackRate = 1.05;
  assert.equal(f.calls.filter((call) => call[0] === 'speed').length, 1);
  f.audio.playbackRate = 1.5;
  assert.deepEqual(f.last('speed'), ['speed', 1.1]);
  f.player.next(true);
  assert.deepEqual(f.last('speed'), ['speed', 1]);
  assert.equal(f.audio.playbackRate, 1);
});

test('download notices from the native side reach whoever listens', () => {
  const f = setup();
  const seen = [];
  f.context.SonarisAndroid.onDownload((event) => seen.push(event));
  f.send({ type: 'download', state: 'done', name: 'u1-a-1', size: 10 });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].state, 'done');
});

test('every download method the page calls exists in the native bridge', () => {
  const bridge = fs.readFileSync(require.resolve('../app/src/main/java/com/sonaris/kv/Bridge.kt'), 'utf8');
  const page = fs.readFileSync(require.resolve('../web/js/downloads.js'), 'utf8');
  const used = [...new Set([...page.matchAll(/bridge\.(\w+)\(/g)].map((match) => match[1]))];
  assert.ok(used.includes('download') && used.includes('deleteDownloads'));
  for (const name of used) assert.match(bridge, new RegExp('@JavascriptInterface\\s+fun ' + name + '\\('), name);
});

test('Connect ajusta ExoPlayer y recupera el volumen al activar el sonido', () => {
  const f = setup();
  f.player.connectLevel(37);
  f.player.connectMute(true);
  assert.equal(f.player.connectVolume(), 0);
  f.player.connectMute(false);
  assert.equal(f.player.connectVolume(), 37);
  assert.deepEqual(f.calls.filter(call => call[0] === 'connectVolume').map(c => c[1]), [0.37, 0, 0.37]);
  const bridge = fs.readFileSync(require.resolve('../app/src/main/java/com/sonaris/kv/Bridge.kt'), 'utf8');
  assert.match(bridge, /@JavascriptInterface\s+fun connectVolume\(/);
});

test('native crossfade carries the actual overlap once into the next listening clock', async () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  const first = f.current();
  f.state(first, 175);
  const queued = f.last('setNext')[1];
  f.send({ type: 'transition', from: first, seq: queued.seq, position: 200000, overlap: 3800 });
  f.state(queued.seq, 3.8);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.player.connectProgress().active, 3.8);
  assert.equal(f.player.connectProgress().listened, 3.8);
  assert.equal(f.calls.filter(call => call[0] === 'load').length, 1);
});

test('crossfade ignores a repeated transition and late events from the previous player', async () => {
  const f = setup();
  f.player.playQueue(f.tracks, f.api, 0);
  const first = f.current();
  f.state(first, 175);
  const queued = f.last('setNext')[1];
  const transition = { type: 'transition', from: first, seq: queued.seq, position: 200000, overlap: 11950 };
  f.send(transition);
  f.state(queued.seq, 11.95);
  await new Promise(resolve => setImmediate(resolve));
  const event = f.player.connectEvent();
  f.send(transition);
  f.send({ type: 'ended', seq: first, position: 200000 });
  f.state(first, 0);
  assert.equal(f.player.connectEvent(), event);
  assert.equal(f.player.connectProgress().active, 11.95);
  assert.equal(f.playing(), 'two');
  assert.equal(f.calls.filter(call => call[0] === 'load').length, 1);
});
