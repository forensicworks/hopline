'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Graph, ID } = require('../public/js/hopline-model.js');
const MN = require('../public/js/hopline-money.js');

const tid = (n) => ('0' + n.toString(16)).slice(-2).repeat(32);
const adr = (name) => 'bc1q' + name.padEnd(20, 'x');
// An Esplora-shaped transaction. ins: [spentTxNumber, vout, wallet, value]; outs: [wallet, value]. The fee is what is left.
function tx(n, ins, outs, over) {
  const vin = ins.map(([p, vout, who, value]) => ({ txid: tid(p), vout, sequence: 4294967293, is_coinbase: false, prevout: { scriptpubkey_address: adr(who), scriptpubkey_type: 'v0_p2wpkh', value } }));
  const fee = ins.reduce((s, i) => s + i[3], 0) - outs.reduce((s, o) => s + o[1], 0);
  return Object.assign({ txid: tid(n), fee, weight: 800, version: 2, locktime: 0, status: { confirmed: true, block_height: 700000 + n, block_time: 1650000000 + n * 600 },
                         vin, vout: outs.map(([who, value]) => ({ scriptpubkey_address: adr(who), scriptpubkey_type: 'v0_p2wpkh', value })) }, over);
}
const sp = (n, vin) => ({ spent: true, txid: tid(n), vin: vin || 0, status: { confirmed: true, block_time: 1650000000 + n * 600 } });
const open = { spent: false };
function build(txs, spends) {
  const g = new Graph();
  txs.forEach((t) => g.addTx(t));
  Object.keys(spends || {}).forEach((n) => g.addOutspends(tid(Number(n)), spends[n]));
  g.refreshDerived();
  return g;
}
const REF = ID.addr(adr('ref'));
// the victim pays the reference wallet 60,000 sat (and gets 9,800 back as change)
const t1 = tx(1, [[90, 0, 'victim', 70000]], [['ref', 60000], ['victim', 9800]]);

test('where: every satoshi that reached the wallet is accounted for, and the numbers close', () => {
  // ref -> a (30,000) and b (29,000), 1,000 fee; a -> c (28,500), 1,500 fee, c never asked; b still rests
  const g = build([t1, tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['b', 29000]]), tx(3, [[2, 0, 'a', 30000]], [['c', 28500]])], { 1: [sp(2), open], 2: [sp(3), open] });
  const w = MN.where(g, [REF]);
  assert.deepEqual([w.received, w.coins, w.txs, w.fees], [60000, 4, 2, 2500]);
  assert.deepEqual(w.followed, [tid(2), tid(3)], 'the transactions that spent the money, not the one that paid it');
  assert.deepEqual([w.resting.sats, w.resting.count, w.resting.rows[0].address], [29000, 1, adr('b')]);
  assert.deepEqual([w.unchecked.sats, w.unchecked.count, w.unchecked.rows[0].address], [28500, 1, adr('c')]);
  assert.deepEqual([w.movedOn.sats, w.named.sats, w.mixed.sats, w.gap.sats], [0, 0, 0, 0]);
  assert.deepEqual([w.sum, w.off, w.closes], [60000, 0, true]);
});

test('where: a coin spent by a transaction that is not loaded is moved on, with the transaction to load; one with a name ends the trail', () => {
  const base = [t1, tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['b', 29000]])];
  const away = MN.where(build(base, { 1: [sp(2), open], 2: [sp(77), open] }), [REF]);          // transaction 77 is not loaded
  assert.deepEqual([away.movedOn.sats, away.movedOn.rows[0].next, away.movedOn.rows[0].address], [30000, tid(77), adr('a')]);
  assert.deepEqual([away.resting.sats, away.fees, away.closes], [29000, 1000, true]);
  const named = MN.where(build(base, { 1: [sp(2), open], 2: [open, open] }), [REF], { stop: (id) => (id === ID.addr(adr('a')) ? 'Exchange' : null) });
  assert.deepEqual([named.named.sats, named.named.rows[0].label, named.resting.sats, named.closes], [30000, 'Exchange', 29000, true]);
  const own = MN.where(build(base, { 1: [sp(2), open], 2: [open, open] }), [REF], { stop: () => 'Named' });
  assert.deepEqual([own.txs, own.named.sats, own.named.rows.map((r) => r.address).sort(), own.fees, own.closes], [1, 59000, [adr('a'), adr('b')], 1000, true],
    'a starting wallet is never ended by its own name: its coin is followed to the transaction that spent it, and the wallets it paid are the ones that are named');
});

