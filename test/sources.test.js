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
  assert.deepEqual([r.trail.count, r.trail.sats, r.trail.lo, r.trail.hi, r.open.lo, r.open.hi], [1, 30000, 30000, 30000, 0, 0], 'all of the coin is the reference\'s; nothing is said of the others');
  assert.deepEqual(r.inputs.map((x) => [x.lo, x.hi]), [[0, 0], [0, 0], [30000, 30000]]);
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

test('sources: a coin made only of the reference\'s coins is the reference\'s past a wallet the ledger does not follow (a name), and one made with others\' money is not', () => {
  // a has a name, so the ledger stops there; transaction 3 spends a alone into c, transaction 4 spends c alone into d; the sweep (6) spends d and, apart, e from transaction 7 (spent a and z)
  const named = (id) => (id === ID.addr(adr('a')) ? 'Customer' : null);
  const t3 = tx(3, [[2, 0, 'a', 30000]], [['c', 29000]]), t4 = tx(4, [[3, 0, 'c', 29000]], [['d', 28000]]), t7 = tx(7, [[2, 0, 'a', 30000], [91, 0, 'z', 20000]], [['e', 49000]]);
  const sweep6 = tx(6, [[4, 0, 'd', 28000], [7, 0, 'e', 49000]], [['exch', 76000]]);
  const g = build([t1, t2, t3, t4, sweep6, t7], { 1: [sp(2), open], 2: [sp(3, 0), open] });
  const w = ledger(g, { stop: named });
  assert.equal(w.shareOf(tid(4), 0), null, 'the ledger did not follow what the named wallet spent');
  const r = SR.of(g, tid(6), { share: w.shareOf });
  const d = r.inputs.find((x) => x.address === adr('d')), e = r.inputs.find((x) => x.address === adr('e'));
  assert.deepEqual([d.status, d.lo, d.hi, d.via], ['trail', 28000, 28000, true], 'two transactions back there is nothing but the reference\'s coin');
  assert.deepEqual([e.status, e.lo, e.hi, e.via, e.reached], ['mixed', 0, 49000, false, true], 'transaction 7 also took in 20,000 from elsewhere');
  assert.deepEqual([r.trail.count, r.trail.via, r.closes], [1, 1, true]);
  assert.match(SR.lines(r)[0], /From the starting point: 1 input, 0\.00028 BTC \(all of each coin\); 1 of them made only of its coins by transactions the ledger did not follow \(past a wallet with a name\)\./);
  assert.equal(SR.of(g, tid(6), { share: w.shareOf, depth: 1 }).inputs.find((x) => x.address === adr('d')).status, 'looked', 'one step back is not far enough to see it');
  g.removeEdge(ID.edgeIn(tid(4), 0));                                                                          // transaction 4 is only partly loaded: it may have taken in more
  assert.equal(SR.of(g, tid(6), { share: w.shareOf }).inputs.find((x) => x.address === adr('d')).status, 'looked');
  const csv = SR.csv(r).split('\r\n');
  assert.deepEqual(csv[0].split(',').slice(-2), ['made_only_of_start_coins', 'loaded_further_back_than_searched']);
  assert.deepEqual(csv.slice(1, 3).map((l) => l.split(',')[2] + ':' + l.split(',').slice(-2)[0]), ['mixed:0', 'trail:1'], 'which inputs were made only of the reference\'s coins is in the file');
});

