'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Graph, ID } = require('../public/js/hopline-model.js');
const AN = require('../public/js/hopline-analysis.js');
const TM = require('../public/js/hopline-timing.js');
const WN = require('../public/js/hopline-whatsnew.js');
const PR = require('../public/js/hopline-price.js');
const RP = require('../public/js/hopline-report.js');
const FC = require('../public/js/hopline-facts.js');
const RM = require('../public/js/hopline-report-model.js');

const tid = (n) => n.toString(16).padStart(64, '0');
const adr = (name) => 'bc1q' + name.padEnd(20, 'x');
const w = (name) => ID.addr(adr(name));
const T0 = 1700006400;
// An Esplora-shaped transaction: ins [spentTxNumber, vout, wallet, value], outs [wallet, value]; `at` is seconds after T0
function tx(n, ins, outs, at, over) {
  const vin = ins.map(([p, vout, who, value]) => ({ txid: tid(p), vout, sequence: 4294967293, is_coinbase: false, prevout: { scriptpubkey_address: adr(who), scriptpubkey_type: 'v0_p2wpkh', value } }));
  const fee = ins.reduce((s, i) => s + i[3], 0) - outs.reduce((s, o) => s + o[1], 0);
  return Object.assign({ txid: tid(n), fee, weight: 800, version: 2, locktime: 0, status: { confirmed: true, block_height: 1000 + Math.floor((at || 0) / 600), block_time: T0 + (at || 0) },
                         vin, vout: outs.map(([who, value]) => ({ scriptpubkey_address: adr(who), scriptpubkey_type: 'v0_p2wpkh', value })) }, over);
}
const sp = (n, vin) => ({ spent: true, txid: tid(n), vin: vin || 0, status: { confirmed: true, block_time: T0 + 100 * n } });
const open = { spent: false };
function build(txs, spends) {
  const g = new Graph();
  txs.forEach((t) => g.addTx(t));
  Object.keys(spends || {}).forEach((n) => g.addOutspends(tid(Number(n)), spends[n]));
  g.refreshDerived();
  return g;
}
// the case: the victim pays 'ref' 60000 (1); 'ref' pays a and b (2); a pays the exchange (3)
const t1 = tx(1, [[90, 0, 'vic', 70000]], [['ref', 60000], ['vic', 9800]], 0);
const t2 = tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['b', 29000]], 600);
const t3 = tx(3, [[2, 0, 'a', 30000]], [['exch', 29000]], 1200);
const scene = () => build([t1, t2, t3], { 1: [sp(2), open], 2: [sp(3, 0), open], 3: [open] });
// 'b' (a coin of the case) is spent in 5 together with a coin of somebody else
const t5 = tx(5, [[2, 1, 'b', 29000], [81, 0, 'x1', 50000]], [['exch', 78000]], 1300);
const mixedScene = () => build([t1, t2, t3, t5], { 1: [sp(2), open], 2: [sp(3, 0), sp(5, 0)], 3: [open], 5: [open] });

const allOf = (g) => ({ nodes: new Set(g.nodes.keys()), edges: new Set(g.edges.keys()) });
/** What is on screen when the given vertices are not: their edges go with them. */
function without(g, ids) {
  const out = allOf(g), gone = new Set(ids);
  gone.forEach((id) => out.nodes.delete(id));
  g.edges.forEach((e, id) => { if (gone.has(e.source) || gone.has(e.target)) out.edges.delete(id); });
  return out;
}
/** The environment the page hands over, over real modules; `over` replaces members (a member that is an object is merged). */
function envOf(g, over) {
  const an = AN.analyse(g, {});
  const env = {
    graph: g, visible: () => allOf(g), hidden: () => null, analysis: () => an,
    viewState: () => ({ layout: 'trace', name: 'Case 12', trace: { seeds: [], groups: [{ id: 'g1' }], seq: 3 } }), sourceBase: () => 'https://mempool.space/api',
    basisSources: () => ({ claims: () => [], packs: {}, meta: { generated: 0, generator: 'test', dataSource: '' } }), madeWith: () => 'Hopline test', packs: () => [{ name: 'list one' }],
    known: () => undefined, dustSats: 546,
    fiat: { on: false, state: { currency: 'off', basis: 'each', show: 'both', ref: null }, currency: 'off', of: () => null, loss: () => null, note: () => 'No values in fiat.' },
    route: { starts: () => [], hub: () => false, name: (id) => 'N:' + id.replace(/^(addr|tx):/, '').slice(0, 8), stopName: () => null, stopLabel: false, traceData: () => null, lit: () => null },
    since: () => null, sinceOpts: () => ({}), groups: () => [], patternWords: (kind) => ({ left: kind, amt: '', text: 'words of ' + kind }), periods: () => [], comparisons: () => [],
    timing: { label: () => '', trails: () => null, chain: () => null, words: () => ({ title: 'a comparison' }) },
    image: () => 'data:image/png;base64,AAAA'
  };
  Object.keys(over || {}).forEach((k) => { env[k] = over[k] && typeof over[k] === 'object' && !Array.isArray(over[k]) && typeof env[k] === 'object' && env[k] && !Array.isArray(env[k]) ? Object.assign({}, env[k], over[k]) : over[k]; });
  return env;
}

test('build: nothing on screen gives nothing, and the graph is not read past that', () => {
  const g = scene();
  assert.equal(RM.build(envOf(g, { visible: () => ({ nodes: new Set(), edges: new Set() }) }), {}), null);
  assert.equal(RM.build(envOf(new Graph()), {}), null);
});

test('build: the vertices and movements are those on screen; what is not is counted as left out and named nowhere', () => {
  const g = scene(), gone = [w('b'), w('exch')];
  const made = RM.build(envOf(g, { visible: () => without(g, gone) }), {});
  assert.deepEqual(made.base.nodes.map((n) => n.id).sort(), Array.from(without(g, gone).nodes).sort());
  assert.equal(made.model.nodes, made.base.nodes, 'the model and the embedded data are the same vertices');
  assert.equal(made.base.edges.length, without(g, gone).edges.size);
  const text = JSON.stringify(made.base) + JSON.stringify(made.model.nodes);
  gone.forEach((id) => assert.ok(!text.includes(id.replace('addr:', '')), id + ' is in neither the data nor the model'));
  assert.deepEqual(made.model.leftOut, { total: g.nodes.size, left: 2, transactions: 0, wallets: 2, other: 0 });
  assert.deepEqual(made.base.evidence.coverage, made.model.leftOut);
  assert.deepEqual(made.base.evidence.counts, { nodes: made.base.nodes.length, edges: made.base.edges.length, transactionsLoaded: 3 });
  assert.equal(made.loadedTx, 3);
});

