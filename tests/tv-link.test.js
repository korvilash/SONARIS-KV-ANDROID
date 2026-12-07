'use strict';
const test = require('node:test');
const assert = require('node:assert');

const sockets = [];
global.WebSocket = class {
  constructor(url) { this.url = url; this.sent = []; sockets.push(this); }
  send(text) { this.sent.push(JSON.parse(text)); }
  close() {}
};
global.SonarisAndroid = {
  findTvs: () => Promise.resolve({ own: '192.168.1.20', list: [{ ip: '192.168.1.30', name: 'Salón' }] })
};
global.SonarisKVPlayer = { getLyricsState: () => ({ track: { title: 'Amanecer' } }) };
const link = require('../web/js/tv-link.js');
const receive = (socket, message) => socket.onmessage({ data: JSON.stringify(message) });

test('la búsqueda informa de las teles encontradas', async () => {
  await link.search();
  assert.ok(link.lines().includes('Teles encontradas: 1'));
});

test('saluda a la tele solo si su app está abierta y anota la respuesta', () => {
  link.connect({ ip: '192.168.1.30' });
  const socket = sockets.at(-1);
  assert.match(socket.url, /^ws:\/\/192\.168\.1\.30:8001\/api\/v2\/channels\/com\.sonaris\.kv\.mando\?name=/);
  receive(socket, { event: 'ms.channel.connect', data: { clients: [{ isHost: false }] } });
  assert.strictEqual(socket.sent.length, 0);
  receive(socket, { event: 'ms.channel.clientConnect', data: { isHost: true } });
  assert.strictEqual(socket.sent[0].params.event, 'saludo');
  assert.strictEqual(socket.sent[0].params.to, 'host');
  assert.strictEqual(socket.sent[0].params.data.text, 'En el móvil: Amanecer');
  receive(socket, { event: 'recibido' });
  assert.ok(link.lines().some((line) => line.includes('FUNCIONA')));
  link.close();
});
