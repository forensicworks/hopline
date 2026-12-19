'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Graph, ID } = require('../public/js/hopline-model.js');
const AN = require('../public/js/hopline-analysis.js');
const TM = require('../public/js/hopline-timing.js');

const tid = (n) => n.toString(16).padStart(64, '0');
const adr = (name) => 'bc1q' + name.padEnd(20, 'x');
// An Esplora-shaped transaction: ins [spentTxNumber, vout, wallet, value], outs [wallet, value]; `at` is seconds after T0 (the block is the ten-minute slot, height 1000 + slot)
const T0 = 1700006400;                                              // a round day: 2023-11-15 00:00:00 UTC
function tx(n, ins, outs, at, over) {
  const vin = ins.map(([p, vout, who, value]) => ({ txid: tid(p), vout, sequence: 4294967293, is_coinbase: false, prevout: { scriptpubkey_address: adr(who), scriptpubkey_type: 'v0_p2wpkh', value } }));
  const fee = ins.reduce((s, i) => s + i[3], 0) - outs.reduce((s, o) => s + o[1], 0);
  return Object.assign({ txid: tid(n), fee, weight: 800, version: 2, locktime: 0, status: { confirmed: true, block_height: 1000 + Math.floor((at || 0) / 600), block_time: T0 + (at || 0) },
                         vin, vout: outs.map(([who, value]) => ({ scriptpubkey_address: adr(who), scriptpubkey_type: 'v0_p2wpkh', value })) }, over);
}
// A transaction of one wallet: one input, one output, a fee of 400 sat on 200 vB (a whole 2.00 sat/vB). `o` = { version, seq, fee }
function signed(n, who, at, o) {
  o = o || {};
  const t = tx(n, [[500 + n, 0, who, 50000]], [[who + 'to' + n, 50000 - (o.fee || 400)]], at, o.version ? { version: o.version } : null);
  if (o.seq != null) t.vin.forEach((v) => { v.sequence = o.seq; });
  return t;
}
const build = (txs) => { const g = new Graph(); txs.forEach((t) => g.addTx(t)); g.refreshDerived(); return g; };
const seen = (g, n, received, extra) => { g.nodes.get(ID.tx(tid(n))).ext = { blockcypher: Object.assign({ found: true, seen: true, received, confirmed: T0, relay: '203.0.113.7:8333', height: 1000, at: 0 }, extra) }; };
const SBK = require('../public/js/hopline-sameblock.js');
const run = (g, opts) => TM.build(g, AN.analyse(g, {}), Object.assign({ sameBlock: false }, opts));      // no same-block pairs unless a test asks for them
const group = (r, who) => r.habits.groups.find((x) => x.group === ID.addr(adr(who)));

test('nothing to say: no first-seen times, no group of three, no pairs: null', () => {
  assert.equal(run(build([signed(1, 'aa', 0), signed(2, 'bb', 100)])), null);
  assert.equal(run(new Graph()), null);
});

test('first seen: the earliest of the services, the wait until the block, which services, and the relay peer only when asked for', () => {
  const g = build([signed(1, 'aa', 600)]);
  seen(g, 1, T0 + 540.5);
  g.nodes.get(ID.tx(tid(1))).ext.blockchaincom = { found: true, seen: true, received: T0 + 560, confirmed: T0 + 600, height: 1001, at: 0 };
  const r = run(g);
  assert.equal(r.firstSeen.count, 1);
  const row = r.firstSeen.rows[0];
  assert.deepEqual([row.txid, row.blockTime, row.firstSeen, row.waitSeconds, row.group], [tid(1), T0 + 600, T0 + 540.5, 60, ID.addr(adr('aa'))]);
  assert.deepEqual(row.sources, ['BlockCypher', 'Blockchain.com']);
  assert.equal(row.relayRecorded, true);
  assert.equal('relay' in row, false, 'the peer is left out by default');
  assert.equal(JSON.stringify(r).includes('203.0.113.7'), false, 'and nowhere else in the block');
  const withPeers = run(g, { peers: true });
  assert.equal(withPeers.firstSeen.rows[0].relay, '203.0.113.7:8333');
  assert.equal(withPeers.firstSeen.peersIncluded, true);
});

test('a service that had no record does not make a first-seen row', () => {
  const g = build([signed(1, 'aa', 0), signed(2, 'bb', 0)]);
  seen(g, 1, null, { seen: false, received: null });
  assert.equal(run(g), null);
});

test('pairs: transactions of different groups first seen within the window, with the gap; the same group and a later one are not pairs', () => {
  const g = build([signed(1, 'aa', 600), signed(2, 'bb', 600), signed(3, 'aa', 1200), signed(4, 'cc', 1200)]);
  seen(g, 1, T0 + 520); seen(g, 2, T0 + 578); seen(g, 3, T0 + 1100); seen(g, 4, T0 + 1300);        // 1 and 2: 58 s apart; 3 is the same group as 1 (but 580 s later); 4 is 200 s after 3
  const r = run(g);
  assert.equal(r.pairs.length, 1);
  assert.deepEqual([r.pairs[0].txids, r.pairs[0].why, r.pairs[0].gapSeconds, r.pairs[0].firstSeenGapSeconds], [[tid(1), tid(2)], ['first seen within 120 s'], 58, 58]);
  assert.deepEqual(r.pairs[0].groups, [ID.addr(adr('aa')), ID.addr(adr('bb'))]);
  assert.equal(run(g, { windowSeconds: 250 }).pairs.length, 2, 'a wider window adds 3-4 (200 s); 1-3 are the same group and 2-3 are 522 s apart');
  assert.ok(r.firstSeen.expectedClosePairs > 0, 'a yardstick for how many close pairs a random spread would give');
  seen(g, 2, T0 + 700);
  assert.equal(run(g).pairs.length, 0, 'now 180 s apart');
  seen(g, 2, T0 + 640);
  assert.equal(run(g).pairs.length, 1, 'exactly 120 s apart: inside the window');
  seen(g, 2, T0 + 641);
  assert.equal(run(g).pairs.length, 0, '121 s: outside it');
  seen(g, 2, T0 + 578); seen(g, 3, T0 + 530);
  assert.deepEqual(run(g).pairs.map((p) => p.txids), [[tid(2), tid(3)], [tid(1), tid(2)]], 'the closest first; 1 and 3 are 10 s apart but of one group: not a pair');
});

test('pairs: gaps between first-seen times are rounded to milliseconds', () => {
  const g = build([signed(1, 'aa', 600), signed(2, 'bb', 600), signed(3, 'aa', 1200)]);
  seen(g, 1, T0 + 520.1234567); seen(g, 2, T0 + 578.4);
  const r = run(g);
  assert.deepEqual([r.pairs[0].gapSeconds, r.pairs[0].firstSeenGapSeconds], [58.277, 58.277]);
});