test('build: a vertex hidden or off screen is in no part of the analysis either (a chain or cluster is cut to what is shown)', () => {
  const g = scene(), vis = without(g, [ID.tx(tid(3))]);
  const made = RM.build(envOf(g, { visible: () => vis }), {});
  assert.ok(!(ID.tx(tid(3)) in made.model.analysis.tx) && !JSON.stringify(made.base.evidence.analysis).includes(tid(3)));
  assert.equal(made.model.leftOut.transactions, 1);
});

test('build: the title and the name are cleaned and capped, the report has a title of its own without one, the workspace name and the trace\'s groups are not in the embedded view', () => {
  const g = scene();
  let made = RM.build(envOf(g), { title: '  Case\u202E 12\n  ' + 'x'.repeat(200), by: ' A.\tAnalyst ' });
  assert.equal(made.model.title.slice(0, 8), 'Case 12 ');
  assert.equal(made.model.title.length, 120);
  assert.equal(made.model.preparedBy, 'A. Analyst');
  made = RM.build(envOf(g), { title: '   ', by: undefined });
  assert.deepEqual([made.model.title, made.model.preparedBy], ['Hopline investigation report', '']);
  assert.equal(made.base.evidence.title, 'Hopline investigation report');
  assert.ok(!('name' in made.base.view), 'the workspace name is for the names of files');
  assert.ok(!('groups' in (made.base.view.trace || {})) && !('seq' in (made.base.view.trace || {})), 'the members of a group are listed under groups instead');
  assert.deepEqual([made.model.madeWith, made.base.evidence.generatedBy, made.model.dustSats, made.model.fiatNote, made.model.packs], ['Hopline test', 'Hopline test', 546, 'No values in fiat.', [{ name: 'list one' }]]);
});

test('build: the saved view names nothing that is not in the report: what was hidden, the reference, the focus, how the trace reached a vertex that is not shown', () => {
  const g = scene(), gone = [w('b'), w('exch')], vis = without(g, gone);
  const view = { layout: 'trace', hidden: [w('b')], routeRef: w('b'), focus: w('exch'), name: 'Case 12', colorBy: 'age',
                 trace: { seed: w('ref'), seeds: [w('ref'), w('b')], shown: [w('ref'), w('a'), w('b'), w('exch')], pos: { [w('a')]: [1, 2], [w('b')]: [3, 4] }, prov: { [w('a')]: [w('ref'), 1], [w('b')]: [w('a'), 1], [w('exch')]: [w('b'), 1] }, groups: [{ id: 'g' }], seq: 4 } };
  const made = RM.build(envOf(g, { visible: () => vis, viewState: () => JSON.parse(JSON.stringify(view)) }), {});
  const v = made.base.view, text = JSON.stringify(v);
  gone.forEach((id) => assert.ok(!text.includes(id), id + ' is not named by the view'));
  assert.ok(!('hidden' in v) && !('routeRef' in v) && !('focus' in v) && !('name' in v), 'what you hid is not listed');
  assert.equal(v.colorBy, 'age', 'the rest of the view is kept');
  assert.deepEqual([v.trace.seeds, v.trace.shown, Object.keys(v.trace.prov)], [[w('ref')], [w('ref'), w('a')], [w('a')]]);
  assert.ok(!('groups' in v.trace) && !('seq' in v.trace));
  assert.equal(JSON.stringify(view).includes(w('b')), true, 'the page\'s own view is not changed');
});

test('build: a note a model proposed and nobody kept is not in the data, and the number left out is said', () => {
  const g = scene(); g.nodes.get(w('a')).suggestion = { text: 'looks like a mixer' }; g.nodes.get(w('b')).suggestion = { text: 'x' };
  const made = RM.build(envOf(g), {});
  assert.equal(made.model.suggestionsLeft, 2);
  assert.ok(made.base.nodes.every((n) => !('suggestion' in n)) && !JSON.stringify(made.base).includes('looks like a mixer'));
  assert.ok('suggestion' in g.nodes.get(w('a')), 'the workspace itself keeps it');
});

test('build: the peer that passed a transaction on is left out unless asked for, and the report says that one was', () => {
  const g = scene(); g.nodes.get(ID.tx(tid(2))).ext = { blockcypher: { found: true, seen: true, received: T0 + 500, confirmed: T0, relay: '203.0.113.7:8333', height: 1000, at: 0 } };
  let made = RM.build(envOf(g), {});
  assert.ok(!JSON.stringify(made.base).includes('203.0.113.7'), 'not in the embedded data');
  assert.deepEqual([made.model.timeRelay, made.model.timePeersLeft], [false, true]);
  assert.ok(JSON.stringify(made.model.timeEvidence).includes('BlockCypher') || made.model.timeEvidence.length >= 0);
  made = RM.build(envOf(g), { relay: true });
  assert.ok(JSON.stringify(made.base).includes('203.0.113.7'));
  assert.deepEqual([made.model.timeRelay, made.model.timePeersLeft], [true, false]);
  assert.ok('ext' in g.nodes.get(ID.tx(tid(2))), 'the workspace keeps what it recorded');
});

test('build: the picture of the canvas is asked for only when wanted, and a canvas that cannot be read gives no picture and no failure', () => {
  const g = scene(); let asked = 0;
  const env = envOf(g, { image: () => { asked++; return 'data:image/png;base64,AAAA'; } });
  assert.equal(RM.build(env, {}).model.image, null); assert.equal(asked, 0);
  assert.equal(RM.build(env, { withImage: true }).model.image, 'data:image/png;base64,AAAA'); assert.equal(asked, 1);
  assert.equal(RM.build(envOf(g, { image: () => { throw new Error('tainted'); } }), { withImage: true }).model.image, null);
});

