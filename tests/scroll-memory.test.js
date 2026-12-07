const test = require('node:test');
const assert = require('node:assert/strict');

const stored = new Map();
const documentListeners = {};
globalThis.localStorage = {
  getItem: (key) => (stored.has(key) ? stored.get(key) : null),
  setItem: (key, value) => stored.set(key, String(value))
};
globalThis.scrollTo = (x, y) => { globalThis.scrollY = y; };
globalThis.document = { hidden: false, addEventListener: (name, listener) => { documentListeners[name] = listener; } };
const memory = require('../web/js/scroll-memory.js');

function visit(screen, scrollTo) {
  memory.leave();
  memory.enter(screen);
  const restored = globalThis.scrollY;
  if (scrollTo !== undefined) globalThis.scrollY = scrollTo;
  return restored;
}

test('each screen reopens where it was left, also after restarting the app', () => {
  memory.open('https://music.example.test/', 'ana');
  assert.equal(visit('playlist:1', 900), 0);
  assert.equal(visit('playlist:2'), 0);
  assert.equal(visit('playlist:1'), 900);
  memory.leave();
  memory.open('https://music.example.test', 'ana');
  assert.equal(visit('playlist:1'), 900);
  assert.ok(Array.from(stored.keys()).every((key) => key.startsWith('sonaris-kv.android.scroll.')));
});

test('another account does not inherit positions', () => {
  memory.open('https://music.example.test', 'luis');
  assert.equal(visit('playlist:1'), 0);
});

test('a screen that is still loading does not overwrite what was saved', () => {
  memory.open('https://music.example.test', 'ana');
  visit('album:7', 400);
  memory.leave();
  globalThis.scrollY = 0;
  memory.leave();
  memory.save();
  assert.equal(visit('album:7'), 400);
});

test('hiding the app saves the position even if iOS then closes it', () => {
  memory.open('https://music.example.test', 'ana');
  visit('section:albums', 640);
  globalThis.document.hidden = true;
  documentListeners.visibilitychange();
  globalThis.document.hidden = false;
  memory.open('https://music.example.test', 'ana');
  assert.equal(visit('section:albums'), 640);
});

test('a page pinned by a window does not overwrite the position with zero', () => {
  memory.open('https://music.example.test', 'ana');
  visit('playlist:9', 500);
  const thaw = memory.freeze();
  globalThis.scrollY = 0;
  memory.save();
  globalThis.scrollY = 500;
  thaw();
  memory.leave();
  assert.equal(visit('playlist:9'), 500);
});

test('only the most recent screens are kept', () => {
  memory.open('https://music.example.test', 'eva');
  for (let i = 0; i <= 101; i += 1) visit('album:' + i, 50);
  memory.leave();
  assert.equal(visit('album:0'), 0);
  assert.equal(visit('album:101'), 50);
});
