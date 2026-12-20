'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Graph, ID } = require('../public/js/hopline-model.js');
const MN = require('../public/js/hopline-money.js');
const SR = require('../public/js/hopline-sources.js');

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
const t1 = tx(1, [[90, 0, 'victim', 70000]], [['ref', 60000], ['victim', 9800]]);            // the victim pays the reference wallet 60,000 sat
const t2 = tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['b', 29000]]);                         // ref -> a, b
// A service sweeps: a (the case's coin), x1 (its funding transaction 81 is not loaded), x2 (funded by the loaded 82, which was funded by 92 that is not loaded)
const t82 = tx(82, [[92, 0, 'y', 41000]], [['x2', 40000]]);
const sweep = tx(5, [[2, 0, 'a', 30000], [81, 0, 'x1', 50000], [82, 0, 'x2', 40000]], [['exch', 119000]]);
const spends = { 1: [sp(2), open], 2: [sp(5, 0), open] };
const ledger = (g, o) => MN.where(g, [REF], Object.assign({ through: true }, o || {}));
const sourcesOf = (g, n, o, w) => { w = w || ledger(g, o && o.ledger); return SR.of(g, tid(n), Object.assign({ share: w.shareOf }, o)); };

test('where: shareOf says which coins are all of the reference money, and is not part of the data', () => {
  const g = build([t1, t2, sweep, t82], spends), w = ledger(g);
  assert.deepEqual(w.shareOf(tid(2), 0), { lo: 30000, hi: 30000, exact: true }, 'the coin the sweep spent was followed from the reference');
  assert.equal(w.shareOf(tid(81), 0), null, 'a coin nobody followed');
  assert.ok(!Object.keys(w).includes('shareOf') && !('shareOf' in JSON.parse(JSON.stringify(w))), 'a function, not data: it is not in the keys or in the JSON');
});

test('sources: each input is the reference\'s, looked at, or not looked at, and the groups add up to what went in', () => {
  const g = build([t1, t2, sweep, t82], spends), r = sourcesOf(g, 5);
  assert.deepEqual([r.nIn, r.shown, r.total, r.closes], [3, 3, 120000, true]);
  assert.deepEqual([r.trail.count, r.trail.sats], [1, 30000]);
  assert.deepEqual([r.looked.count, r.looked.sats], [1, 40000], 'funded by a loaded transaction, and no coin of the reference was found behind it');
  assert.deepEqual([r.open.count, r.open.sats], [1, 50000], 'its funding transaction is not loaded: nothing is known');
  assert.deepEqual([r.mixed.count, r.missing.count, r.missing.sats], [0, 0, 0]);
  assert.deepEqual(r.inputs.map((x) => x.status), ['open', 'looked', 'trail'], 'biggest first');
  const x2 = r.inputs.find((x) => x.address === adr('x2'));
  assert.equal(x2.openBelow, 1, 'one coin behind it is not looked at either');
});

test('sources: the frontier is what looking further would load, the biggest first, nearest step first', () => {
  const g = build([t1, t2, sweep, t82], spends), r = sourcesOf(g, 5);
  assert.deepEqual([r.frontier.level, r.frontier.txids, r.frontier.coins, r.frontier.sats], [0, [tid(81)], 1, 50000]);
  assert.equal(r.further, 1, 'one more transaction one step further back');
  // with nothing open at the first step the next step back is the frontier
  const g2 = build([t1, t2, sweep, t82, tx(81, [[93, 0, 'q', 51000]], [['x1', 50000]])], spends), r2 = sourcesOf(g2, 5);
  assert.deepEqual([r2.open.count, r2.looked.count, r2.frontier.level, r2.frontier.txids.slice().sort()], [0, 2, 1, [tid(92), tid(93)].sort()]);
  assert.equal(r2.further, 0);
});

test('sources: loading a funding transaction can turn an open input into the reference\'s', () => {
  // the reference paid b; transaction 81 spent b alone to x1; the sweep spends x1 together with the case's coin a
  const base = [t1, t2, tx(5, [[2, 0, 'a', 30000], [81, 0, 'x1', 28500]], [['exch', 58000]])];
  const sp2 = { 1: [sp(2), open], 2: [sp(5, 0), sp(81, 0)] };
  const before = sourcesOf(build(base, sp2), 5);
  assert.deepEqual([before.trail.count, before.open.count, before.open.sats], [1, 1, 28500], '81 is not loaded: the coin it made is not looked at');
  const after = sourcesOf(build(base.concat([tx(81, [[2, 1, 'b', 29000]], [['x1', 28500]])]), sp2), 5);
  assert.deepEqual([after.trail.count, after.trail.sats, after.open.count, after.closes], [2, 58500, 0, true], 'it spent the case\'s coin b: all of x1 is the reference\'s');
});

