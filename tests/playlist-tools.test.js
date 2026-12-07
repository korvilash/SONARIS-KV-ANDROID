const test = require('node:test');
const assert = require('node:assert/strict');
const tools = require('../web/js/playlist-tools.js');
const SubsonicApi = require('../web/js/subsonic-api.js');

function fakeApi(current) {
  const calls = [];
  return {
    calls,
    getPlaylist: () => Promise.resolve({ entry: current.map((id) => ({ id })) }),
    replacePlaylistTracks: (id, songs) => { calls.push([id, songs]); return Promise.resolve(); }
  };
}

test('the new order is saved only if the playlist did not change meanwhile', async () => {
  const same = fakeApi(['a', 'b']);
  await tools.saveOrder(same, 'p', ['a', 'b'], ['b', 'a']);
  assert.deepEqual(same.calls, [['p', ['b', 'a']]]);

  for (const current of [['a', 'b', 'c'], ['b', 'a'], ['a']]) {
    const changed = fakeApi(current);
    await assert.rejects(tools.saveOrder(changed, 'p', ['a', 'b'], ['b', 'a']), /ha cambiado/);
    assert.equal(changed.calls.length, 0);
  }
});

test('songs are added one at a time, even from two windows, and a failure does not block', async () => {
  let running = 0;
  let overlapped = false;
  const api = {
    updatePlaylist: (id, changes) => {
      overlapped = overlapped || running > 0;
      running += 1;
      return new Promise((resolve, reject) => setImmediate(() => {
        running -= 1;
        if (changes.songIdsToAdd[0] === 'bad') reject(new Error('no'));
        else resolve();
      }));
    }
  };
  const first = tools.createAdder(api, 'p');
  const second = tools.createAdder(api, 'p');
  const a = first.add('a');
  const bad = first.add('bad');
  const b = second.add('b');
  await assert.rejects(bad);
  await Promise.all([a, b]);
  assert.equal(overlapped, false);
  assert.equal(await first.finish(), 1);
  assert.equal(await second.finish(), 1);
  // Solo las que el servidor aceptó se señalan después como nuevas.
  assert.equal(tools.isRecent('p', 'a'), true);
  assert.equal(tools.isRecent('p', 'bad'), false);
  assert.equal(tools.isRecent('other', 'a'), false);
});

test('a long playlist is rewritten in the request body, keeping the order', async () => {
  const requests = [];
  const api = new SubsonicApi({
    serverUrl: 'https://music.example.test', username: 'ana', password: 'secret', makeSalt: () => 'salt',
    fetch: (url, options) => {
      requests.push({ url, options });
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ 'subsonic-response': { status: 'ok' } }) });
    }
  });
  const songs = Array.from({ length: 800 }, (value, index) => 'song-' + index);
  await api.replacePlaylistTracks('p', songs);
  assert.equal(requests[0].url, 'https://music.example.test/rest/createPlaylist.view');
  assert.equal(requests[0].options.method, 'POST');
  const body = new URLSearchParams(requests[0].options.body);
  assert.equal(body.get('playlistId'), 'p');
  assert.equal(body.get('name'), null);
  assert.equal(body.get('p'), null);
  assert.doesNotMatch(String(body), /secret/);
  assert.deepEqual(body.getAll('songId'), songs);
  // Sin canciones se vaciaría la lista: se rechaza.
  await assert.rejects(api.replacePlaylistTracks('p', []));
  assert.equal(requests.length, 1);
});
