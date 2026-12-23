'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Graph, ID } = require('../public/js/hopline-model.js');
const WN = require('../public/js/hopline-whatsnew.js');

const tid = (n) => n.toString(16).padStart(64, '0');
const adr = (name) => 'bc1q' + name.padEnd(20, 'x');
const A = (name) => ID.addr(adr(name));
const T = (n) => ID.tx(tid(n));
const T0 = 1700000000;
// An Esplora-shaped transaction: ins [spentTxNumber, vout, wallet, value], outs [wallet, value]; `at` is seconds after T0; `over` replaces fields
function tx(n, ins, outs, at, over) {
  const vin = ins.map(([p, vout, who, value]) => ({ txid: tid(p), vout, sequence: 4294967293, is_coinbase: false, prevout: { scriptpubkey_address: adr(who), scriptpubkey_type: 'v0_p2wpkh', value } }));
  return Object.assign({ txid: tid(n), fee: 100, weight: 800, version: 2, locktime: 0, status: { confirmed: true, block_height: 1000 + Math.floor((at || 0) / 600), block_time: T0 + (at || 0) },
                         vin, vout: outs.map(([who, value]) => ({ scriptpubkey_address: adr(who), scriptpubkey_type: 'v0_p2wpkh', value })) }, over);
}
const unspent = (t) => t.vout.map(() => ({ spent: false }));
function build(txs, outspends) {
  const g = new Graph();
  txs.forEach((t) => g.addTx(t));
  txs.forEach((t) => { if (!outspends || outspends !== 'none') g.addOutspends(t.txid, unspent(t)); });
  g.refreshDerived();
  return g;
}
const names = { [A('hit')]: 'HitBTC' };
const opts = { name: (id) => names[id] || '', hub: (id) => id === A('hit') };

// The case before: a payment of 50000 to wallet "aa" and one of 40000 to wallet "bb", both unspent
const before = () => build([tx(1, [[200, 0, 'src', 100000]], [['aa', 50000], ['bb', 40000]], 0)]);
// the same, but nobody has asked whether its outputs are spent: no coin is known to be unspent
const beforeQuiet = () => build([tx(1, [[200, 0, 'src', 100000]], [['aa', 50000], ['bb', 40000]], 0)], 'none');

test('the same graph twice has nothing new', () => {
  const g = before(), r = WN.compare(WN.snapshot(g), g, opts);
  assert.equal(r.empty, true);
  assert.deepEqual(r.counts, { tx: 0, wallets: 0, moved: 0, trackedMoved: 0, restingMoved: 0, paid: 0, other: 0, spentOut: 0, holds: 0, confirmed: 0, times: 0, named: 0 });
  assert.equal(r.gone, 0);
  assert.ok(r.common > 0);
});

test('a new transaction that spends a wallet that was already here is moved money, with what went in and where it went', () => {
  const g = before(), snap = WN.snapshot(g, { label: 'the file of 17 December', at: 1 });
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], [['hit', 30000], ['chg', 19000]], 3600));
  g.addOutspends(tid(2), [{ spent: false }, { spent: false }]);
  const r = WN.compare(snap, g, opts);
  assert.equal(r.moved.length, 1);
  const m = r.moved[0];
  assert.equal(m.id, T(2));
  assert.equal(m.kind, 'moved');
  assert.equal(m.fromAmount, 50000);
  assert.deepEqual(m.from.map((x) => x.id), [A('aa')]);
  assert.deepEqual(m.service, ['HitBTC'], 'it paid a service wallet');
  assert.equal(m.spentCoins, 1, 'the coin of the first transaction that was not known to be spent');
  assert.equal(r.baseline.label, 'the file of 17 December');
  assert.deepEqual(r.counts.tx, 1);
  assert.deepEqual(r.newAddr.sort(), [A('chg'), A('hit')].sort());
  assert.equal(r.empty, false);
});