test('pairs: the same block with no wallet in common comes from the same-block module, and a pair that is both is one pair with both reasons', () => {
  const g = build([signed(1, 'aa', 600), signed(2, 'bb', 650), signed(3, 'cc', 700), signed(4, 'aa', 1800)]);
  seen(g, 1, T0 + 520); seen(g, 2, T0 + 578);
  const stub = { find: () => ({ pairs: 2, blocks: [{ height: 1001, ids: [ID.tx(tid(1)), ID.tx(tid(2)), ID.tx(tid(3))] }], eligible: 4, span: 3, expected: 2,
                                 byTx: new Map([[ID.tx(tid(1)), { others: [ID.tx(tid(2)), ID.tx(tid(3))] }], [ID.tx(tid(2)), { others: [ID.tx(tid(1))] }], [ID.tx(tid(3)), { others: [ID.tx(tid(1))] }]]) }) };
  const r = run(g, { sameBlock: stub });
  assert.deepEqual(r.sameBlock, { pairs: 2, blocks: [1001], eligible: 4, span: 3, expected: 2 });
  assert.equal(r.pairs.length, 2);
  const both = r.pairs.find((p) => p.txids[1] === tid(2)), only = r.pairs.find((p) => p.txids[1] === tid(3));
  assert.deepEqual(both.why, ['first seen within 120 s', 'same block, no wallet in common']);
  assert.deepEqual([both.height, both.gapSeconds], [1001, 58]);
  assert.deepEqual(only.why, ['same block, no wallet in common']);
  assert.equal(only.gapSeconds, 100, 'the gap between block times when there is no first-seen time for both');
});

test('pairs: with the real same-block module, two unrelated transactions in one block are a pair without any first-seen time', () => {
  const g = build([signed(1, 'aa', 600), signed(2, 'aa', 1800), signed(3, 'aa', 2400), signed(4, 'bb', 650), signed(5, 'bb', 3000), signed(6, 'bb', 3600)]);
  const r = run(g, { sameBlock: SBK });                               // the module the page loads
  assert.ok(r.sameBlock && r.sameBlock.pairs === 1 && r.sameBlock.blocks[0] === 1001, JSON.stringify(r.sameBlock));
  assert.equal(r.pairs.length, 1);
  assert.deepEqual([r.pairs[0].txids, r.pairs[0].why, r.pairs[0].height, r.pairs[0].gapSeconds], [[tid(1), tid(4)], ['same block, no wallet in common'], 1001, 50]);
  assert.equal(r.firstSeen, null);
});

test('pairs: two transactions of one owner in one block are not a pair between groups (their wallets were spent together elsewhere)', () => {
  const together = tx(1, [[501, 0, 'aa', 30000], [502, 0, 'ab', 30000]], [['dest', 59600]], 0);      // aa and ab are spent together: one owner by the common-input rule
  const g = build([together, signed(2, 'aa', 1200), signed(3, 'ab', 1250)]);
  const r = run(g, { sameBlock: SBK });
  assert.equal(r.sameBlock.pairs, 1, 'the two share no wallet, so the module sees a pair');
  assert.equal(r.pairs.length, 0, 'but it is one owner: not a coincidence between two groups');
  const other = build([together, signed(2, 'aa', 1200), signed(3, 'zz', 1250)]);
  assert.equal(run(other, { sameBlock: SBK }).pairs.length, 1, 'with another owner it is');
});

test('habits: a group needs three signed transactions, and its counts, fee rates and hours are told', () => {
  const g = build([signed(1, 'aa', 0), signed(2, 'aa', 3600), signed(3, 'aa', 7200, { fee: 402 }), signed(4, 'bb', 0), signed(5, 'bb', 100)]);
  const r = run(g);
  assert.equal(r.habits.groups.length, 1, 'bb has two');
  const a = group(r, 'aa');
  assert.deepEqual([a.signed, a.first, a.last, a.version, a.locktime], [3, T0, T0 + 7200, { v2: 3 }, { none: 3 }]);
  assert.deepEqual(a.sequence, { fffffffd: 3 });
  assert.deepEqual(a.shape, { '1in/1out': 3 });
  assert.deepEqual([a.fee.n, a.fee.wholeNumberShare, a.fee.min, a.fee.max], [3, 0.667, 2, 2.01]);
  assert.equal(a.hoursUtc.length, 24);
  assert.deepEqual([a.hoursUtc[0], a.hoursUtc[1], a.hoursUtc[2], a.eventBasis], [1, 1, 1, { firstSeen: 0, blockTime: 3 }]);
  assert.equal(a.commonShare, 1, 'version 2, no locktime, RBF: what many wallets do');
  assert.deepEqual(a.txids, [tid(1), tid(2), tid(3)]);
});

test('habits: the hour uses the first-seen time where there is one', () => {
  const g = build([signed(1, 'aa', 0), signed(2, 'aa', 100), signed(3, 'aa', 200)]);
  seen(g, 1, T0 - 7200);                                              // first seen at 22:00 the day before
  const a = group(run(g), 'aa');
  assert.deepEqual([a.hoursUtc[22], a.hoursUtc[0], a.eventBasis], [1, 2, { firstSeen: 1, blockTime: 2 }]);
});

test('habits: a change of habit that stays is a switch point, and one that flips back and forth is not', () => {
  const move = build([1, 2, 3].map((n) => signed(n, 'aa', n * 1000, { version: 1 })).concat([4, 5, 6].map((n) => signed(n, 'aa', n * 1000, { version: 2 }))));
  const a = group(run(move), 'aa');
  assert.deepEqual(a.version, { v1: 3, v2: 3 });
  assert.deepEqual(a.changes, [{ feature: 'version', from: 'v1', to: 'v2', lastBefore: T0 + 3000, firstAfter: T0 + 4000, txidBefore: tid(3), txidAfter: tid(4) }]);
  const flip = build([1, 2, 3, 4, 5, 6].map((n) => signed(n, 'aa', n * 1000, { version: n % 2 ? 1 : 2 })));
  assert.deepEqual(group(run(flip), 'aa').changes, [], 'six runs of one: a feature that alternates is not a change of habit');
  const slow = build([1, 1, 2, 2, 1, 1, 2, 2, 1, 1].map((v, i) => signed(i + 1, 'aa', (i + 1) * 1000, { version: v })));
  assert.deepEqual(group(run(slow), 'aa').changes, [], 'five runs of two: it switches back and forth, which is a way of working and not a change of habit');
  const once = build([1, 2, 3, 4].map((n) => signed(n, 'aa', n * 1000, { version: n < 4 ? 1 : 2 })));
  assert.deepEqual(group(run(once), 'aa').changes, [], 'one transaction after the change is not a run');
});

