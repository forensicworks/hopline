'use strict';
const test = require('node:test');
const assert = require('node:assert');
const nodeCrypto = require('node:crypto');
const { Graph, ID } = require('../public/js/hopline-model.js');
const An = require('../public/js/hopline-analysis.js');
const RP = require('../public/js/hopline-report.js');

const tid = (n) => ('0' + n.toString(16)).slice(-2).repeat(32);
const sha = (s) => nodeCrypto.createHash('sha256').update(s, 'utf8').digest('hex');
const BECH = 'bc1qm34lsc65zpw79lxes69zkqmk6ee3ewf0j77s3h';

function tx(n, ins, outs, time, extra) {
  return Object.assign({
    txid: tid(n), fee: 200, weight: 800, version: 2, locktime: 0, status: { confirmed: true, block_height: 700000 + n, block_time: time },
    vin: ins.map(([p, vout, addr, value]) => ({ txid: tid(p), vout, sequence: 4294967293, is_coinbase: false, prevout: { scriptpubkey_address: addr, scriptpubkey_type: 'v0_p2wpkh', value } })),
    vout: outs.map(([addr, value]) => ({ scriptpubkey_address: addr, scriptpubkey_type: 'v0_p2wpkh', value }))
  }, extra);
}

/** A small graph: tx 2 (later) is added before tx 1 on purpose, tx 1 pays the wallet back (a likely change) and tx 2 is a consolidation. */
function sample() {
  const g = new Graph();
  g.addTx(tx(2, [[80, 0, 'k0', 10000], [81, 0, 'k1', 10000], [82, 0, 'k2', 10000], [83, 0, 'k3', 10000], [84, 0, 'k4', 10000]], [['sink', 49000]], 1650006000));
  g.addTx(tx(1, [[90, 0, 'me', 100000]], [['shop', 60000], ['me', 39000]], 1650000000));
  g.addOutspends(tid(1), [{ spent: true, txid: tid(2), vin: 0, status: { confirmed: true, block_time: 1650006000 } }, { spent: false }]);
  g.nodes.get(ID.tx(tid(1))).source = 'https://mempool.space/api'; g.nodes.get(ID.tx(tid(1))).fetchedAt = 1700000000; g.nodes.get(ID.tx(tid(1))).spendsCheckedAt = 1700000005;
  g.refreshDerived();
  return g;
}

function modelOf(g, over) {
  const an = An.analyse(g, {}), atx = {};
  an.tx.forEach((r, id) => { if (r.flags.length || r.change || r.chain) atx[id] = { flags: r.flags.map((f) => ({ kind: f.kind, short: f.short, title: f.title })), change: r.change && { vout: r.change.vout, edgeId: r.change.edgeId, address: r.change.address, confidence: r.change.confidence, reasons: r.change.reasons }, chain: r.chain }; });
  const nodes = JSON.parse(JSON.stringify(Array.from(g.nodes.values()))), edges = JSON.parse(JSON.stringify(Array.from(g.edges.values())));
  return Object.assign({
    title: 'Case 12', preparedBy: 'A. Analyst', generated: 1700000100000, nodes, edges,
    evidence: { format: 'hopline-workspace', version: 1, nodes, edges, evidence: { counts: { nodes: nodes.length, edges: edges.length } } },
    analysis: { tx: atx, chains: [], clusters: an.clusters.list.map((c) => ({ label: c.label, size: c.size, addrs: c.addrs, txs: c.txs })), skipped: an.clusters.skipped },
    known: () => null, fiat: null, fiatNote: '', image: null, fingerprint: (n) => (An.fingerprint(n) || {}).text || ''
  }, over);
}

test('sha256Hex agrees with node\'s own SHA-256, on text with accents and astral characters', async () => {
  for (const s of ['', 'abc', 'Zürich — 東京 😀', 'x'.repeat(10000)]) assert.equal(await RP.sha256Hex(s), sha(s));
});

test('the report: title, who and when, the findings with reasons, the transactions in time order, and the integrity block', async () => {
  const g = sample(), r = await RP.build(modelOf(g));
  assert.match(r.html, /^<!doctype html>/);
  assert.match(r.html, /<h1>Case 12<\/h1>/); assert.match(r.html, /Prepared by A\. Analyst/); assert.match(r.html, /2023-11-14 22:15:00 UTC/);
  assert.match(r.html, /CONSOL 5→1/); assert.match(r.html, /Consolidation: 5 inputs gathered into 1 output/);
  assert.match(r.html, /Likely change:<\/b> output 1/); assert.match(r.html, /also one of the inputs/); assert.match(r.html, /class="chg"/, 'the change output row is highlighted');
  const order = [...r.html.matchAll(/<section class="tx" id="tx-([0-9a-f]{64})"/g)].map((m) => m[1]);
  assert.deepEqual(order, [tid(1), tid(2)], 'the earlier transaction first although it was loaded second');
  assert.match(r.html, /0\.00060000 BTC/); assert.match(r.html, /spent by <code>/); assert.match(r.html, /unspent/);
  assert.match(r.html, /Retrieved 2023-11-14 22:13:20 UTC from mempool\.space; spent\/unspent status as of 2023-11-14 22:13:25 UTC/);
  assert.match(r.html, /Retrieved at an unknown time/, 'a transaction without provenance says so');
  assert.match(r.html, /Address clusters \(1\)/); assert.match(r.html, /Method and limits/);
  assert.match(r.html, /Wallet habits: version 2/);
});

test('every word that came from outside is escaped; the only script is the inert data block, which cannot end early', async () => {
  const g = sample(), n = g.nodes.get(ID.addr('me'));
  n.label = '<img src=x onerror=alert(1)>Suspect'; n.note = '</script><script>alert(2)</script>'; n.tag = 'THREAT';
  const m = modelOf(g, { title: '<b>Case</b> & "quotes"', preparedBy: "<i>me</i>", fiatNote: '<u>note</u>', known: (a) => (a === 'shop' ? { label: '<svg onload=alert(3)>Shop', pack: '<b>pack</b>', category: '<c>', note: '<n>' } : null) });
  m.nodes.find((x) => x.id === 'tx:' + tid(1)).source = 'https://x.example/api';
  const r = await RP.build(m);
  assert.ok(!/<img src=x/.test(r.html) && !/<svg onload/.test(r.html) && !/<b>Case/.test(r.html) && !/<i>me/.test(r.html) && !/<u>note/.test(r.html) && !/<b>pack/.test(r.html));
  assert.ok(r.html.includes('&lt;img src=x onerror=alert(1)&gt;Suspect') && r.html.includes('&lt;b&gt;Case&lt;/b&gt; &amp; &quot;quotes&quot;'));
  const scripts = r.html.match(/<script[\s>]/g) || [];
  assert.equal(scripts.length, 1); assert.match(r.html, /<script type="application\/json" id="hopline-evidence">/);
  const block = /<script type="application\/json" id="hopline-evidence">(.*?)<\/script>/s.exec(r.html)[1];
  assert.ok(!block.includes('<') && !block.includes('>'), 'no markup characters inside the data block');
  assert.equal(JSON.parse(block).nodes.find((x) => x.id === 'addr:me').note, '</script><script>alert(2)</script>', 'and it still reads back exactly');
});

test('the stated hashes are right: the evidence block, and the whole file with the document hash zeroed', async () => {
  const r = await RP.build(modelOf(sample()));
  const block = /<script type="application\/json" id="hopline-evidence">(.*?)<\/script>/s.exec(r.html)[1];
  assert.equal(block, r.text); assert.equal(sha(block), r.hash);
  assert.match(r.html, new RegExp('id="evidence-hash">' + r.hash + '<'));
  assert.match(r.html, new RegExp('id="document-hash">' + r.docHash + '<'));
  assert.equal(sha(r.html.replace(r.docHash, RP.ZERO)), r.docHash, 'hashing the file with the document hash zeroed gives the document hash');
  assert.notEqual(r.docHash, RP.ZERO);
  const again = await RP.build(modelOf(sample()));
  assert.equal(again.hash, r.hash, 'the same evidence gives the same hash');
  const other = modelOf(sample()); other.evidence.evidence.counts.nodes++;
  assert.notEqual((await RP.build(other)).hash, r.hash);
});

test('fiat values and the picture appear when given, and are absent when not', async () => {
  const m = modelOf(sample(), { fiat: (s) => '$' + (s / 1e8 * 40000).toFixed(2), fiatNote: 'Shown in USD at the price at each transaction\'s own time.', image: 'data:image/png;base64,AAAA' });
  const r = await RP.build(m);
  assert.match(r.html, /\$24\.00/); assert.match(r.html, /<img class="graph" alt="[^"]*" src="data:image\/png;base64,AAAA">/); assert.match(r.html, /Fiat values/);
  const plain = await RP.build(modelOf(sample()));
  assert.ok(!/<img/.test(plain.html) && !/\$24/.test(plain.html) && !/Fiat values/.test(plain.html));
});

test('a long list is cut with a note while the embedded data keeps everything; an empty model still renders', async () => {
  const g = new Graph();
  for (let i = 0; i < 520; i++) g.addTx(tx(1000 + i, [[5000 + i, 0, 'a' + i, 10000]], [['b' + i, 9000]], 1650000000 + i, { txid: (i + 1).toString(16).padStart(64, '0') }));
  g.refreshDerived();
  const m = modelOf(g), r = await RP.build(m);
  assert.equal((r.html.match(/<section class="tx"/g) || []).length, 500); assert.match(r.html, /Only the first 500 of 520 are listed/);
  assert.equal(JSON.parse(/<script type="application\/json" id="hopline-evidence">(.*?)<\/script>/s.exec(r.html)[1]).nodes.filter((x) => x.type === 'tx' && x.loaded).length, 520);
  const empty = await RP.build({ title: '', generated: 0, nodes: [], edges: [], evidence: { nodes: [], edges: [] }, analysis: null });
  assert.match(empty.html, /No loaded transaction in this selection/); assert.match(empty.html, /Hopline investigation report/);
});

test('known wallets, tags and notes get their own table, with the pack named', async () => {
  const g = sample(); g.nodes.get(ID.addr('me')).tag = 'THREAT'; g.nodes.get(ID.addr('me')).note = 'seen twice';
  const r = await RP.build(modelOf(g, { known: (a) => (a === 'shop' ? { label: 'Acme Exchange', pack: 'OFAC-like pack', category: 'EXCH', note: 'listed 2023' } : null) }));
  assert.match(r.html, /Labelled wallets \(2\)/); assert.match(r.html, /known: Acme Exchange \(OFAC-like pack\)/); assert.match(r.html, /\[EXCH\]/); assert.match(r.html, /tag THREAT/); assert.match(r.html, /seen twice/);
});

