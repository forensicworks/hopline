'use strict';
// A service sweeping its deposit addresses (AN.sweepLike): the flag, the cluster it makes, the settings and the mark a link carries.
const test = require('node:test');
const assert = require('node:assert');
const { Graph, ID } = require('../public/js/hopline-model.js');
const An = require('../public/js/hopline-analysis.js');

const tid = (n) => ('0' + n.toString(16)).slice(-2).repeat(32);
const a = (name) => 'bc1q' + name.padEnd(20, 'x');
const IN = (txn, vout, addr, value) => ({ txid: tid(txn), vout, addr, value, type: 'v0_p2wpkh' });
const OUT = (addr, value) => ({ addr, value, type: 'v0_p2wpkh' });
function esplora(n, ins, outs) {
  return {
    txid: tid(n), fee: 200, weight: 800, status: { confirmed: true, block_height: 700000 + n, block_time: 1650000000 + n * 600 },
    vin: ins.map((i) => ({ txid: i.txid, vout: i.vout, is_coinbase: false, prevout: { scriptpubkey_address: i.addr, scriptpubkey_type: i.type, value: i.value } })),
    vout: outs.map((o) => ({ scriptpubkey_address: o.addr, scriptpubkey_type: o.type, value: o.value }))
  };
}
function add(g, n, ins, outs) { g.addTx(esplora(n, ins, outs)); return ID.tx(tid(n)); }
const deposits = (k, prefix) => Array.from({ length: k }, (_, i) => IN(100 + i, 0, a((prefix || 'dep') + i), 20000 + i * 137));
const total = (k) => Array.from({ length: k }, (_, i) => 20000 + i * 137).reduce((s, x) => s + x, 0) - 300;
/** Tell the graph how many transactions a wallet has (what a look-up of the wallet gives). */
function busy(g, addr, txCount) { g.addAddressStats(addr, { chain_stats: { tx_count: txCount, funded_txo_sum: 0, spent_txo_sum: 0 }, mempool_stats: { tx_count: 0 } }, { at: 1, source: 'test' }); }
const kinds = (fl) => fl.map((f) => f.kind + ':' + f.short);

test('sweepLike: many different input addresses into one wallet with a great many transactions is a sweep', () => {
  const g = new Graph(), hub = a('hub');
  const id = add(g, 1, deposits(44), [OUT(hub, total(44))]);
  assert.equal(An.sweepLike(An.txView(g, id)), null, 'the wallet it goes to is not known to be busy: only a consolidation');
  busy(g, hub, 14150);
  const s = An.sweepLike(An.txView(g, id));
  assert.deepEqual([s.inputs, s.addresses, s.to, s.why, s.txCount], [44, 44, hub, 'busy', 14150]);
  const f = An.classify(An.txView(g, id));
  assert.deepEqual(kinds(f), ['consolidation:SWEEP 44→1'], 'it is still the consolidation kind (one checkbox, one colour, the same counts)');
  assert.equal(f[0].sweep, true); assert.equal(f[0].color, An.COLORS.consolidation);
  assert.match(f[0].title, /service sweeping its deposit addresses: 44 inputs from 44 different addresses into one wallet that has 14,150 transactions/);
  assert.match(f[0].title, /not linked by it/); assert.match(f[0].title, /A guess/); assert.match(f[0].title, /own coins/);
});

test('sweepLike: the wallet it goes to may instead be named a service, and then its transaction count does not matter', () => {
  const g = new Graph(), hub = a('named');
  const id = add(g, 1, deposits(12), [OUT(hub, total(12))]);
  assert.equal(An.sweepLike(An.txView(g, id), { service: (x) => x === a('other') }), null);
  const s = An.sweepLike(An.txView(g, id), { service: (x) => x === hub });
  assert.equal(s.why, 'service'); assert.equal(s.txCount, null);
  assert.match(An.classify(An.txView(g, id), { service: (x) => x === hub })[0].title, /a list or a tag names as a service/);
});