test('compare: what two groups agree on and differ in, and the common settings are marked so', () => {
  const txs = [];
  [1, 2, 3].forEach((n) => txs.push(signed(n, 'aa', n * 100, { version: 2, seq: 4294967295 })));           // final sequence, version 2: not the default of the common wallets
  [4, 5, 6].forEach((n) => txs.push(signed(n, 'bb', n * 100, { version: 2, seq: 4294967295 })));
  [7, 8, 9].forEach((n) => txs.push(signed(n, 'cc', n * 100, { version: 2 })));                              // RBF: what Bitcoin Core and many wallets do
  [10, 11, 12].forEach((n) => txs.push(signed(n, 'dd', n * 100, { version: 2 })));
  const r = run(build(txs));
  assert.equal(r.habits.groups.length, 4);
  const ab = r.habits.compare.find((c) => c.groups.join() === [ID.addr(adr('aa')), ID.addr(adr('bb'))].join());
  const row = (c, f) => c.rows.find((x) => x.feature === f);
  assert.deepEqual([row(ab, 'version').same, row(ab, 'sequence').same, row(ab, 'sequence').a, row(ab, 'shape').same], [true, true, 'ffffffff', true]);
  assert.deepEqual([row(ab, 'version').common, row(ab, 'sequence').common], [false, false], 'final sequence is not the default of the common wallets');
  assert.deepEqual([row(ab, 'feeRate').same, ab.agree], [true, 5], 'version, locktime, sequence, shape and fee rate all agree');
  const ac = r.habits.compare.find((c) => c.groups.join() === [ID.addr(adr('aa')), ID.addr(adr('cc'))].join());
  assert.equal(row(ac, 'sequence').same, false);
  const cd = r.habits.compare.find((c) => c.groups.join() === [ID.addr(adr('cc')), ID.addr(adr('dd'))].join());
  assert.deepEqual([row(cd, 'version').same, row(cd, 'version').common, row(cd, 'sequence').common, cd.agree, cd.agreeCommon], [true, true, true, 2, 3], 'the two ordinary wallets agree, and that is marked common (and not counted as agreement)');
  assert.equal(r.habits.compare[0].groups.join(), ab.groups.join(), 'the most alike pair comes first');
  assert.ok(ab.hoursOverlap > 0);
});

test('compare: a group with no single habit is mixed, not different, and a group with 5 v1 and 6 v2 is not called v2', () => {
  const txs = [];
  [1, 2, 3, 4, 5].forEach((n) => txs.push(signed(n, 'aa', n * 100, { version: 1 })));                        // aa: 5 v1 and 6 v2: no single version
  [6, 7, 8, 9, 10, 11].forEach((n) => txs.push(signed(n, 'aa', n * 100, { version: 2 })));
  [12, 13, 14].forEach((n) => txs.push(signed(n, 'bb', n * 100, { version: 2 })));                           // bb: v2 throughout
  const r = run(build(txs)), c = r.habits.compare[0];
  const row = (f) => c.rows.find((x) => x.feature === f);
  assert.deepEqual([row('version').mixed, row('version').same, row('version').a, row('version').b], [true, false, null, 'v2']);
  assert.deepEqual([row('sequence').mixed, row('sequence').same], [false, true], 'a clear habit is still compared');
  assert.equal(c.agree, 4, 'locktime, sequence, shape and fee rate agree; the mixed version is not counted as agreement');
});

test('compare: the same change of habit in two groups, with the windows each group changed in and where they meet', () => {
  const mk = (who, base, versions) => versions.map((v, i) => signed(base + i, who, (base + i) * 1000, { version: v }));
  const g = build(mk('aa', 10, [1, 1, 1, 2, 2, 2]).concat(mk('bb', 30, [1, 1, 2, 2]), mk('cc', 50, [2, 2, 1, 1]), mk('dd', 70, [1, 1, 2, 2, 2])));
  const r = run(g), find = (x, y) => r.habits.compare.find((c) => c.groups.join() === [ID.addr(adr(x)), ID.addr(adr(y))].join());
  const ab = find('aa', 'bb');
  assert.equal(ab.changeMatches.length, 1);
  const m = ab.changeMatches[0];
  assert.deepEqual([m.feature, m.from, m.to], ['version', 'v1', 'v2']);
  assert.deepEqual(m.windowA, [T0 + 12000, T0 + 13000]);                                                     // aa: its last v1 is transaction 12 and its first v2 transaction 13
  assert.deepEqual(m.windowB, [T0 + 31000, T0 + 32000]);
  assert.equal(m.overlap, null, 'transaction numbers 12-13 and 31-32 are far apart in time: the windows do not meet');
  const ad = find('aa', 'dd');
  assert.equal(ad.changeMatches.length, 1, 'aa and dd both went from v1 to v2');
  assert.equal(find('aa', 'cc').changeMatches.length, 0, 'cc went the other way: not the same change');
});

test('compare: the windows of two groups that changed at the same time overlap, and a pair with an overlap scores higher', () => {
  const txs = [];
  [1, 1, 1, 2, 2, 2].forEach((v, i) => txs.push(signed(i + 1, 'aa', i * 1000, { version: v })));               // aa changes between 2000 and 3000
  [1, 1, 1, 2, 2, 2].forEach((v, i) => txs.push(signed(i + 11, 'bb', i * 1000 + 400, { version: v })));       // bb between 2400 and 3400
  [1, 1, 1, 2, 2, 2].forEach((v, i) => txs.push(signed(i + 21, 'cc', i * 1000 + 90000, { version: v })));     // cc a day later
  const r = run(build(txs)), find = (x, y) => r.habits.compare.find((c) => c.groups.join() === [ID.addr(adr(x)), ID.addr(adr(y))].join());
  assert.deepEqual(find('aa', 'bb').changeMatches[0].overlap, [T0 + 2400, T0 + 3000]);
  assert.equal(find('aa', 'cc').changeMatches[0].overlap, null);
  assert.ok(find('aa', 'bb').score > find('aa', 'cc').score, 'a change in common that overlaps counts as one more agreement');
  assert.equal(r.habits.compare[0].groups.join(), [ID.addr(adr('aa')), ID.addr(adr('bb'))].join(), 'and it puts the pair first');
});

test('pairs: what limits a pair is written by code: the services differ, and a side with no habit record', () => {
  const g = build([signed(1, 'aa', 600), signed(2, 'aa', 1200), signed(3, 'aa', 1800), signed(4, 'bb', 600)]);
  seen(g, 1, T0 + 520); seen(g, 4, T0 + 578);
  g.nodes.get(ID.tx(tid(1))).ext.blockchaincom = { found: true, seen: true, received: T0 + 530, confirmed: T0 + 600, height: 1001, at: 0 };
  const p = run(g).pairs[0];
  assert.equal(p.considerations.length, 2);
  assert.match(p.considerations[0], /first-seen times come from different services/);
  assert.ok(p.considerations[0].includes('BlockCypher + Blockchain.com') && p.considerations[0].includes(tid(1)) && p.considerations[0].includes(tid(4)));
  assert.match(p.considerations[1], /no habit record for 0{63}4: its signing group has fewer than 3 signed transactions/);
  const both = build([signed(1, 'aa', 600), signed(2, 'aa', 1200), signed(3, 'aa', 1800), signed(4, 'bb', 600), signed(5, 'bb', 1200), signed(6, 'bb', 1800)]);
  seen(both, 1, T0 + 520); seen(both, 4, T0 + 578);
  assert.deepEqual(run(both).pairs[0].considerations, [], 'one service for both and a habit record on both sides: nothing limits it');
});