test('where: money spent together with other money is mixed: it is not followed and both amounts are said', () => {
  const g = build([t1, tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['b', 29000]]), tx(3, [[2, 0, 'a', 30000], [91, 0, 'z', 20000]], [['c', 48500]])], { 1: [sp(2), open], 2: [sp(3), open] });
  const w = MN.where(g, [REF]);
  assert.deepEqual([w.mixed.count, w.mixed.sats, w.mixed.foreign, w.mixed.rows[0].txid], [1, 30000, 20000, tid(3)]);
  assert.equal(w.unchecked.sats, 0, 'c was not followed: nothing is guessed about what came out of a mixed transaction');
  assert.deepEqual([w.resting.sats, w.fees, w.sum, w.closes], [29000, 1000, 60000, true]);
  assert.deepEqual(w.followed, [tid(2)], 'a mixed transaction is not one of the moves of the trail');
});

test('where: change that comes back to the wallet is part of the trail and is not received twice', () => {
  const g = build([t1, tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['ref', 29000]])], { 1: [sp(2), open], 2: [open, open] });
  const w = MN.where(g, [REF]);
  assert.equal(w.received, 60000, 'the 29,000 paid back by a transaction that spent the wallet\'s coin is the same money');
  assert.deepEqual([w.resting.sats, w.unchecked.sats === 0, w.resting.rows.map((r) => r.address).sort()], [59000, true, [adr('a'), adr('ref')]]);
  assert.deepEqual([w.fees, w.closes], [1000, true]);
});

test('where: branches that come together are not mixed with each other, however the trail reaches the transaction that joins them', () => {
  const g = build([t1, tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['b', 29000]]), tx(3, [[2, 0, 'a', 30000]], [['c', 29500]]), tx(4, [[2, 1, 'b', 29000]], [['d', 28500]]),
                   tx(5, [[3, 0, 'c', 29500], [4, 0, 'd', 28500]], [['e', 57000]])], { 1: [sp(2), open], 2: [sp(3), sp(4)], 3: [sp(5)], 4: [sp(5)] });
  const w = MN.where(g, [REF]);
  assert.deepEqual([w.mixed.count, w.unchecked.sats, w.unchecked.rows[0].address, w.txs, w.fees, w.closes], [0, 57000, adr('e'), 4, 3000, true]);
});

test('where: outputs of a transaction that the graph does not hold are a gap, and what the data says that does not add up is said', () => {
  const g = build([t1, tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['b', 29000]])], { 1: [sp(2), open], 2: [open, open] });
  g.removeEdge(ID.edgeOut(tid(2), 1));                                                         // the output to b is not in the graph (a link left it out)
  const w = MN.where(g, [REF]);
  assert.deepEqual([w.gap.sats, w.gap.count, w.gap.rows[0].txid, w.resting.sats, w.closes], [29000, 1, tid(2), 30000, true]);
  const g2 = build([t1, tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['b', 29000]])], { 1: [sp(2), open], 2: [open, open] });
  g2.nodes.get(ID.tx(tid(2))).valueOut += 5000;                                                // a total that is more than the outputs and the fee explain
  const bad = MN.where(g2, [REF]);
  assert.deepEqual([bad.closes, bad.off], [false, -5000]);
});

test('where: a transaction can be the starting point (its outputs are the money), and nothing known is nothing', () => {
  const g = build([t1, tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['b', 29000]])], { 1: [sp(2), open], 2: [open, open] });
  const w = MN.where(g, [ID.tx(tid(2))]);
  assert.deepEqual([w.received, w.resting.sats, w.fees, w.closes], [59000, 59000, 0, true]);
  const none = MN.where(g, ['addr:nobody', null, 5]);
  assert.deepEqual([none.refs, none.received, none.sum, none.closes], [[], 0, 0, true]);
  assert.equal(MN.where(g, [REF]).received, 60000);
});

test('where: when the spends were read is kept with each coin, and a run that is cut short says so', () => {
  const g = build([t1, tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['b', 29000]])], { 1: [sp(2), open], 2: [open, open] });
  g.nodes.get(ID.tx(tid(2))).spendsCheckedAt = 1700000000;
  const w = MN.where(g, [REF]);
  assert.deepEqual(w.resting.rows.map((r) => r.readAt), [1700000000, 1700000000]);
  const cut = MN.where(g, [REF], { max: 2 });
  assert.deepEqual([cut.truncated, cut.closes], [true, false]);
});