test('the report lists where the names came from: each pack that names a wallet in it, with its source, licence, credit and date', async () => {
  const g = sample();
  const known = (a) => (a === 'shop' ? { label: 'Acme Exchange', pack: 'List one', claims: [{ label: 'Acme Exchange', pack: 'List one' }, { label: 'Acme', pack: 'List two' }, { label: 'A', pack: '' }] } : null);
  const packs = [{ name: 'List one', source: 'U.S. Treasury <list>', licence: 'Public domain', attribution: 'The Treasury', asOf: '2026-10-21' }, { name: 'List two', source: '', licence: '', attribution: '', asOf: '' },
                 { name: 'Unused list', source: 'nobody', licence: 'x', attribution: 'x', asOf: '2020-01-01' }];
  const r = await RP.build(modelOf(g, { known, packs }));
  assert.match(r.html, /<h3>Sources of the names<\/h3>/);
  assert.match(r.html, /<li>List one - U\.S\. Treasury &lt;list&gt;; licence: Public domain; credit: The Treasury; data as of 2026-10-21<\/li>/);
  assert.match(r.html, /<li>List two<\/li>/, 'a pack that says nothing about itself is still named');
  assert.doesNotMatch(r.html, /Unused list/, 'a pack that names nothing in the report is not listed');
  assert.doesNotMatch((await RP.build(modelOf(g, { known }))).html, /Sources of the names/, 'nothing to list without the packs');
  assert.doesNotMatch((await RP.build(modelOf(g, { known: () => null, packs }))).html, /Sources of the names/, 'and nothing when no pack names a wallet');
});

test('the wallets table has a balance column: what the server reported, with the time, and "not read" otherwise', async () => {
  const g = sample();
  g.addAddressStats('me', { chain_stats: { funded_txo_sum: 139000, spent_txo_sum: 100000, tx_count: 2 }, mempool_stats: { funded_txo_sum: 7000, spent_txo_sum: 0, tx_count: 1 } }, { at: 1700000000, source: 'https://mempool.space/api' });
  const r = await RP.build(modelOf(g));
  assert.match(r.html, /<th>Balance<\/th>/);
  assert.match(r.html, /0\.00039000 BTC<div class="hint">as of 2023-11-14 22:13:20 UTC; \+0\.00007000 BTC unconfirmed<\/div>/s);
  assert.match(r.html, /<span class="hint">not read<\/span>/);
  assert.match(r.html, /its <i>Balance<\/i> is what the server reported for the whole address/);
});

test('a group shown as one vertex is listed in full, with its numbers, and everything in it is escaped', async () => {
  const members = [];
  for (let i = 0; i < 4; i++) members.push({ id: ID.tx(tid(10 + i)), amount: 1000 * (i + 1), time: 1650000000 + i * 60 });
  const m = modelOf(sample(), { groups: [{ id: 'grp:1', text: '4 transactions to <img src=x onerror=alert(1)>', anchor: ID.addr('me'), dir: 'next', kind: 'party', party: ID.addr('x'), count: 4, total: 10000, min: 1000, max: 4000, first: 1650000000, last: 1650000180, members }] });
  const r = await RP.build(m);
  assert.match(r.html, /<h2>Groups shown as one vertex<\/h2>/);
  assert.match(r.html, /4 members · 0\.00010000 BTC in total \(each 0\.00001000 to 0\.00004000\)/);
  members.forEach((x) => assert.ok(r.html.includes(x.id.slice(3)), 'every member is listed'));
  assert.ok(!r.html.includes('<img src=x'), 'the text of a group is escaped');
  assert.match(r.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(r.html, /forward from <code>me<\/code>/);
});

test('with no group the report has no groups section, and a very large group is cut with a note', async () => {
  assert.ok(!(await RP.build(modelOf(sample()))).html.includes('Groups shown as one vertex'));
  const big = []; for (let i = 0; i < 600; i++) big.push({ id: ID.tx(tid(i % 200).slice(0, 63) + String(i % 10)), amount: 1000, time: null });
  const r = await RP.build(modelOf(sample(), { groups: [{ id: 'grp:2', text: '600 transactions', anchor: ID.addr('me'), dir: 'prev', kind: 'small', party: null, count: 600, total: 600000, min: 1000, max: 1000, first: null, last: null, members: big }] }));
  assert.match(r.html, /times unknown · behind <code>me<\/code>/);
  assert.match(r.html, /The first 500 of 600 are listed; the embedded data has them all\./);
});

test('analysisFor: the findings are cut to the vertices that are in the report, so nothing left out comes in through a chain or a cluster', () => {
  const an = An.analyse(sample(), {}), all = RP.analysisFor(an, () => true);
  assert.ok(all.tx[ID.tx(tid(2))].flags.some((f) => f.short.startsWith('CONSOL')), 'the consolidation is found'); assert.equal(all.tx[ID.tx(tid(1))].change.vout, 1, 'and the change');
  assert.equal(all.clusters.length, 1); assert.equal(all.clusters[0].addrs.length, 5);
  const drop = all.clusters[0].addrs[0], cut = RP.analysisFor(an, (id) => id !== ID.tx(tid(2)) && id !== drop && id !== ID.addr('me'));
  assert.ok(!(ID.tx(tid(2)) in cut.tx), 'a transaction that is not in the report has no finding');
  assert.equal(cut.tx[ID.tx(tid(1))].change, null, 'a change output that is not in the report is not named');
  assert.equal(cut.clusters.length, 1); assert.equal(cut.clusters[0].size, 5, 'the size is the whole cluster');
  assert.ok(!cut.clusters[0].addrs.includes(drop) && cut.clusters[0].addrs.length === 4 && cut.clusters[0].txs.length === 0, 'its addresses and transactions are cut to what is in the report');
  const none = RP.analysisFor(an, () => false);
  assert.deepEqual(none, { tx: {}, chains: [], clusters: [] });
});

test('a page can say what made the report and what it covers; the workspace wording is the default', async () => {
  const d = await RP.build(modelOf(sample()));
  assert.match(d.html, /made with Hopline workspace/); assert.match(d.html, /This is what was on screen when the report was made\./);
  const w = await RP.build(modelOf(sample(), { madeWith: 'Hopline wallet', scopeText: 'This is 2 transactions of the wallet <b>me</b>.' }));
  assert.match(w.html, /made with Hopline wallet/); assert.ok(!/made with Hopline workspace/.test(w.html));
  assert.match(w.html, /This is 2 transactions of the wallet &lt;b&gt;me&lt;\/b&gt;\./, 'what the page says is escaped');
  assert.ok(!/This is what was on screen/.test(w.html));
});

// ---- how far the trace got ----------------------------------------------------------------------------
function traceModel() {
  return {
    reference: 'addr:me', referenceName: 'Me <script>alert(1)</script>',
    route: { fromName: 'Exchange <b>X</b>', toName: 'Me', viaHub: ['Service "hub"'], steps: [
      { txid: tid(1), time: 1650000000, nIn: 1, nOut: 2, coinOut: 60000, merges: false }, { txid: tid(2), time: 1650006000, nIn: 5, nOut: 1, coinOut: 49000, merges: true }] },
    handoffs: [{ dir: 'deposit', service: '<img src=x onerror=1>', address: 'bc1qsvc', txid: tid(1), time: 1650000000, amount: 60000, outputs: 1, walletAddress: 'bc1qbefore', depth: 1 },
               { dir: 'withdrawal', service: 'Exchange', address: 'bc1qex', txid: tid(2), time: 1650006000, amount: 9000, outputs: 1, walletAddress: null, depth: 2 }],
    openEnds: {
      next: { count: 3, sats: 12345, unchecked: 2, notLoaded: 1, named: [{ label: 'Svc <i>', count: 1, sats: 700 }], rows: [{ kind: 'unchecked', address: 'bc1qopen', amount: 12000, txid: tid(2), depth: 2 }, { kind: 'spent', address: null, amount: null, txid: tid(9), depth: 3 }] },
      prev: { count: 0, sats: 0, unchecked: 0, notLoaded: 0, named: [], rows: [] }
    }
  };
}

test('report: a trace whose reference is not on screen says so and names nothing in its place', () => {
  const t = traceModel(); t.reference = null; t.referenceName = ''; t.route = undefined;
  const model = modelOf(sample(), { trace: t }), html = RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64));
  assert.ok(html.includes('<h2>How far the trace got</h2>') && html.includes('so a missing row only means none was found there. The reference is not on screen, so it is not named here.</p>'));
  const readable = html.replace(/<script type="application\/json"[\s\S]*$/, '');
  assert.ok(!readable.includes('Reference:') && !readable.includes('null') && !readable.includes('addr:me'), 'not the word null either');
  assert.ok(html.includes('<h3>Service hand-offs (2)</h3>'), 'the rest of the section is kept');
  const on = modelOf(sample(), { trace: traceModel() });
  assert.ok(RP.render(on, RP.evidenceText(on.evidence), 'a'.repeat(64)).includes('Reference: <b>Me &lt;script&gt;'), 'while it is on screen it is named');
});

test('report: how far the trace got has the route, the hand-offs and the open ends, and every name from outside is escaped', () => {
  const model = modelOf(sample(), { trace: traceModel() }), html = RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64));
  assert.ok(html.includes('<h2>How far the trace got</h2>'));
  assert.ok(html.includes('Route: Exchange &lt;b&gt;X&lt;/b&gt; to Me (2 transactions)'));
  assert.ok(html.includes('Only found across Service &quot;hub&quot;'), 'a route across a service wallet says so');
  assert.ok(html.includes('merges many inputs: coins of other origins join the route here'));
  assert.ok(html.includes('<h3>Service hand-offs (2)</h3>') && html.includes('deposit (into the service)') && html.includes('withdrawal (out of the service)'));
  assert.ok(html.includes('&lt;img src=x onerror=1&gt;'));
  assert.ok(html.includes('<h3>Where the money went: open ends (3)</h3>') && html.includes('2 outputs never looked up to see whether it was spent, 1 spender not loaded'));
  assert.ok(html.includes('Svc &lt;i&gt; (0.00000700 BTC)'), 'a named wallet where a branch ended');
  assert.ok(html.includes('spender not loaded') && html.includes('bc1qopen'));
  assert.ok(!html.includes('Where the money came from'), 'a side with nothing open and nothing named is left out');
  assert.ok(!/<script>alert|<img src=x|Exchange <b>X<\/b>|Svc <i>/.test(html.replace(/<script type="application\/json"[\s\S]*$/, '')), 'nothing from outside is HTML');
  assert.ok(html.includes('Routes, hand-offs and open ends</b> follow each coin'));
});

test('report: a wallet a list names that is not a service is a row marked named, and the heading and columns stop saying service only then', () => {
  const tm = traceModel();
  tm.handoffs.push({ kind: 'named', dir: 'deposit', service: 'Ransomware <b>Acme</b>', address: 'bc1qlst', txid: tid(3), time: 1650009000, amount: 700, outputs: 1, walletAddress: 'bc1qbefore2', depth: 3 });
  const model = modelOf(sample(), { trace: tm }), html = RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64));
  assert.ok(html.includes('<h3>Hand-offs (3)</h3>') && !html.includes('Service hand-offs'), 'the heading no longer says service');
  assert.ok(html.includes('<th>Name</th><th>Wallet</th>'));
  assert.ok(html.includes('into the wallet') && html.includes('<i>named</i> Ransomware &lt;b&gt;Acme&lt;/b&gt;'), 'the row says what it is, and the name is escaped');
  assert.ok(html.includes('deposit (into the service)'), 'a service row is worded as before');
  assert.ok(html.includes('A row marked <i>named</i> is a wallet a sanctions or ransomware list names, not a service'));
  assert.ok(!html.replace(/<script type="application\/json"[\s\S]*$/, '').includes('Ransomware <b>'), 'nothing from outside is HTML');
});

