// La biblioteca descargada, con una parte nativa simulada.
const test = require('node:test');
const assert = require('node:assert/strict');
const downloads = require('../web/js/downloads.js');

function storage() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key)
  };
}

const track = (id, extra) => ({ id, title: 'Canción ' + id, album: 'Álbum', albumId: 'al', coverArt: 'al',
  duration: 200, suffix: 'flac', ...extra });

function setup(options = {}) {
  const files = options.files || {};
  const sent = { download: [], cancel: [], delete: [], scrobbles: [] };
  const settings = { downloadMode: 'max', downloadWifi: true };
  let output = '';
  const bridge = {
    download: (json) => sent.download.push(JSON.parse(json)),
    cancelDownloads: (json) => sent.cancel.push(JSON.parse(json)),
    deleteDownloads: (json) => {
      const names = JSON.parse(json);
      sent.delete.push(names);
      names.forEach((name) => delete files[name]);
    },
    downloadedFiles: () => JSON.stringify(files),
    downloadFolder: () => 'file:///data/downloads/'
  };
  const quality = {
    getState: () => ({ ...settings }),
    getOutput: () => output,
    sources: (song, canPlayType, mode) => [mode === 'aac'
      ? { params: { format: 'aac', maxBitRate: 256 }, label: 'AAC 256' }
      : { params: { format: 'raw' }, label: 'FLAC' }]
  };
  const store = options.storage || storage();
  const service = downloads.create({ bridge, storage: store, quality });
  let online = true;
  const api = {
    serverUrl: 'https://music.example.test', username: options.username || 'ana',
    streamUrl: (id, params) => 'https://music.example.test/stream?id=' + id + '&format=' + params.format,
    coverUrl: (id, size) => 'https://music.example.test/cover?id=' + id + '&size=' + size,
    scrobble: (id, time) => {
      if (!online) return Promise.reject(new Error('Failed to fetch'));
      sent.scrobbles.push([id, time]);
      return Promise.resolve();
    }
  };
  service.open(api);
  // Android termina todo lo que se le ha pedido.
  const finish = (filter = () => true, from = 0) => {
    sent.download.slice(from).flatMap((request) => request.items).filter(filter).forEach((item) => {
      files[item.name] = 1000;
      service.handle({ type: 'download', state: 'done', name: item.name, size: 1000 });
    });
  };
  const requested = () => sent.download.flatMap((request) => request.items);
  const audio = () => requested().filter((item) => item.name.includes('-a-'));
  return { service, api, sent, files, settings, store, finish, requested, audio,
    setOnline: (value) => { online = value; }, setOutput: (value) => { output = value; } };
}

const album = { type: 'album', id: 'al', name: 'Álbum', coverArt: 'al' };

test('downloading an album asks for each song and its cover once', () => {
  const { service, requested, audio, finish } = setup();
  service.add(album, [track('1'), track('2')]);
  assert.deepEqual(audio().map((item) => item.url.split('id=')[1]), ['1&format=raw', '2&format=raw']);
  assert.equal(requested().length, 3);
  assert.deepEqual(service.groupStatus('album', 'al'), { total: 2, done: 0, failed: 0, state: 'downloading' });
  finish();
  assert.equal(service.groupStatus('album', 'al').state, 'done');
  assert.equal(service.state('1'), 'done');
  assert.equal(service.totals().songs, 2);
  service.add(album, [track('1'), track('2')]);
  assert.equal(requested().length, 3);
});

test('the chosen download quality and the Wi-Fi setting reach Android', () => {
  const { service, settings, audio, sent } = setup();
  settings.downloadMode = 'aac';
  settings.downloadWifi = false;
  service.add({ type: 'song' }, [track('1')]);
  assert.match(audio()[0].url, /format=aac$/);
  assert.equal(sent.download.at(-1).wifiOnly, false);
});

test('a downloaded song plays from the phone and its cover is read locally', () => {
  const { service, api, finish, setOutput } = setup();
  assert.equal(service.local(track('1')), null);
  service.add(album, [track('1')]);
  assert.equal(service.local(track('1')), null);
  finish();
  const source = service.local(track('1'));
  assert.match(source.url, /^file:\/\/\/data\/downloads\/u\w+-a-1$/);
  assert.equal(source.label, 'Descargada · FLAC');
  assert.match(api.coverUrl('al', 160), /^http:\/\/127\.0\.0\.1:38765\/offline\/u\w+-i-al$/);
  assert.match(api.coverUrl('al', 160, true), /^https:/);
  assert.match(api.coverUrl('otra', 160), /^https:/);
  // La tele no puede leer los archivos del móvil.
  setOutput('tele');
  assert.match(api.coverUrl('al', 160), /^https:/);
});

test('a song shared by an album and a playlist is deleted with the last one', () => {
  const { service, files, finish } = setup();
  service.add(album, [track('1'), track('2')]);
  service.add({ type: 'playlist', id: 'p', name: 'Lista' }, [track('2'), track('3')]);
  finish();
  service.remove('album', 'al');
  assert.equal(service.state('1'), 'none');
  assert.equal(service.state('2'), 'done');
  assert.equal(service.state('3'), 'done');
  service.remove('playlist', 'p');
  assert.deepEqual(Object.keys(files), []);
  assert.deepEqual(service.totals().songs, 0);
});