test('sources: a coin made by a spend the ledger gave no range for is not the reference\'s even if its one input has a range', () => {
  // transaction 3 mixes a with z (range for c); 4 spends c alone but looks like a CoinJoin to the ledger, so d has no range; the sweep spends d
  const t3 = tx(3, [[2, 0, 'a', 30000], [91, 0, 'z', 20000]], [['c', 48500]]), t4 = tx(4, [[3, 0, 'c', 48500]], [['d', 48000]]), top = tx(6, [[4, 0, 'd', 48000], [81, 0, 'x', 1000]], [['exch', 48500]]);
  const g = build([t1, t2, t3, t4, top], { 1: [sp(2), open], 2: [sp(3, 0), open], 3: [sp(4, 0)] });
  const w = ledger(g, { mix: (t) => t === tid(4) });
  assert.equal(w.shareOf(tid(4), 0), null);
  assert.ok(w.shareOf(tid(3), 0) && !w.shareOf(tid(3), 0).exact, 'c has a range');
  const d = SR.of(g, tid(6), { share: w.shareOf }).inputs.find((x) => x.address === adr('d'));
  assert.deepEqual([d.status, d.lo, d.hi, d.via, d.reached], ['mixed', 0, 48000, false, true]);
});

test('sources: a transaction that disagrees with itself, a partial one with no total, and a search that hits its bound', () => {
  const base = () => build([t1, t2, sweep, t82], spends);
  const g = base(); g.nodes.get(ID.tx(tid(5))).valueIn = 100000;                                                // says less went in than its inputs add up to
  assert.equal(sourcesOf(g, 5).closes, false);
  // a transaction that took in only the reference's coin, but has an input the graph does not hold and says nothing of its total, is not made only of the reference's money
  const t3 = tx(3, [[2, 0, 'a', 30000], [91, 0, 'z', 20000]], [['c', 49000]]), top = tx(6, [[3, 0, 'c', 49000]], [['exch', 48000]]);
  const h = build([t1, t2, t3, top], { 1: [sp(2), open], 2: [sp(3, 0), open] });
  const named = ledger(h, { stop: (id) => (id === ID.addr(adr('a')) ? 'Customer' : null) });
  h.removeEdge(ID.edgeIn(tid(3), 1));
  assert.equal(SR.of(h, tid(6), { share: named.shareOf }).inputs[0].status, 'mixed', 'with its second input gone it looks like a spend of a alone, and the count says it is not');
  h.nodes.get(ID.tx(tid(3))).valueIn = null;
  assert.equal(SR.of(h, tid(6), { share: named.shareOf }).inputs[0].via, false, 'the count of inputs alone is enough');
  const k = build([t1, t2, tx(3, [[2, 0, 'a', 30000]], [['c', 29000]]), tx(6, [[3, 0, 'c', 29000]], [['exch', 28000]])], { 1: [sp(2), open], 2: [sp(3, 0), open] });
  const kn = ledger(k, { stop: (id) => (id === ID.addr(adr('a')) ? 'Customer' : null) });
  assert.equal(SR.of(k, tid(6), { share: kn.shareOf }).inputs[0].via, true);
  k.nodes.get(ID.tx(tid(3))).valueIn = 31000;                                                                   // its inputs add up to 30,000: the numbers disagree
  assert.equal(SR.of(k, tid(6), { share: kn.shareOf }).inputs[0].via, false, 'the amounts have to add up as well');
  const cut = SR.of(base(), tid(5), { share: ledger(base()).shareOf, maxTx: 1 });
  assert.equal(cut.cut, true, 'the bound on what is searched is said when it was reached');
  assert.equal(sourcesOf(base(), 5).cut, false);
});