test('report: outside look-ups name each source, how many wallets it was asked about and when, and everything from outside is escaped', () => {
  const lookups = [
    { address: 'bc1qone', source: 'arkham', sourceName: 'Arkham Intelligence', found: true, label: 'Binance <b>Hot</b>', category: 'cex', tags: ['CEX', 'Hot wallet'], note: 'Exchange', at: 1700000000 },
    { address: 'bc1qtwo', source: 'arkham', sourceName: 'Arkham Intelligence', found: false, label: '', category: '', tags: [], note: '', at: 1700003600 },
    { address: 'bc1qone', source: 'other', sourceName: 'Other <i>list</i>', found: true, label: 'Pool', category: 'pool', tags: [], note: '', at: 0 }];
  const model = modelOf(sample(), { lookups }), html = RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64));
  assert.ok(html.includes('<h2>Outside look-ups</h2>'));
  assert.ok(html.includes('Arkham Intelligence - 2 wallets asked, 1 named, asked between 2023-11-14 22:13:20 UTC and 2023-11-14 23:13:20 UTC'), 'each source, with how many wallets and when');
  assert.ok(html.includes('Other &lt;i&gt;list&lt;/i&gt; - 1 wallet asked, 1 named'), 'a source with no time says nothing about when');
  assert.ok(html.includes('Binance &lt;b&gt;Hot&lt;/b&gt;') && html.includes('<span class="hint">no entry</span>') && html.includes('CEX, Hot wallet'));
  assert.ok(!/Binance <b>Hot|Other <i>list/.test(html.replace(/<script type="application\/json"[\s\S]*$/, '')), 'nothing from outside is HTML');
  assert.ok(html.includes('nothing a service said was applied to a wallet automatically') && html.includes('and from outside look-ups are third-party claims'));
  const none = modelOf(sample(), {}), plain = RP.render(none, RP.evidenceText(none.evidence), 'a'.repeat(64));
  assert.ok(!plain.includes('Outside look-ups') && !plain.includes('outside look-ups'), 'no look-up, no section and no line about it');
});

test('report: without a trace there is no such section and no line about it in the limits', () => {
  const model = modelOf(sample(), {}), html = RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64));
  assert.ok(!html.includes('How far the trace got') && !html.includes('Routes, hand-offs and open ends'));
});

test('report: a route step that is not loaded says so', () => {
  const t = traceModel();
  t.route.steps[0].loaded = false;
  const model = modelOf(sample(), { trace: t }), html = RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64));
  assert.ok(html.includes('not loaded: known from the spends on either side of it'));
});

test('report: it says how much of what was loaded it leaves out, with counts, and says nothing when nothing is left out', () => {
  const g = sample();
  let model = modelOf(g, { leftOut: { total: 4117, left: 4082, transactions: 1547, wallets: 2534, other: 1 } }), html = RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64));
  assert.ok(html.includes('<b>Not everything that was loaded is in this report.</b> 4,082 of the 4,117 vertices in the workspace (1,547 transactions, 2,534 wallets, 1 of other kinds) were not on screen when it was made'), html.match(/Not everything[^<]*/));
  assert.ok(html.includes('including any finding that rests on them') && html.includes('without <i>Visible part only</i>'));
  assert.ok(html.indexOf('Read this first') < html.indexOf('Not everything that was loaded'), 'right under the first notice, before the summary');
  assert.ok(html.indexOf('Not everything that was loaded') < html.indexOf('<h2>Summary</h2>'));
  for (const lo of [{ total: 10, left: 0, transactions: 0, wallets: 0, other: 0 }, undefined, null]) {
    model = modelOf(g, { leftOut: lo }); html = RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64));
    assert.ok(!html.includes('Not everything that was loaded'), JSON.stringify(lo));
  }
});

test('the wallets table ends with what the balances say: how many were read, the oldest read, who held what, and that a wallet not read is not counted as empty', async () => {
  const g = sample();
  const stat = (a, f, s) => g.addAddressStats(a, { chain_stats: { funded_txo_sum: f, spent_txo_sum: s, tx_count: 2 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 } }, { at: 1700000000 });
  stat('me', 139000, 100000); stat('shop', 60000, 55000); stat('sink', 49000, 49000);                  // holds 39,000, holds 5,000 (small), empty
  const wallets = Array.from(g.nodes.values()).filter((n) => n.type === 'addr').length;
  const r = await RP.build(modelOf(g, { dustSats: 10000 }));
  const m = new RegExp('Balances were read for 3 of ' + wallets + ' wallets \\(the oldest read 2023-11-14 22:13:20 UTC\\): 1 held funds \\(0\\.00010000 BTC or more\\), 1 a smaller amount, 1 held nothing\\. The ' + (wallets - 3) + ' not read are not counted as empty\\.');
  assert.match(r.html, m);
  const plain = await RP.build(modelOf(g));
  assert.match(plain.html, /: 2 held funds, 1 held nothing\./, 'with no limit there is no small band');
  assert.doesNotMatch(plain.html, /a smaller amount/);
  const none = await RP.build(modelOf(sample()));
  assert.doesNotMatch(none.html, /Balances were read for/, 'nothing to say when no balance was read');
});

test('report: two services for the same transaction are two rows, each with its own address, and the one that names no peer has none', () => {
  const rows = [
    { txid: tid(1), time: 1650000000, source: 'blockcypher', sourceName: 'BlockCypher', found: true, seen: true, received: 1649999000.5, confirmed: 1650000000, relay: '203.0.113.9:8333', height: 700001, at: 1700000000,
      url: 'https://api.blockcypher.com/v1/btc/main/txs/' + tid(1) + '?limit=1' },
    { txid: tid(1), time: 1650000000, source: 'blockchaincom', sourceName: 'Blockchain.com', found: true, seen: true, received: 1649999003, confirmed: 1650000000, relay: '', height: 700001, at: 1700000009,
      url: 'https://blockchain.info/rawtx/' + tid(1) }];
  const render = (over) => { const m = modelOf(sample(), over); return RP.render(m, RP.evidenceText(m.evidence), 'a'.repeat(64)); };
  const html = render({ timeEvidence: rows, timeRelay: true });
  assert.ok(html.includes('BlockCypher - 1 transaction asked, 1 with a first-seen time') && html.includes('Blockchain.com - 1 transaction asked, 1 with a first-seen time'), 'each service is told on its own line');
  assert.equal(html.split('class="url"').length - 1, 2, 'each row has the address that was asked');
  assert.ok(html.includes('<td>BlockCypher, ') && html.includes('<td>Blockchain.com, ') && html.includes('https://blockchain.info/rawtx/' + tid(1)), 'the service is named in each row');
  assert.ok(html.includes('203.0.113.9:8333') && html.includes('<td></td>'), 'the peer of the one, and nothing for the one that names none');
  const without = render({ timeEvidence: rows, timeRelay: false, timePeersLeft: true });
  assert.ok(!without.includes('203.0.113.9') && without.includes('may still name its peer') && without.split('class="url"').length - 1 === 2, 'the peers left out, the addresses still there');
});

test('report: the network of a peer is shown under the peer and only when the peers are, and it is said to be today\'s answer', () => {
  const row = { txid: tid(1), time: 1650000000, source: 'blockcypher', sourceName: 'BlockCypher', found: true, seen: true, received: 1649999000.5, confirmed: 1650000000, relay: '203.0.113.9:8333', height: 700001, at: 1700000000,
                url: 'https://api.blockcypher.com/v1/btc/main/txs/' + tid(1) + '?limit=1', network: 'AS64496 EXAMPLE-AS Example <b>Hosting</b> Ltd, 203.0.113.0/24, registered as EXAMPLE-NET (NL)' };
  const render = (over) => { const m = modelOf(sample(), over); return RP.render(m, RP.evidenceText(m.evidence), 'a'.repeat(64)); };
  const html = render({ timeEvidence: [row], timeRelay: true });
  assert.ok(html.includes('203.0.113.9:8333</code><br><span class="hint">AS64496 EXAMPLE-AS Example &lt;b&gt;Hosting&lt;/b&gt; Ltd, 203.0.113.0/24, registered as EXAMPLE-NET (NL)</span>'), 'under the peer, as inert text');
  assert.ok(html.includes('what RIPE NCC\'s RIPEstat said on the day it was asked') && html.includes('not necessarily the one when the transaction was sent'), 'the words that say how far to trust it');
  const plain = render({ timeEvidence: [Object.assign({}, row, { network: '' })], timeRelay: true });
  assert.ok(!plain.includes('RIPEstat') && !plain.includes('<br><span class="hint">'), 'no network looked up: no line and no sentence about it');
  const without = render({ timeEvidence: [Object.assign({}, row, { relay: '', network: '' })], timeRelay: false, timePeersLeft: true });
  assert.ok(!without.includes('AS64496') && !without.includes('RIPEstat') && !without.includes('203.0.113.9'), 'with the peers left out nothing about the peer or its network is in the table');
});