test('a transaction that only pays a wallet that was here is a payment, and one with nothing to do with it is other', () => {
  const g = before(), snap = WN.snapshot(g);
  g.addTx(tx(3, [[300, 0, 'zz', 70000]], [['bb', 60000], ['zzchg', 9000]], 100));
  g.addTx(tx(4, [[400, 0, 'yy', 5000]], [['yyout', 4000]], 200));
  const r = WN.compare(snap, g, opts);
  assert.deepEqual(r.paid.map((x) => x.id), [T(3)]);
  assert.equal(r.paid[0].toOldAmount, 60000, 'what went to the wallet that was here, not the change');
  assert.deepEqual(r.other.map((x) => x.id), [T(4)]);
  assert.equal(r.moved.length, 0);
});

test('a transaction that spends a wallet that was here and also pays one is moved, not paid', () => {
  const g = before(), snap = WN.snapshot(g);
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], [['bb', 49000]], 100));
  const r = WN.compare(snap, g, opts);
  assert.deepEqual(r.moved.map((x) => x.id), [T(2)]);
  assert.equal(r.paid.length, 0);
});

test('the wallets of the case come first: a tag, a starting point or the page\'s own test', () => {
  const g = beforeQuiet(), snap = WN.snapshot(g);
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], [['p1', 49000]], 100));    // earlier, wallet aa
  g.addTx(tx(3, [[1, 1, 'bb', 40000]], [['p2', 39000]], 200));    // later, wallet bb
  assert.deepEqual(WN.compare(snap, g, opts).moved.map((x) => x.id), [T(2), T(3)], 'by time when nothing is tracked');
  g.nodes.get(A('bb')).tag = 'THREAT';
  const r = WN.compare(snap, g, opts);
  assert.deepEqual(r.moved.map((x) => [x.id, x.tracked]), [[T(3), true], [T(2), false]]);
  assert.equal(r.counts.trackedMoved, 1);
  g.nodes.get(A('bb')).tag = '';
  assert.equal(WN.compare(snap, g, Object.assign({ starts: [A('aa')] }, opts)).moved[0].id, T(2), 'a starting point');
  assert.equal(WN.compare(snap, g, Object.assign({ tracked: (id) => id === A('bb') }, opts)).moved[0].id, T(3), 'the caller\'s own rule');
  ['WATCH', 'VICTIM'].forEach((t) => { g.nodes.get(A('bb')).tag = t; assert.equal(WN.compare(snap, g, opts).moved[0].id, T(3), t); });
  g.nodes.get(A('bb')).tag = 'EXCH';
  assert.equal(WN.compare(snap, g, opts).moved[0].id, T(2), 'an exchange tag is not one of the case\'s wallets');
});

test('a payment to a wallet of the case is tracked too', () => {
  const g = before(), snap = WN.snapshot(g);
  g.nodes.get(A('bb')).tag = 'THREAT';
  g.addTx(tx(3, [[300, 0, 'zz', 70000]], [['bb', 60000]], 100));
  g.addTx(tx(4, [[400, 0, 'yy', 70000]], [['aa', 60000]], 50));
  assert.deepEqual(WN.compare(snap, g, opts).paid.map((x) => [x.id, x.tracked]), [[T(3), true], [T(4), false]]);
});