test('sources: a transaction reached by two ways back is counted once, and the frontier lists the biggest coins first', () => {
  // the sweep spends two coins of one loaded transaction Q (two outputs), and Q has one input from an unloaded transaction; and a bigger and a smaller unloaded coin of its own
  const q = tx(60, [[61, 0, 'u', 90000]], [['p', 40000], ['r', 40000]]);
  const top = tx(9, [[60, 0, 'p', 40000], [60, 1, 'r', 40000], [71, 0, 'k1', 5000], [72, 0, 'k2', 9000], [73, 0, 'k3', 9000]], [['exch', 100000]]);
  const g = build([t1, t2, q, top], spends), r = SR.of(g, tid(9), {});
  assert.deepEqual([r.looked.count, r.open.count], [2, 3]);
  assert.deepEqual(r.frontier.txids, [tid(72), tid(73), tid(71)], 'the biggest coin first, equal ones by id, the smallest last');
  const behind = SR.of(g, tid(9), {}).inputs.filter((x) => x.status === 'looked');
  assert.deepEqual(behind.map((x) => x.openBelow), [1, 1]);
  const g2 = build([t1, t2, q, tx(9, [[60, 0, 'p', 40000], [60, 1, 'r', 40000]], [['exch', 79000]])], spends);
  const r2 = SR.of(g2, tid(9), {});
  assert.deepEqual([r2.frontier.level, r2.frontier.coins, r2.frontier.sats, r2.further], [1, 1, 90000, 0], 'Q\'s one open coin is counted once however many of its coins the sweep spends');
});

test('sources: coins reached twice behind one input are counted once, and a transaction in the frontier is not also one further back', () => {
  // P spends two coins of Q, and Q spends a coin of U (not loaded); the sweep also spends another coin of U directly, and P's output
  const q = tx(60, [[61, 0, 'u', 90000]], [['p', 40000], ['r', 40000]]), p = tx(62, [[60, 0, 'p', 40000], [60, 1, 'r', 40000]], [['s', 79000]]);
  const top = tx(9, [[62, 0, 's', 79000], [61, 1, 'u2', 5000]], [['exch', 83000]]);
  const g = build([t1, t2, q, p, top], spends), r = SR.of(g, tid(9), {});
  const looked = r.inputs.find((x) => x.status === 'looked');
  assert.equal(looked.openBelow, 1, 'Q was reached by two of P\'s inputs and has one open coin');
  assert.deepEqual([r.frontier.level, r.frontier.txids, r.frontier.coins, r.frontier.sats, r.further], [0, [tid(61)], 1, 5000, 0],
    'transaction 61 is asked for once, and it is not "further back" as well though a coin behind the looked-at input is also its');
});

test('sources: every input is kept, and only the biggest few of a group are shown', () => {
  const ins = Array.from({ length: 15 }, (_, i) => [100 + i, 0, 'k' + i, 1000 + i]);
  const g = build([t1, t2, tx(9, ins, [['exch', 15000]])], spends), r = SR.of(g, tid(9), {});
  assert.deepEqual([r.open.count, r.open.rows.length, r.inputs.length, r.shown], [15, 12, 15, 15]);
  assert.equal(r.open.rows[0].amount, 1014);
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
  assert.match(said, /Looked at, no coin of the starting point found within 12 steps back: 1 input, 0\.0004 BTC\.$/m);
  assert.doesNotMatch(said, /further back/, 'the open end behind it was reached, so nothing is said about a search that stopped short');
  const t = SR.text(r);
  assert.match(t, /^Transaction [0-9a-f]{64} \(.* UTC\): 3 inputs, 0\.0012 BTC went in\./);
  assert.match(t, /The groups add up to what went in\./);
  const lines = SR.csv(r).split('\r\n');
  assert.equal(lines.length, 5, 'header, three inputs and the line break at the end');
  assert.equal(lines[0].split(',')[2], 'status');
  assert.ok(lines.some((l) => l.includes(",'=cmd,")), 'the name that starts with = is kept as text');
});