test('report: the address that was asked is shown with each lookup as text, never as a link, and the peers left out are said to be in the reply there', () => {
  const rows = [
    { txid: tid(1), time: 1650000000, source: 'blockcypher', sourceName: 'BlockCypher', found: true, seen: true, received: 1649999000.5, confirmed: 1650000000, relay: '203.0.113.9:8333', height: 700001, at: 1700000000,
      url: 'https://api.blockcypher.com/v1/btc/main/txs/' + tid(1) + '?limit=1&x=1' },
    { txid: tid(2), time: 1650006000, source: 'blockcypher', sourceName: 'BlockCypher', found: true, seen: false, received: null, confirmed: 1650006000, relay: '', height: 700002, at: 1700000005 }];
  const render = (over) => { const m = modelOf(sample(), over); return RP.render(m, RP.evidenceText(m.evidence), 'a'.repeat(64)); };
  const without = render({ timeEvidence: rows, timeRelay: false });
  assert.ok(without.includes('<code class="url">https://api.blockcypher.com/v1/btc/main/txs/' + tid(1) + '?limit=1&amp;x=1</code>'), 'in the last cell, escaped');
  assert.equal(without.split('class="url"').length - 1, 1, 'one for the lookup that has an address, none for the one that has not');
  assert.ok(without.includes('<th>Source, asked, and the address asked</th>'));
  assert.ok(!/<a [^>]*href="https:\/\/api\.blockcypher/.test(without) && !without.includes('href="https://api.blockcypher'), 'text to copy, not something to click: the report makes no request');
  assert.ok(without.includes('were left out of this report, but the reply at the address given with each transaction may still name its peer, and anyone who opens that address can read it.'));
  const withPeers = render({ timeEvidence: rows, timeRelay: true });
  assert.ok(withPeers.includes('class="url"') && !withPeers.includes('may still name its peer'), 'with the peers shown there is nothing to warn about');
  const quiet = render({ timeEvidence: rows.map((r) => Object.assign({}, r, { relay: '' })), timeRelay: false });
  assert.ok(quiet.includes('left out of this report (none was recorded).') && !quiet.includes('may still name its peer'), 'no peer was recorded: nothing to say about one');
  const left = render({ timeEvidence: rows.map((r) => Object.assign({}, r, { relay: '' })), timeRelay: false, timePeersLeft: true });
  assert.ok(left.includes('may still name its peer') && !left.includes('none was recorded'), 'peers that were recorded and taken out before the report was made are not "none recorded"');
  const old = render({ timeEvidence: rows.map((r) => Object.assign({}, r, { url: '' })), timeRelay: false });
  assert.ok(!old.includes('class="url"'), 'no address, no empty line');
});

test('report: when a service first saw transactions has its own table, the block time is said to be the miner\'s, and the peers stay out unless asked for', () => {
  const Style = require('../public/js/hopline-style.js');
  const rows = [
    { txid: tid(1), time: 1650000000, source: 'blockcypher', sourceName: 'BlockCypher', found: true, seen: true, received: 1649999000.5, confirmed: 1650000000, relay: '203.0.113.9:8333', height: 700001, at: 1700000000 },
    { txid: tid(2), time: 1650006000, source: 'blockcypher', sourceName: 'BlockCypher', found: true, seen: false, received: null, confirmed: 1650006000, relay: '', height: 700002, at: 1700000005 }];
  const render = (over) => { const m = modelOf(sample(), over); return RP.render(m, RP.evidenceText(m.evidence), 'a'.repeat(64)); };
  const withPeers = render({ timeEvidence: rows, timeRelay: true });
  assert.ok(withPeers.includes('<h2>When transactions were first seen</h2>'));
  assert.ok(withPeers.includes('BlockCypher - 2 transactions asked, 1 with a first-seen time, 1 with no record from before the block, asked between ' + Style.fmtTimeFull(1700000000) + ' and ' + Style.fmtTimeFull(1700000005)));
  assert.ok(withPeers.includes(Style.fmtTimeFull(1649999000)) && withPeers.includes('16 min 40 s'), 'the first-seen time and how much earlier than its block');
  assert.ok(withPeers.includes('<span class="hint">no record</span>'), 'no record is not a time');
  assert.ok(withPeers.includes('<th>Peer</th>') && withPeers.includes('203.0.113.9:8333') && withPeers.includes('says who runs the range, not who used it'));
  const without = render({ timeEvidence: rows, timeRelay: false });
  assert.ok(without.includes('<h2>When transactions were first seen</h2>') && without.includes('16 min 40 s'));
  assert.ok(!without.includes('203.0.113.9') && !without.includes('<th>Peer</th>') && without.includes('The peers that passed the transactions on were left out of this report'));
  assert.ok(withPeers.includes('<b>Times:</b>') && withPeers.includes('A first-seen time is what an outside service recorded'));
  const plain = render({});
  assert.ok(!plain.includes('When transactions were first seen') && !plain.includes('A first-seen time is what an outside service recorded'), 'nothing asked, no section');
  assert.ok(plain.includes('<b>Times:</b>') && plain.includes('the time of the block that holds it, which the miner sets'), 'but the block time is always said to be the block\'s');
  assert.ok(plain.includes('a transaction\'s time is the time of its block') && plain.includes('<th>First on chain</th><th>Last on chain</th>') && !plain.includes('<th>First seen</th>'));
  const evil = render({ timeEvidence: [Object.assign({}, rows[0], { sourceName: '<img src=x>', relay: '<b>x</b>' })], timeRelay: true });
  assert.ok(!/<img src=x>|<b>x<\/b>/.test(evil.replace(/<script type="application\/json"[\s\S]*$/, '')), 'nothing from outside is HTML');
});

test('report: the time window has its own table with the reason, says it is a reading and not a measurement, and is absent when nothing was narrowed', () => {
  const TW = require('../public/js/hopline-timewindow.js'), Style = require('../public/js/hopline-style.js');
  const T0 = 1794000000;
  const facts = (over) => Object.assign({ found: true, at: 1700000000, height: 1000, blockTime: T0, vsize: 200, fee: 1000, locktime: 0, seqFinal: false, prev: [], lock: null }, over);
  const rows = TW.reportRows([
    { type: 'tx', txid: tid(1), ext: { chainwindow: TW.clean(facts({ locktime: 998, prev: [{ height: 999, time: T0 - 600, weight: 2000000, txCount: 1500, p25: null }], lock: { height: 998, time: T0 - 1250 } })) } },
    { type: 'tx', txid: tid(2), ext: { chainwindow: TW.clean(facts({ at: 1700000005, height: 1001, blockTime: T0 + 600, fee: 100 })) } }]);
  const render = (over) => { const m = modelOf(sample(), over); return RP.render(m, RP.evidenceText(m.evidence), 'a'.repeat(64)); };
  const html = render({ windowEvidence: rows });
  assert.ok(html.includes('<h2>Time window from block data</h2>'));
  assert.ok(html.includes('not a measurement and not part of the blockchain') && html.includes('Where there is no window'));
  assert.ok(html.includes(Style.fmtTimeFull(T0 - 780)) && html.includes('13 min 0 s') && html.includes(', after block 998, if its wallet sets the locktime') && html.includes('about ' + Style.fmtTimeFull(T0 - 1250 - 180)), 'not before, the window, and each reading with its own time');
  assert.ok(html.includes('<th>From the blocks before</th><th>From its locktime</th>') && html.includes('about ' + Style.fmtTimeFull(T0 - 780) + '. Block 999') && html.includes('had room left, so a miner building it would have taken this transaction') && html.includes('<span class="hint">no window</span>') && html.includes('under what nodes relay'));
  assert.ok(html.includes('A time window is Hopline\'s reading of the blocks before the transaction\'s block'), 'the limits say so too');
  const plain = render({});
  assert.ok(!plain.includes('Time window from block data') && !plain.includes('A time window is Hopline'), 'nothing narrowed, no section');
  const evil = render({ windowEvidence: [Object.assign({}, rows[0], { because: '<img src=x>' })] });
  assert.ok(!evil.replace(/<script type="application\/json"[\s\S]*$/, '').includes('<img src=x>'), 'nothing from outside is HTML');
});

test('report: where the money is now has a table that says whether the numbers add up, names what is not known, and escapes everything', () => {
  const place = (count, sats, wallets) => ({ count, sats, wallets: wallets || [], walletCount: (wallets || []).length });
  const money = (over) => Object.assign({ refs: ['THREAT <b>x</b>'], received: 6000000, coins: 4, txs: 2, fees: 2500,
    resting: place(1, 2900000, [{ address: 'bc1qresting', name: '<i>Mine</i>', amount: 2900000, count: 1, readAt: 1700000000 }]),
    unchecked: place(1, 2850000, [{ address: 'bc1qunknown', name: '', amount: 2850000, count: 1, readAt: null }]), movedOn: place(0, 0), named: place(0, 0),
    mixed: { count: 1, sats: 300, foreign: 200, txids: ['ab'.repeat(32)] }, gap: { count: 0, sats: 0 }, sum: 6000000, off: 0, closes: true, truncated: false }, over);
  const render = (over) => { const m = modelOf(sample(), over); return RP.render(m, RP.evidenceText(m.evidence), 'a'.repeat(64)); };
  const html = render({ money: money() });
  assert.ok(html.includes('<h2>Where the money is now</h2>') && html.includes('0.06000000 BTC in this report'));
  assert.ok(html.includes('Resting (unspent)') && html.includes('bc1qresting') && html.includes('0.02900000 BTC') && html.includes('read 2023-11-14 22:13:20 UTC'), 'what rests, with when the spends were read');
  assert.ok(html.includes('Not checked') && html.includes('not known whether spent') && html.includes('bc1qunknown'), 'not checked is said apart from resting');
  assert.ok(html.includes('Mixed with other money') && html.includes('together with 0.00000200 BTC from others') && html.includes('ab'.repeat(32)));
  assert.ok(html.includes('<th>Received</th><th></th><th class="num">0.06000000 BTC</th><th>Everything received is accounted for.</th>'));
  assert.ok(!html.includes('Moved on, not followed') && !html.includes('Named wallets'), 'a place with nothing in it is not listed');
  assert.ok(html.includes('A coin <i>not checked</i> is one nobody asked the server about'));
  const off = render({ money: money({ closes: false, off: 1350, sum: 5998650 }) });
  assert.ok(off.includes('Does not add up: 0.05998650 BTC accounted for, 1,350 sat unaccounted.'));
  const cut = render({ money: money({ closes: false, truncated: true }) });
  assert.ok(cut.includes('The trail was cut short: the numbers do not add up.'));
  assert.ok(!render({}).includes('Where the money is now'), 'no reference, no section');
  assert.ok(!render({ money: money({ received: 0, coins: 0 }) }).includes('Where the money is now'), 'nothing received, no section');
  const plain = html.replace(/<script type="application\/json"[\s\S]*$/, '');
  assert.ok(!/<b>x<\/b>|<i>Mine<\/i>/.test(plain), 'nothing from outside is HTML');
});

test('the report says when the lists that name a wallet disagree, in the wallet\'s name, with the lists\' own words escaped', async () => {
  const g = sample();
  const known = (a) => (a === 'shop' ? { label: 'Acme Exchange', pack: 'List one', category: 'EXCH' } : null);
  const r = await RP.build(modelOf(g, { known, disagree: (a) => (a === 'shop' ? 'The lists <i>disagree</i> on what kind of service this is.' : '') }));
  assert.match(r.html, /THE LISTS DISAGREE: The lists &lt;i&gt;disagree&lt;\/i&gt; on what kind of service this is\./);
  assert.doesNotMatch(r.html, /<i>disagree<\/i>/, 'text from a list never becomes markup');
  assert.equal((r.html.match(/THE LISTS DISAGREE/g) || []).length, (r.html.match(/known: Acme Exchange/g) || []).length, 'wherever that wallet is named, and nowhere else');
  assert.ok(r.html.includes('known: Acme Exchange'));
  assert.doesNotMatch((await RP.build(modelOf(g, { known }))).html, /THE LISTS DISAGREE/, 'a model that does not say adds nothing');
  assert.doesNotMatch((await RP.build(modelOf(g, { known, disagree: () => '' }))).html, /THE LISTS DISAGREE/, 'and nor does an empty note');
});

test('an OP_RETURN output says what kind of payload it holds: its text, else the protocol or the readable parts, and always the start of its hex', () => {
  const M = require('../public/js/hopline-model.js'), FXR = require('./fixtures/opreturn_real.json').outputs;
  const g = new Graph();
  const out = (script) => ({ scriptpubkey: script, scriptpubkey_type: 'op_return', value: 0 });
  const t = tx(1, [[90, 0, 'me', 100000]], [['shop', 60000]], 1650000000);
  t.vin[0].txid = FXR.counterparty_a.firstInput;
  t.vout.push(out(FXR.runes.script), out(FXR.counterparty_a.script), out(FXR.parts_hemi.script), out('6a0b68656c6c6f20776f726c64'), out(FXR.hex_hash.script));
  g.addTx(t);
  const render = (over) => { const model = modelOf(g, over); return RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64)); };
  const dataLabel = (n) => M.dataLabel(M.dataOf(n));
  const html = render({ dataLabel });
  const hex = (script) => M.decodeOpReturn(script).hex.slice(0, 40);
  assert.ok(html.includes('OP_RETURN Runes runestone (not decoded) · ' + hex(FXR.runes.script)), 'a protocol, then the start of the data');
  assert.ok(html.includes('OP_RETURN Counterparty message (not decoded) · ' + hex(FXR.counterparty_a.script)));
  assert.ok(html.includes('OP_RETURN readable parts: “HEMI” · ' + hex(FXR.parts_hemi.script)), 'readable parts, then the start of the data');
  assert.ok(html.includes('OP_RETURN hello world<'), 'text is as it was');
  assert.ok(html.includes('OP_RETURN ' + hex(FXR.hex_hash.script) + '<'), 'binary is its hex');
  assert.ok(!html.includes('hello world ·'));
  const plain = render({});
  assert.ok(plain.includes('OP_RETURN ' + hex(FXR.runes.script) + '<') && !plain.includes('not decoded'), 'a model that does not say what a payload is gives the hex, as before');
  const hostile = new Graph(); hostile.addTx(tx(2, [[90, 0, 'me', 100000]], [['shop', 60000]], 1650000000));
  hostile.upsertNode({ id: ID.data(tid(2), 5), type: 'data', txid: tid(2), vout: 5, dataHex: 'ab', dataText: '', dataProtocol: 'constructor', dataParts: ['<script>x()</script>'] });
  hostile.upsertEdge({ id: ID.edgeOut(tid(2), 5), source: ID.tx(tid(2)), target: ID.data(tid(2), 5), kind: 'out', txid: tid(2), vout: 5, amount: 0, time: 1650000000 });
  const bad = (() => { const model = modelOf(hostile, { dataLabel }); return RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64)); })();
  assert.ok(bad.includes('OP_RETURN readable parts: “&lt;script&gt;x()&lt;/script&gt;”'), 'what a file says is text in the report, and its protocol name is not taken');
  assert.ok(!bad.includes('<script>x()'));
});