test('a new wallet that holds coins known to be unspent is listed with what it holds; unknown is not unspent', () => {
  const g = before(), snap = WN.snapshot(g);
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], [['hit', 30000], ['chg', 19000]], 100));
  g.addOutspends(tid(2), [{ spent: false }, { spent: false }]);
  let r = WN.compare(snap, g, opts);
  assert.deepEqual(r.holds.map((x) => [x.id, x.amount]), [[A('hit'), 30000], [A('chg'), 19000]].sort((a, b) => b[1] - a[1]));
  assert.equal(r.holds[0].name, 'HitBTC');
  const g2 = before(), snap2 = WN.snapshot(g2);
  g2.addTx(tx(2, [[1, 0, 'aa', 50000]], [['hit', 30000], ['chg', 19000]], 100));        // spends not read
  assert.equal(WN.compare(snap2, g2, opts).holds.length, 0);
  const g3 = before(), snap3 = WN.snapshot(g3);
  g3.addTx(tx(2, [[1, 0, 'aa', 50000]], [['hit', 30000], ['chg', 19000]], 100));
  g3.addOutspends(tid(2), [{ spent: true, txid: tid(9), vin: 0, status: { confirmed: true, block_time: T0 + 5 } }, { spent: false }]);
  assert.deepEqual(WN.compare(snap3, g3, opts).holds.map((x) => x.id), [A('chg')], 'a spent output is not held');
});

test('a coin that was not known to be spent and now is, by a transaction that is not loaded, is listed apart', () => {
  const g = before(), snap = WN.snapshot(g);
  g.addOutspends(tid(1), [{ spent: true, txid: tid(9), vin: 3, status: { confirmed: true, block_time: T0 + 900 } }, { spent: false }]);
  const r = WN.compare(snap, g, opts);
  assert.equal(r.spentOut.length, 1);
  const s = r.spentOut[0];
  assert.deepEqual([s.txid, s.loaded, s.amount, s.coins, s.wallets, s.time], [tid(9), false, 50000, 1, [A('aa')], T0 + 900]);
  assert.equal(r.moved.length, 0, 'the spender is not loaded, so it is not a new transaction here');
  assert.equal(r.counts.tx, 0);
  assert.equal(r.empty, false, 'a coin spent is news');
});

test('a coin that was known to be spent before is not news, and a coin spent by a new transaction is counted on that transaction', () => {
  const g = build([tx(1, [[200, 0, 'src', 100000]], [['aa', 50000], ['bb', 40000]], 0)]);
  g.addOutspends(tid(1), [{ spent: true, txid: tid(8), vin: 0, status: { confirmed: true, block_time: T0 + 50 } }, { spent: false }]);
  const snap = WN.snapshot(g);
  g.addOutspends(tid(1), [{ spent: true, txid: tid(8), vin: 0, status: { confirmed: true, block_time: T0 + 50 } }, { spent: false }]);   // read again, same answer
  assert.equal(WN.compare(snap, g, opts).spentOut.length, 0);
  g.addTx(tx(2, [[1, 1, 'bb', 40000]], [['p', 39000]], 100));
  const r = WN.compare(snap, g, opts);
  assert.equal(r.spentOut.length, 0, 'the spender is a new transaction: it is in moved');
  assert.equal(r.moved[0].spentCoins, 1);
});

test('a coin whose spend was never read before and is read now counts as news, even when its spender was loaded before', () => {
  const g = build([tx(1, [[200, 0, 'src', 100000]], [['aa', 50000], ['bb', 40000]], 0), tx(2, [[1, 0, 'aa', 50000]], [['p', 49000]], 100)], 'none');
  g.addOutspends(tid(1), [{ spent: false }, { spent: false }]);                                  // the out edge was marked unspent although tx 2 spends it: a stale flag
  const snap = WN.snapshot(g);
  g.addOutspends(tid(1), [{ spent: true, txid: tid(2), vin: 0, status: { confirmed: true, block_time: T0 + 100 } }, { spent: false }]);
  const r = WN.compare(snap, g, opts);
  assert.equal(r.spentOut.length, 1);
  assert.equal(r.spentOut[0].loaded, true);
});