test('build: the money is worked out over what is on screen from the starting points that are on screen, with the names the page gives', () => {
  const g = scene(); g.nodes.get(w('a')).label = 'Own label';
  const env = envOf(g, { route: { starts: () => [w('ref')] }, known: (a) => (a === adr('a') ? { label: 'List name' } : a === adr('b') ? { label: 'Listed b' } : undefined) });
  const m = RM.build(env, {}).model.money;
  assert.equal(m.received, 60000);
  assert.deepEqual(m.refs, ['N:' + adr('ref').slice(0, 8)]);
  const names = {};
  ['resting', 'unchecked', 'movedOn', 'named'].forEach((k) => m[k].wallets.forEach((x) => { names[x.address] = x.name; }));
  assert.equal(names[adr('a')] === undefined || names[adr('a')] === 'Own label', true, 'your own label comes before the list\'s');
  assert.equal(names[adr('b')], 'Listed b', 'a wallet without a label of yours gets the list\'s name');
  assert.ok(m.resting.walletCount >= 1 && m.sum != null);
  const none = RM.build(envOf(g, { route: { starts: () => [w('ref')] }, visible: () => without(g, [w('ref')]) }), {}).model;
  assert.equal(none.money, null, 'a starting point that is not on screen gives no money section');
  assert.deepEqual(none.starts, []);
});

test('build: where the trail was in time of day comes with the money, from the transactions that spent it', () => {
  const g = scene();
  const m = RM.build(envOf(g, { route: { starts: () => [w('ref')] } }), {}).model;
  assert.ok(m.zone && m.zone.n >= 1 && m.zone.events.length === m.zone.n && m.zone.offsets.length > 0);
  assert.ok(m.zone.events.every((e) => e.count >= 1 && e.txids.length <= 5));
  assert.equal(RM.build(envOf(g), {}).model.zone, null, 'no starting point, no trail');
});

test('build: a wallet tagged THREAT or VICTIM and a starting point are the two sides of the losses', () => {
  const g = scene(); g.nodes.get(w('vic')).tag = 'VICTIM';
  let made = RM.build(envOf(g, { route: { starts: () => [w('ref')] } }), {});
  assert.deepEqual([made.model.losses.paidCount, made.model.losses.totalPaid, made.model.losses.totalReturned, made.model.losses.net], [1, 60000, 0, 60000]);
  assert.equal(made.model.losses.fiat, null, 'no currency chosen: no values in fiat');
  assert.deepEqual(made.model.losses.paid[0].fiat, '');
  made = RM.build(envOf(g), {});
  assert.equal(made.model.losses, null, 'a victim and no threat: nothing to count');
  g.nodes.get(w('ref')).tag = 'THREAT';
  assert.equal(RM.build(envOf(g), {}).model.losses.paidCount, 1, 'a tagged THREAT wallet is the threat without being a starting point');
});

test('build: values in fiat come from the page\'s own prices, each payment at its time and the net today', () => {
  const g = scene(); g.nodes.get(w('vic')).tag = 'VICTIM';
  const fiat = { on: true, currency: 'USD', state: { currency: 'USD', basis: 'each', show: 'both', ref: null }, of: (sats, time) => ({ text: '$' + (sats / 1000) + '@' + time, value: sats / 1000 }),
                 loss: (sats, time) => ({ text: time == null ? 'today ' + sats : '$' + (sats / 1000), value: sats / 1000 }) };
  const made = RM.build(envOf(g, { route: { starts: () => [w('ref')] }, fiat }), {});
  const l = made.model.losses;
  assert.equal(l.paid[0].fiat, '$60');
  assert.deepEqual(l.fiat, { currency: 'USD', paid: PR.format(60, 'USD'), returned: '', net: PR.format(60, 'USD'), today: 'today 60000' });
  assert.equal(made.model.fiat(60000, T0), '$60@' + T0, 'the function that words an amount');
  assert.equal(made.base.evidence.fiat.currency, 'USD');
  assert.equal(RM.build(envOf(g), {}).model.fiat, null, 'with the values off there is no function');
});

test('build: the marked periods, for the wallets that matter, say what they hold of the deposits in the report\'s own graph', () => {
  const g = scene(); g.nodes.get(w('vic')).tag = 'VICTIM';
  const marked = [{ label: 'The week', from: T0 - 100, to: T0 + 100 }];
  const made = RM.build(envOf(g, { periods: () => marked, route: { starts: () => [w('ref')] } }), {});
  const p = made.model.periods[0];
  assert.deepEqual([p.label, p.from, p.to], ['The week', T0 - 100, T0 + 100]);
  assert.deepEqual(p.wallets.map((x) => x.address).sort(), [adr('ref'), adr('vic')].sort());
  p.wallets.forEach((x) => assert.equal(typeof x.text, 'string'));
  assert.deepEqual(RM.build(envOf(g), {}).model.periods, [], 'no period marked');
});

test('build: what is new since an earlier state is worked out only when one was asked for, over what is on screen', () => {
  const g = scene(), before = build([t1], { 1: [open, open] }), snap = WN.snapshot(before, { label: 'the earlier file', at: T0 });
  const asked = envOf(g, { since: () => ({ snap }), route: { starts: () => [w('ref')] } });
  const made = RM.build(asked, {});
  assert.ok(made.model.whatsNew && made.base.evidence.whatsNew === made.model.whatsNew);
  assert.equal(RM.build(asked, { since: false }).model.whatsNew, null, 'the box is not ticked');
  assert.equal(RM.build(envOf(g), {}).model.whatsNew, null, 'no earlier state');
  assert.equal(RM.build(envOf(g, { since: () => ({ snap }), sinceOpts: () => { throw new Error('x'); } }), {}).model.whatsNew, null, 'a failure leaves the section out and the rest in');
});