test('forReport: whole counts and amounts, the biggest inputs of each group, the frontier as a count, and nothing that is not plain data', () => {
  const g = build([t1, t2, sweep, t82], spends), r = sourcesOf(g, 5), f = SR.forReport(r);
  assert.deepEqual(JSON.parse(JSON.stringify(f)), f, 'plain data');
  assert.deepEqual([f.txid, f.nIn, f.shown, f.total, f.closes, f.depth, f.cut, f.further], [tid(5), 3, 3, 120000, true, 12, false, 1]);
  assert.deepEqual([f.trail.count, f.trail.sats, f.trail.lo, f.trail.hi, f.looked.count, f.looked.sats, f.open.count, f.open.sats, f.mixed.count], [1, 30000, 30000, 30000, 1, 40000, 1, 50000, 0]);
  assert.deepEqual(f.open.top, [{ address: adr('x1'), amount: 50000, label: '', lo: 0, hi: 0, via: false }]);
  assert.deepEqual(f.trail.top.map((x) => [x.address, x.amount, x.lo, x.hi]), [[adr('a'), 30000, 30000, 30000]]);
  assert.deepEqual(f.frontier, { level: 0, txs: 1, coins: 1, sats: 50000 }, 'how many to load, not which');
  assert.deepEqual([f.missing, f.names, f.namesMore], [{ count: 0, sats: 0 }, [], 0]);
  assert.equal(f.inputs, undefined, 'the inputs themselves are not kept');
});

test('forReport: a group keeps its biggest inputs but counts them all, and a name past the sixth is counted', () => {
  const ins = [1, 2, 3, 4, 5, 6, 7].map((i) => [70 + i, 0, 'o' + i, 1000 * (8 - i)]);          // seven inputs, none funded by a loaded transaction
  const many = tx(6, ins, [['exch', 27000]]), g = build([t1, t2, many], { 1: [sp(2), open], 2: [open, open] });
  const named = (id) => /^addr:bc1qo\d/.test(id) ? 'Shop ' + id.slice(9, 11) : '';
  const r = SR.of(g, tid(6), { share: ledger(g).shareOf, name: named }), f = SR.forReport(r);
  assert.deepEqual([f.open.count, f.open.sats, f.open.top.length], [7, 28000, 3], 'seven counted, the biggest three kept');
  assert.deepEqual(f.open.top.map((x) => x.amount), [7000, 6000, 5000]);
  assert.deepEqual(SR.forReport(r, { top: 1 }).open.top.length, 1);
  assert.deepEqual(SR.forReport(r, { top: 0 }).open.top, []);
  assert.deepEqual([f.names.length, f.namesMore], [6, 1], 'six names, one more counted');
  assert.equal(f.names[0].label, 'Shop o1', 'the biggest first');
  assert.equal(f.open.top[0].label, 'Shop o1');
});

test('forDeposits: each deposit once, withdrawals and what cannot be sorted left out, the start named, and the rest counted past the limit', () => {
  const g = build([t1, t2, sweep, t82], spends), w = ledger(g), starts = [REF];
  const hand = [{ dir: 'deposit', txid: tid(5), service: 'Hub <Exchange>' }, { dir: 'deposit', txid: tid(5), service: 'again' }, { dir: 'withdrawal', txid: tid(82), service: 'Hub' },
                { dir: 'deposit', txid: tid(77), service: 'not loaded' }, null, { dir: 'deposit', service: 'no id' }];
  const r = SR.forDeposits(g, w, starts, hand, { name: (id) => (id === ID.addr(adr('x1')) ? 'Customer' : ''), startName: (id) => 'start ' + id.slice(0, 8) });
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r, 'plain data');
  assert.deepEqual([r.starts, r.more, r.items.length], [['start addr:bc1'], 0, 1]);
  assert.deepEqual([r.items[0].txid, r.items[0].service, r.items[0].nIn, r.items[0].trail.count, r.items[0].looked.count, r.items[0].open.count], [tid(5), 'Hub <Exchange>', 3, 1, 1, 1], 'the first row names the deposit; the second of the same transaction is not another');
  assert.deepEqual(r.items[0].names, [{ label: 'Customer', count: 1, sats: 50000 }], 'the page\'s names are used');
  assert.equal(SR.forDeposits(g, w, starts, [{ dir: 'withdrawal', txid: tid(5), service: 'Hub' }]), null, 'a withdrawal is not a deposit');
  assert.equal(SR.forDeposits(g, w, starts, []), null);
  assert.equal(SR.forDeposits(g, w, starts, undefined), null);
});