test('trail links: the pairs that connect two starting points are listed by the two, and nothing is claimed without any trail', () => {
  const g = build([signed(1, 'aa', 600), signed(2, 'aa', 1200), signed(3, 'aa', 1800), signed(4, 'bb', 600), signed(5, 'bb', 1200), signed(6, 'bb', 1800)]);
  seen(g, 1, T0 + 520); seen(g, 4, T0 + 578); seen(g, 2, T0 + 1190); seen(g, 5, T0 + 1250);
  const S1 = 'addr:' + adr('start1'), S2 = 'addr:' + adr('start2'), T_ = (n) => ID.tx(tid(n));
  const two = new Map([[T_(1), [S1]], [T_(2), [S1]], [T_(3), [S1]], [T_(4), [S2]], [T_(5), [S2]], [T_(6), [S2]]]);
  const r = run(g, { trails: two });
  assert.equal(r.trailLinks.length, 1, 'both pairs (1 and 4, 2 and 5) link the same two starting points: one entry');
  assert.deepEqual(r.trailLinks[0].startingPoints, [S1, S2]);
  assert.deepEqual(r.trailLinks[0].pairs.map((p) => [p.txids, p.gapSeconds]), [[[tid(2), tid(5)], 60], [[tid(1), tid(4)], 58]].sort((x, y) => x[1] - y[1]).map((x) => x), 'each pair with its transactions and its gap, the closest first');
  const sameTrail = run(g, { trails: new Map([[T_(1), [S1]], [T_(4), [S1]], [T_(2), [S1]], [T_(5), [S1]]]) });
  assert.deepEqual(sameTrail.trailLinks, [], 'there are trails, but no pair links two of them');
  assert.equal(run(g).trailLinks, null, 'without any trail nothing is claimed: null, not an empty list');
  const three = new Map([[T_(1), [S1, S2]], [T_(4), [S2]], [T_(2), [S1]], [T_(5), ['addr:' + adr('start3')]]]);
  const many = run(g, { trails: three }).trailLinks;
  assert.deepEqual(many.map((l) => l.startingPoints.map((x) => x.slice(9, 15))), [['start1', 'start3']], 'the pair 1-4 shares the starting point start2, so it links nothing; the pair 2-5 links start1 and start3');
});

test('trail links: each side of a link is named by the starting point it came from, whichever order the pair is stored in', () => {
  const g = build([signed(1, 'aa', 600), signed(2, 'aa', 1200), signed(3, 'aa', 1800), signed(4, 'bb', 600), signed(5, 'bb', 1200), signed(6, 'bb', 1800)]);
  seen(g, 1, T0 + 520); seen(g, 4, T0 + 578);
  const S1 = 'addr:' + adr('start1'), S2 = 'addr:' + adr('start2'), T_ = (n) => ID.tx(tid(n));
  const first = run(g, { trails: new Map([[T_(1), [S1]], [T_(4), [S2]]]) }).trailLinks[0].pairs[0];
  assert.deepEqual([first.fromStartingPointA, first.fromStartingPointB, first.groupOfA, first.groupOfB], [tid(1), tid(4), ID.addr(adr('aa')), ID.addr(adr('bb'))]);
  const swapped = run(g, { trails: new Map([[T_(1), [S2]], [T_(4), [S1]]]) }).trailLinks[0].pairs[0];
  assert.deepEqual([swapped.fromStartingPointA, swapped.fromStartingPointB, swapped.groupOfA, swapped.groupOfB], [tid(4), tid(1), ID.addr(adr('bb')), ID.addr(adr('aa'))], 'start1 is A in both: the transaction that came from it is the A side');
  assert.deepEqual(swapped.txids, [tid(1), tid(4)], 'the pair keeps its own order');
});

test('trail links: each pair carries the habits of its own two groups, or says which group is too thin to be compared', () => {
  const S1 = 'addr:' + adr('start1'), S2 = 'addr:' + adr('start2'), T_ = (n) => ID.tx(tid(n));
  const linkOf = (txs) => {
    const g = build(txs); seen(g, 1, T0 + 520); seen(g, 4, T0 + 578);
    return run(g, { trails: new Map([[T_(1), [S1]], [T_(4), [S2]]]) }).trailLinks[0].pairs[0];
  };
  const both = linkOf([signed(1, 'aa', 600), signed(2, 'aa', 1200), signed(3, 'aa', 1800), signed(4, 'bb', 600), signed(5, 'bb', 1200), signed(6, 'bb', 1800)]).habits;
  assert.equal(both.comparable, true);
  assert.deepEqual([both.agree, both.agreeCommon], [2, 3], 'the two groups of the pair, not any other two: shape and fee rate agree, three settings agree but are what most wallets do');
  assert.deepEqual(both.rows.map((r) => r.feature), ['version', 'lock', 'sequence', 'shape', 'feeRate']);
  const thinA = linkOf([signed(1, 'aa', 600), signed(4, 'bb', 600), signed(5, 'bb', 1200), signed(6, 'bb', 1800)]).habits;
  assert.deepEqual(thinA, { comparable: false, thin: [{ group: ID.addr(adr('aa')), signed: 1 }] }, 'one signed transaction is not a habit: not compared, and the group is named');
  const thinBoth = linkOf([signed(1, 'aa', 600), signed(2, 'aa', 1200), signed(4, 'bb', 600)]).habits;
  assert.deepEqual(thinBoth.thin, [{ group: ID.addr(adr('aa')), signed: 2 }, { group: ID.addr(adr('bb')), signed: 1 }], 'both are named, in the order of the pair');
  const apart = linkOf([signed(1, 'aa', 600), signed(2, 'aa', 1200), signed(3, 'aa', 1800), signed(4, 'bb', 600, { version: 1 }), signed(5, 'bb', 1200, { version: 1 }), signed(6, 'bb', 1800, { version: 1 })]).habits;
  const ver = apart.rows.find((r) => r.feature === 'version');
  assert.deepEqual([ver.a, ver.b, ver.same, ver.mixed], ['v2', 'v1', false, false], 'the first group is the one of the transaction that came from the first starting point');
});

test('compare: two groups that descend from the same starting point share it and do not link two; groups on two trails do', () => {
  const txs = [];
  [1, 2, 3].forEach((n) => txs.push(signed(n, 'aa', n * 100)));
  [4, 5, 6].forEach((n) => txs.push(signed(n, 'bb', n * 100)));
  [7, 8, 9].forEach((n) => txs.push(signed(n, 'cc', n * 100)));
  const g = build(txs), S1 = 'addr:' + adr('start1'), S2 = 'addr:' + adr('start2'), T_ = (n) => ID.tx(tid(n));
  const trails = new Map([[T_(1), [S1]], [T_(2), [S1]], [T_(3), [S1]], [T_(4), [S1]], [T_(5), [S1]], [T_(6), [S1]], [T_(7), [S2]], [T_(8), [S2]], [T_(9), [S2]]]);
  const r = run(g, { trails }), find = (x, y) => r.habits.compare.find((c) => c.groups.join() === [ID.addr(adr(x)), ID.addr(adr(y))].join());
  assert.deepEqual([find('aa', 'bb').sharedStartingPoints, find('aa', 'bb').linksTwoTrails], [[S1], false], 'aa and bb are both on the first trail');
  assert.deepEqual([find('aa', 'cc').sharedStartingPoints, find('aa', 'cc').linksTwoTrails, find('aa', 'cc').trails], [[], true, [[S1], [S2]]], 'aa and cc are on two');
  const none = run(g).habits.compare[0];
  assert.deepEqual([none.trails, none.linksTwoTrails], [[[], []], false], 'without any trail nothing is claimed');
});