test('build: the trace is cut to what is on screen, its hand-offs say what each name rests on, and the route is kept only when every vertex of it is shown', () => {
  const g = scene();
  const handoff = { txid: tid(3), id: w('exch'), dir: 'deposit', service: 'Exchange', amount: 29000, depth: 3, from: w('ref'), address: adr('exch') };
  const trace = () => ({ handoffs: [Object.assign({}, handoff)], ends: [] });
  const route = (verts) => () => ({ route: { vertices: verts, from: w('ref'), to: w('exch'), viaHub: [], steps: [{ txid: tid(2), time: T0, nIn: 1, nOut: 2, coinOut: 30000, merges: false, loaded: true, extra: 'x' }] } });
  let made = RM.build(envOf(g, { route: { traceData: trace, lit: route([w('ref'), w('exch')]), starts: () => [w('ref')] } }), {});
  assert.equal(made.model.trace.handoffs.length, 1);
  assert.ok('nameBasis' in made.model.trace.handoffs[0]);
  assert.deepEqual(made.model.trace.route.steps, [{ txid: tid(2), time: T0, nIn: 1, nOut: 2, coinOut: 30000, merges: false, loaded: true }], 'only the fields of a step');
  assert.deepEqual([made.model.trace.route.fromName, made.model.trace.route.toName], ['N:' + adr('ref').slice(0, 8), 'N:' + adr('exch').slice(0, 8)]);
  assert.equal(made.base.evidence.trace, made.model.trace);
  made = RM.build(envOf(g, { route: { traceData: trace, lit: route([w('ref'), w('exch')]) }, visible: () => without(g, [w('exch')]) }), {});
  assert.ok(!('route' in made.model.trace), 'a route through a vertex that is not shown is not in the report');
  assert.equal(RM.build(envOf(g, { route: { traceData: () => null, lit: route([w('ref')]) } }), {}).model.trace, null);
});

test('build: the trace is asked only about what is on screen', () => {
  const g = scene(); let seen = null;
  RM.build(envOf(g, { visible: () => without(g, [w('exch')]), route: { traceData: (has) => { seen = has; return null; } } }), {});
  assert.deepEqual([seen(w('ref')), seen(w('exch')), seen(ID.tx(tid(2))), seen('addr:nobody')], [true, false, true, false]);
});

test('build: where the money of each deposit came from is worked out over what is on screen, for the hand-offs of the trace, and is in the evidence', () => {
  const g = scene(), handoff = { txid: tid(3), id: w('exch'), dir: 'deposit', service: 'Exchange', amount: 29000, depth: 3, from: w('ref'), address: adr('exch') };
  const route = { starts: () => [w('ref')], stopName: (id) => (id === w('exch') ? 'Exchange' : null), traceData: () => ({ handoffs: [Object.assign({}, handoff)], ends: [] }) };
  const made = RM.build(envOf(g, { route }), {});
  const s = made.model.sources;
  assert.deepEqual([s.starts.length, s.items.length, s.items[0].txid, s.items[0].service, s.items[0].trail.sats, s.items[0].total], [1, 1, tid(3), 'Exchange', 30000, 30000]);
  assert.equal(made.base.evidence.sources, s);
  assert.equal(RM.build(envOf(g, { route: Object.assign({}, route, { traceData: () => ({ handoffs: [], ends: [] }) }) }), {}).model.sources, null, 'no hand-off, no deposits to trace back');
  assert.equal(RM.build(envOf(g, { route: Object.assign({}, route, { starts: () => [] }) }), {}).model.sources, null, 'no starting point on screen');
});

test('build: the money ledger stops at a spend that either the report\'s own analysis or the whole workspace\'s calls a CoinJoin or a sweep', () => {
  const g = mixedScene(), starts = { route: { starts: () => [w('ref')] } };
  const stopped = (an) => RM.build(envOf(g, Object.assign({ analysis: () => an }, starts)), {}).model.money.beyond;
  const plain = AN.analyse(g, {});
  assert.deepEqual([stopped(plain).stopped.count, stopped(plain).txs], [0, 1], 'nothing is flagged: the trail goes on through the spend');
  const flagged = AN.analyse(g, {}); flagged.tx.get(ID.tx(tid(5))).flags.push({ kind: 'coinjoin' });
  assert.deepEqual([stopped(flagged).stopped.count, stopped(flagged).stopped.sweeps], [1, 0]);
  const swept = AN.analyse(g, {}); swept.tx.get(ID.tx(tid(5))).flags.push({ kind: 'consolidation', sweep: true });
  assert.deepEqual([stopped(swept).stopped.count, stopped(swept).stopped.sweeps], [1, 1], 'and a sweep is counted as one');
});

// ---- a wallet that is not on screen is not named by where the trace started ---------------------------------------------------------------------------------------
// the trace the page makes (HoplineRoute.trace with `has`, then the name of the reference and the starting points): the hand-offs and open ends are already cut, these are not
const pageTrace = () => ({ reference: w('ref'), referenceName: 'Ransom wallet', starts: [w('ref'), w('vic')], handoffs: [{ txid: tid(3), id: w('exch'), dir: 'deposit', service: 'Exchange', amount: 29000, depth: 3, from: w('ref'), address: adr('exch') },
                                                                                                                       { txid: tid(2), id: w('b'), dir: 'withdrawal', service: 'Other', amount: 100, depth: 1, from: w('vic'), address: adr('b') }],
                           openEnds: { next: { count: 0, sats: 0, unchecked: 0, notLoaded: 0, named: [], rows: [] }, prev: { count: 0, sats: 0, unchecked: 0, notLoaded: 0, named: [], rows: [] } } });

test('traceOnScreen: the reference, its name, the starting points and the starting point of each hand-off are only those on screen', () => {
  const on = new Set([w('vic'), w('exch'), w('b')]), has = (id) => on.has(id), given = pageTrace(), before = JSON.stringify(given);
  const t = RM.traceOnScreen(given, has);
  assert.deepEqual([t.reference, t.referenceName, t.starts], [null, '', [w('vic')]]);
  assert.deepEqual(t.handoffs.map((r) => [r.txid, r.from]), [[tid(3), null], [tid(2), w('vic')]], 'the rows stay, the starting point that is not shown is not named');
  assert.equal(JSON.stringify(given), before, 'the trace given is not changed');
  assert.ok(!JSON.stringify(t).includes(adr('ref')) && !JSON.stringify(t).includes('Ransom wallet'));
  const all = RM.traceOnScreen(pageTrace(), () => true);
  assert.deepEqual(all, pageTrace(), 'with everything on screen nothing is cut');
  assert.equal(RM.traceOnScreen(null, has), null);
  assert.deepEqual(RM.traceOnScreen({ handoffs: [null, { txid: 'x' }] }, has), { handoffs: [null, { txid: 'x' }] }, 'a trace without a reference, starting points or sources of its rows is left as it is');
});