test('forDeposits: the ids of the transactions a further look would load are kept only when asked for, the biggest coins first', () => {
  const g = build([t1, t2, sweep], spends), w = ledger(g), hand = [{ dir: 'deposit', txid: tid(5), service: 'Hub' }];
  assert.ok(!('next' in SR.forDeposits(g, w, [REF], hand, {}).items[0]), 'a report does not get them');
  assert.deepEqual(SR.forDeposits(g, w, [REF], hand, { next: 3 }).items[0].next, [tid(81), tid(82)]);
  assert.deepEqual(SR.forDeposits(g, w, [REF], hand, { next: 1 }).items[0].next, [tid(81)]);
});

test('forDeposits: past the limit the rest are counted, a transaction that is the only starting point is left out, and a name is optional', () => {
  const sweeps = [6, 7, 8].map((n) => tx(n, [[2, 0, 'a', 30000]], [['exch', 29000]]));
  const g = build([t1, t2, sweep, t82].concat(sweeps), { 1: [sp(2), open], 2: [sp(5, 0), open] }), w = ledger(g);
  const hand = [5, 6, 7, 8].map((n) => ({ dir: 'deposit', txid: tid(n), service: 'S' + n }));
  const two = SR.forDeposits(g, w, [REF], hand, { limit: 2 });
  assert.deepEqual([two.items.map((x) => x.txid), two.more], [[tid(5), tid(6)], 2], 'the first two in the order given, and two more counted');
  assert.equal(SR.forDeposits(g, w, [REF], hand, {}).items.length, 4, 'the default limit is above four');
  assert.equal(SR.forDeposits(g, w, [ID.tx(tid(5))], [{ dir: 'deposit', txid: tid(5), service: 'S' }]), null, 'measured from itself it says nothing');
  const both = SR.forDeposits(g, w, [ID.tx(tid(5)), REF], [{ dir: 'deposit', txid: tid(5), service: 'S' }]);
  assert.equal(both.items.length, 1, 'with another starting point it is measured from both');
  assert.deepEqual(both.starts, [ID.tx(tid(5)), REF], 'without a name function the ids themselves');
});

test('forDeposits: the limit is twelve by default', () => {
  const txs = [t1, t2];
  for (let n = 100; n < 115; n++) txs.push(tx(n, [[2, 0, 'a', 30000]], [['exch', 29000]]));
  const g = build(txs, { 1: [sp(2), open], 2: [sp(5, 0), open] }), w = ledger(g);
  const r = SR.forDeposits(g, w, [REF], Array.from({ length: 15 }, (_, i) => ({ dir: 'deposit', txid: tid(100 + i), service: 'S' })));
  assert.deepEqual([r.items.length, r.more], [12, 3]);
});

test('forReport: how many transactions the frontier holds is not how many coins, and what is missing, cut or not adding up is kept', () => {
  const two = tx(5, [[2, 0, 'a', 30000], [81, 0, 'x1', 50000], [81, 1, 'x3', 20000]], [['exch', 99000]]);        // two coins made by the same transaction that is not loaded
  const g = build([t1, t2, two], { 1: [sp(2), open], 2: [sp(5, 0), open] }), r = sourcesOf(g, 5), f = SR.forReport(r);
  assert.deepEqual([f.frontier.txs, f.frontier.coins, f.frontier.sats], [1, 2, 70000], 'one transaction to load, for two coins');
  assert.equal(SR.forReport(sourcesOf(g, 5, { maxTx: 1 })).cut, SR.of(g, tid(5), { share: ledger(g).shareOf, maxTx: 1 }).cut);
  const cutRes = SR.of(build([t1, t2, sweep, t82], spends), tid(5), { share: ledger(build([t1, t2, sweep, t82], spends)).shareOf, maxTx: 1 });
  assert.equal(cutRes.cut, true); assert.equal(SR.forReport(cutRes).cut, true, 'the search stopped at its bound, and the report says so');
  assert.equal(SR.forReport(r).cut, false);
  const part = build([t1, t2, sweep, t82], spends); part.removeEdge('in:' + tid(5) + ':2'); part.refreshDerived();
  const fp = SR.forReport(sourcesOf(part, 5));
  assert.deepEqual([fp.missing.count, fp.missing.sats, fp.shown, fp.nIn], [1, 40000, 2, 3], 'an input the graph does not hold');
  const off = build([t1, t2, sweep, t82], spends); off.nodes.get(ID.tx(tid(5))).valueIn = 100000;
  const fo = SR.forReport(sourcesOf(off, 5));
  assert.equal(fo.closes, false, 'what the groups add up to is more than went in: said, not hidden');
  assert.equal(SR.forReport(sourcesOf(build([t1, t2, sweep, t82], spends), 5)).closes, true);
});