test('what confirmed, what got a first-seen time and what was named since are counted', () => {
  const g = before();
  g.addTx(tx(5, [[500, 0, 'q', 9000]], [['qo', 8000]], 0, { status: { confirmed: false } }));
  const seen = (n) => (n.ext && n.ext.t ? n.ext.t : null);
  const snap = WN.snapshot(g, { firstSeen: seen });
  g.addTx(tx(5, [[500, 0, 'q', 9000]], [['qo', 8000]], 0));
  g.nodes.get(T(1)).ext = { t: 123 };
  g.nodes.get(A('aa')).tag = 'THREAT';
  g.nodes.get(A('bb')).label = 'parked';
  const r = WN.compare(snap, g, Object.assign({ firstSeen: seen }, opts));
  assert.deepEqual(r.confirmed, [T(5)]);
  assert.deepEqual(r.times, [T(1)]);
  assert.deepEqual(r.named.map((x) => [x.id, x.tag, x.label, x.isNew]).sort(), [[A('aa'), 'THREAT', '', false], [A('bb'), '', 'parked', false]].sort());
  assert.equal(r.counts.confirmed + r.counts.times + r.counts.named, 4);
  assert.equal(r.empty, false);
});

test('a transaction that was only a stub before is new when loaded, not "confirmed since"', () => {
  const g = before(), snap = WN.snapshot(g);                                                                  // transaction 200 is in the graph as the stub that funded transaction 1
  assert.equal(g.nodes.get(T(200)).loaded, false);
  g.addTx(tx(200, [[201, 0, 'zz', 101000]], [['src', 100000]], -3600));
  const r = WN.compare(snap, g, opts);
  assert.deepEqual([r.confirmed, r.counts.confirmed, r.counts.tx], [[], 0, 1], 'it was not unconfirmed: nobody knew');
});

test('the vertices both states hold are counted: transactions and wallets', () => {
  const g = before(), r = WN.compare(WN.snapshot(g), g, opts);
  const txs = Array.from(g.nodes.values()).filter((n) => n.type === 'tx').length, wallets = Array.from(g.nodes.values()).filter((n) => n.type === 'addr').length;
  assert.equal(r.common, txs + wallets);
  assert.ok(txs >= 2 && wallets >= 3);
});

test('a tag that did not change is not news, and a removed tag is not listed', () => {
  const g = before();
  g.nodes.get(A('aa')).tag = 'THREAT'; g.nodes.get(A('bb')).label = 'old';
  const snap = WN.snapshot(g);
  g.nodes.get(A('bb')).label = '';
  const r = WN.compare(snap, g, opts);
  assert.equal(r.named.length, 0);
  assert.equal(r.empty, true);
});

test('vertices of the earlier state that are not here are counted, and nothing in common is said', () => {
  const g = before(), snap = WN.snapshot(g);
  const other = build([tx(7, [[700, 0, 'mm', 20000]], [['nn', 10000]], 0)]);
  const r = WN.compare(snap, other, opts);
  assert.equal(r.common, 0);
  assert.ok(r.gone >= 4);
  assert.match(WN.text(r)[1], /Nothing in common/);
  assert.equal(WN.compare(snap, g, opts).gone, 0);
});

test('a transaction with only some of its inputs on the canvas says so', () => {
  const g = before(), snap = WN.snapshot(g);
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], [['hit', 40000]], 100));
  g.nodes.get(T(2)).nIn = 265;
  const r = WN.compare(snap, g, opts);
  assert.equal(r.moved[0].nIn, 265);
  assert.equal(r.moved[0].inHave, 1);
  assert.match(WN.lineOf(r.moved[0]), /only 1 of its 265 inputs are loaded/);
});

test('the outputs kept on a row are the biggest, and the count is whole', () => {
  const g = before(), snap = WN.snapshot(g);
  const outs = []; for (let i = 0; i < 30; i++) outs.push(['w' + String(i).padStart(2, '0'), 1000 + i]);
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], outs, 100));
  const m = WN.compare(snap, g, opts).moved[0];
  assert.equal(m.toCount, 30);
  assert.equal(m.to.length, 20);
  assert.equal(m.to[0].amount, 1029);
  assert.equal(m.toAmount, outs.reduce((s, o) => s + o[1], 0));
});

