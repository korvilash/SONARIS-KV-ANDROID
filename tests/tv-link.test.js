'use strict';
const test = require('node:test');
const assert = require('node:assert');

const sockets = [];
global.WebSocket = class {
  constructor(url) { this.url = url; this.sent = []; this.readyState = 1; sockets.push(this); }
  send(text) { this.sent.push(JSON.parse(text).params); }
  close() { this.readyState = 3; }
};
const calls = [];
let output = null;
global.SonarisAndroid = {
  findTvs: () => Promise.resolve({ list: [{ ip: '192.168.1.30', name: 'Salón' }] }),
  setOutput: (value) => { if (output) output.unload(); output = value; },
  tvEvent: (event) => calls.push(['evento', event.type]),
  bridge: { remote: (json) => calls.push(['notificacion', JSON.parse(json)]) }
};
global.SonarisQuality = { setOutput: (value) => calls.push(['calidad', value]) };
global.SonarisMediaSession = {
  info: () => ({ title: 'Amanecer', artist: 'Luz Norte', album: 'Aurora', artwork: '' }),
  command: (name, value) => calls.push(['orden', name, value])
};
global.SonarisKVPlayer = {
  changeOutput: (swap, paused) => { calls.push(['salida', Boolean(paused)]); swap(); },
  getPlaybackState: () => ({ isPlaying: true, positionSeconds: 3, durationSeconds: 40 }),
  getLyricsState: () => ({ track: { id: '1' }, status: 'ok', lines: [{ time: 1, text: 'verso' }] })
};
const link = require('../web/js/tv-link.js');
const receive = (socket, event, data) => socket.onmessage({ data: JSON.stringify({ event, data }) });
const events = (socket) => socket.sent.map((message) => message.event);

function connected() {
  link.connect({ ip: '192.168.1.30', name: 'Salón' });
  const socket = sockets.at(-1);
  receive(socket, 'ms.channel.connect', { clients: [{ isHost: true }] });
  receive(socket, 'listo', {});
  return socket;
}

test('solo saluda si la tele está esperando, y pasa la música al conectar', () => {
  link.connect({ ip: '192.168.1.30', name: 'Salón' });
  const socket = sockets.at(-1);
  assert.match(socket.url, /^ws:\/\/192\.168\.1\.30:8001\/api\/v2\/channels\/com\.sonaris\.kv\.tele\?/);
  receive(socket, 'ms.channel.connect', { clients: [{ isHost: false }] });
  assert.deepStrictEqual(events(socket), []);
  receive(socket, 'ms.channel.clientConnect', { isHost: true });
  assert.deepStrictEqual(events(socket), ['hola']);
  calls.length = 0;
  receive(socket, 'listo', {});
  assert.ok(link.isActive());
  assert.deepStrictEqual(calls, [['salida', false], ['calidad', 'tele']]);
  link.disconnect();
});

test('reenvía órdenes a la tele y sus avisos al reproductor del móvil', () => {
  const socket = connected();
  output.load(JSON.stringify({ seq: 1, url: 'http://x/stream' }));
  output.seek(5000, 2);
  assert.strictEqual(socket.sent.at(-2).data.url, 'http://x/stream');
  assert.deepStrictEqual(socket.sent.at(-1).data, { positionMs: 5000, ack: 2 });
  calls.length = 0;
  receive(socket, 'audio', { type: 'state', seq: 1 });
  assert.deepStrictEqual(calls[0], ['evento', 'state']);
  assert.strictEqual(calls[1][1].title, 'Amanecer');
  assert.strictEqual(socket.sent.at(-1).event, 'letra');
  receive(socket, 'orden', { name: 'next' });
  assert.deepStrictEqual(calls.at(-1), ['orden', 'next', undefined]);
  link.disconnect();
});

test('al desconectar vacía la tele y deja el móvil en pausa', () => {
  const socket = connected();
  calls.length = 0;
  link.disconnect();
  assert.deepStrictEqual(events(socket).slice(-2), ['descargar', 'adios']);
  assert.deepStrictEqual(calls.slice(0, 2), [['salida', true], ['calidad', '']]);
  assert.deepStrictEqual(calls[2], ['notificacion', { active: false }]);
  assert.strictEqual(output, null);
});

test('si otro móvil toma el control se vuelve a este', () => {
  const socket = connected();
  receive(socket, 'relevo', {});
  assert.ok(!link.isActive());
  assert.match(link.status(), /Otro móvil/);
});