test('forDeposits: a transaction none of whose inputs the graph holds has nothing to sort and is left out', () => {
  const g = build([t1, t2, sweep, t82], spends), w = ledger(g);
  ['0', '1', '2'].forEach((i) => g.removeEdge('in:' + tid(5) + ':' + i)); g.refreshDerived();
  assert.equal(SR.of(g, tid(5), { share: w.shareOf }).shown, 0);
  assert.equal(SR.forDeposits(g, w, [REF], [{ dir: 'deposit', txid: tid(5), service: 'S' }]), null);
});

// A chain of loaded transactions behind a coin: each one spends the one before it together with 5,000 sat of somebody else's (so no transaction in it is made only of the reference's coins), and the
// first spends the case's coin a, which has a name: the ledger followed the coin up to it (a coin of the reference) and does not follow what it spent.
function chain(n) {
  const named = (id) => (id === ID.addr(adr('a')) ? 'Customer' : null), txs = [t1, t2];
  let prev = ['a', 2, 30000];
  for (let i = 1; i <= n; i++) {
    const who = 'c' + i, value = prev[2] + 5000 - 100;
    txs.push(tx(100 + i, [[prev[1], 0, prev[0], prev[2]], [140 + i, 0, 'z' + i, 5000]], [[who, value]]));      // the extra input comes from a transaction that is not loaded
    prev = [who, 100 + i, value];
  }
  txs.push(tx(150, [[prev[1], 0, prev[0], prev[2]]], [['exch', prev[2] - 100]]));
  const spends = { 1: [sp(2), open], 2: [sp(101, 0), open] };
  const g = build(txs, spends), w = ledger(g, { stop: named });
  return { g: g, w: w, top: tid(150) };
}

test('sources: a coin behind a long chain is found when the search goes back far enough, as the starting point\'s money (the depth was once 3 and said "none found")', () => {
  const { g, w, top } = chain(7);                                                // seven transactions between the case\'s coin and the deposit
  const r = SR.of(g, top, { share: w.shareOf }), c = r.inputs[0];
  assert.equal(SR.DEPTH, 12);
  assert.deepEqual([c.status, c.lo, c.hi, c.reached, c.deeper, r.looked.count, r.looked.deeper], ['mixed', 0, 30000 + 7 * 4900, true, false, 0, 0], 'a coin of the reference lies seven steps back: it can hold it');
  const short = SR.of(g, top, { share: w.shareOf, depth: 3 }), s = short.inputs[0];
  assert.deepEqual([s.status, s.deeper, short.looked.count, short.looked.deeper, short.depth], ['looked', true, 1, 1, 3], 'three steps are not far enough, and the input says the search stopped short');
  const said = SR.lines(short).join('\n');
  assert.match(said, /Looked at, no coin of the starting point found within 3 steps back: 1 input, .* BTC\. For 1 of them the loaded transactions go on further back than that: the search stopped there, not at the end of what is loaded\./);
  assert.equal(SR.of(g, top, { share: w.shareOf, depth: 7 }).inputs[0].status, 'mixed', 'seven steps reach it');
  assert.equal(SR.of(g, top, { share: w.shareOf, depth: 6 }).inputs[0].status, 'looked', 'six steps do not');
});