test('groupOf: a wallet is in its owner, a transaction in its signing group, and anything else in none', () => {
  const together = tx(1, [[501, 0, 'aa', 30000], [502, 0, 'ab', 30000]], [['dest', 59600]], 0);                  // aa and ab are spent together: one owner (a cluster)
  const g = build([together, signed(2, 'cc', 100)]);
  const an = AN.analyse(g, {});
  const cl = an.clusters.byAddr.get(ID.addr(adr('aa')));
  assert.ok(cl);
  assert.equal(TM.groupOf(g, an, ID.addr(adr('aa'))), cl.label);
  assert.equal(TM.groupOf(g, an, ID.addr(adr('ab'))), cl.label, 'both wallets of the cluster are one group');
  assert.equal(TM.groupOf(g, an, ID.addr(adr('cc'))), ID.addr(adr('cc')), 'a wallet on its own is its own group');
  assert.equal(TM.groupOf(g, an, ID.tx(tid(2))), ID.addr(adr('cc')), 'a transaction is in the group that signed it');
  assert.equal(TM.groupOf(g, an, ID.tx(tid(1))), cl.label);
  assert.equal(TM.groupOf(g, an, ID.addr(adr('dest'))), ID.addr(adr('dest')));
  assert.equal(TM.groupOf(g, an, 'tx:' + 'ff'.repeat(32)), null, 'not in the graph');
});

const compareOf = (g, a, b, opts) => TM.compareGroups(g, AN.analyse(g, {}), ID.addr(adr(a)), ID.addr(adr(b)), Object.assign({ sameBlock: false }, opts));

test('compareGroups: the pairs between two groups only, with the gap, and what a random spread would give', () => {
  const txs = [];
  [1, 2, 3].forEach((n) => txs.push(signed(n, 'aa', n * 600)));
  [4, 5, 6].forEach((n) => txs.push(signed(n, 'bb', (n - 3) * 600)));
  [7, 8, 9].forEach((n) => txs.push(signed(n, 'cc', (n - 6) * 600)));
  const g = build(txs);
  seen(g, 1, T0 + 520); seen(g, 4, T0 + 578); seen(g, 7, T0 + 530); seen(g, 3, T0 + 5000); seen(g, 6, T0 + 9000); seen(g, 2, T0 + 4000);      // 1 and 4: 58 s; 1 and 7: 10 s (another group); 2, 3 and 6 far apart
  const r = compareOf(g, 'aa', 'bb');
  assert.equal(r.error, undefined);
  assert.equal(r.pairs.length, 1, 'cc is not one of the two');
  assert.deepEqual([r.pairs[0].txids, r.pairs[0].why, r.pairs[0].gapSeconds, r.pairs[0].firstSeenGapSeconds], [[tid(1), tid(4)], ['first seen within 120 s'], 58, 58]);
  assert.deepEqual(r.groups.map((x) => [x.key, x.signed]), [[ID.addr(adr('aa')), 3], [ID.addr(adr('bb')), 3]]);
  assert.equal(r.expected.closeFirstSeen, round(3 * 2 * 240 / 8480), 'a yardstick: 3 and 2 first-seen times over 8480 s, each within 120 s either way');
  assert.equal(r.expected.sameBlock, 3, '3 and 3 transactions over 3 blocks');
  assert.equal(r.habits.rows.find((x) => x.feature === 'version').same, true);
  assert.deepEqual([r.habits.agree, r.habits.agreeCommon], [2, 3], 'shape and fee rate agree; version, locktime and sequence agree too but are what most wallets do (common), so they are counted apart');
  assert.equal(r.startingPoints.linksTwoTrails, false, 'no starting point given: nothing is claimed');
  const swapped = compareOf(g, 'bb', 'aa');
  assert.deepEqual(swapped.pairs[0].txids, [tid(4), tid(1)], 'the transactions follow the groups in the order they were asked for');
});

test('compareGroups: the same block with no wallet in common comes from the same-block module, and the expected number is the pairs over the blocks spanned', () => {
  const g = build([signed(1, 'aa', 600), signed(2, 'aa', 1800), signed(3, 'bb', 650), signed(4, 'bb', 6600)]);          // 1 and 3 in block 1001; the others far apart (heights 1001, 1003, 1001, 1011)
  const stub = { find: () => ({ pairs: 1, blocks: [], eligible: 4, span: 11, expected: 0.1, byTx: new Map([[ID.tx(tid(1)), { others: [ID.tx(tid(3))] }], [ID.tx(tid(3)), { others: [ID.tx(tid(1))] }]]) }) };
  const r = compareOf(g, 'aa', 'bb', { sameBlock: stub });
  assert.equal(r.pairs.length, 1);
  assert.deepEqual([r.pairs[0].txids, r.pairs[0].why, r.pairs[0].height, r.pairs[0].gapSeconds], [[tid(1), tid(3)], ['same block, no wallet in common'], 1001, 50]);
  assert.equal(r.expected.sameBlock, round(2 * 2 / 11), 'two transactions of each over 11 blocks (1001 to 1011)');
  assert.equal(r.expected.closeFirstSeen, null, 'no first-seen time: no number');
});
const round = (x) => Math.round(x * 1000) / 1000;

test('compareGroups: what limits the comparison is said: thin habits, different services, the same starting point', () => {
  const g = build([signed(1, 'aa', 600), signed(2, 'bb', 600)]);
  seen(g, 1, T0 + 520); seen(g, 2, T0 + 578);
  g.nodes.get(ID.tx(tid(1))).ext.blockchaincom = { found: true, seen: true, received: T0 + 530, confirmed: T0 + 600, height: 1001, at: 0 };
  const S1 = 'addr:' + adr('start1'), T_ = (n) => ID.tx(tid(n));
  const r = compareOf(g, 'aa', 'bb', { trails: new Map([[T_(1), [S1]], [T_(2), [S1]]]) });
  assert.equal(r.pairs.length, 1);
  assert.ok(r.pairs[0].considerations.some((c) => /come from different services/.test(c)));
  assert.ok(r.pairs[0].considerations.some((c) => /descend from the same starting point/.test(c) && /does not link two trails/.test(c)));
  assert.equal(r.considerations.filter((c) => /has only 1 signed transaction \(fewer than 3\), so its habits are thin/.test(c)).length, 2, 'one per group');
  assert.ok(r.considerations.some((c) => /both groups descend from the same starting point/.test(c) && /does not link two starting points/.test(c)));
  assert.deepEqual([r.startingPoints.a, r.startingPoints.b, r.startingPoints.shared, r.startingPoints.linksTwoTrails], [[S1], [S1], [S1], false]);
  const apart = compareOf(g, 'aa', 'bb', { trails: new Map([[T_(1), [S1]], [T_(2), ['addr:' + adr('start2')]]]) });
  assert.equal(apart.startingPoints.linksTwoTrails, true, 'two starting points');
  assert.ok(!apart.considerations.some((c) => /same starting point/.test(c)));
});