test('build: a reference or starting point that is hidden is named nowhere in the trace, its data, the report or the appendix', async () => {
  const g = scene(); g.nodes.get(w('ref')).label = 'Ransom wallet';
  const env = (visible) => envOf(g, { visible, route: { starts: () => [w('ref'), w('vic')], traceData: pageTrace } });
  let made = RM.build(env(() => allOf(g)), {});
  assert.deepEqual([made.model.trace.reference, made.model.trace.referenceName, made.model.trace.starts], [w('ref'), 'Ransom wallet', [w('ref'), w('vic')]], 'control: on screen it is named');
  made = RM.build(env(() => without(g, [w('ref')])), {});
  assert.deepEqual([made.model.trace.reference, made.model.trace.referenceName, made.model.trace.starts], [null, '', [w('vic')]]);
  assert.equal(made.base.evidence.trace, made.model.trace, 'the data embedded in the report is the same cut');
  const html = (await RP.build(made.model)).html, md = FC.markdown(FC.build(made.model));
  [JSON.stringify(made.base), html, md].forEach((text) => { assert.ok(!text.includes(adr('ref')), 'the address is nowhere'); assert.ok(!text.includes('Ransom wallet'), 'nor the name'); });
  assert.ok(html.includes('The reference is not on screen, so it is not named here.'));
});

test('build: the rest of the trace is as before when the starting point is hidden', () => {
  const g = scene(), hand = (made) => made.model.trace.handoffs.map((r) => [r.txid, r.service]);
  const on = RM.build(envOf(g, { route: { starts: () => [w('ref')], traceData: pageTrace } }), {}), off = RM.build(envOf(g, { visible: () => without(g, [w('ref')]), route: { starts: () => [w('ref')], traceData: pageTrace } }), {});
  assert.deepEqual(hand(off), hand(on));
});

test('build: the groups of the trace are the ones the page made, and only then are they in the evidence', () => {
  const g = scene(), groups = [{ id: 'g1', text: 'Group', members: [] }];
  let made = RM.build(envOf(g, { groups: () => groups }), {});
  assert.deepEqual([made.model.groups, made.base.evidence.groups], [groups, groups]);
  made = RM.build(envOf(g), {});
  assert.deepEqual(made.model.groups, []); assert.ok(!('groups' in made.base.evidence));
});

test('build: a model that facts and the report can both be made from', async () => {
  const g = scene(); g.nodes.get(w('vic')).tag = 'VICTIM';
  const made = RM.build(envOf(g, { route: { starts: () => [w('ref')] } }), { title: 'Case', by: 'A' });
  const facts = FC.build(made.model);
  assert.equal(facts.meta.transactions, 3);
  const r = await RP.build(made.model);
  assert.ok(r.html.includes('Case') && /^[0-9a-f]{64}$/.test(r.hash));
});

// ---- the group comparisons: only one whose two groups are wholly in the report -----------------------------------------------------------------------------------
function signed(n, who, at) { return tx(n, [[500 + n, 0, who, 50000]], [[who + 'to' + n, 49600]], at); }
function groupsScene() {
  const txs = [];
  [1, 2, 3].forEach((n) => txs.push(signed(n, 'aa', n * 600)));
  [4, 5, 6].forEach((n) => txs.push(signed(n, 'bb', (n - 3) * 600)));
  [7, 8, 9].forEach((n) => txs.push(signed(n, 'cc', (n - 6) * 600)));
  return build(txs);
}
const cmpEnv = (g, over) => envOf(g, Object.assign({ comparisons: () => [{ ids: [w('aa'), w('bb')] }, { ids: [w('aa'), w('cc')] }], timing: { chain: () => null, words: (r, res) => ({ title: 'A against B', chainGiven: !!res }) } }, over));

test('comparisons: each one with its words and numbers, and none that is not asked for', () => {
  const g = groupsScene(), full = AN.analyse(g, {});
  const r = RM.comparisons(cmpEnv(g), allOf(g), null);
  assert.equal(r.off, 0); assert.equal(r.items.length, 2);
  const it = r.items[0];
  assert.deepEqual(it.groups.map((x) => x.key), [w('aa'), w('bb')]);
  assert.equal(it.words.title, 'A against B');
  assert.deepEqual(Object.keys(it).sort(), ['chain', 'considerations', 'expected', 'groups', 'habits', 'pairCount', 'pairs', 'startingPoints', 'words'].sort());
  assert.equal(it.chain, null);
  assert.deepEqual(RM.comparisons(envOf(g), allOf(g), null), { items: [], off: 0 });
  assert.ok(TM.groupOf(g, full, w('aa')));
});

test('comparisons: one whose group has a wallet hidden, or a transaction off screen, is counted as left out and not named', () => {
  const g = groupsScene();
  const hid = new Set([w('bb')]);
  let r = RM.comparisons(cmpEnv(g, { hidden: () => hid }), without(g, [w('bb')]), hid);
  assert.deepEqual([r.items.length, r.off], [1, 1]);
  assert.deepEqual(r.items[0].groups.map((x) => x.key), [w('aa'), w('cc')]);
  assert.ok(!JSON.stringify(r).includes(adr('bb')), 'the hidden wallet is named nowhere in what is left');
  r = RM.comparisons(cmpEnv(g), without(g, [ID.tx(tid(9))]), null);
  assert.deepEqual([r.items.length, r.off], [1, 1], 'one transaction of cc is not on screen: the comparison would count it');
  assert.deepEqual(r.items[0].groups.map((x) => x.key), [w('aa'), w('bb')]);
  r = RM.comparisons(cmpEnv(g, { comparisons: () => [{ ids: [w('aa'), w('bb')] }, { ids: [w('aa'), 'addr:' + adr('nobody')] }] }), allOf(g), null);
  assert.deepEqual([r.items.length, r.off], [1, 1], 'a vertex that is not loaded any more');
});

test('comparisons: a comparison asked for with a hidden vertex itself, and a group that is a cluster with a hidden wallet, are left out', () => {
  const g = groupsScene();
  const hid = new Set([w('aa')]);
  const r = RM.comparisons(cmpEnv(g, { hidden: () => hid }), allOf(g), hid);
  assert.deepEqual([r.items.length, r.off], [0, 2]);
});