test('sources: an input whose chain really ends is not said to have stopped short, even at the depth', () => {
  const { g, w, top } = chain(2);
  assert.equal(SR.of(g, top, { share: w.shareOf, depth: 1 }).inputs[0].deeper, true, 'transaction 101 lies beyond one step and has inputs of its own');
  const done = SR.of(g, top, { share: w.shareOf, depth: 1 + 2 + 1 }).inputs[0];
  assert.deepEqual([done.status, done.deeper], ['mixed', false]);
  // the end of the chain is a coinbase transaction: nothing lies further back, so a search that stops at it has not stopped short
  const cb = tx(30, [], [['m', 5000000]], { fee: 0, vin: [{ txid: '00'.repeat(32), vout: 4294967295, sequence: 4294967295, is_coinbase: true }] });
  const mid = tx(31, [[30, 0, 'm', 5000000]], [['n', 4999000]]), top2 = tx(32, [[31, 0, 'n', 4999000]], [['exch', 4998000]]);
  const g2 = build([cb, mid, top2], {});
  const r2 = SR.of(g2, tid(32), { share: () => null, depth: 1 });
  assert.deepEqual([r2.inputs[0].status, r2.inputs[0].deeper, r2.looked.deeper], ['looked', false, 0], 'a coinbase has no inputs: nothing was left unsearched');
  // a transaction that two paths lead back to is searched once: the second path ending at the depth does not mean something lay beyond it
  const a = tx(60, [[91, 0, 'u1', 45000]], [['p', 20000], ['p2', 20000]]), b = tx(61, [[60, 0, 'p', 20000]], [['q', 19000]]), c = tx(62, [[60, 1, 'p2', 20000], [61, 0, 'q', 19000]], [['r', 38000]]);
  const g3 = build([a, b, c, tx(63, [[62, 0, 'r', 38000]], [['exch', 37000]])], {});
  const r3 = SR.of(g3, tid(63), { share: () => null, depth: 2 });
  assert.deepEqual([r3.inputs[0].status, r3.inputs[0].deeper, r3.inputs[0].openBelow], ['looked', false, 1], 'everything loaded behind it was searched, and one coin behind that is not loaded');
});

test('sources: when the bound on visited transactions stops a search, the input it did not finish says so', () => {
  const { g, w, top } = chain(7);
  const r = SR.of(g, top, { share: w.shareOf, maxTx: 2 });
  assert.deepEqual([r.cut, r.inputs[0].status, r.inputs[0].deeper, r.looked.deeper], [true, 'looked', true, 1]);
});

test('sources: the csv and the report data carry the same note', () => {
  const { g, w, top } = chain(7), r = SR.of(g, top, { share: w.shareOf, depth: 3 });
  const lines = SR.csv(r).split('\r\n');
  assert.deepEqual([lines[0].split(',').pop(), lines[1].split(',').pop()], ['loaded_further_back_than_searched', '1']);
  const f = SR.forReport(r);
  assert.equal(f.looked.deeper, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(f)), f, 'plain data');
  assert.equal(SR.forReport(SR.of(g, top, { share: w.shareOf })).looked.deeper, 0);
});

test('forDeposits: a depth can be given, and every deposit is searched to it', () => {
  const { g, w, top } = chain(7);
  const hand = [{ dir: 'deposit', txid: top, service: 'Exchange' }];
  const dflt = SR.forDeposits(g, w, [REF], hand, {}), short = SR.forDeposits(g, w, [REF], hand, { depth: 3 });
  assert.deepEqual([dflt.items[0].depth, dflt.items[0].looked.count, dflt.items[0].looked.deeper], [12, 0, 0]);
  assert.deepEqual([short.items[0].depth, short.items[0].looked.count, short.items[0].looked.deeper], [3, 1, 1]);
});