test('byWallet and txidsOf group the rows for the panel and for the request that settles them', () => {
  const rows = [{ id: 'addr:a', address: 'a', amount: 5, txid: 't1', readAt: 10 }, { id: 'addr:b', address: 'b', amount: 9, txid: 't2', readAt: null }, { id: 'addr:a', address: 'a', amount: 7, txid: 't3', readAt: 4 }];
  const by = MN.byWallet(rows);
  assert.deepEqual(by.map((w) => [w.id, w.amount, w.count, w.txids, w.readAt]), [['addr:a', 12, 2, ['t1', 't3'], 4], ['addr:b', 9, 1, ['t2'], null]]);
  assert.deepEqual(MN.txidsOf(rows.concat(rows)), ['t1', 't2', 't3']);
  assert.deepEqual([MN.byWallet(null), MN.txidsOf(undefined)], [[], []]);
});

// ---- past a mixed spend: a bracket, nothing guessed ---------------------------------------------------------------------------------------------------------

// ref received 60,000; transaction 2 spent it together with 4,000 from elsewhere and paid 62,000 to a (a round payment), 1,500 back to z, 500 in fee
const mixedAt2 = () => [t1, tx(2, [[1, 0, 'ref', 60000], [91, 0, 'z', 4000]], [['a', 62000], ['z', 1500]])];

test('beyond: without the option nothing changes, and the exact ledger is the same with it', () => {
  const g = build(mixedAt2(), { 1: [sp(2), open], 2: [open, open] });
  const plain = MN.where(g, [REF]), thru = MN.where(g, [REF], { through: true });
  assert.equal(plain.beyond, null);
  const strip = (w) => Object.assign({}, w, { beyond: null });
  assert.deepEqual(strip(thru), strip(plain), 'the bracket is an addition: every number of the exact ledger is as it was');
  assert.deepEqual([thru.mixed.sats, thru.mixed.foreign, thru.closes], [60000, 4000, true]);
});

test('beyond: an output holds at most all the trail money that went in and at least what is left when every satoshi from others sits in it', () => {
  const g = build(mixedAt2(), { 1: [sp(2), open], 2: [open, open] });
  const w = MN.where(g, [REF], { through: true }), b = w.beyond;
  assert.deepEqual([b.trail, b.txs, b.followed, b.truncated], [60000, 1, [tid(2)], false]);
  const by = (k) => b[k].rows.map((r) => [r.address, r.amount, r.lo, r.hi]);
  assert.deepEqual(by('resting'), [[adr('a'), 62000, 58000, 60000], [adr('z'), 1500, 0, 1500]], 'a: 62,000 less the 4,000 from others at the least, all 60,000 at the most; z: 0 to 1,500');
  assert.deepEqual([b.resting.count, b.resting.lo, b.resting.hi], [2, 59500, 60000], 'the most is never more than went in; the least is 60,000 less the 500 the fee can take, though no single coin is sure of more than its own bracket');
  assert.deepEqual([b.fees.lo, b.fees.hi], [0, 500]);
});

test('beyond: for one mixed spend the bracket is exact, checked against every way the money could have been split', () => {
  // T trail satoshis and F from others went into outputs o (the last is the fee): every split of T over the outputs, and the least and most each output can hold
  function ways(T, outs) {
    const range = outs.map(() => [Infinity, -Infinity]);
    (function rec(i, left, picked) {
      if (i === outs.length) { if (left === 0) picked.forEach((x, j) => { range[j] = [Math.min(range[j][0], x), Math.max(range[j][1], x)]; }); return; }
      for (let x = 0; x <= Math.min(outs[i], left); x++) rec(i + 1, left - x, picked.concat(x));
    })(0, T, []);
    return range;
  }
  [[5, 3, [4, 3, 1]], [6, 2, [5, 2, 1]], [3, 7, [6, 3, 1]], [4, 4, [2, 2, 2, 1, 1]], [2, 1, [1, 1, 1]], [7, 1, [8]]].forEach(([T, F, outs]) => {
    const fee = outs[outs.length - 1], pay = outs.slice(0, -1);
    const t = tx(2, [[1, 0, 'ref', T], [91, 0, 'z', F]], pay.map((v, i) => ['o' + i, v]));
    const g = build([tx(1, [[90, 0, 'victim', T]], [['ref', T]]), t], { 1: [sp(2)], 2: pay.map(() => open) });
    const b = MN.where(g, [REF], { through: true }).beyond, truth = ways(T, outs);
    const got = b.resting.rows.slice().sort((x, y) => (x.address < y.address ? -1 : 1)).map((r) => [r.lo, r.hi]);
    assert.deepEqual(got, truth.slice(0, -1).map(([lo, hi]) => [lo, hi]), 'T ' + T + ' F ' + F + ' outputs ' + outs);
    assert.deepEqual([b.fees.lo, b.fees.hi], truth[truth.length - 1], 'the fee is one more output');
    assert.equal(fee, outs[outs.length - 1]);
  });
});