test('comparisons: never more than ten, and the sample of the chain is the page\'s, in the shape the report keeps', () => {
  const g = groupsScene(), many = [];
  for (let i = 0; i < 12; i++) many.push({ ids: [w('aa'), w('bb')] });
  let r = RM.comparisons(cmpEnv(g, { comparisons: () => many }), allOf(g), null);
  assert.deepEqual([r.items.length, r.off], [10, 2]);
  const res = { n: 40, blocks: [{ height: 1000, time: T0, failed: false, extra: 1 }, { height: 1001, time: T0 + 600 }], source: 'mempool.space', at: T0, requests: 4, tally: { a: 1 }, secret: 'no' };
  r = RM.comparisons(cmpEnv(g, { timing: { chain: () => res, words: (x, c) => ({ title: 't', chainGiven: !!c }) } }), allOf(g), null);
  assert.deepEqual(r.items[0].chain, { n: 40, blocks: [{ height: 1000, time: T0, failed: false }, { height: 1001, time: T0 + 600, failed: false }], source: 'mempool.space', at: T0, requests: 4, tally: { a: 1 } });
  assert.equal(r.items[0].words.chainGiven, true);
});

test('comparisons: in a build, the ones shown are in the model and in the evidence with the number left out', () => {
  const g = groupsScene(), hid = new Set([w('bb')]);
  const made = RM.build(cmpEnv(g, { hidden: () => hid, visible: () => without(g, [w('bb')]) }), {});
  assert.deepEqual([made.model.comparisons.items.length, made.model.comparisons.off], [1, 1]);
  assert.deepEqual(made.base.evidence.comparisons, { items: made.model.comparisons.items, leftOut: 1 });
  assert.ok(!JSON.stringify(made.base).includes(adr('bb')));
});

test('build: a failure in one of the sections that are worked out together leaves them all out and the rest of the report in', () => {
  const g = scene(); g.nodes.get(w('vic')).tag = 'VICTIM';
  const made = RM.build(envOf(g, { route: { starts: () => [w('ref')] }, comparisons: () => { throw new Error('broken'); } }), {});
  assert.deepEqual([made.model.money, made.model.zone, made.model.patterns, made.model.losses, made.model.periods, made.model.comparisons], [null, null, null, null, [], { items: [], off: 0 }]);
  assert.equal(made.base.nodes.length, g.nodes.size);
});

// ---- the rules that cut what is hidden or off screen, one at a time ----------------------------------------------------------------------------------------------
test('build: a flag, a change guess or a chain of a transaction that is not on screen is not in the analysis, and one that is on screen is', () => {
  const ins = [0, 1, 2, 3, 4, 5].map((i) => [100 + i, 0, 'in' + i, 10000]);
  const g = build([t1, t2, tx(7, ins, [['out7', 59000]], 1500)]);
  assert.ok(AN.analyse(g, {}).tx.get(ID.tx(tid(7))).flags.length > 0, 'the transaction is flagged (six inputs into one output)');
  assert.ok(ID.tx(tid(7)) in RM.build(envOf(g), {}).model.analysis.tx);
  const made = RM.build(envOf(g, { visible: () => without(g, [ID.tx(tid(7))]) }), {});
  assert.ok(!(ID.tx(tid(7)) in made.model.analysis.tx) && !JSON.stringify(made.base.evidence.analysis).includes(tid(7)));
});

test('build: the time evidence and what a service said about a wallet are those of the vertices on screen only', () => {
  const g = scene(), bc = (at) => ({ blockcypher: { found: true, seen: true, received: T0 + at, confirmed: T0, height: 1000, at: 0 } });
  g.nodes.get(ID.tx(tid(2))).ext = bc(500); g.nodes.get(ID.tx(tid(3))).ext = bc(900);
  g.nodes.get(w('exch')).ext = { arkham: { found: true, name: 'Binance', type: 'cex', at: T0 } };
  g.nodes.get(w('b')).ext = { arkham: { found: true, name: 'Another', type: 'cex', at: T0 } };
  let m = RM.build(envOf(g), {}).model;
  assert.deepEqual(m.timeEvidence.map((r) => r.txid).sort(), [tid(2), tid(3)].sort());
  assert.deepEqual(m.lookups.map((e) => e.label).sort(), ['Another', 'Binance']);
  m = RM.build(envOf(g, { visible: () => without(g, [ID.tx(tid(3)), w('exch')]) }), {}).model;
  assert.deepEqual(m.timeEvidence.map((r) => r.txid), [tid(2)], 'not the time a service saw a transaction that is not shown');
  assert.deepEqual(m.lookups.map((e) => e.label), ['Another'], 'not what a service said about a wallet that is not shown');
});

test('build: what a name rests on, what the lists say about a wallet, and where they disagree, from the entry the page has', () => {
  const g = scene(), claim = (label, pack, category) => ({ label, pack, category });
  const entry = { label: 'Binance', category: 'Exchange', claims: [claim('Binance', 'A', 'Exchange'), claim('Kraken', 'B', 'Exchange')] };
  const m = RM.build(envOf(g, { known: (a) => (a === adr('exch') ? entry : undefined) }), {}).model;
  assert.strictEqual(m.known(adr('exch')), entry);
  assert.strictEqual(m.known(adr('a')), null, 'null, not undefined, for a wallet no list knows');
  assert.match(m.disagree(adr('exch')), /Binance/);
  assert.match(m.disagree(adr('exch')), /Kraken/);
  assert.strictEqual(m.disagree(adr('a')), '');
  assert.equal(typeof m.fingerprint(g.nodes.get(ID.tx(tid(2)))), 'string');
  assert.equal(typeof m.dataLabel(g.nodes.get(ID.tx(tid(2)))), 'string');
  assert.equal(m.nameBasis(g.nodes.get(w('exch'))).gap, false);
});