test('a snapshot is a copy: changing the graph afterwards does not change it, and comparing changes nothing', () => {
  const g = before(), snap = WN.snapshot(g);
  const n = snap.tx.size, a = snap.addr.size;
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], [['p', 49000]], 100));
  assert.equal(snap.tx.size, n);
  assert.equal(snap.addr.size, a);
  const nodes = g.nodes.size, edges = g.edges.size, json = JSON.stringify(g.toData());
  WN.compare(snap, g, opts);
  WN.text(WN.compare(snap, g, opts)); WN.csv(WN.compare(snap, g, opts));
  assert.equal(g.nodes.size, nodes); assert.equal(g.edges.size, edges); assert.equal(JSON.stringify(g.toData()), json);
});

test('the words: one line for each row, in UTC, with names where there are some', () => {
  const g = before(), snap = WN.snapshot(g);
  g.nodes.get(A('aa')).tag = 'THREAT';
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], [['hit', 30000], ['chg', 19000]], 3600));
  g.addTx(tx(3, [[300, 0, 'zz', 70000]], [['bb', 60000]], 7200));
  const r = WN.compare(snap, g, opts), lines = WN.text(r);
  assert.match(lines[0], /^New since the earlier state: 2 transactions, 3 wallets$/);
  assert.ok(lines.includes('Money moved from wallets that were already here (1)'));
  assert.ok(lines.some((l) => l.includes('2023-11-14 23:13 UTC') && l.includes('0.0005 BTC from THREAT bc1qaaxx…xxxx') && l.includes('to HitBTC')), lines.join('\n'));
  assert.ok(lines.some((l) => l.includes('0.0006 BTC to bc1qbbxx…xxxx')), lines.join('\n'));
  assert.equal(WN.btc(100000000), '1');
  assert.equal(WN.btc(1), '0.00000001');
  assert.equal(WN.btc(0), '0');
  assert.equal(WN.btc(-150000000), '-1.5');
});

test('the CSV has a header, one row for each entry, and a cell that starts like a formula gets a quote', () => {
  const g = before(), snap = WN.snapshot(g);
  g.nodes.get(A('aa')).label = '=HYPERLINK("http://x")';
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], [['hit', 30000]], 100));
  g.addTx(tx(3, [[300, 0, 'zz', 70000]], [['bb', 60000]], 200));
  const out = WN.csv(WN.compare(snap, g, Object.assign({}, opts, { name: (id) => (g.nodes.get(id) && g.nodes.get(id).label) || names[id] || '' })));
  const rows = out.trim().split('\r\n');
  assert.equal(rows[0], 'group,time_utc,txid,wallets_before,amount_btc,to,tracked,note');
  assert.equal(rows.length, 3, 'the header, one moved and one paid (no spends were read, so no wallet is known to hold anything)');
  assert.match(out, /'=HYPERLINK/);
  assert.ok(!/(^|,)=HYPERLINK/.test(out), 'no cell begins with =');
  assert.match(out, /moved,2023-11-14 22:15 UTC,0{63}2,/);
});

test('the short form of a row: who to whom for moved money, who was paid for a payment, and the amount that matters for each', () => {
  const g = before(), snap = WN.snapshot(g);
  g.nodes.get(A('aa')).tag = 'THREAT';
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], [['hit', 30000], ['chg', 19000]], 100));
  g.addTx(tx(3, [[300, 0, 'zz', 70000]], [['bb', 60000], ['zzchg', 9000]], 200));
  g.addTx(tx(4, [[400, 0, 'yy', 5000]], [['yyout', 4000]], 300));
  const r = WN.compare(snap, g, opts);
  assert.deepEqual(WN.brief(r.moved[0]), { text: 'THREAT bc1qaaxx…xxxx → HitBTC', amount: '0.0005 BTC' });
  assert.deepEqual(WN.brief(r.paid[0]), { text: '→ bc1qbbxx…xxxx', amount: '0.0006 BTC' });
  assert.deepEqual(WN.brief(r.other[0]), { text: 'tx 000000…0004 → bc1qyyou…xxxx', amount: '0.00004 BTC' });
});