test('removing one song of an album keeps it removed after the album is synced', () => {
  const { service, audio, finish } = setup();
  service.add(album, [track('1'), track('2')]);
  finish();
  service.removeSong('1');
  assert.equal(service.state('1'), 'none');
  service.refresh('album', 'al', 'Álbum', [track('1'), track('2')]);
  assert.equal(audio().length, 2);
  assert.equal(service.groupStatus('album', 'al').state, 'done');
  // Descargar el álbum otra vez la recupera.
  service.add(album, [track('1'), track('2')]);
  assert.equal(audio().length, 3);
});

test('a downloaded playlist follows its changes on the server', () => {
  const { service, audio, finish } = setup();
  service.add({ type: 'playlist', id: 'p', name: 'Lista' }, [track('1'), track('2')]);
  finish();
  service.refresh('playlist', 'p', 'Lista nueva', [track('2'), track('3')]);
  assert.equal(service.state('1'), 'none');
  assert.equal(service.state('3'), 'queued');
  assert.equal(audio().length, 3);
  assert.equal(service.groups()[0].name, 'Lista nueva');
  // Una playlist sin descargar no se baja por abrirla.
  service.refresh('playlist', 'q', 'Otra', [track('9')]);
  assert.equal(service.state('9'), 'none');
});

test('removing while downloading cancels it and a late file is deleted', () => {
  const { service, sent, files, audio } = setup();
  service.add({ type: 'song' }, [track('1')]);
  const name = audio()[0].name;
  service.removeSong('1');
  assert.ok(sent.delete.flat().includes(name));
  files[name] = 500;
  service.handle({ type: 'download', state: 'done', name, size: 500 });
  assert.equal(files[name], undefined);
  assert.equal(service.totals().size, 0);
});

test('a failed song is reported and can be retried', () => {
  const { service, audio, finish } = setup();
  service.add(album, [track('1'), track('2')]);
  finish((item) => item.name.endsWith('-2'));
  service.handle({ type: 'download', state: 'failed', name: audio()[0].name, error: 'No queda espacio' });
  assert.deepEqual(service.groupStatus('album', 'al'), { total: 2, done: 1, failed: 1, state: 'partial' });
  service.retry();
  assert.equal(audio().length, 3);
  assert.equal(service.groupStatus('album', 'al').state, 'downloading');
});

test('cancelling from the notification keeps what is already downloaded', () => {
  const { service, finish } = setup();
  service.add(album, [track('1'), track('2'), track('3')]);
  finish((item) => item.name.endsWith('-1'));
  service.handle({ type: 'download', state: 'cancelled' });
  assert.equal(service.totals().pending, 0);
  assert.deepEqual(service.groups()[0].tracks.map((song) => song.id), ['1']);
});

test('reopening the app asks again only for what is missing', () => {
  const first = setup();
  first.service.add(album, [track('1'), track('2')]);
  first.finish((item) => item.name.endsWith('-1') || item.name.includes('-i-'));
  const second = setup({ storage: first.store, files: first.files });
  assert.deepEqual(second.requested().map((item) => item.name.slice(-3)), ['a-2']);
});

test('files that are no longer listed are deleted when opening', () => {
  const first = setup();
  first.service.add(album, [track('1')]);
  first.finish();
  const kept = Object.keys(first.files).length;
  const account = downloads.accountId('https://music.example.test', 'ana');
  first.files[account + '-a-perdida'] = 900;
  first.files['uotra-a-1'] = 900;
  setup({ storage: first.store, files: first.files });
  assert.equal(Object.keys(first.files).length, kept + 1);
  assert.ok(first.files['uotra-a-1']);
});

test('each account has its own downloads and signing out keeps the files', () => {
  const first = setup();
  first.service.add(album, [track('1')]);
  first.finish();
  first.service.close();
  assert.equal(first.service.local(track('1')), null);
  const other = setup({ storage: first.store, files: first.files, username: 'bea' });
  assert.equal(other.service.totals().songs, 0);
  other.service.removeAll();
  const back = setup({ storage: first.store, files: first.files });
  assert.equal(back.service.state('1'), 'done');
});

test('deleting everything empties the phone', () => {
  const { service, files, finish } = setup();
  service.add(album, [track('1')]);
  service.add({ type: 'song' }, [track('2')]);
  finish();
  service.removeAll();
  assert.deepEqual(Object.keys(files), []);
  assert.deepEqual(service.groups(), []);
});

test('listens made offline reach Navidrome when it is back', async () => {
  const { service, sent, setOnline } = setup();
  service.keepScrobble('1', 111);
  service.keepScrobble('2', 222);
  setOnline(false);
  await service.flushScrobbles();
  assert.equal(sent.scrobbles.length, 0);
  setOnline(true);
  await service.flushScrobbles();
  await service.flushScrobbles();
  assert.deepEqual(sent.scrobbles, [['1', 111], ['2', 222]]);
});

test('ids with unusual characters become valid file names', () => {
  const { service, audio } = setup();
  service.add({ type: 'song' }, [track('a/b..c d')]);
  assert.match(audio()[0].name, /^[A-Za-z0-9_-]+$/);
});