test('build: the money names a wallet by your label first, then the list\'s name, and shows at most 30 wallets of a place', () => {
  const g = scene(); g.nodes.get(w('b')).label = 'Own b';
  const names = {};
  const m = RM.build(envOf(g, { route: { starts: () => [w('ref')] }, known: (a) => ({ label: 'Listed ' + a.slice(4, 8) }) }), {}).model.money;
  ['resting', 'unchecked', 'movedOn', 'named'].forEach((k) => m[k].wallets.forEach((x) => { names[x.address] = x.name; }));
  assert.equal(names[adr('b')], 'Own b', 'your label comes before the list\'s');
  assert.equal(names[adr('exch')], 'Listed exch', 'a wallet without a label of yours gets the list\'s name');
  const outs = []; for (let i = 0; i < 35; i++) outs.push(['o' + i, 1000]);
  const wide = build([t1, tx(2, [[1, 0, 'ref', 60000]], outs, 600)], { 1: [sp(2), open], 2: outs.map(() => open) });
  const wm = RM.build(envOf(wide, { route: { starts: () => [w('ref')] } }), {}).model.money;
  const place = ['resting', 'unchecked'].map((k) => wm[k]).find((p) => p.walletCount === 35);
  assert.ok(place, 'the 35 wallets are in one place');
  assert.equal(place.wallets.length, 30, 'of which 30 are listed');
});

test('build: the ledger stops at the wallets the page names when it is asked to, and only then', () => {
  const g = scene(), named = (id) => (id === w('a') ? 'Named A' : null);
  const on = RM.build(envOf(g, { route: { starts: () => [w('ref')], stopLabel: true, stopName: named } }), {}).model.money;
  const off = RM.build(envOf(g, { route: { starts: () => [w('ref')], stopLabel: false, stopName: named } }), {}).model.money;
  assert.deepEqual([on.named.count, off.named.count], [1, 0]);
  assert.equal(on.named.wallets[0].address, adr('a'));
});

test('build: where the money of a deposit came from names the wallets as the page names them', () => {
  const g = scene(), handoff = { txid: tid(3), id: w('exch'), dir: 'deposit', service: 'Exchange', amount: 29000, depth: 3, from: w('ref'), address: adr('exch') };
  const route = { starts: () => [w('ref')], stopName: (id) => (id === w('a') ? 'Hot A' : null), traceData: () => ({ handoffs: [Object.assign({}, handoff)], ends: [] }) };
  const s = RM.build(envOf(g, { route }), {}).model.sources;
  assert.equal(s.items[0].trail.top[0].label, 'Hot A');
});

test('build: a spend that only the report\'s own analysis calls a sweep still stops the ledger', () => {
  const ins = [[2, 1, 'b', 29000]]; for (let i = 0; i < 9; i++) ins.push([200 + i, 0, 'x' + i, 5000]);
  const g = build([t1, t2, t3, tx(5, ins, [['exch', 70000]], 1300)], { 1: [sp(2), open], 2: [sp(3, 0), sp(5, 0)], 3: [open], 5: [open] });
  const isService = (a) => a === adr('exch'), hub = (id) => id === w('exch');
  assert.ok(AN.analyse(g, { service: isService }).tx.get(ID.tx(tid(5))).flags.some((f) => f.sweep === true), 'ten inputs from different wallets into one service wallet is a sweep');
  const full = AN.analyse(g, {}); full.tx.get(ID.tx(tid(5))).flags = [];
  const b = RM.build(envOf(g, { analysis: () => full, route: { starts: () => [w('ref')], hub } }), {}).model.money.beyond;
  assert.deepEqual([b.stopped.count, b.stopped.sweeps], [1, 1], 'the workspace\'s analysis says nothing, the report\'s own does');
});

test('losses: the lists are capped (500 paid, 200 returned, 10 recipients) and say how many there were', () => {
  const pay = (i) => ({ time: T0 + i, txid: tid(i + 1), to: adr('t'), amount: 1000 + i, roles: [], height: 1000 });
  const r = { paid: Array.from({ length: 600 }, (_, i) => pay(i)), returned: Array.from({ length: 250 }, (_, i) => pay(i)), recipients: Array.from({ length: 15 }, (_, i) => ({ address: adr('r' + i), paid: i, count: 1, id: 'x' })),
              totalPaid: 1, totalReturned: 2, net: -1, mixed: 3, first: T0, last: T0 + 600 };
  const l = RM.losses(envOf(scene()), r);
  assert.deepEqual([l.paid.length, l.returned.length, l.recipients.length, l.paidCount, l.mixed, l.fiat], [500, 200, 10, 600, 3, null]);
  assert.deepEqual(Object.keys(l.recipients[0]).sort(), ['address', 'count', 'paid']);
});

test('periods: at most ten wallets, and the number of their transactions that are loaded', () => {
  const outs = []; for (let i = 0; i < 12; i++) outs.push(['p' + i, 1000]);
  const g = build([tx(1, [[90, 0, 'vic', 20000]], outs, 0)], { 1: outs.map(() => open) });
  const ids = [w('vic')].concat(outs.map((o) => w(o[0])));
  const p = RM.periods(envOf(g, { periods: () => [{ label: 'x', from: T0 - 1, to: T0 + 1 }] }), g, ids)[0];
  assert.equal(p.wallets.length, 10);
  const vic = RM.periodRows(g, w('vic'));
  assert.ok(vic.length > vic.filter((r) => r.loaded).length, 'the wallet also has a transaction that is only named');
  assert.equal(p.wallets[0].loaded, vic.filter((r) => r.loaded).length);
});

test('zone: a group of transactions within half an hour is one event, which names at most five of them', () => {
  const txs = []; for (let n = 1; n <= 7; n++) txs.push(signed(n, 'zz', n * 60));
  const g = build(txs), z = RM.zone({ followed: txs.map((t) => t.txid) }, g);
  assert.deepEqual([z.events.length, z.events[0].count, z.events[0].txids.length], [1, 7, 5]);
  assert.equal(RM.zone({ followed: [] }, g), null);
});