test('beyond: carried through a later spend of the coin, the bracket holds for every way the money could have been split earlier', () => {
  // transaction 2: 60,000 of the trail + 4,000 from others -> a 62,000, z 1,500 (500 fee). Transaction 3 spends a alone: -> b 61,000 (1,000 fee)
  const g = build([...mixedAt2(), tx(3, [[2, 0, 'a', 62000]], [['b', 61000]])], { 1: [sp(2), open], 2: [sp(3), open], 3: [open] });
  const b = MN.where(g, [REF], { through: true }).beyond;
  assert.deepEqual([b.txs, b.followed], [2, [tid(2), tid(3)]]);
  const rowB = b.resting.rows.find((r) => r.address === adr('b'));
  assert.deepEqual([rowB.amount, rowB.lo, rowB.hi], [61000, 57000, 60000], 'at least 61,000 less the up to 4,000 that were not the trail\'s; at most all 60,000');
  assert.deepEqual([b.fees.lo, b.fees.hi], [0, 1500], 'the fees of both: each is 0 to what the trail could have paid');
  // soundness by enumeration: every way trail money could have gone through both transactions ends inside the bracket
  let min = Infinity, max = -Infinity;
  for (let ta = 0; ta <= 62000; ta++) {                                   // trail money in a: a gets ta, z and the fee share the rest of the 60,000
    const rest = 60000 - ta; if (rest < 0 || rest > 1500 + 500) continue;
    const fromOthersInA = 62000 - ta; if (fromOthersInA > 4000) continue;
    for (let tb = Math.max(0, ta - 1000); tb <= Math.min(ta, 61000); tb++) { min = Math.min(min, tb); max = Math.max(max, tb); }
  }
  assert.ok(rowB.lo <= min && rowB.hi >= max, 'the true range ' + min + '..' + max + ' is inside ' + rowB.lo + '..' + rowB.hi);
});

test('beyond: a coin that is already a bracket is a bracket when it joins another, and the order the transactions were made in does not matter', () => {
  // two mixed spends (2 and 4), their outputs a and c are spent together by 5
  const g = build([t1, tx(2, [[1, 0, 'ref', 60000], [91, 0, 'z', 4000]], [['a', 62000], ['z', 1500]]),
                   tx(3, [[1, 1, 'victim', 9800]], [['ref', 9000]]),                                 // a second payment to the reference wallet, 9,000
                   tx(4, [[3, 0, 'ref', 9000], [92, 0, 'y', 1000]], [['c', 9500]]),
                   tx(5, [[2, 0, 'a', 62000], [4, 0, 'c', 9500]], [['d', 70000]])], { 1: [sp(2), sp(3)], 2: [sp(5, 0), open], 3: [sp(4)], 4: [sp(5, 1)], 5: [open] });
  const w = MN.where(g, [REF], { through: true }), b = w.beyond;
  assert.equal(w.mixed.count, 2);
  const d = b.resting.rows.find((r) => r.address === adr('d'));
  // in: a [58,000..60,000] + c [8,500..9,000] of 71,500; out 70,000 and 1,500 fee: the others' share is at most 71,500 - 66,500 = 5,000
  assert.deepEqual([d.amount, d.lo, d.hi], [70000, 65000, 69000]);
  assert.equal(b.trail, w.mixed.sats);
});

test('beyond: nothing is carried through a CoinJoin-like spend, and a named wallet ends a bracket like it ends a trail', () => {
  const rest = [...mixedAt2(), tx(3, [[2, 0, 'a', 62000]], [['b', 20000], ['c', 20000], ['d', 20000]])];
  const g = build(rest, { 1: [sp(2), open], 2: [sp(3), open], 3: [open, open, open] });
  const w = MN.where(g, [REF], { through: true, mix: (txid) => txid === tid(3) }), b = w.beyond;
  assert.deepEqual([b.stopped.count, b.stopped.rows[0].txid, b.stopped.rows[0].lo, b.stopped.rows[0].hi], [1, tid(3), 58000, 60000], 'what could have gone in, said, and nothing past it');
  assert.equal(b.resting.rows.some((r) => r.address === adr('b')), false);
  const named = MN.where(g, [REF], { through: true, stop: (id) => (id === ID.addr(adr('a')) ? 'Exchange' : null) }).beyond;
  assert.deepEqual([named.named.count, named.named.rows[0].label, named.named.rows[0].lo, named.named.rows[0].hi, named.txs], [1, 'Exchange', 58000, 60000, 1]);
});