test('compareGroups: a habit no transaction of a group carries is not known, which is neither the same, nor different, nor mixed', () => {
  const g = build([1, 2, 3].map((n) => signed(n, 'aa', n * 100)).concat([4, 5, 6].map((n) => signed(n, 'bb', n * 100))));
  [4, 5, 6].forEach((n) => { const x = g.nodes.get(ID.tx(tid(n))); x.version = null; x.locktime = null; });          // loaded without a version and a locktime
  const r = compareOf(g, 'aa', 'bb'), row = (f) => r.habits.rows.find((x) => x.feature === f);
  assert.deepEqual([row('version').missing, row('version').same, row('version').mixed, row('version').a, row('version').b], [true, false, false, 'v2', null]);
  assert.equal(row('shape').missing, undefined, 'what both carry is compared as before');
  assert.equal(r.habits.agree, 2, 'shape and fee rate agree; an unknown habit is no agreement');
});

test('compareGroups: the same group, or a group with no signed transaction, is an error in words', () => {
  const g = build([signed(1, 'aa', 600), signed(2, 'bb', 600)]);
  assert.match(compareOf(g, 'aa', 'aa').error, /one group/);
  assert.match(compareOf(g, 'aa', 'zz').error, /second group/);
  assert.match(compareOf(g, 'zz', 'aa').error, /first group/);
});

test('roles: a group of wallets tagged VICTIM is left out of the pairs, the habits and the comparisons, and counted', () => {
  const txs = [];
  [1, 2, 3].forEach((n) => txs.push(signed(n, 'aa', n * 100)));
  [4, 5, 6].forEach((n) => txs.push(signed(n, 'bb', n * 100)));
  [7, 8, 9].forEach((n) => txs.push(signed(n, 'vv', n * 100)));                                                // the victim: same blocks as the others
  [10, 11, 12].forEach((n) => txs.push(signed(n, 'mm', n * 100)));
  const g = build(txs);
  seen(g, 1, T0 + 20); seen(g, 7, T0 + 26);                                                                    // transactions 1 and 7 first seen 6 s apart
  const key = (w) => ID.addr(adr(w));
  const role = (k) => (k === key('vv') ? 'VICTIM' : k === key('mm') ? 'THREAT VICTIM' : '');
  const without = run(g), withRole = run(g, { role });
  assert.equal(without.pairs.length > 0 && without.pairs.some((p) => p.txids.includes(tid(7))), true, 'without a role the victim is in a pair');
  assert.equal(withRole.pairs.some((p) => p.txids.includes(tid(7))), false, 'with it there is no pair with the victim');
  assert.deepEqual(withRole.habits.groups.map((x) => x.group).sort(), [key('aa'), key('bb'), key('mm')].sort(), 'the victim group is not listed, a group that is also THREAT is');
  assert.equal(withRole.habits.victimGroupsLeftOut, 1);
  assert.ok(withRole.habits.compare.every((c) => !c.groups.includes(key('vv'))), 'and not compared');
  assert.equal(group(withRole, 'mm').role, 'THREAT VICTIM');
  assert.equal(without.habits.victimGroupsLeftOut, 0);
});

test('trails: each transaction says which starting point it descends from; a pair on two trails links them and a pair on one does not', () => {
  const g = build([signed(1, 'aa', 600), signed(2, 'aa', 1200), signed(3, 'aa', 1800), signed(4, 'bb', 600), signed(5, 'bb', 1200), signed(6, 'bb', 1800)]);
  seen(g, 1, T0 + 520); seen(g, 4, T0 + 578);
  const S1 = 'addr:' + adr('start1'), S2 = 'addr:' + adr('start2'), T_ = (n) => ID.tx(tid(n));
  const two = new Map([[T_(1), [S1]], [T_(2), [S1]], [T_(3), [S1]], [T_(4), [S2]], [T_(5), [S2]], [T_(6), [S2]]]);
  const r = run(g, { trails: two });
  assert.deepEqual([r.pairs[0].trails, r.pairs[0].linksTwoTrails], [[[S1], [S2]], true]);
  assert.ok(!r.pairs[0].considerations.some((c) => /same starting point/.test(c)));
  assert.deepEqual([group(r, 'aa').trails, group(r, 'bb').trails], [[S1], [S2]], 'a group says which starting points it descends from');
  const one = new Map([[T_(1), [S1]], [T_(4), [S1]], [T_(2), [S1, S2]]]);
  const same = run(g, { trails: one }).pairs[0];
  assert.equal(same.linksTwoTrails, false);
  assert.ok(same.considerations.some((c) => c.includes('descend from the same starting point (' + S1 + ')') && /does not link two trails/.test(c)));
  const none = run(g).pairs[0];
  assert.deepEqual([none.trails, none.linksTwoTrails], [[[], []], false], 'without starting points nothing is claimed');
});

test('the lists are capped and say so', () => {
  const txs = []; let n = 1;
  for (let w = 0; w < 4; w++) for (let k = 0; k < 3; k++) txs.push(signed(n++, 'w' + w, n * 10));
  const r = run(build(txs), { caps: { groups: 2, compare: 1 } });
  assert.equal(r.habits.groups.length, 2);
  assert.equal(r.habits.groupsTotal, 4);
  assert.ok(r.limits.some((l) => /Only the first 2 of 4 signing groups/.test(l)), r.limits.join('|'));
  const g = build([signed(1, 'aa', 0), signed(2, 'bb', 0), signed(3, 'cc', 0), signed(4, 'dd', 0)]);
  [1, 2, 3, 4].forEach((k) => seen(g, k, T0 + 10 * k));
  const p = run(g, { caps: { rows: 2, pairs: 3 } });
  assert.equal(p.firstSeen.rows.length, 2);
  assert.equal(p.pairs.length, 3);
  assert.equal(p.pairsTotal, 6);
  assert.ok(p.limits.some((l) => /first-seen rows/.test(l)) && p.limits.some((l) => /3 of 6 pairs|first 3 of 6 pairs/.test(l)), p.limits.join('|'));
});

test('a coinbase and a transaction that is not complete on the canvas have no group', () => {
  const g = build([signed(1, 'aa', 0), signed(2, 'aa', 100), signed(3, 'aa', 200)]);
  const victim = g.edgesOf(ID.tx(tid(3))).find((e) => e.kind === 'out');
  g.removeEdge(victim.id);                                                                         // as a canvas link leaves it: the transaction is there, but not all of its edges
  const r = run(g);
  assert.equal(r, null, 'two complete transactions are under the three a group needs');
});

// ---- how common a habit is on this canvas ---------------------------------------------------------------------------------------------------------------
const FINAL = 4294967295;
// two groups of three transactions that all use version 1, no locktime and final sequences (not what Core does by default), among other wallets' single transactions:
// `same` of the others do the same, `n` in all
function crowd(n, same) {
  const txs = [], odd = { version: 1, seq: FINAL };
  [1, 2, 3].forEach((i) => txs.push(signed(i, 'aa', i * 600, odd)));
  [4, 5, 6].forEach((i) => txs.push(signed(i, 'bb', i * 600, odd)));
  for (let i = 0; i < n; i++) txs.push(signed(100 + i, 'o' + i, 100 + i * 10, i < same ? odd : null));
  return txs;
}
const rowOf = (r, f) => r.rows.find((x) => x.feature === f);