test('sweepLike: what keeps an ordinary consolidation, a batch or a CoinJoin from being called a sweep', () => {
  const g = new Graph(), hub = a('hub'); busy(g, hub, 5000);
  const opts = {};
  assert.equal(An.sweepLike(An.txView(g, add(g, 1, deposits(9), [OUT(hub, total(9))])), opts), null, 'fewer than 10 inputs');
  assert.equal(An.sweepLike(An.txView(g, add(g, 2, deposits(20), [OUT(hub, total(20) - 5000), OUT(a('chg'), 4000)])), opts), null, 'two outputs: a payment and change, not a sweep');
  const same = Array.from({ length: 20 }, (_, i) => IN(100 + i, 0, a('dep' + (i % 4)), 20000));                // the same four addresses over and over: not deposit addresses used once
  assert.equal(An.sweepLike(An.txView(g, add(g, 3, same, [OUT(hub, 399000)])), opts), null, 'inputs from few addresses');
  const small = a('small'); busy(g, small, 499);
  assert.equal(An.sweepLike(An.txView(g, add(g, 4, deposits(20), [OUT(small, total(20))])), opts), null, 'a wallet with 499 transactions is under the line');
  const cj = Array.from({ length: 12 }, (_, i) => IN(100 + i, 0, a('cj' + i), 1000000));
  assert.equal(An.sweepLike(An.txView(g, add(g, 5, cj, [...Array.from({ length: 12 }, (_, i) => OUT(a('e' + i), 990000))])), opts), null, 'a CoinJoin-like has many outputs, so it is never a sweep');
  assert.deepEqual(kinds(An.classify(An.txView(g, add(g, 6, deposits(9), [OUT(hub, total(9))])))), ['consolidation:CONSOL 9→1'], 'it stays a consolidation');
});

test('sweepLike: the lines can be moved, and the transaction must be complete', () => {
  const g = new Graph(), hub = a('hub'); busy(g, hub, 300);
  const id = add(g, 1, deposits(6), [OUT(hub, total(6))]);
  assert.equal(An.sweepLike(An.txView(g, id)), null);
  assert.equal(An.sweepLike(An.txView(g, id), { sweep: { minIn: 5, hubTx: 300 } }).inputs, 6);
  assert.equal(An.sweepLike(An.txView(g, id), { sweep: { minIn: 5, hubTx: 301 } }), null);
  assert.equal(An.sweepLike(null), null);
  const big = add(g, 2, deposits(14), [OUT(hub, total(14))]); busy(g, hub, 9000);
  assert.equal(An.sweepLike(An.txView(g, big)).inputs, 14);
  g.removeEdge(An.txView(g, big).inputs[0].edgeId);                                       // an input line missing: a partial import
  const v = An.txView(g, big);
  assert.equal(v.complete, false); assert.equal(An.sweepLike(v), null, 'nothing is concluded from a partial transaction');
});

test('clusters: a sweep still links its input addresses, and the cluster says it is a service\'s', () => {
  const g = new Graph(), hub = a('hub'); busy(g, hub, 14150);
  const sweep = add(g, 1, deposits(15), [OUT(hub, total(15))]);
  add(g, 2, [IN(90, 0, a('P'), 1000), IN(91, 0, a('Q'), 1000)], [OUT(a('x'), 1800)]);
  const r = An.clusters(g);
  assert.equal(r.list.length, 2); assert.equal(r.skipped.coinjoin, 0); assert.equal(r.skipped.excluded, 0);
  const big = r.list[0], small = r.list[1];
  assert.equal(big.size, 15); assert.equal(big.service, true); assert.deepEqual(big.sweeps, [tid(1)]); assert.deepEqual(big.txs, [tid(1)]);
  assert.equal(small.service, false); assert.deepEqual(small.sweeps, []);
  assert.ok(g.nodes.get(sweep));
  // a cluster with no sweep says so too, and the sweep is not one when the wallet it goes to is not busy
  const g2 = new Graph(); add(g2, 1, deposits(15), [OUT(hub, total(15))]);
  assert.equal(An.clusters(g2).list[0].service, false);
});