test('beyond: wide where much came in from others, and a coin that cannot hold any trail money is left out', () => {
  // 1,000 of the trail went in with 90,000 from others: no output can be shown to hold any of it, none can hold more than 1,000
  const g = build([tx(1, [[90, 0, 'victim', 1000]], [['ref', 1000]]), tx(2, [[1, 0, 'ref', 1000], [91, 0, 'z', 90000]], [['a', 60000], ['b', 30000], ['c', 500]])], { 1: [sp(2)], 2: [open, open, open] });
  const b = MN.where(g, [REF], { through: true }).beyond;
  assert.deepEqual(b.resting.rows.map((r) => [r.address, r.lo, r.hi]), [[adr('a'), 0, 1000], [adr('b'), 0, 1000], [adr('c'), 0, 500]]);
  assert.equal(b.resting.hi, 1000, 'together they cannot hold more than went in');
});

test('beyond: a run that is cut short says so, and byWallet adds the brackets of one wallet and sorts by the most', () => {
  const g = build([...mixedAt2(), tx(3, [[2, 0, 'a', 62000]], [['b', 61000]])], { 1: [sp(2), open], 2: [sp(3), open], 3: [open] });
  assert.equal(MN.where(g, [REF], { through: true, max: 3 }).beyond.truncated, true);
  const by = MN.byWallet([{ id: 'addr:a', address: 'a', amount: 10, txid: 't1', lo: 2, hi: 6 }, { id: 'addr:a', address: 'a', amount: 7, txid: 't2', lo: 1, hi: 5 }, { id: 'addr:b', address: 'b', amount: 99, txid: 't3', lo: 0, hi: 8 }], 9);
  assert.deepEqual(by.map((w) => [w.id, w.lo, w.hi]), [['addr:a', 3, 9], ['addr:b', 0, 8]], 'the most of a wallet is never more than went in');
});

test('beyond: two outputs of one mixed spend that are spent together hold no more of the trail than went in, whatever their own brackets add up to', () => {
  // 100 of the trail + 100 from others -> a 100 and b 99 (1 fee). Each can hold all 100 of the trail (hi 100 and 99); spent together by transaction 3 they can still hold only the 100 that went in
  const g = build([tx(1, [[90, 0, 'victim', 100]], [['ref', 100]]), tx(2, [[1, 0, 'ref', 100], [91, 0, 'z', 100]], [['a', 100], ['b', 99]]),
                   tx(3, [[2, 0, 'a', 100], [2, 1, 'b', 99]], [['c', 199]])], { 1: [sp(2)], 2: [sp(3, 0), sp(3, 1)], 3: [open] });
  const b = MN.where(g, [REF], { through: true }).beyond, c = b.resting.rows.find((r) => r.address === adr('c'));
  assert.deepEqual([c.amount, c.lo, c.hi], [199, 99, 100], 'at least 199 less the 100 from others; at most the 100 that went in, not 199');
});

test('byWallet with a cap and a total lifts a wallet\'s least to what is left of the trail when every other place holds as much as it can', () => {
  const rows = [{ id: 'addr:a', address: 'a', amount: 62000, txid: 't', lo: 58000, hi: 60000, readAt: null }, { id: 'addr:z', address: 'z', amount: 1500, txid: 't', lo: 0, hi: 1500, readAt: null }];
  assert.deepEqual(MN.byWallet(rows, 60000).map((w) => [w.address, w.lo, w.hi]), [['a', 58000, 60000], ['z', 0, 1500]], 'without a total the least is only what the coin itself says');
  assert.deepEqual(MN.byWallet(rows, 60000, 62000).map((w) => [w.address, w.lo, w.hi]), [['a', 58000, 60000], ['z', 0, 1500]], 'a total of 62,000 (coins and the 500 fee) leaves the same');
  assert.deepEqual(MN.byWallet(rows, 60000, 60500).map((w) => [w.address, w.lo, w.hi]), [['a', 59500, 60000], ['z', 1000, 1500]], 'if all the places together can hold only 60,500, each holds at least what is left: 60,000 less the rest');
  assert.deepEqual(MN.byWallet(rows, 60000, null).map((w) => [w.lo]), [[58000], [0]], 'a cut run gives no total, so nothing is lifted');
});
