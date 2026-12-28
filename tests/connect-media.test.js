const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

test('Connect usa la salida remota nativa y cede los botones a la tele o al reproductor local', () => {
  const states = [], sent = [];
  let tv = false;
  const ctx = {SonarisAndroid:{tvActive:()=>tv, bridge:{remote:json=>states.push(JSON.parse(json))}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../web/js/media-session.js'),'utf8'),ctx);
  const media = ctx.SonarisMediaSession;
  media.setHandlers({play:()=>sent.push('local')});
  const dest = {title:'Allí', playing:true, position:30, duration:180};
  media.mirror(dest,'PC','',action=>sent.push(action));
  assert.equal(states[0].positionMs,30000);
  assert.equal(states[0].playing,true);
  for (const action of ['pause','play','previous','next','seek']) media.command(action,23);
  assert.deepEqual(sent,['pause','play','previous','next','seek']);
  media.mirror(null);
  assert.equal(states[1].active,false);
  media.command('play');
  assert.equal(sent.at(-1),'local');
  tv = true;
  media.mirror(dest,'PC','',action=>sent.push(action));
  assert.equal(states.length,2);
});
