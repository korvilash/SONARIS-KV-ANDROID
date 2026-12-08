const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function load(network) {
  const values = {};
  const requests = [];
  const android = { value: network || 'unknown', listener: null };
  const context = {
    SonarisAndroid: {
      network: () => android.value,
      onNetwork: (listener) => { android.listener = listener; }
    },
    localStorage: {
      getItem: (key) => values[key] || null,
      setItem: (key, value) => { values[key] = value; }
    },
    fetch(url, options) {
      requests.push({ url, method: options && options.method });
      return Promise.resolve({ ok: true });
    }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve('../web/js/quality.js'), 'utf8'), context);
  const change = (value) => { android.value = value; android.listener(value); };
  return { quality: context.SonarisQuality, change, requests, values };
}

const flac = { suffix: 'flac', bitRate: 950 };
const params = (list) => JSON.parse(JSON.stringify(list.map((source) => source.params)));

test('automatic mode uses the original on Wi-Fi and AAC on mobile data', () => {
  const { quality, change } = load('unmetered');
  quality.update({ mode: 'auto' });
  assert.equal(quality.effective(), 'max');
  change('metered');
  assert.equal(quality.getState().network, 'metered');
  assert.equal(quality.effective(), 'aac');
  change('unmetered');
  assert.equal(quality.effective(), 'max');
});

test('without knowing the network automatic mode saves data', () => {
  const { quality } = load('unknown');
  quality.update({ mode: 'auto' });
  assert.equal(quality.effective(), 'aac');
});

test('manual modes ignore the network', () => {
  const { quality, change, requests } = load('metered');
  assert.equal(quality.effective(), 'max');
  quality.update({ mode: 'aac' });
  change('unmetered');
  assert.equal(quality.effective(), 'aac');
  assert.equal(requests.length, 0);
});

test('repeated stalls lower the quality until the network changes', () => {
  const { quality, change } = load('unmetered');
  quality.update({ protect: false });
  [1, 2, 3, 4].forEach(() => assert.equal(quality.reportStall(), false));
  quality.update({ protect: true, mode: 'max' });
  assert.equal(quality.reportStall(), false);
  assert.equal(quality.reportStall(), false);
  assert.equal(quality.reportStall(), true);
  assert.equal(quality.effective(), 'aac');
  change('metered');
  assert.equal(quality.effective(), 'max');
});

test('lossy files that are already light are not recompressed', () => {
  const { quality } = load();
  assert.deepEqual(params(quality.sources({ suffix: 'mp3', bitRate: 128 }, null, 'aac'))[0], { format: 'raw' });
  assert.deepEqual(params(quality.sources({ suffix: 'opus', bitRate: 136 }, null, 'aac'))[0], { format: 'raw' });
  assert.deepEqual(params(quality.sources(flac, null, 'aac'))[0], { format: 'aac', maxBitRate: 256 });
});

test('formats Android cannot play are converted without losing quality when possible', () => {
  const { quality } = load();
  ['wv', 'aiff', 'dsf'].forEach((suffix) => {
    assert.deepEqual(params(quality.sources({ suffix }, null, 'max'))[0], { format: 'flac' });
  });
  assert.deepEqual(params(quality.sources({ suffix: 'wma' }, null, 'max'))[0], { format: 'aac', maxBitRate: 256 });
  assert.deepEqual(params(quality.sources({ suffix: 'opus' }, null, 'max'))[0], { format: 'raw' });
});

test('an ALAC file in an m4a container can fall back to lossless FLAC', () => {
  const { quality } = load();
  assert.deepEqual(params(quality.sources({ suffix: 'm4a' }, null, 'max')).slice(0, 2),
    [{ format: 'raw' }, { format: 'flac' }]);
});

test('the next transcode is warmed with a HEAD request only once', () => {
  const { quality, requests } = load();
  quality.warm('a', 'https://music.example.test/rest/stream.view?id=a');
  quality.warm('a', 'https://music.example.test/rest/stream.view?id=a&s=2');
  assert.deepEqual(requests.map((request) => request.method), ['HEAD']);
});

test('al enviar a la tele el FLAC va en MP3 y el MP3 original', () => {
  const quality = require('../web/js/quality.js');
  quality.setOutput('tele');
  assert.strictEqual(quality.sources({ suffix: 'flac' })[0].params.format, 'mp3');
  assert.strictEqual(quality.sources({ suffix: 'mp3' })[0].params.format, 'raw');
  quality.setOutput('');
  assert.strictEqual(quality.sources({ suffix: 'flac' }, null, 'max')[0].params.format, 'raw');
});

test('lyrics from the internet can be limited to Wi-Fi', async () => {
  const { quality, change, values } = load('metered');
  assert.equal(await quality.lyricsOnline(), true);
  quality.update({ lyricsWifi: true });
  assert.equal(await quality.lyricsOnline(), false);
  assert.match(values['sonaris-kv.android.quality.v1'], /"lyricsWifi":true/);
  change('unmetered');
  assert.equal(await quality.lyricsOnline(), true);
});
