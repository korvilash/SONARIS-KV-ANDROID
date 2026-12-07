// Crea el WGT sin firma de la app de prueba (lo firma Apps2Samsung al instalar).
//   node tools/prueba-tele/empaquetar.js SALIDA.wgt
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const source = path.join(__dirname, 'tv');
const files = ['config.xml', 'index.html', 'receptor.js'].map((name) => ({ name, data: fs.readFileSync(path.join(source, name)) }));
files.push({ name: 'icon.png', data: fs.readFileSync(path.join(__dirname, '../../app/src/main/res/drawable-nodpi/ic_launcher_art.png')) });

const parts = [];
const directory = [];
let offset = 0;
for (const file of files) {
  const name = Buffer.from(file.name);
  const common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0);
  common.writeUInt32LE(0x00210000, 6);
  common.writeUInt32LE(zlib.crc32(file.data), 10);
  common.writeUInt32LE(file.data.length, 14);
  common.writeUInt32LE(file.data.length, 18);
  common.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04'), common, name]);
  const central = Buffer.alloc(46);
  central.write('PK\x01\x02');
  central.writeUInt16LE(20, 4);
  common.copy(central, 6);
  central.writeUInt32LE(offset, 42);
  parts.push(local, file.data);
  directory.push(central, name);
  offset += local.length + file.data.length;
}
const index = Buffer.concat(directory);
const end = Buffer.alloc(22);
end.write('PK\x05\x06');
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(index.length, 12);
end.writeUInt32LE(offset, 16);
fs.writeFileSync(process.argv[2], Buffer.concat([...parts, index, end]));
