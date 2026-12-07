// Imita en el PC el servicio Smart View de una tele (puerto 8001), según el protocolo
// de la librería de Samsung. Sirve para probar los dos lados; NO sustituye a una tele.
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');

const clients = new Map();

function frame(text) {
  const body = Buffer.from(text);
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) :
    Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
  return Buffer.concat([head, body]);
}
const send = (client, message) => client.socket.write(frame(JSON.stringify(message)));
const info = (client) => ({ id: client.id, isHost: client.isHost, attributes: { name: client.name } });

const server = http.createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  response.end(JSON.stringify({ device: { name: 'Tele simulada', modelName: 'SIMULADA' }, version: '2.0.25' }));
});

server.on('upgrade', (request, socket) => {
  const url = new URL(request.url, 'http://tv');
  const accept = crypto.createHash('sha1')
    .update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const name = url.searchParams.get('name');
  // En una tele real la anfitriona es la conexión local; aquí, la que se llama «Tele».
  const client = { id: crypto.randomUUID(), name, isHost: name === 'Tele', socket };
  clients.set(client.id, client);
  console.log('conectado:', name);
  send(client, { event: 'ms.channel.connect', data: { id: client.id, clients: [...clients.values()].map(info) } });
  for (const other of clients.values()) {
    if (other !== client) send(other, { event: 'ms.channel.clientConnect', data: info(client) });
  }

  let pending = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 6) {
      let length = pending[1] & 127;
      let start = 2;
      if (length === 126) { length = pending.readUInt16BE(2); start = 4; }
      if (pending.length < start + 4 + length) return;
      const mask = pending.subarray(start, start + 4);
      const body = Buffer.from(pending.subarray(start + 4, start + 4 + length).map((byte, i) => byte ^ mask[i % 4]));
      const opcode = pending[0] & 15;
      pending = pending.subarray(start + 4 + length);
      if (opcode === 8) return socket.end();
      if (opcode !== 1) continue;
      const { params } = JSON.parse(body.toString());
      console.log(name, '→', params.event);
      for (const other of clients.values()) {
        if (params.to === other.id || (params.to === 'host' && other.isHost)) {
          send(other, { event: params.event, data: params.data, from: client.id });
        }
      }
    }
  });
  const leave = () => {
    if (!clients.delete(client.id)) return;
    for (const other of clients.values()) send(other, { event: 'ms.channel.clientDisconnect', data: info(client) });
  };
  socket.on('close', leave);
  socket.on('error', leave);
});

server.listen(8001, '0.0.0.0', () => console.log('Smart View simulado en :8001'));