test('a transaction that was only a name on an edge before and is loaded now is new, and one that was loaded already is not', () => {
  const g = before();
  assert.equal(g.nodes.get(T(200)).loaded, false, 'the funding transaction is a stub');
  const snap = WN.snapshot(g);
  g.addTx(tx(200, [[500, 0, 'q', 120000]], [['src', 100000]], -600));
  const r = WN.compare(snap, g, opts);
  assert.ok(r.newTx.includes(T(200)));
  assert.ok(!r.newTx.includes(T(1)));
  assert.equal(r.counts.tx, 1);
});

test('money that was resting and moved comes first, says so, and is counted apart from a coin nobody had asked about', () => {
  const g = build([tx(1, [[200, 0, 'src', 100000]], [['aa', 50000], ['bb', 40000]], 0)], 'none');
  g.addOutspends(tid(1), [{ spent: false }, { spent: false }]); delete g.edges.get(ID.edgeOut(tid(1), 1)).spent;                                            // the first coin was known unspent, the second was never asked
  const snap = WN.snapshot(g);
  g.addTx(tx(2, [[1, 1, 'bb', 40000]], [['p', 39000]], 100));                                        // earlier, an unknown coin
  g.addTx(tx(3, [[1, 0, 'aa', 50000]], [['q', 49000]], 200));                                        // later, a coin that was resting
  const r = WN.compare(snap, g, opts);
  assert.deepEqual(r.moved.map((x) => [x.id, x.restingCoins, x.spentCoins, x.restingAmount]), [[T(3), 1, 1, 50000], [T(2), 0, 1, 0]]);
  assert.equal(r.counts.restingMoved, 1);
  assert.equal(r.counts.trackedMoved, 0, 'nothing is tagged: resting is a different thing from a wallet of the case');
  assert.match(WN.lineOf(r.moved[0]), /it spent a coin that was unspent in the earlier state/);
  assert.ok(!/unspent in the earlier state/.test(WN.lineOf(r.moved[1])));
  assert.match(WN.csv(r), /moved,[^\r\n]*,spent 1 coins unspent in the earlier state\r\n/);
});

test('coins that were resting and are spent by a transaction that is not loaded come first among the spends, and say how many were resting', () => {
  const g = build([tx(1, [[200, 0, 'src', 100000]], [['aa', 50000], ['bb', 40000]], 0)], 'none');
  g.addOutspends(tid(1), [{ spent: false }, { spent: false }]); delete g.edges.get(ID.edgeOut(tid(1), 1)).spent;
  const snap = WN.snapshot(g);
  g.addOutspends(tid(1), [{ spent: true, txid: tid(9), vin: 0, status: { confirmed: true, block_time: T0 + 900 } }, { spent: true, txid: tid(8), vin: 0, status: { confirmed: true, block_time: T0 + 100 } }]);
  const r = WN.compare(snap, g, opts);
  assert.deepEqual(r.spentOut.map((x) => [x.txid, x.restingCoins, x.coins]), [[tid(9), 1, 1], [tid(8), 0, 1]]);
  assert.match(WN.spentLine(r.spentOut[0]), /they were unspent in the earlier state/);
  assert.ok(!/unspent in the earlier state/.test(WN.spentLine(r.spentOut[1])));
  assert.equal(r.counts.restingMoved, 1);
  assert.match(WN.csv(r), /spent,[^\r\n]*,1 of 1 coins unspent in the earlier state; spending transaction not loaded\r\n/);
});