test('base: a habit two groups share is set against the other transactions on the canvas, never against their own', () => {
  const r = run(build(crowd(12, 3))), c = r.habits.compare[0];
  assert.equal(r.habits.canvasTransactions, 18, 'every loaded transaction counts, signed by a group or not');
  assert.deepEqual([rowOf(c, 'version').a, rowOf(c, 'version').same, rowOf(c, 'version').base], ['v1', true, { n: 12, k: 3 }], 'the six of the two groups are not counted');
  assert.deepEqual(rowOf(c, 'lock').base, { n: 12, k: 12 }, 'a locktime of none is what all twelve do');
  assert.deepEqual(rowOf(c, 'sequence').base, { n: 12, k: 3 });
  assert.deepEqual(rowOf(c, 'feeRate').base, { n: 12, k: 12 }, 'whole-number fee rates: every other transaction pays one');
  assert.equal(rowOf(c, 'shape').base, undefined, 'a shape is not a habit with a base');
  assert.deepEqual(c.combination, { a: 'v1|none|seq:ffffffff', b: 'v1|none|seq:ffffffff', same: true, base: { n: 12, k: 3 } }, 'all three together');
  assert.equal(TM.comboText(c.combination.a), 'v1 · locktime none · sequence ffffffff');
});

test('base: the habits of a pair that links two trails carry their own base, and compareGroups gives the same numbers', () => {
  const g = build(crowd(12, 3)), S1 = 'addr:' + adr('start1'), S2 = 'addr:' + adr('start2');
  seen(g, 1, T0 + 520); seen(g, 4, T0 + 578);
  g.nodes.get(ID.tx(tid(1))).time = T0 + 600; g.nodes.get(ID.tx(tid(4))).time = T0 + 600;
  const link = run(g, { trails: new Map([[ID.tx(tid(1)), [S1]], [ID.tx(tid(4)), [S2]]]) }).trailLinks;
  assert.deepEqual(link[0].pairs[0].habits.rows.find((x) => x.feature === 'version').base, { n: 12, k: 3 });
  assert.deepEqual(link[0].pairs[0].habits.combination.base, { n: 12, k: 3 });
  const one = TM.compareGroups(g, AN.analyse(g, {}), ID.addr(adr('aa')), ID.addr(adr('bb')), { sameBlock: false });
  assert.deepEqual(one.habits.rows.find((x) => x.feature === 'sequence').base, { n: 12, k: 3 });
  assert.deepEqual([one.habits.combination.same, one.habits.canvasTransactions], [true, 18]);
});

test('base: said in words, and too few other transactions to say is said instead of a percentage', () => {
  assert.equal(TM.baseText({ n: 12, k: 3 }), '3 of 12 other transactions on this canvas do the same (25%)');
  assert.equal(TM.baseText({ n: 12, k: 12 }), '12 of 12 other transactions on this canvas do the same (100%)');
  assert.equal(TM.baseText({ n: 4, k: 1 }), 'only 4 other transactions on this canvas, too few to say how common it is');
  assert.equal(TM.baseText({ n: 1, k: 0 }), 'only 1 other transaction on this canvas, too few to say how common it is');
  assert.equal(TM.baseText(null), '');
  const small = run(build(crowd(4, 1))).habits.compare[0];
  assert.deepEqual(rowOf(small, 'version').base, { n: 4, k: 1 }, 'the numbers are still given: the words say they are too few');
});

test('base: a habit that differs has no base, and a canvas of only these two groups has none to give', () => {
  const txs = [1, 2, 3].map((i) => signed(i, 'aa', i * 600, { version: 1 })).concat([4, 5, 6].map((i) => signed(i, 'bb', i * 600)));
  const only = run(build(txs)).habits.compare[0];
  assert.equal(rowOf(only, 'version').same, false);
  assert.equal(rowOf(only, 'version').base, undefined, 'nothing is shared: nothing to set against');
  assert.equal(rowOf(only, 'lock').base, undefined, 'no other transaction on the canvas: no base, not a base of 0');
  assert.equal(only.combination.same, false);
  assert.equal('base' in only.combination, false);
});

test('base: a transaction that merges several owners or has a different habit is among the others, and a coinbase is not a wallet', () => {
  const txs = crowd(10, 0);
  const g = build(txs);
  const cb = { txid: tid(900), fee: 0, weight: 800, version: 1, locktime: 0, status: { confirmed: true, block_height: 1100, block_time: T0 + 100 }, vin: [{ txid: '0'.repeat(64), vout: 4294967295, sequence: FINAL, is_coinbase: true }], vout: [{ scriptpubkey_address: adr('miner'), scriptpubkey_type: 'v0_p2wpkh', value: 625000000 }] };
  g.addTx(cb); g.refreshDerived();
  const c = run(g).habits.compare[0];
  assert.deepEqual(rowOf(c, 'version').base, { n: 10, k: 0 }, 'ten ordinary transactions, none with these habits; the coinbase is not counted');
});

// ---- describe: the words of a comparison, the same for the card on screen and for the report -------------------------------------------------------------------------------------------
const describeOf = (g, a, b, o, opts) => TM.describe(compareOf(g, a, b, opts), Object.assign({ time: (t, withTime) => (withTime === false ? 'D' : 'T') + t, name: (x) => 'G:' + x.key.slice(9, 11), short: (t) => t.slice(-2), starts: (l) => l.join('+') }, o));
const scene = () => {
  const txs = [];
  [1, 2, 3].forEach((n) => txs.push(signed(n, 'aa', n * 600)));
  [4, 5, 6].forEach((n) => txs.push(signed(n, 'bb', (n - 3) * 600)));
  const g = build(txs);
  seen(g, 1, T0 + 520); seen(g, 4, T0 + 578);
  return g;
};

test('describe: the title, the four facts, the pair with its gap, and the habits, in the words of the formatters it was given', () => {
  const w = describeOf(scene(), 'aa', 'bb');
  assert.equal(w.error, undefined);
  assert.equal(w.title, 'G:aa  vs  G:bb');
  assert.equal(w.intro, 'Two groups side by side: a similarity or a coincidence to weigh, not a finding.');
  assert.deepEqual(w.facts.map((f) => f[0]), ['Signed transactions', 'Starting points', 'Expected by chance', 'Pairs close in time']);
  assert.equal(w.facts[0][1], '3 and 3 (D' + (T0 + 600) + ' to D' + (T0 + 1800) + ' and D' + (T0 + 600) + ' to D' + (T0 + 1800) + ')');
  assert.equal(w.facts[1][1], 'none given');
  assert.match(w.facts[2][1], /^about .* first seen within 120 s if their transactions were spread at random \(activity comes in bursts, so the real chance is higher\)$/);
  assert.equal(w.facts[3][1], '1');
  assert.deepEqual(w.pairs, [{ txids: [tid(1), tid(4)], text: '01 \u2194 04 \u00B7 first seen within 120 s', why: 'first seen within 120 s', gap: '58 s', considerations: [] }]);
  assert.equal(w.pairsMore, 0);
  assert.ok(w.habits.some((t) => /^version: v2 \/ v2 \u2014 same \(what most wallets do\)/.test(t)), w.habits.join(' | '));
  assert.ok(w.habits.some((t) => /^shape: 1in\/1out \/ 1in\/1out \u2014 same/.test(t)));
  assert.match(w.combination, /^all three together: .* \u2014 same/);
  assert.deepEqual(w.changes, []);
  assert.equal(w.chainNote, '');
});