test('report: past the mixed spends is a range for each coin, says what the range is, and escapes everything', () => {
  const place = (count, lo, hi, wallets) => ({ count, lo, hi, wallets: wallets || [], walletCount: (wallets || []).length });
  const none = place(0, 0, 0);
  const beyond = (over) => Object.assign({ trail: 6000000, txs: 2, truncated: false, fees: { lo: 0, hi: 1500 }, resting: none, unchecked: place(2, 5000000, 5900000, [{ address: 'bc1qdeep', name: '<i>Deep</i>', amount: 6100000, lo: 5000000, hi: 5900000, count: 2, readAt: null }]),
                                           movedOn: place(1, 0, 4000, [{ address: 'bc1qaway', name: '', amount: 90000, lo: 0, hi: 4000, count: 1, readAt: null }]), named: none, gap: { count: 0, lo: 0, hi: 0 }, stopped: { count: 0, txids: [] } }, over);
  const money = (b) => ({ refs: ['THREAT'], received: 6000000, coins: 4, txs: 2, fees: 2500, resting: { count: 0, sats: 0, wallets: [], walletCount: 0 }, unchecked: { count: 0, sats: 0, wallets: [], walletCount: 0 }, movedOn: { count: 0, sats: 0, wallets: [], walletCount: 0 }, named: { count: 0, sats: 0, wallets: [], walletCount: 0 },
                           mixed: { count: 1, sats: 6000000, foreign: 400000, txids: ['ab'.repeat(32)] }, gap: { count: 0, sats: 0 }, beyond: b, sum: 6002500, off: 0, closes: true, truncated: false });
  const render = (b) => { const m = modelOf(sample(), { money: money(b) }); return RP.render(m, RP.evidenceText(m.evidence), 'a'.repeat(64)); };
  const html = render(beyond());
  assert.ok(html.includes('<h3>Past the mixed spends</h3>') && html.includes('0.06000000 BTC of these coins went into the mixed spends above'));
  assert.ok(html.includes('Could be (least to most)') && html.includes('0.05000000 to 0.05900000 BTC') && html.includes('bc1qdeep'), 'a coin is shown as the least and the most it can be');
  assert.ok(html.includes('Not checked') && html.includes('Moved on, not followed') && !html.includes('Named wallets') && html.includes('Fees on the way'), 'a place with nothing in it is left out');
  assert.ok(html.includes('It is a range, not a share, and not a finding about who holds the money.'));
  assert.ok(html.includes('The part headed <i>Past the mixed spends</i> carries on as a range for each coin'), 'the method says what the range is');
  assert.ok(!/<i>Deep<\/i>/.test(html.replace(/<script type="application\/json"[\s\S]*$/, '')), 'a name from outside is text, not HTML');
  assert.ok(render(beyond({ stopped: { count: 1, txids: ['cd'.repeat(32)] } })).includes('Not carried through 1 CoinJoin-like transaction'));
  assert.ok(render(beyond({ stopped: { count: 1, txids: ['cd'.repeat(32)], sweeps: 0 } })).includes('Not carried through 1 CoinJoin-like transaction'), 'no sweep among them: as before');
  const sw = render(beyond({ stopped: { count: 2, txids: ['cd'.repeat(32), 'ef'.repeat(32)], sweeps: 2 } }));
  assert.ok(sw.includes('Not carried through 2 sweeps of deposit addresses') && sw.includes('a service sweeping its deposit addresses collects them, a CoinJoin mixes them on purpose) there.'), 'sweeps are said to be sweeps, not CoinJoins');
  assert.ok(!/Not carried through 2 CoinJoin-like/.test(sw), 'and are not called CoinJoin-like');
  assert.ok(render(beyond({ stopped: { count: 3, txids: ['cd'.repeat(32)], sweeps: 1 } })).includes('Not carried through 3 transactions (1 of them a sweep of deposit addresses, the rest CoinJoin-like)'), 'a mixture says how many of each');
  assert.ok(render(beyond({ truncated: true })).includes('The trail was cut short, so this is not all of it.'));
  assert.ok(!render(null).includes('Past the mixed spends'), 'without a bracket there is no such part');
  assert.ok(!render(beyond({ txs: 0 })).includes('<h3>Past the mixed spends</h3>'), 'a bracket that went through nothing is not shown');
  assert.ok(!render(null).includes('carries on as a range for each coin'), 'and the method does not claim it');
});

test('report: the labelled wallets and the hand-offs say what each name rests on, and a name with nothing behind it says so', async () => {
  const g = sample(); g.nodes.get(ID.addr('me')).tag = 'THREAT'; g.nodes.get(ID.addr('me')).basis = 'Court filing <b>12</b>';
  const nb = (n) => (n.address === 'me' ? { text: 'analyst: Court filing <b>12</b>', gap: false } : { text: 'Built-in list: no source or date recorded', gap: true });
  const r = await RP.build(modelOf(g, { known: (a) => (a === 'shop' ? { label: 'Acme Exchange', pack: '', category: 'EXCH' } : null), nameBasis: nb }));
  assert.match(r.html, /<th>What the name rests on<\/th>/);
  assert.match(r.html, /analyst: Court filing &lt;b&gt;12&lt;\/b&gt;/); assert.ok(!/analyst: Court filing <b>/.test(r.html.replace(/<script type="application\/json"[\s\S]*$/, '')));
  assert.match(r.html, /<td class="gap">Built-in list: no source or date recorded<\/td>/, 'a gap is marked');
  assert.match(r.html, /a name with <i>no basis recorded<\/i>/);
  const plain = await RP.build(modelOf(g, { known: () => null }));
  assert.ok(!plain.html.includes('What the name rests on'), 'a model with no way to tell has no such column');
  const model = modelOf(sample(), { trace: Object.assign(traceModel(), { handoffs: [{ dir: 'deposit', service: 'Svc', address: 'bc1qsvc', txid: tid(1), time: 1650000000, amount: 60000, outputs: 1, walletAddress: null, depth: 1, nameBasis: 'Built-in list: no source or date recorded' }] }) });
  const html = RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64));
  assert.ok(html.includes('<th>What the name rests on</th></tr>') && html.includes('<td>Built-in list: no source or date recorded</td></tr>'), 'the hand-off row carries it');
});

// ---- what the evidence supports --------------------------------------------------------------------------------------------------------------------------

test('report: what the evidence supports sorts the statements by how each is known, with what it rests on and what would weaken it', () => {
  const place = (count, sats) => ({ count, sats, wallets: [], walletCount: 0 });
  const money = { refs: ['THREAT <b>x</b>'], received: 6000000, coins: 4, txs: 2, fees: 2500, resting: place(1, 2900000), unchecked: place(2, 2850000), movedOn: place(0, 0), named: place(0, 0),
                  mixed: { count: 1, sats: 300, foreign: 200, txids: [] }, gap: { count: 1, sats: 5 }, sum: 5998650, off: 1350, closes: false, truncated: false, beyond: null };
  const g = sample(); g.nodes.get(ID.addr('me')).label = 'Mine <i>x</i>';
  const model = modelOf(g, { money, known: (a) => (a === 'shop' ? { label: 'Acme Exchange', pack: '', category: 'EXCH' } : null), nameBasis: () => ({ text: 'Built-in list: no source or date recorded', gap: true }),
                             disagree: (a) => (a === 'shop' ? 'two lists differ' : null) });
  const lg = RP.ledger(model);
  assert.deepEqual(lg.map((l) => l.level), ['chain', 'worked', 'guess', 'claim'], 'in that order, each with at least one row');
  const by = (level) => lg.find((l) => l.level === level).rows;
  assert.match(by('chain')[0].what, /^2 transactions with their amounts/);
  assert.match(by('chain')[0].rests, /mempool\.space, fetched between .* and /);
  assert.ok(by('chain')[0].weakens.some((w) => /not checked here/.test(w)));
  const w = by('worked')[0];
  assert.match(w.what, /^0\.06000000 BTC reached THREAT <b>x<\/b>; where each of 4 coins is now/);
  assert.ok(w.weakens.some((x) => /2 coins \(0\.02850000 BTC\) were not checked/.test(x)), 'what nobody asked the server about');
  assert.ok(w.weakens.some((x) => /1 transaction spent these coins together with 0\.00000200 BTC from others/.test(x)));
  assert.ok(w.weakens.some((x) => /1 coin went to outputs the report does not hold/.test(x)));
  assert.ok(w.weakens.some((x) => /does not equal what is accounted for \(0\.00001350 BTC apart\)/.test(x)));
  const kinds = by('guess').map((r) => r.what).join(' | ');
  assert.match(kinds, /carry a pattern: .*CONSOL/);
  assert.match(kinds, /named as the likely change/);
  const names = by('claim')[0];
  assert.match(names.what, /^2 wallets with a name, a tag or a note/);
  assert.ok(names.weakens.some((x) => /2 names rest on nothing recorded/.test(x)) && names.weakens.some((x) => /1 wallet is named differently by different lists/.test(x)));
  const html = RP.render(model, RP.evidenceText(model.evidence), 'a'.repeat(64)), plain = html.replace(/<script type="application\/json"[\s\S]*$/, '');
  assert.ok(plain.includes('<h2>What the evidence supports</h2>') && plain.indexOf('<h2>What the evidence supports</h2>') < plain.indexOf('<h2>Key findings</h2>') && plain.indexOf('<h2>Summary</h2>') < plain.indexOf('<h2>What the evidence supports</h2>'), 'after the summary, before the findings');
  ['Read from the chain', 'Worked out from what was read', 'Guessed by a rule', 'Said by someone'].forEach((x) => assert.ok(plain.includes('<h3>' + x + '</h3>'), x));
  assert.ok(plain.includes('It is not a score'), 'it says it is not a score');
  assert.ok(!/<b>x<\/b>|<i>x<\/i>/.test(plain), 'nothing from outside is HTML');
});