test('forReport: the groups with whole addresses, the time and the transaction apart from the words, and the counts whole', () => {
  const g = before(), snap = WN.snapshot(g, { label: 'the file made 2026-12-18 10:00', at: 7 });
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], [['hit', 30000], ['chg', 19000]], 3600));
  g.addOutspends(tid(2), [{ spent: false }, { spent: false }]);
  g.addTx(tx(3, [[300, 0, 'zz', 70000]], [['bb', 60000], ['zzchg', 9000]], 100));
  const res = WN.compare(snap, g, opts), f = WN.forReport(res);
  assert.deepEqual(JSON.parse(JSON.stringify(f)), f, 'plain data: nothing that is not JSON');
  assert.deepEqual([f.label, f.at, f.nodes, f.common > 0, f.empty], ['the file made 2026-12-18 10:00', 7, snap.nodes, true, false]);
  assert.deepEqual(f.counts, res.counts);
  assert.deepEqual(f.groups.map((x) => [x.key, x.total, x.more, x.rows.length]), [['moved', 1, 0, 1], ['paid', 1, 0, 1], ['holds', 2, 0, 2]]);
  const moved = f.groups.find((x) => x.key === 'moved').rows[0];
  assert.equal(moved.txid, tid(2));
  assert.equal(moved.time, WN.utc(T0 + 3600));
  assert.ok(moved.text.includes(adr('aa')) && moved.text.includes('HitBTC') && !moved.text.includes(tid(2).slice(0, 8)) && !/UTC/.test(moved.text), 'the whole address, the service, and neither the time nor the transaction in the words');
  const hold = f.groups.find((x) => x.key === 'holds').rows[0];
  assert.deepEqual([hold.time, hold.txid], ['', ''], 'a wallet has no time or transaction of its own');
  assert.ok(hold.text.includes('bc1q') && hold.text.split('bc1q')[1].length >= 20, 'whole wallet address');
});

test('forReport: a long group is cut to the first rows and says how many were left out; the names count the ones past the cap too', () => {
  const g = before(), snap = WN.snapshot(g);
  for (let i = 0; i < 7; i++) g.addTx(tx(10 + i, [[500 + i, 0, 'p' + i, 9000]], [['aa', 8000 - i]], 100 * (i + 1)));
  const r = WN.compare(snap, g, opts), f = WN.forReport(r, { cap: 3 });
  const paid = f.groups.find((x) => x.key === 'paid');
  assert.deepEqual([paid.total, paid.more, paid.rows.length], [7, 4, 3]);
  assert.deepEqual(paid.rows.map((x) => x.txid), r.paid.slice(0, 3).map((x) => x.txid), 'the first rows in the order of the page');
  const gn = before();
  Array.from(gn.nodes.values()).filter((n) => n.type === 'addr').forEach((n, i) => { n.tag = i % 2 ? 'WATCH' : 'THREAT'; });
  const s2 = WN.snapshot(gn);
  const named = WN.forReport(WN.compare(s2, gn, opts), {});
  assert.equal(named.empty, true);
  assert.equal(named.groups.length, 0, 'a tag that was there before is not new');
  gn.nodes.get(A('aa')).label = 'Mine'; gn.nodes.get(A('bb')).tag = 'VICTIM';
  const f2 = WN.forReport(WN.compare(s2, gn, opts)), nm = f2.groups.find((x) => x.key === 'named');
  assert.equal(nm.total, 2);
  assert.ok(nm.rows.every((x) => /\(was (THREAT|WATCH)\)/.test(x.text) && !x.time && !x.txid), 'what it was before is said, and a wallet has no time or transaction');
  assert.ok(nm.rows.some((x) => x.text.startsWith(adr('aa') + ': ') && x.text.includes('Mine')), 'the whole address starts the line');
});

test('forReport: forty rows of a group by default, and the rest are counted', () => {
  const g = before(), snap = WN.snapshot(g);
  for (let i = 0; i < 45; i++) g.addTx(tx(1000 + i, [[2000 + i, 0, 'q' + i, 9000]], [['aa', 8000]], 100 + i));
  const f = WN.forReport(WN.compare(snap, g, opts)), paid = f.groups.find((x) => x.key === 'paid');
  assert.deepEqual([paid.total, paid.rows.length, paid.more], [45, 40, 5]);
  assert.deepEqual(WN.forReport(WN.compare(snap, g, opts), { cap: 0 }).groups.find((x) => x.key === 'paid').rows, [], 'a cap of nothing lists nothing and still counts');
});