test('describe: the starting points are told as on screen: shared, linking two, or none', () => {
  const g = scene(), trails = new Map([[ID.tx(tid(1)), ['S1']], [ID.tx(tid(4)), ['S2']]]);
  assert.equal(describeOf(g, 'aa', 'bb', null, { trails }).facts[1][1], 'from S1 and from S2: this links two starting points');
  const same = new Map([[ID.tx(tid(1)), ['S1']], [ID.tx(tid(4)), ['S1']]]);
  assert.equal(describeOf(g, 'aa', 'bb', null, { trails: same }).facts[1][1], 'both descend from S1: a similarity between them does not link two starting points');
});

test('describe: what the chain sample adds is put at the end of a habit line the two groups share, and the note is passed on', () => {
  const w = describeOf(scene(), 'aa', 'bb', { chainBit: (feature, value) => ' \u00B7 CHAIN(' + feature + '=' + value + ')', chainNote: 'Sample: ok.' });
  assert.ok(w.habits.some((t) => /^version: v2 \/ v2 .* \u00B7 CHAIN\(version=v2\)$/.test(t)), w.habits.join(' | '));
  assert.ok(w.habits.every((t) => /\u2014 same/.test(t) === /CHAIN\(/.test(t)), 'only a habit that is the same gets a chain share');
  assert.match(w.combination, / \u00B7 CHAIN\(combo=/);
  assert.equal(w.chainNote, 'Sample: ok.');
});

test('describe: a habit that differs, is mixed or is not known says so and gets no chain share', () => {
  const txs = [signed(1, 'aa', 600, { version: 1 }), signed(2, 'aa', 1200, { version: 1 }), signed(3, 'aa', 1800, { version: 1 }), signed(4, 'bb', 600), signed(5, 'bb', 1200), signed(6, 'bb', 1800)];
  const w = describeOf(build(txs), 'aa', 'bb', { chainBit: () => ' \u00B7 CHAIN' });
  const version = w.habits.find((t) => /^version:/.test(t));
  assert.equal(version, 'version: v1 / v2 \u2014 different');
  assert.match(w.combination, /\u2014 different$/);
});

test('describe: only the first pairs are written out and the rest are counted', () => {
  const txs = [];
  for (let i = 1; i <= 4; i++) txs.push(signed(i, 'aa', i * 10));
  for (let i = 5; i <= 8; i++) txs.push(signed(i, 'bb', (i - 4) * 10 + 5));
  const g = build(txs);
  for (let i = 1; i <= 4; i++) { seen(g, i, T0 + i * 10); seen(g, i + 4, T0 + i * 10 + 5); }
  const all = describeOf(g, 'aa', 'bb'), few = describeOf(g, 'aa', 'bb', { maxPairs: 3 });
  assert.deepEqual([all.pairs.length, all.pairsMore], [10, 6], 'ten are written out by default; every one of the four against the four is a pair (all inside 120 s)');
  assert.equal(few.pairs.length, 3); assert.equal(few.pairsMore, 13);
  assert.equal(describeOf(g, 'aa', 'bb').facts[3][1], '16');
});

test('describe: an error stays an error, and what comes out is text and numbers that survive JSON', () => {
  assert.deepEqual(TM.describe({ error: 'Both belong to one group.' }, {}), { error: 'Both belong to one group.' });
  assert.deepEqual(TM.describe(null), { error: 'There is no comparison.' });
  const w = describeOf(scene(), 'aa', 'bb');
  assert.deepEqual(JSON.parse(JSON.stringify(w)), w);
});

test('describe: with no formatters given it still gives words (the keys and plain numbers)', () => {
  const w = TM.describe(compareOf(scene(), 'aa', 'bb'));
  assert.equal(w.title, ID.addr(adr('aa')) + '  vs  ' + ID.addr(adr('bb')));
  assert.equal(w.pairs[0].gap, '58 s');
});

test('trailsWithout: a hidden starting point is dropped from every trail, a trail with none left goes, and nothing hidden gives the same map', () => {
  const trails = new Map([['tx:1', ['S1', 'S2']], ['tx:2', ['S2']], ['tx:3', ['S1']]]);
  const out = TM.trailsWithout(trails, new Set(['S2']));
  assert.deepEqual(Array.from(out.entries()), [['tx:1', ['S1']], ['tx:3', ['S1']]]);
  assert.deepEqual(Array.from(trails.get('tx:1')), ['S1', 'S2'], 'the original is not changed');
  assert.equal(TM.trailsWithout(trails, null), trails); assert.equal(TM.trailsWithout(trails, new Set()), trails);
  assert.equal(TM.trailsWithout(null, new Set(['S1'])), null); assert.equal(TM.trailsWithout(undefined, null), null);
});

test('trailsWithout: a comparison made with the trimmed trails names no hidden starting point', () => {
  const g = scene(), trails = new Map([[ID.tx(tid(1)), ['S1', 'HIDDEN']], [ID.tx(tid(4)), ['S2']]]);
  const text = JSON.stringify(describeOf(g, 'aa', 'bb', null, { trails: TM.trailsWithout(trails, new Set(['HIDDEN'])) }));
  assert.ok(!/HIDDEN/.test(text) && /S1/.test(text) && /S2/.test(text));
  assert.ok(/HIDDEN/.test(JSON.stringify(describeOf(g, 'aa', 'bb', null, { trails }))), 'and without the trimming it would');
});

test('describe: a change of habit both groups made is told with the windows each made it in, and whether the windows meet', () => {
  const mk = (who, base, shift, versions) => versions.map((v, i) => signed(base + i, who, i * 1000 + shift, { version: v }));
  const meet = describeOf(build(mk('aa', 1, 0, [1, 1, 1, 2, 2, 2]).concat(mk('bb', 11, 400, [1, 1, 1, 2, 2, 2]))), 'aa', 'bb');
  assert.deepEqual(meet.changes, ['Both changed version v1 \u2192 v2 (one between T' + (T0 + 2000) + ' and T' + (T0 + 3000) + ', the other between T' + (T0 + 2400) + ' and T' + (T0 + 3400) + '; the windows overlap)']);
  const apart = describeOf(build(mk('aa', 1, 0, [1, 1, 1, 2, 2, 2]).concat(mk('bb', 11, 90000, [1, 1, 1, 2, 2, 2]))), 'aa', 'bb');
  assert.equal(apart.changes.length, 1);
  assert.match(apart.changes[0], /; the windows do not overlap\)$/);
  assert.deepEqual(describeOf(scene(), 'aa', 'bb').changes, [], 'no change in common, none told');
});