test('report: what the evidence supports counts what is missing: transactions not loaded, loaded in part, or not confirmed, and what was left out', () => {
  const g = sample();
  g.nodes.get(ID.tx(tid(1))).nIn = 3;                                               // it has three inputs and the report holds one of them
  g.nodes.get(ID.tx(tid(2))).confirmed = false;
  g.upsertNode({ id: ID.tx(tid(7)), type: 'tx', txid: tid(7), loaded: false });
  const lg = RP.ledger(modelOf(g, { leftOut: { total: 20, left: 12, transactions: 8, wallets: 4, other: 0 } }));
  const weak = lg[0].rows[0].weakens.join(' | ');
  const stubs = Array.from(g.nodes.values()).filter((n) => n.type === 'tx' && !n.loaded).length;
  assert.ok(stubs >= 2 && weak.includes(stubs + ' more transactions named by these were not loaded'), 'every transaction that is only named, the one added here and the ones the sample points back to');
  assert.match(weak, /1 transaction is loaded with only some of its inputs or outputs/);
  assert.match(weak, /1 transaction is not confirmed yet/);
  assert.match(weak, /12 vertices of the workspace were not on screen/);
});

test('report: what the evidence supports is absent from an empty report and has no level without a row', () => {
  const none = modelOf(new Graph(), {});
  assert.deepEqual(RP.ledger(none), []);
  assert.ok(!RP.render(none, RP.evidenceText(none.evidence), 'a'.repeat(64)).includes('What the evidence supports'));
  const g = new Graph(); g.addTx(tx(1, [[90, 0, 'a', 100000]], [['b', 99000]], 1650000000));
  const only = RP.ledger(modelOf(g, {}));
  assert.deepEqual(only.map((l) => l.level), ['chain'], 'a plain transaction is only read from the chain');
});

// ---- the section "Similarities to weigh, not findings": group comparisons of the session, in the words of the card on screen ----------------------------------------------------------
const compareWords = (over) => Object.assign({
  title: 'THREAT one (aa1111\u2026aa1111)  vs  bb2222\u2026bb2222', intro: 'Two groups side by side: a similarity or a coincidence to weigh, not a finding.',
  facts: [['Signed transactions', '3 and 3 (2023-11-15 to 2023-11-15 and 2023-11-15 to 2023-11-15)'], ['Starting points', 'none given'], ['Expected by chance', 'about 0.04 first seen within 120 s if their transactions were spread at random (activity comes in bursts, so the real chance is higher)'], ['Pairs close in time', '1']],
  pairs: [{ txids: [tid(1), tid(4)], text: '010101\u2026010101 \u2194 040404\u2026040404 \u00B7 first seen within 120 s', why: 'first seen within 120 s', gap: '58 s', considerations: ['the first-seen times come from different services (A: one; B: two)'] }], pairsMore: 0,
  habits: ['version: v2 / v2 \u2014 same (what most wallets do) \u00B7 9 of 10 other transactions on this canvas do the same (90%)', 'shape: 1in/1out / 1in/1out \u2014 same'], combination: 'all three together: v2 \u00B7 locktime none \u00B7 sequence fffffffd \u2014 same', changes: [],
  considerations: ['the group of 0a0a has only 2 signed transactions (fewer than 3), so its habits are thin'], chainNote: 'Sample: 1,200 transactions from blocks 700,000. A sample of whole blocks, a measurement and not a score.'
}, over);
const compareItem = (over) => Object.assign({ words: compareWords(), groups: [{ key: 'addr:' + BECH, label: 'THREAT one', signed: 3, first: 1, last: 2, wallets: 2, trails: [] }, { key: 'addr:bc1qother', label: '', signed: 3, first: 1, last: 2, wallets: 1, trails: [] }], pairs: [], pairCount: 1 }, over);
const comparisonsOf = (items, off) => ({ items, off: off || 0 });