test('forReport: nothing new is said as such, with the confirmed and first-seen counts', () => {
  const g = before(), snap = WN.snapshot(g, { label: 'x' }), f = WN.forReport(WN.compare(snap, g, opts));
  assert.deepEqual([f.empty, f.groups.length, f.confirmed, f.times], [true, 0, 0, 0]);
  const g2 = new Graph(); g2.addTx(tx(1, [[200, 0, 'src', 100000]], [['aa', 50000]], 0, { status: { confirmed: false } })); g2.refreshDerived();
  const s2 = WN.snapshot(g2, { label: 'y' });
  g2.nodes.get(T(1)).confirmed = true;
  const f2 = WN.forReport(WN.compare(s2, g2, opts));
  assert.equal(f2.confirmed, 1);
});

test('lineOf and spentLine: bare leaves out the time and the transaction, full writes whole addresses, and the plain call is unchanged', () => {
  const g = before(), snap = WN.snapshot(g);
  g.addTx(tx(2, [[1, 0, 'aa', 50000]], [['hit', 30000], ['chg', 19000]], 3600));
  const r = WN.compare(snap, g, opts), row = r.moved[0], plain = WN.lineOf(row);
  assert.ok(plain.startsWith(WN.utc(row.time) + ' · tx ' + WN.shortId(row.txid, 8)), 'the page\'s line starts as it did');
  assert.ok(!plain.includes(adr('aa')), 'the page shortens the address');
  const bare = WN.lineOf(row, { bare: true, full: true });
  assert.ok(bare.startsWith('0.0005 BTC from ' + adr('aa')) && !bare.includes('UTC') && !bare.includes(' tx '));
  assert.equal(WN.lineOf(row, { bare: true }).includes(adr('aa')), false, 'bare alone still shortens');
  const sp = { time: T0, txid: tid(9), loaded: false, wallets: [A('aa')], names: [''], amount: 5000, coins: 1, restingCoins: 1 };
  assert.ok(WN.spentLine(sp).includes('spent in tx ' + WN.shortId(tid(9), 8)) && WN.spentLine(sp).startsWith(WN.utc(T0)));
  const sb = WN.spentLine(sp, { bare: true, full: true });
  assert.equal(sb, '0.00005 BTC (1 coin) of ' + adr('aa') + ' spent (not loaded) · they were unspent in the earlier state');
  assert.ok(WN.holdLine({ id: A('aa'), amount: 5000, name: '', tag: '' }, { full: true }).includes(adr('aa')));
});

test('forReport: more names than the page keeps are counted in the total, and first-seen times are counted', () => {
  const g = new Graph(); g.addTx(tx(1, [[200, 0, 'src', 100000]], [['aa', 50000]], 0)); g.refreshDerived();
  const snap = WN.snapshot(g, { firstSeen: () => null });
  for (let i = 0; i < 205; i++) { const id = ID.addr(adr('w' + i)); g.upsertNode({ id, type: 'addr', address: adr('w' + i), tag: 'WATCH' }); }
  const r = WN.compare(snap, g, Object.assign({ firstSeen: (n) => (n.loaded ? 5 : null) }, opts)), f = WN.forReport(r), nm = f.groups.find((x) => x.key === 'named');
  assert.equal(r.named.length, 200); assert.equal(r.namedMore, 5);
  assert.deepEqual([nm.total, nm.rows.length, nm.more], [205, 40, 165], 'the five the page did not keep are counted too');
  assert.equal(f.times, 1, 'the one transaction that has a first-seen time now and had none');
});