test('clusters: names still spread inside a sweep (an exchange sweeping its deposit addresses into its own named wallet)', () => {
  const g = new Graph(), hub = a('hub'); busy(g, hub, 14150);
  const ins = deposits(12); ins[0] = IN(100, 0, a('exchange-hot'), 900000);
  add(g, 1, ins, [OUT(hub, 1000000)]);
  const cl = An.clusters(g), names = (id) => (id === ID.addr(a('exchange-hot')) ? 'Some Exchange' : null);
  const s = An.suggestNames(g, cl, names);
  assert.equal(s.suggestions.length, 1); assert.equal(s.suggestions[0].name, 'Some Exchange'); assert.equal(s.suggestions[0].addrs.length, 11);
});

test('analyse: the sweep counts as a consolidation in the totals and the detections', () => {
  const g = new Graph(), hub = a('hub'); busy(g, hub, 14150);
  const id = add(g, 1, deposits(30), [OUT(hub, total(30))]);
  const r = An.analyse(g, {});
  assert.deepEqual(kinds(r.tx.get(id).flags), ['consolidation:SWEEP 30→1']);
  assert.equal(r.counts.flagged, 1);
  assert.equal(r.clusters.list[0].service, true);
});

test('carriedFlags: a sweep a link carried is shown as the sender\'s mark and as a sweep, nothing else gets in', () => {
  const f = An.carriedFlags(['SWEEP 92→1', 'CONSOL 6→1', 'SWEEP 92→2', 'SWEEP x→1', 'sweep 5→1']);
  assert.deepEqual(f.map((x) => x.short), ['SWEEP 92→1', 'CONSOL 6→1']);
  assert.equal(f[0].kind, 'consolidation'); assert.equal(f[0].carried, true);
  assert.match(f[0].title, /service sweep/); assert.match(f[1].title, /a consolidation/);
});

// ---- what the report and the assistant's evidence say about it ------------------------------------------
const RP = require('../public/js/hopline-report.js');
const As = require('../public/js/hopline-assist.js');

function sweepScene() {
  const g = new Graph(), hub = a('hub'); busy(g, hub, 14150);
  const sweep = add(g, 1, deposits(15), [OUT(hub, total(15))]);
  add(g, 2, [IN(90, 0, a('P'), 1000), IN(91, 0, a('Q'), 1000)], [OUT(a('x'), 1800)]);
  g.nodes.get(sweep).source = 'https://mempool.space/api';
  g.nodes.get(ID.tx(tid(2))).source = 'https://mempool.space/api';
  return { g, an: An.analyse(g, {}), sweep };
}

test('analysisFor: the sweep mark and the cluster\'s service mark reach the report, cut to what is in it', () => {
  const s = sweepScene(), all = RP.analysisFor(s.an, () => true);
  assert.equal(all.tx[s.sweep].flags[0].sweep, true); assert.equal(all.tx[s.sweep].flags[0].short, 'SWEEP 15→1');
  const big = all.clusters.find((c) => c.size === 15), small = all.clusters.find((c) => c.size === 2);
  assert.equal(big.service, true); assert.deepEqual(big.sweeps, [tid(1)]);
  assert.ok(!('service' in small) && !('sweeps' in small), 'a cluster with no sweep carries nothing');
  const cut = RP.analysisFor(s.an, (id) => id !== s.sweep);
  assert.deepEqual(cut.clusters.find((c) => c.size === 15).sweeps, [], 'a sweep that is not in the report is not listed');
});