test('comparisons: a section that says what it is, with the groups in full, the facts, the pair with full ids, the habits and what limits them', async () => {
  const r = await RP.build(modelOf(sample(), { comparisons: comparisonsOf([compareItem()]) })), h = r.html;
  assert.match(h, /<h2>Similarities to weigh, not findings<\/h2>/);
  assert.match(h, /A similarity is not a link/); assert.match(h, /Nothing here says who controls either group/);
  assert.match(h, /<h3>THREAT one \(aa1111\u2026aa1111\)  vs  bb2222\u2026bb2222<\/h3>/);
  assert.match(h, /<th>Group A<\/th><td><code>addr:bc1qm34lsc65zpw79lxes69zkqmk6ee3ewf0j77s3h<\/code> THREAT one <span class="hint">\u00B7 2 wallets<\/span><\/td>/);
  assert.match(h, /<th>Group B<\/th><td><code>addr:bc1qother<\/code> <span class="hint">\u00B7 1 wallet<\/span>/);
  assert.match(h, /<th>Signed transactions<\/th><td>3 and 3 \(/); assert.match(h, /<th>Pairs close in time<\/th><td>1<\/td>/);
  assert.match(h, /activity comes in bursts, so the real chance is higher/);
  assert.ok(h.includes('<code>' + tid(1) + '</code> \u2194 <code>' + tid(4) + '</code> \u00B7 first seen within 120 s \u00B7 58 s'), 'the pair is named with the whole of both ids');
  assert.match(h, /the first-seen times come from different services \(A: one; B: two\)/);
  assert.match(h, /<h4>Habits<\/h4><ul><li>version: v2 \/ v2 \u2014 same \(what most wallets do\) \u00B7 9 of 10 other transactions on this canvas do the same \(90%\)<\/li>/);
  assert.match(h, /<li>all three together: v2/); assert.match(h, /its habits are thin/); assert.match(h, /A sample of whole blocks, a measurement and not a score/);
  assert.match(h, /<li><b>Group comparisons<\/b> are the analyst's own choice of two groups/);
  assert.ok(h.indexOf('Similarities to weigh') < h.indexOf('<h2>Method and limits</h2>') && h.indexOf('<h2>Method and limits</h2>') < h.indexOf('<h2>Integrity</h2>'));
});

test('comparisons: no section and no limits line when there are none, or when the only one could not be made', async () => {
  for (const c of [undefined, comparisonsOf([]), comparisonsOf([{ words: { error: 'x' } }]), comparisonsOf([], 2)]) {
    const h = (await RP.build(modelOf(sample(), { comparisons: c }))).html;
    assert.ok(!/Similarities to weigh/.test(h) && !/Group comparisons<\/b>/.test(h), JSON.stringify(c));
  }
});

test('comparisons: how many others were left out is said, in the singular and the plural', async () => {
  const one = (await RP.build(modelOf(sample(), { comparisons: comparisonsOf([compareItem()], 1) }))).html, two = (await RP.build(modelOf(sample(), { comparisons: comparisonsOf([compareItem()], 2) }))).html;
  assert.match(one, /1 other comparison made in this session is not here: a wallet or a transaction of it is hidden or not on screen\./);
  assert.match(two, /2 other comparisons made in this session are not here: a wallet or a transaction of them is hidden or not on screen\./);
  assert.ok(!/other comparison/.test((await RP.build(modelOf(sample(), { comparisons: comparisonsOf([compareItem()]) }))).html));
});

test('comparisons: a label or a sentence that carries markup is written as text, everywhere it appears', async () => {
  const evil = '<img src=x onerror=window.__pwned=1>';
  const w = compareWords({ title: evil + ' vs b', facts: [[evil, evil]], pairs: [{ txids: [evil, '"><script>1</script>'], text: evil, why: evil, gap: evil, considerations: [evil] }], habits: [evil], combination: evil, changes: [evil], considerations: [evil], chainNote: evil });
  const item = compareItem({ words: w, groups: [{ key: evil, label: evil, signed: 1, wallets: 1 }, { key: 'k', label: '', signed: 1, wallets: 1 }] });
  const h = (await RP.build(modelOf(sample(), { comparisons: comparisonsOf([item]) }))).html, section = h.slice(h.indexOf('Similarities to weigh'), h.indexOf('<h2>Method and limits</h2>'));
  assert.ok(section.length > 500 && !/<img|<script/i.test(section), section.slice(0, 400));
  assert.ok((section.match(/&lt;img src=x onerror=window\.__pwned=1&gt;/g) || []).length >= 10);
});

test('comparisons: more than ten pairs are counted, and the embedded data has them all', async () => {
  const h = (await RP.build(modelOf(sample(), { comparisons: comparisonsOf([compareItem({ words: compareWords({ pairsMore: 6 }) })]) }))).html;
  assert.match(h, /<p class="hint">\u2026 and 6 more \(the embedded data has them all\)\.<\/p>/);
});

test('comparisons: what is in the embedded evidence is covered by the stated hash, and a changed number changes it', async () => {
  const mk = (n) => { const m = modelOf(sample(), { comparisons: comparisonsOf([compareItem()]) }); m.evidence.evidence.comparisons = { items: [compareItem({ pairCount: n })], leftOut: 0 }; return m; };
  const r = await RP.build(mk(1)), block = r.html.match(/<script type="application\/json" id="hopline-evidence">(.*?)<\/script>/s)[1];
  assert.equal(sha(block), r.hash); assert.equal(JSON.parse(block).evidence.comparisons.items[0].pairCount, 1);
  assert.equal(sha(r.html.replace(r.docHash, RP.ZERO)), r.docHash);
  assert.notEqual((await RP.build(mk(2))).hash, r.hash, 'the numbers behind the section are part of what is hashed');
  const edited = r.html.replace('A similarity is not a link', 'A similarity is a link');
  assert.notEqual(sha(edited.replace(r.docHash, RP.ZERO)), r.docHash, 'a word changed in the readable section no longer matches the document hash');
});

// ---- notes from a language model: marked beside the note, counted in the limits, and a proposal nobody kept is not in the report ---------------------
const bodyOf = (html) => html.replace(/<script type="application\/json"[\s\S]*$/, '');

test('report: a note that includes words a model wrote says so beside it, in the claims and in the limits; the model\'s name is escaped', async () => {
  const g = sample(); const me = g.nodes.get(ID.addr('me'));
  me.note = 'paid twice within the hour'; me.noteBy = 'LLM <b>x</b>:20b'; g.nodes.get(ID.addr('shop')).note = 'my own note';
  const r = await RP.build(modelOf(g, { known: () => null }));
  const body = bodyOf(r.html);
  assert.match(body, /paid twice within the hour <span class="hint">\[includes words written by LLM &lt;b&gt;x&lt;\/b&gt;:20b, kept by the analyst\]<\/span>/);
  assert.ok(!/LLM <b>x/.test(body), 'a hostile name stays text');
  assert.ok(!/my own note <span class="hint">\[includes/.test(body), 'a note of the analyst\'s has no mark');
  assert.match(body, /1 note that includes words a language model wrote\./); assert.match(body, /A model&#39;s words are not a source|A model's words are not a source/);
  assert.match(body, /<b>Notes from a language model:<\/b> 1 note here includes words that a model on the analyst's own computer wrote and the analyst kept; each says so beside it, and none is a source\./);
  assert.ok(!/not in this report or its embedded data/.test(body), 'no proposal was left out, so nothing is said of one');
  assert.equal(JSON.parse(/<script type="application\/json" id="hopline-evidence">(.*?)<\/script>/s.exec(r.html)[1]).nodes.find((n) => n.id === ID.addr('me')).noteBy, 'LLM <b>x</b>:20b', 'the mark is in the embedded data, which the hash covers');
});

test('report: a model\'s notes that were not kept are counted in the limits and nothing else of them is said; with none there is no such line', async () => {
  const g = sample();
  const a = await RP.build(modelOf(g, { known: () => null, suggestionsLeft: 2 }));
  assert.match(bodyOf(a.html), /<b>Notes from a language model:<\/b> 2 notes a model suggested and the analyst did not keep are not in this report or its embedded data\./);
  const one = await RP.build(modelOf(g, { known: () => null, suggestionsLeft: 1 }));
  assert.match(bodyOf(one.html), /1 note a model suggested and the analyst did not keep is not in this report/);
  const none = await RP.build(modelOf(g, { known: () => null }));
  assert.ok(!bodyOf(none.html).includes('Notes from a language model') && !bodyOf(none.html).includes('words a language model wrote'), 'nothing of a model in a report with none of its words');
  g.nodes.get(ID.addr('me')).note = 'x'; g.nodes.get(ID.addr('me')).noteBy = 'LLM m';
  const both = await RP.build(modelOf(g, { known: () => null, suggestionsLeft: 3 }));
  assert.match(bodyOf(both.html), /1 note here includes words that a model[^<]*wrote and the analyst kept[^<]*\. 3 notes a model suggested and the analyst did not keep are not in this report/);
});

// ---- what is new since an earlier state, and where a deposit's money came from ---------------------------------------------------------------------------------
const wnRows = (n) => Array.from({ length: n }, (_, i) => ({ time: '2026-12-19 10:0' + i + ' UTC', txid: tid(20 + i), text: (i + 1) + ' BTC from <b>X</b> to Y' }));
const whatsNew = (over) => Object.assign({ label: 'the file made 2026-12-18 10:00 UTC', at: 1, nodes: 9, common: 4, empty: false, confirmed: 2, times: 1,
  counts: { tx: 3, wallets: 5, restingMoved: 1, spentOut: 2, moved: 2, paid: 0, other: 1, holds: 1, confirmed: 2, times: 1, named: 1 },
  groups: [{ key: 'moved', title: 'Money moved from wallets that were already here', total: 2, more: 0, rows: wnRows(2) },
           { key: 'holds', title: 'New wallets that hold unspent coins', total: 1, more: 0, rows: [{ time: '', txid: '', text: '0.001 BTC unspent · bc1qholder' }] }] }, over);
const renderOf = (over) => { const m = modelOf(sample(), over); return RP.render(m, RP.evidenceText(m.evidence), 'a'.repeat(64)); };
const plainOf = (html) => html.replace(/<script type="application\/json"[\s\S]*$/, '');

test('report: what is new says since when, lists each group with whole transaction ids, and says it is not a finding', () => {
  const html = renderOf({ whatsNew: whatsNew() });
  assert.ok(html.includes('<h2>What is new since an earlier state</h2>') && html.includes('<b>the file made 2026-12-18 10:00 UTC</b>'));
  assert.ok(html.includes('not what is true of the chain') && html.includes('Nothing here is a finding'));
  assert.ok(html.includes('3 transactions and 5 wallets are new, and 1 entry spends coins that were unspent in the earlier state (listed first).'));
  assert.ok(html.includes('<h3>Money moved from wallets that were already here (2)</h3>') && html.includes('<code>' + tid(20) + '</code>') && html.includes('2026-12-19 10:01 UTC'));
  assert.ok(html.includes('<ul><li>0.001 BTC unspent · bc1qholder</li></ul>'), 'a group of wallets is a list: no time, no transaction');
  assert.ok(html.includes('2 transactions were not confirmed in the earlier state and are now.') && html.includes('1 transaction has a first-seen time from an outside service that the earlier state did not have.'));
  assert.ok(html.indexOf('What is new since an earlier state') > html.indexOf('<h2>Summary</h2>') && html.indexOf('What is new since an earlier state') < html.indexOf('<h2>Key findings</h2>'), 'after the summary, before the findings');
  assert.ok(!html.includes('The first '), 'nothing was cut, nothing said about it');
  assert.ok(!/<b>X<\/b>/.test(plainOf(html)), 'what came from the data is escaped');
});

test('report: what is new says so when nothing is, warns when no vertex is shared, cuts a long group with a count, and is absent without it', () => {
  const none = renderOf({ whatsNew: whatsNew({ empty: true, groups: [], confirmed: 0, times: 0, counts: { tx: 0, wallets: 0, restingMoved: 0, spentOut: 0 } }) });
  assert.ok(none.includes('Nothing is new since the file made 2026-12-18 10:00 UTC.') && !none.includes('<h3>Money moved'));
  assert.ok(!none.includes('are new, and') && !none.includes('transactions and 0 wallets'));
  const other = renderOf({ whatsNew: whatsNew({ common: 0 }) });
  assert.ok(other.includes('<p class="notice">No vertex of the earlier state is in this report: this is probably not the same case.</p>'));
  assert.ok(!renderOf({ whatsNew: whatsNew() }).includes('No vertex of the earlier state'), 'a shared vertex, no warning');
  assert.ok(!renderOf({ whatsNew: whatsNew({ common: 0, nodes: 0 }) }).includes('No vertex of the earlier state'), 'an earlier state with no vertex at all has none to share: no warning');
  const cut = renderOf({ whatsNew: whatsNew({ groups: [{ key: 'moved', title: 'Money moved from wallets that were already here', total: 130, more: 90, rows: wnRows(2) }] }) });
  assert.ok(cut.includes('<h3>Money moved from wallets that were already here (130)</h3>') && cut.includes('<p class="hint">The first 2 of 130 are listed.</p>'));
  assert.ok(!renderOf({}).includes('What is new since') && !renderOf({}).includes('<b>What is new</b>'), 'no earlier state, no section and no line in the limits');
  const one = renderOf({ whatsNew: whatsNew({ confirmed: 1, times: 0, counts: { tx: 1, wallets: 1, restingMoved: 1, spentOut: 0 } }) });
  assert.ok(one.includes('1 transaction and 1 wallet are new, and 1 entry spends coins') && one.includes('1 transaction was not confirmed in the earlier state and is now.'));
});

test('report: what is new is a row of what the evidence supports, with what would weaken it, and a line in the limits', () => {
  const m = modelOf(sample(), { whatsNew: whatsNew() }), lg = RP.ledger(m), worked = lg.find((l) => l.level === 'worked');
  const row = worked.rows.find((r) => /new since/.test(r.what));
  assert.equal(row.what, '3 transactions and 5 wallets are new since the file made 2026-12-18 10:00 UTC, and 2 spends of coins that were not known to be spent.');
  assert.ok(/Nothing was asked of the chain/.test(row.rests));
  assert.ok(row.weakens.some((w) => /may be old on the chain/.test(w)) && row.weakens.some((w) => /hidden or not on screen/.test(w)) && !row.weakens.some((w) => /same case/.test(w)));
  const empty = RP.ledger(modelOf(sample(), { whatsNew: whatsNew({ empty: true, common: 0 }) })).find((l) => l.level === 'worked').rows.find((r) => /new since|Nothing is new/.test(r.what));
  assert.equal(empty.what, 'Nothing is new since the file made 2026-12-18 10:00 UTC.');
  assert.ok(/same case/.test(empty.weakens[0]), 'no shared vertex comes first among what weakens it');
  assert.ok(renderOf({ whatsNew: whatsNew() }).includes('<li><b>What is new</b> compares the vertices of this report with an earlier state'));
});

const srcItem = (over) => Object.assign({ service: 'Exchange <i>One</i>', txid: tid(30), time: 1650006000, total: 100000000, nIn: 5, shown: 5, missing: { count: 0, sats: 0 },
  trail: { count: 1, sats: 30000000, lo: 30000000, hi: 30000000, via: 1, top: [{ address: 'bc1qtrail', amount: 30000000, label: '', lo: 30000000, hi: 30000000, via: true }] },
  mixed: { count: 1, sats: 20000000, lo: 5000000, hi: 15000000, via: 0, top: [{ address: 'bc1qmixed', amount: 20000000, label: 'Pool <b>1</b>', lo: 5000000, hi: 15000000, via: false }] },
  looked: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] },
  open: { count: 3, sats: 50000000, lo: 0, hi: 0, via: 0, top: [{ address: 'bc1qopen1', amount: 20000000, label: '', lo: 0, hi: 0, via: false }, { address: 'bc1qopen2', amount: 20000000, label: '', lo: 0, hi: 0, via: false }] },
  names: [{ label: 'Pool <b>1</b>', count: 1, sats: 20000000 }], namesMore: 2, further: 4, depth: 3, cut: false, closes: true, frontier: { level: 0, txs: 3, coins: 3, sats: 50000000 } }, over);
const sources = (over, item) => Object.assign({ starts: ['THREAT <b>x</b>'], more: 0, items: [srcItem(item)] }, over);

test('report: where a deposit\'s money came from sorts the inputs into four groups with counts, amounts, the biggest of each, and what is not known', () => {
  const html = renderOf({ sources: sources() }), plain = plainOf(html);
  assert.ok(html.includes('<h2>Where the money of the deposits came from</h2>') && html.includes('measured from THREAT &lt;b&gt;x&lt;/b&gt;'));
  assert.ok(html.includes('there is no share or score') && html.includes('<i>not looked at yet</i> is not the same as <i>not from there</i>'));
  assert.ok(html.includes('a transaction that was loaded but is not drawn counts as not looked at yet, and an input that is not on screen is counted as not in this report.'), 'the report says what it looked at');
  assert.ok(html.includes('<h3>Deposit into Exchange &lt;i&gt;One&lt;/i&gt;</h3>') && html.includes('<code>' + tid(30) + '</code>') && html.includes('5 inputs put 1.00000000 BTC into it.'));
  assert.ok(html.includes('<tr><td>From the starting point</td><td class="num">1</td><td class="num">0.30000000 BTC</td>') && html.includes('1 input was made only of its coins by transactions the ledger did not follow'));
  assert.ok(html.includes('0.20000000 BTC<div class="hint">of which 0.05000000 to 0.15000000 BTC can be the starting point\'s</div>'), 'the mixed group says how much of it can be the starting point\'s');
  assert.ok(html.includes('<tr><td>Not looked at yet</td><td class="num">3</td><td class="num">0.50000000 BTC</td>') && html.includes('<code>bc1qopen1</code> 0.20000000 BTC<br><code>bc1qopen2</code> 0.20000000 BTC<br><span class="hint">and 1 more</span>'));
  assert.ok(!html.includes('Looked at, none found'), 'a group with nothing in it is not listed');
  assert.ok(html.includes('Wallets with a name: Pool &lt;b&gt;1&lt;/b&gt; × 1 (0.20000000 BTC) and 2 more.'));
  assert.ok(html.includes('Looking further back would load 3 transactions (3 coins, 0.50000000 BTC), and 4 more transactions lie beyond those.'));
  assert.ok(!/<b>1<\/b>|<i>One<\/i>|<b>x<\/b>/.test(plain), 'nothing from outside is HTML');
  assert.ok(html.indexOf('Where the money of the deposits came from') > html.indexOf('<h2>Key findings</h2>'));
});

test('report: an input looked at whose chain goes on further back than the search says so, for the deposit and among what weakens the finding', () => {
  const looked = { count: 2, sats: 7000, lo: 0, hi: 0, via: 0, deeper: 1, top: [{ address: 'bc1qlooked', amount: 4000, label: '', lo: 0, hi: 0, via: false }] };
  const m = modelOf(sample(), { sources: sources({}, { looked: looked, depth: 12 }) }), html = renderOf({ sources: sources({}, { looked: looked, depth: 12 }) });
  assert.ok(html.includes('1 input of those looked at has loaded transactions further back than the 12 steps searched: the search stopped there, not at the end of what is loaded.'));
  const row = RP.ledger(m).find((l) => l.level === 'worked').rows.find((r) => /Where the /.test(r.what));
  assert.ok(row.weakens.some((w) => w === '1 input looked at with none found has loaded transactions further back than the 12 steps searched: that search stopped at its depth, not at the end of what is loaded.'), row.weakens.join(' | '));
  const two = renderOf({ sources: sources({}, { looked: Object.assign({}, looked, { deeper: 2 }), depth: 12 }) });
  assert.ok(two.includes('2 inputs of those looked at have loaded transactions further back'));
  const none = renderOf({ sources: sources({}, { looked: Object.assign({}, looked, { deeper: 0 }) }) }), old = renderOf({ sources: sources({}, { looked: { count: 1, sats: 1000, lo: 0, hi: 0, via: 0, top: [] } }) });
  assert.ok(!none.includes('further back than the') && !old.includes('further back than the'), 'nothing is said when no search stopped short, or when the model comes from an older version');
});

test('report: where a deposit\'s money came from says when the transaction is partly loaded, the search was cut or the groups do not add up, and cuts a long list of deposits', () => {
  const html = renderOf({ sources: sources({ more: 3 }, { missing: { count: 2, sats: 4000 }, cut: true, closes: false, names: [], namesMore: 0, frontier: null, further: 0 }) });
  assert.ok(html.includes('2 inputs (0.00004000 BTC) of this transaction are not in this report, so nothing is said of where they came from: they were not on screen, or the transaction is only partly loaded.'));
  assert.ok(html.includes('The search stopped at its limit of transactions: this may not be all that was found.') && html.includes('<p class="notice">The groups do not add up to what went in.</p>'));
  assert.ok(html.includes('The first 1 of 4 deposits are listed.') && !html.includes('Wallets with a name') && !html.includes('Looking further back'));
  const one = renderOf({ sources: sources({}, { service: '', nIn: 1, shown: 1, total: 5000, trail: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] }, mixed: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] }, open: { count: 1, sats: 5000, lo: 0, hi: 0, via: 0, top: [{ address: '', amount: 5000, label: '', lo: 0, hi: 0, via: false }] }, names: [], namesMore: 0, frontier: { level: 1, txs: 1, coins: 1, sats: 5000 }, further: 0 }) });
  assert.ok(one.includes('<h3>Transaction</h3>') && one.includes('1 input put 0.00005000 BTC into it.') && one.includes('Looking further back would load 1 transaction (1 coin, 0.00005000 BTC).'));
  assert.ok(!renderOf({}).includes('Where the money of the deposits came from') && !renderOf({ sources: { starts: [], more: 0, items: [] } }).includes('Where the money of the deposits'), 'none, no section');
});

