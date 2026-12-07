const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'web');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

test('every file referenced by the page exists', () => {
  const references = Array.from(html.matchAll(/(?:src|href)="((?:js|css|assets)\/[^"]*)"/g), (m) => m[1]);
  assert.ok(references.length > 30);
  references.forEach((file) => assert.ok(fs.existsSync(path.join(root, file.split('?')[0])), file));
});

test('the bridge loads before every other script', () => {
  assert.equal(html.match(/<script src="([^"]+)"/)[1], 'js/android.js');
});

test('the page only runs its own scripts', () => {
  assert.match(html, /Content-Security-Policy[^>]*script-src 'self';/);
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/);
});

test('the client code carries no embedded credentials', () => {
  fs.readdirSync(path.join(root, 'js')).forEach((file) => {
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'js', file), 'utf8'),
      /(password|token|secret|api[_-]?key)\s*[:=]\s*['"][A-Za-z0-9+/]{12,}['"]/i, file);
  });
});