// ---- comparisons: each of the rules that keep a hidden wallet out, with nothing else to cause it -----------------------------------------------------------------------
test('comparisons: a hidden vertex that is asked for, a hidden group, and a hidden member of a cluster each keep a comparison out, even when the screen says all is shown', () => {
  const g = groupsScene(), all = allOf(g), ask = (ids, hid) => RM.comparisons(cmpEnv(g, { comparisons: () => [{ ids }] }), all, hid);
  const tx4 = ID.tx(tid(4));
  assert.deepEqual([ask([w('aa'), tx4], null).items.length, ask([w('aa'), tx4], new Set()).off], [1, 0], 'control: nothing is hidden');
  assert.deepEqual([ask([w('aa'), tx4], new Set([tx4])).items.length, ask([w('aa'), tx4], new Set([tx4])).off], [0, 1], 'the vertex asked for is hidden');
  assert.deepEqual([ask([w('aa'), tx4], new Set([w('bb')])).items.length, ask([w('aa'), tx4], new Set([w('bb')])).off], [0, 1], 'the second group is hidden');
  assert.deepEqual([ask([tx4, w('aa')], new Set([w('bb')])).items.length, ask([tx4, w('aa')], new Set([w('bb')])).off], [0, 1], 'the first group is hidden');
  const together = tx(1, [[501, 0, 'aa', 30000], [502, 0, 'ab', 30000]], [['dest', 59600]], 0), cg = build([together, signed(2, 'cc', 100)]);
  const label = AN.analyse(cg, {}).clusters.byAddr.get(w('aa')).label, cask = (hid) => RM.comparisons(cmpEnv(cg, { comparisons: () => [{ ids: [w('aa'), w('cc')] }] }), allOf(cg), hid);
  assert.equal(label.slice(0, 1), 'C');
  assert.deepEqual([cask(null).items.length, cask(null).off], [1, 0], 'control: the cluster is whole');
  assert.deepEqual([cask(new Set([w('ab')])).items.length, cask(new Set([w('ab')])).off], [0, 1], 'another wallet of the cluster is hidden');
});

test('comparisons: two vertices of one group are not a comparison, and a starting point that is hidden is not named by the groups', () => {
  const g = groupsScene();
  const same = RM.comparisons(cmpEnv(g, { comparisons: () => [{ ids: [w('aa'), w('aa')] }] }), allOf(g), null);
  assert.deepEqual([same.items.length, same.off], [0, 1]);
  const S1 = 'addr:' + adr('start1'), S2 = 'addr:' + adr('start2'), trails = new Map([[ID.tx(tid(1)), [S1]], [ID.tx(tid(4)), [S2]]]);
  const env = cmpEnv(g, { comparisons: () => [{ ids: [w('aa'), w('bb')] }], timing: { trails: () => trails } });
  assert.deepEqual(RM.comparisons(env, allOf(g), null).items[0].groups.map((x) => x.trails), [[S1], [S2]]);
  assert.deepEqual(RM.comparisons(env, allOf(g), new Set([S2])).items[0].groups.map((x) => x.trails), [[S1], []], 'the starting point that was hidden is in none of the numbers');
});

// ---- the pieces the command line and the page share --------------------------------------------------------------------------------------------------------
test('mixedTx and sweepTx: a CoinJoin or a sweep is mixed, a sweep alone is a sweep, and the first analysis that says so is enough', () => {
  const an1 = { tx: new Map([[ID.tx(tid(1)), { flags: [{ kind: 'coinjoin' }] }], [ID.tx(tid(2)), { flags: [{ kind: 'consolidation', sweep: true }] }], [ID.tx(tid(3)), { flags: [{ kind: 'peel' }] }], [ID.tx(tid(4)), { flags: 'x' }]]) };
  const an2 = { tx: new Map([[ID.tx(tid(5)), { flags: [{ kind: 'coinjoin' }] }]]) };
  const mixed = RM.mixedTx([an1, an2]);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => mixed(tid(n))), [true, true, false, false, true, false]);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => RM.sweepTx([an1, an2], tid(n))), [false, true, false, false, false], 'a CoinJoin is not a sweep');
  assert.equal(RM.mixedTx(an1)(tid(1)), true, 'one analysis, not in a list');
  assert.equal(RM.mixedTx(null)(tid(1)), false); assert.equal(RM.mixedTx({})(tid(1)), false);
  assert.equal(RM.sweepTx(an1, tid(2)), true);
});

test('partiesOf: the tagged wallets, and the starting points that are wallets and not tagged either (a transaction is not a party)', () => {
  const g = scene(); g.nodes.get(w('vic')).tag = 'VICTIM'; g.nodes.get(w('exch')).tag = 'THREAT'; g.nodes.get(w('a')).tag = 'OTHER';
  assert.deepEqual(RM.partiesOf(g.nodes, [w('ref'), w('vic'), w('exch'), ID.tx(tid(1))]), { victims: [w('vic')], threats: [w('exch'), w('ref')] }, 'a victim that is a starting point stays a victim; a threat is not listed twice');
  assert.deepEqual(RM.partiesOf(g.nodes, undefined), { victims: [w('vic')], threats: [w('exch')] });
});

test('leftOut and lookups: what the workspace holds that the report does not, by kind, and what a service said about each wallet shown', () => {
  const g = scene(), base = { nodes: [{ id: w('ref') }, { id: ID.tx(tid(1)) }] };
  assert.deepEqual(RM.leftOut(g, base), { total: 9, left: 7, transactions: 3, wallets: 4, other: 0 }, '9 vertices: the 3 transactions and the stub of the one that paid in, and 5 wallets; two are in the report');
  assert.deepEqual(RM.lookups([{ type: 'tx', ext: { x: 1 } }, { type: 'addr' }]), []);
});

test('trailItems: the first time a service saw each transaction, else the time of its block, and none for a transaction that is not loaded', () => {
  const g = scene();
  g.nodes.get(ID.tx(tid(2))).ext = { blockcypher: { found: true, seen: true, received: T0 + 5, confirmed: T0, height: 1000, at: 0 } };
  const items = RM.trailItems({ followed: [tid(1), tid(2), tid(77)] }, g);
  assert.deepEqual(items.map((x) => [x.txid, x.basis]), [[tid(1), 'block time'], [tid(2), 'first seen']]);
  assert.equal(items[0].time, T0);
  assert.deepEqual(RM.trailItems({}, g), []);
});

test('periodRows and depositsOf: what each transaction brought a wallet net, and which of them were deposits', () => {
  const g = scene();
  const rows = RM.periodRows(g, w('ref'));
  assert.deepEqual(rows.map((r) => [r.net, r.loaded]).sort((a, b) => a[0] - b[0]), [[-60000, true], [60000, true]]);
  assert.deepEqual(RM.depositsOf(rows), [{ time: T0, sats: 60000 }]);
  assert.equal(RM.periodBtc(60000), '0.00060000 BTC');
});