test('sources: a coin made by a spend that mixed the reference\'s money with others\' carries a range, and a CoinJoin-like one says it can without a range', () => {
  // transaction 3 spends the case's coin a (30,000) together with z (20,000 from elsewhere) into c (48,500); transaction 4 spends c and w
  const t3 = tx(3, [[2, 0, 'a', 30000], [91, 0, 'z', 20000]], [['c', 48500]]);
  const t4 = tx(4, [[3, 0, 'c', 48500], [83, 0, 'w', 10000]], [['exch', 58000]]);
  const g = build([t1, t2, t3, t4], { 1: [sp(2), open], 2: [sp(3, 0), open], 3: [sp(4, 0)] }), r = sourcesOf(g, 4);
  const c = r.inputs.find((x) => x.address === adr('c'));
  assert.deepEqual([c.status, c.lo, c.hi, c.reached], ['mixed', 28500, 30000, false], 'at least what is left when every satoshi of the others sits in it, at most all of the reference\'s 30,000');
  assert.deepEqual([r.mixed.count, r.mixed.lo, r.mixed.hi, r.open.count, r.trail.count], [1, 28500, 30000, 1, 0]);
  const w = ledger(g, { mix: (t) => t === tid(3) });                                                            // transaction 3 looks like a CoinJoin: no range is carried through it
  const cj = SR.of(g, tid(4), { share: w.shareOf }).inputs.find((x) => x.address === adr('c'));
  assert.deepEqual([cj.status, cj.lo, cj.hi, cj.reached], ['mixed', 0, 48500, true], 'a coin of the reference lies behind it: it can hold it, and nothing more is known');
});

test('sources: a transaction that is only partly loaded says how much it does not show', () => {
  const g = build([t1, t2, sweep, t82], spends);
  g.removeEdge(ID.edgeIn(tid(5), 1));                                                                           // the input from transaction 81 is not in this graph
  const r = sourcesOf(g, 5);
  assert.deepEqual([r.nIn, r.shown, r.missing.count, r.missing.sats, r.closes], [3, 2, 1, 50000, true]);
  assert.equal(r.open.count, 0);
});

test('sources: a coinbase, a transaction that is not loaded and an unknown one have nothing to say', () => {
  const cb = { txid: tid(7), fee: 0, weight: 400, version: 2, locktime: 0, status: { confirmed: true, block_height: 1, block_time: 1650000000 }, vin: [{ is_coinbase: true, txid: '0'.repeat(64), vout: 0 }],
               vout: [{ scriptpubkey_address: adr('miner'), scriptpubkey_type: 'v0_p2wpkh', value: 625000000 }] };
  const g = build([t1, t2, sweep, cb], spends);
  assert.equal(SR.of(g, tid(7), {}), null);
  assert.equal(SR.of(g, tid(81), {}), null, 'a stub: nothing loaded');
  assert.equal(SR.of(g, tid(77), {}), null);
});

test('sources: names of the input wallets are counted apart, and without a reference nothing is the reference\'s', () => {
  const g = build([t1, t2, sweep, t82], spends);
  const r = SR.of(g, tid(5), { name: (id) => (id === ID.addr(adr('a')) || id === ID.addr(adr('x1')) ? 'Customer' : id === ID.addr(adr('x2')) ? 'Other' : '') });
  assert.deepEqual(r.names, [{ label: 'Customer', count: 2, sats: 80000 }, { label: 'Other', count: 1, sats: 40000 }]);
  assert.deepEqual([r.trail.count, r.looked.count, r.open.count], [0, 2, 1], 'without the money ledger the case\'s coin is a coin made by a loaded transaction like the others');
});

test('sources: the search back stops at its depth and says how far it went', () => {
  // 6 <- 7 <- 8 <- 9 <- 10 (not loaded): the coin of the sweep is made by 6
  const chain = [tx(6, [[7, 0, 'm', 1100]], [['k', 1000]]), tx(7, [[8, 0, 'n', 1200]], [['m', 1100]]), tx(8, [[9, 0, 'o', 1300]], [['n', 1200]]), tx(9, [[10, 0, 'p', 1400]], [['o', 1300]])];
  const top = tx(11, [[6, 0, 'k', 1000]], [['exch', 900]]);
  const g = build([t1, t2].concat(chain, [top]), spends);
  const deep = SR.of(g, tid(11), { depth: 3 }), shallow = SR.of(g, tid(11), { depth: 1 });
  assert.deepEqual([deep.depth, deep.looked.count, deep.inputs[0].openBelow, deep.frontier], [3, 1, 0, null], 'three steps back are all loaded: the open end lies beyond what was searched');
  assert.deepEqual([shallow.depth, shallow.looked.count], [1, 1]);
  const full = SR.of(g, tid(11), { depth: 4 });
  assert.deepEqual([full.inputs[0].openBelow, full.frontier.level, full.frontier.txids], [1, 4, [tid(10)]]);
});

test('sources: the words and the files say what is not known, and a cell that looks like a formula is quoted', () => {
  const g = build([t1, t2, sweep, t82], spends), r = sourcesOf(g, 5, { name: (id) => (id === ID.addr(adr('x1')) ? '=cmd' : '') });
  const said = SR.lines(r).join('\n');
  assert.match(said, /From the starting point: 1 input, 0\.0003 BTC/);
  assert.match(said, /Not looked at yet: 1 input, 0\.0005 BTC\. Nothing is known about where these came from; that is not the same as "not from the case"\./);
  assert.match(said, /Looked at, no coin of the starting point found within 3 steps back: 1 input/);
  const t = SR.text(r);
  assert.match(t, /^Transaction [0-9a-f]{64} \(.* UTC\): 3 inputs, 0\.0012 BTC went in\./);
  assert.match(t, /The groups add up to what went in\./);
  const lines = SR.csv(r).split('\r\n');
  assert.equal(lines.length, 5, 'header, three inputs and the line break at the end');
  assert.equal(lines[0].split(',')[2], 'status');
  assert.ok(lines.some((l) => l.includes(",'=cmd,")), 'the name that starts with = is kept as text');
});
