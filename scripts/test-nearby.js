'use strict';
// Exercises nearby devices on localhost: discovery, approve / decline, permission
// levels, reconnecting without asking, impersonation, and requests from web pages.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocket } = require('ws');
const { Nearby } = require('../lib/nearby');
const { JsonStore } = require('../lib/store');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'db-nearby-'));
const UDP = { laptop: 47891, desk: 47892, fake: 47893 };
const wait = (emitter, event) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), 15000);
  emitter.once(event, (v) => { clearTimeout(t); resolve(v); });
});
const until = async (what, test) => {
  for (let i = 0; i < 300; i++) { if (test()) return; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error(`timed out: ${what}`);
};

async function open(name, peer) {
  const dir = path.join(root, name);
  const n = new Nearby({ dir, store: new JsonStore(dir), name, udpPort: UDP[name], tcpPort: 0, targets: [{ address: '127.0.0.1', port: UDP[peer] }] });
  n.on('log', (l) => console.log(`  ${name}: ${l}`));
  await n.start();
  return n;
}
const find = (n, id) => n.devices().find((d) => d.id === id);

(async () => {
  let laptop = await open('laptop', 'desk');
  let desk = await open('desk', 'laptop');
  const L = laptop.identity.id, D = desk.identity.id;

  console.log('1. they find each other');
  await until('discovery', () => find(laptop, D)?.online && find(desk, L)?.online);

  const ask = async (want) => { const req = wait(desk, 'request'); laptop.connect(D, want); return req; };
  const joined = () => Promise.all([wait(desk, 'peer-joined'), wait(laptop, 'peer-joined')]);

  console.log('2. declined');
  let r = await ask('control');
  assert.strictEqual(r.want, 'control');
  desk.answer(r.requestId, 'no');
  await until('declined', () => find(laptop, D).note === 'declined');
  assert.strictEqual(desk.incoming.size, 0);

  console.log('3. allowed once: same code on both screens, nothing remembered');
  r = await ask('control');
  await until('code', () => find(laptop, D).code);
  assert.strictEqual(find(laptop, D).code, r.code);
  assert.match(r.code, /^\d{3} \d{3}$/);
  let both = joined();
  desk.answer(r.requestId, 'once', 'control');
  assert.deepStrictEqual((await both).map((p) => p.allow), ['control', 'control']);
  assert.strictEqual(find(desk, L).allow, '');
  assert.strictEqual(find(laptop, D).canAuto, false);

  console.log('4. messages both ways');
  let msg = wait(desk, 'message');
  laptop.send(`out:${D}`, { t: 'sdp', n: 1 });
  assert.deepStrictEqual(await msg, { id: `in:${L}`, msg: { t: 'sdp', n: 1 } });
  msg = wait(laptop, 'message');
  desk.send(`in:${L}`, { t: 'ice', n: 2 });
  assert.deepStrictEqual(await msg, { id: `out:${D}`, msg: { t: 'ice', n: 2 } });
  laptop.disconnect(D, 'out');
  await until('stopped', () => !desk.incoming.size);

  console.log('5. "allow once" asks again');
  r = await ask('control');
  desk.answer(r.requestId, 'no');
  await until('declined', () => find(laptop, D).note === 'declined');

  console.log('6. sound always allowed: no question for sound, still one for control');
  r = await ask('sound');
  both = joined();
  desk.answer(r.requestId, 'always', 'sound');
  await both;
  laptop.disconnect(D, 'out');
  await until('stopped', () => !desk.incoming.size);
  both = joined();
  laptop.connect(D, 'sound');
  assert.strictEqual((await both)[0].allow, 'sound');
  r = await ask('control');
  assert.strictEqual(r.want, 'control');
  assert.strictEqual([...desk.incoming.values()].some((l) => l.allow === 'control'), false);

  console.log('7. control always allowed: works after both restart, without a question');
  both = joined();
  desk.answer(r.requestId, 'always', 'control');
  await both;
  let left = wait(laptop, 'peer-left');
  desk.stop();
  assert.strictEqual((await left).final, false); // so the viewer may come back by itself
  laptop.stop();
  await new Promise((res) => setTimeout(res, 300));
  desk = await open('desk', 'laptop');
  desk.on('request', () => assert.fail('a remembered device must not ask again'));
  laptop = await open('laptop', 'desk');
  await until('discovery', () => find(laptop, D)?.online);
  assert.strictEqual(find(laptop, D).canAuto, true);
  both = joined();
  laptop.connect(D, 'control', false);
  assert.strictEqual((await both)[0].allow, 'control');

  console.log('8. lowering the permission, and stopping, take effect at once');
  left = wait(laptop, 'peer-left');
  desk.setAllow(L, 'view');
  assert.strictEqual((await left).final, false);
  await until('dropped', () => !desk.incoming.size);
  both = joined();
  laptop.connect(D, 'control', false);
  assert.strictEqual((await both)[0].allow, 'view');
  left = wait(laptop, 'peer-left');
  desk.disconnect(L, 'in');
  assert.strictEqual((await left).final, true);

  console.log('9. another PC cannot pose as the desk');
  const fake = await open('fake', 'laptop');
  laptop.seen.set(D, { name: 'desk', address: '127.0.0.1', port: fake.port, at: Date.now() + 60000 });
  desk.setVisible(false); // stop its beacons from correcting the address
  await new Promise((res) => setTimeout(res, 200));
  laptop.seen.set(D, { name: 'desk', address: '127.0.0.1', port: fake.port, at: Date.now() + 60000 });
  laptop.connect(D);
  await until('refused', () => find(laptop, D).note === 'a different device answered');
  assert.strictEqual(laptop.outgoing.size, 0);

  console.log('10. web pages and hidden PCs are refused');
  const refused = (port, opts) => new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, opts);
    ws.on('open', () => rej(new Error('was let in')));
    ws.on('error', res);
  });
  await refused(fake.port, { origin: 'https://example.com' });
  await refused(desk.port, {});

  for (const n of [laptop, desk, fake]) n.stop();
  console.log('all nearby checks passed');
})().then(() => 0, (err) => { console.error('FAILED:', err); return 1; })
  .then((code) => { fs.rmSync(root, { recursive: true, force: true }); process.exit(code); });