test('the report: a sweep is named as one, its cluster is marked, and the method says what the flag is and is not', async () => {
  const s = sweepScene(), found = RP.analysisFor(s.an, () => true);
  const nodes = JSON.parse(JSON.stringify(Array.from(s.g.nodes.values()))), edges = JSON.parse(JSON.stringify(Array.from(s.g.edges.values())));
  const r = await RP.build({ title: 'Case', generated: 1700000100000, nodes, edges, evidence: { format: 'hopline-workspace', version: 1, nodes, edges, evidence: { counts: { nodes: nodes.length, edges: edges.length } } },
                             analysis: { tx: found.tx, chains: [], clusters: found.clusters, skipped: s.an.clusters.skipped }, known: () => null, fiat: null, fiatNote: '', image: null, fingerprint: () => '' });
  assert.match(r.html, /SWEEP 15→1/); assert.match(r.html, /service sweeping its deposit addresses: 15 inputs from 15 different addresses/);
  assert.match(r.html, /service sweep: 1 of 1 links/, 'the cluster is marked'); assert.match(r.html, /A cluster marked <i>service sweep<\/i>/);
  assert.match(r.html, /1 cluster joined by what looks like a service sweeping its deposit addresses/, 'what would weaken the statement about clusters');
  assert.match(r.html, /marked SWEEP: it looks like a service collecting its deposit addresses, and an owner tidying up their own coins into a busy wallet looks the same/);
  assert.doesNotMatch(r.html.split('<h3>Address clusters')[1].split('</table>')[0].replace(/service sweep: 1 of 1 links/, ''), /service sweep: /, 'the two-address cluster is not marked');
});

test('the assistant\'s evidence: a cluster made by a sweep says so, one made any other way does not, and the legend and the notes warn against reading it as a link between payers', () => {
  const s = sweepScene(), m = As.summary(s.g, s.an, {});
  const big = m.clusters.find((c) => c.size === 15), small = m.clusters.find((c) => c.size === 2);
  assert.equal(big.serviceSweep, true); assert.ok(!('serviceSweep' in small));
  assert.ok(m.detections.some((d) => /^SWEEP 15→1$/.test(d.pattern)), 'the detection row names it');
  assert.match(m.legend.consolidation, /SWEEP is a consolidation of many different addresses into one wallet/);
  assert.ok(m.notes.some((x) => /serviceSweep: true/.test(x) && /not thereby the same person/.test(x)));
  const f = As.focus(s.g, s.an, big.label, {});
  assert.equal(f.serviceSweep, true);
  const p = As.prompt(m, 'triage');
  assert.match(p.user, /"serviceSweep":true/, 'it survives the cut that makes the evidence fit a small model');
});

test('stoppedWords: CoinJoins as before, sweeps said to be sweeps, a mixture counted, and a count that makes no sense cannot say more sweeps than there are', () => {
  assert.deepEqual(RP.stoppedWords(1, 0), { noun: '1 CoinJoin-like transaction', why: 'the coins of several owners are mixed on purpose' });
  assert.deepEqual(RP.stoppedWords(2, undefined).noun, '2 CoinJoin-like transactions');
  assert.equal(RP.stoppedWords(1, 1).noun, '1 sweep of deposit addresses'); assert.equal(RP.stoppedWords(4, 4).noun, '4 sweeps of deposit addresses');
  assert.equal(RP.stoppedWords(3, 1).noun, '3 transactions (1 of them a sweep of deposit addresses, the rest CoinJoin-like)');
  assert.equal(RP.stoppedWords(3, 2).noun, '3 transactions (2 of them sweeps of deposit addresses, the rest CoinJoin-like)');
  assert.equal(RP.stoppedWords(2, 9).noun, '2 sweeps of deposit addresses', 'more sweeps than transactions is cut to the transactions');
  assert.match(RP.stoppedWords(1, 1).why, /a service sweeping its deposit addresses collects them, a CoinJoin mixes them on purpose/);
});