test('report: where a deposit\'s money came from is a row of what the evidence supports, summed over the deposits, and a line in the limits', () => {
  const second = srcItem({ txid: tid(31), cut: true, closes: false, open: { count: 2, sats: 3, lo: 0, hi: 0, via: 0, top: [] }, mixed: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] }, trail: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] }, looked: { count: 4, sats: 9, lo: 0, hi: 0, via: 0, top: [] }, nIn: 6, shown: 6 });
  const m = modelOf(sample(), { sources: { starts: ['THREAT'], more: 0, items: [srcItem(), second] } }), row = RP.ledger(m).find((l) => l.level === 'worked').rows.find((r) => /Where the money of/.test(r.what));
  assert.equal(row.what, 'Where the money of 2 deposits came from: of 11 inputs, 1 from the starting point, 1 may include it, 4 looked at with none found, 5 not looked at yet.');
  assert.ok(/no share and no score/.test(row.rests));
  assert.ok(row.weakens.includes('5 inputs not looked at yet: nothing is known about where they came from, and that is not the same as not from the case.'));
  assert.ok(row.weakens.includes('1 input may include money from the starting point: a range, not a split.'));
  assert.ok(row.weakens.includes('The search stopped at its limit of transactions in 1 deposit.') && row.weakens.includes('The groups do not add up to what went in for 1 deposit.'));
  assert.ok(row.weakens.some((w) => /3 steps back at most/.test(w)));
  const html = renderOf({ sources: sources() });
  assert.ok(html.includes('<li><b>Where a deposit\'s money came from</b> sorts the inputs of a transaction by the coin each one spends') && html.includes('(3 steps back at most)'));
  const plain = RP.ledger(modelOf(sample(), { sources: sources({}, { open: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] }, mixed: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] } }) })).find((l) => l.level === 'worked').rows.find((r) => /Where the money of/.test(r.what));
  assert.ok(!plain.weakens.some((w) => /not looked at yet|may include/.test(w)) && !plain.weakens.some((w) => /limit of transactions|do not add up/.test(w)), 'what is not so is not said');
});

test('report: what is new and where the deposits came from are in the embedded evidence the stated hash covers, and a changed number changes it', async () => {
  const wn = whatsNew(), src = sources(), build = async (w, s) => { const m = modelOf(sample(), { whatsNew: w, sources: s }); m.evidence.evidence.whatsNew = w; m.evidence.evidence.sources = s; return RP.build(m); };
  const a = await build(wn, src), b = await build(Object.assign({}, wn, { counts: Object.assign({}, wn.counts, { tx: 4 }) }), src), c = await build(wn, sources({}, { total: 100000001 }));
  assert.ok(a.text.includes('"whatsNew"') && a.text.includes('"sources"'), 'both are in the embedded data');
  assert.notEqual(a.hash, b.hash); assert.notEqual(a.hash, c.hash);
  assert.equal(JSON.parse(a.text).evidence.sources.items[0].trail.count, 1);
});

test('report: the small things that differ by count or by value are said right', () => {
  const two = renderOf({ whatsNew: whatsNew({ counts: { tx: 2, wallets: 1, restingMoved: 2, spentOut: 0 } }) });
  assert.ok(two.includes('and 2 entries spend coins that were unspent in the earlier state'));
  const one = renderOf({ sources: sources({}, { further: 1 }) });
  assert.ok(one.includes('and 1 more transaction lies beyond those.') && !one.includes('1 more transactions'));
  const eq = renderOf({ sources: sources({}, { mixed: { count: 1, sats: 20000000, lo: 7000000, hi: 7000000, via: 0, top: [] } }) });
  assert.ok(eq.includes('of which 0.07000000 BTC can be the starting point\'s') && !eq.includes('0.07 to'), 'the same least and most is one amount');
  const nt = renderOf({ sources: sources({}, { time: null }) });
  assert.ok(nt.includes('</code> · not in a block · 5 inputs put') && !nt.includes('</code> · unknown · 5 inputs'));
  const m = modelOf(sample(), { sources: { starts: ['S'], more: 0, items: [srcItem({ shown: 2, nIn: 5 })] } });
  assert.ok(RP.ledger(m).find((l) => l.level === 'worked').rows.find((r) => /Where the money of/.test(r.what)).what.includes('of 2 inputs'), 'the inputs the report holds, not the ones the transaction has');
});

test('viewFor: the embedded view names only vertices that are in the report: how the trace reached a vertex, the reference, the focus and the groups', () => {
  const A = 'addr:bc1qaaaa', B = 'addr:bc1qbbbb', H = 'addr:bc1qhidden', X = 'tx:' + tid(1), Y = 'tx:' + tid(2);
  const view = { layout: 'trace', colorBy: 'tag', periods: [{ name: 'P', from: 1, to: 2 }], filter: { minAmount: 5 }, hidden: [H], name: 'case', routeRef: H, focus: H, focusOn: true,
    trace: { seed: H, seeds: [H, A], shown: [A, B, H, X, Y], pos: { [A]: [1, 2], [H]: [3, 4], [X]: [5, 6] }, prov: { [X]: [A, 'next'], [Y]: [H, 'prev'], [H]: [A, 'next'], [B]: [Y, 'prev'] }, groups: [{ id: 'g1', members: [H] }], seq: 3 },
    vgroups: [{ id: 'v1', anchor: A, members: [B, X, H] }, { id: 'v2', anchor: H, members: [A, B] }, { id: 'v3', anchor: A, members: [B, H] }] };
  const keep = new Set([A, B, X, Y]), before = JSON.stringify(view), out = RP.viewFor(view, keep);
  assert.equal(JSON.stringify(view), before, 'the view it was given is not changed');
  assert.deepEqual(out.trace.shown, [A, B, X, Y]);
  assert.deepEqual([out.trace.seed, out.trace.seeds], [A, [A]], 'the start that is not in the report gives way to the one that is');
  assert.deepEqual(out.trace.pos, { [A]: [1, 2], [X]: [5, 6] });
  assert.deepEqual(out.trace.prov, { [X]: [A, 'next'], [B]: [Y, 'prev'] }, 'a vertex reached from one that is not in the report says nothing of how, and one that is not in the report has no entry');
  assert.ok(!('groups' in out.trace) && !('seq' in out.trace));
  assert.ok(!('routeRef' in out) && !('focus' in out) && !('hidden' in out));
  assert.deepEqual(out.vgroups, [{ id: 'v1', anchor: A, members: [B, X] }], 'a group keeps the members that are in the report and needs two of them');
  assert.deepEqual([out.layout, out.colorBy, out.periods, out.filter, out.focusOn, out.name], ['trace', 'tag', [{ name: 'P', from: 1, to: 2 }], { minAmount: 5 }, true, 'case'], 'the rest of the view is as it was');
  assert.ok(!JSON.stringify(out).includes('hidden'), 'no trace of the vertex that was not in the report');
});

test('viewFor: a reference or a focus that is in the report stays, a trace with nothing in the report goes, and a view that is not data is left alone', () => {
  const A = 'addr:bc1qaaaa', B = 'addr:bc1qbbbb';
  const out = RP.viewFor({ routeRef: A, focus: B, trace: { seed: A, seeds: [A], shown: [A], pos: {}, prov: {} }, vgroups: [{ id: 'v', anchor: A, members: [B] }] }, new Set([A, B]));
  assert.deepEqual([out.routeRef, out.focus, out.trace.seed], [A, B, A]);
  assert.ok(!('vgroups' in out), 'a group of one is no group');
  const none = RP.viewFor({ trace: { seed: 'addr:x', seeds: ['addr:x'], shown: ['addr:x'], pos: {}, prov: {} }, layout: 'trace' }, new Set([A]));
  assert.ok(!('trace' in none) && none.layout === 'trace');
  assert.equal(RP.viewFor(null, new Set()), null); assert.equal(RP.viewFor(undefined, new Set()), undefined);
  const odd = RP.viewFor({ routeRef: 5, trace: { shown: [A, 7, null], seeds: 'x', pos: null, prov: { [A]: 'nope' } } }, new Set([A]));
  assert.deepEqual([odd.trace.shown, odd.trace.seeds, odd.trace.pos, odd.trace.prov], [[A], [A], {}, {}], 'whatever is not a vertex id of the report is dropped');
  const shaped = RP.viewFor({ trace: { seed: 'addr:gone', seeds: ['addr:gone', B], shown: [A, B], prov: { [A]: null, [B]: { 0: A } } } }, new Set([A, B]));
  assert.deepEqual([shaped.trace.seed, shaped.trace.seeds, shaped.trace.prov], [B, [B], {}], 'the first start that is in the report stands in for the one that is not, and how a vertex was reached is a pair or nothing');
});
