'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Graph, ID } = require('../public/js/hopline-model.js');
const F = require('../public/js/hopline-filter.js');
const IO = require('../public/js/hopline-io.js');

const fx = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8'));

function sample() {
  const g = new Graph(), t = fx('tx_normal.json');
  g.addTx(t); g.addOutspends(t.txid, fx('outspends_normal.json')); g.addTx(fx('tx_coinbase.json')); g.addTx(fx('tx_opreturn.json'));
  g.annotate(ID.addr(t.vout[0].scriptpubkey_address), 'Suspect, "wallet" #1', 'line one\nline two, with comma');
  g.refreshDerived();
  return { g, t };
}

// minimal RFC 4180 parser for the round-trip checks
function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\r') { /* skip */ }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

test('JSON round-trip keeps graph, labels, notes and view', () => {
  const { g, t } = sample();
  const text = IO.toJson(g, { view: { layout: 'timeline', colorBy: 'age' }, now: 0, source: 'https://mempool.space/api' });
  const back = IO.fromJson(text);
  // null fields are "unknown" and are not stored on import; everything else must survive
  const nonNull = (d) => JSON.parse(JSON.stringify(d, (k, v) => (v === null ? undefined : v)));
  assert.deepEqual(nonNull(back.graph.toData()), nonNull(g.toData()));
  const a = back.graph.node(ID.addr(t.vout[0].scriptpubkey_address));
  assert.equal(a.label, 'Suspect, "wallet" #1');
  assert.equal(a.note, 'line one\nline two, with comma');
  assert.deepEqual(back.view, { layout: 'timeline', colorBy: 'age' });
  assert.equal(JSON.parse(text).exported, '1970-01-01T00:00:00.000Z');
});

test('JSON export can be limited to what is visible', () => {
  const { g } = sample();
  const v = F.computeVisible(g, { showData: false, showNonstd: false });
  const back = IO.fromJson(IO.toJson(g, { only: v }));
  assert.equal(back.graph.nodes.size, v.nodes.size);
  assert.equal(back.graph.edges.size, v.edges.size);
  assert.ok(back.graph.nodes.size < g.nodes.size);
});

test('JSON import rejects things that are not workspaces, with a readable message', () => {
  assert.throws(() => IO.fromJson('not json'), /Not a JSON file/);
  assert.throws(() => IO.fromJson('{"a":1}'), /Not a Hopline workspace/);
  assert.throws(() => IO.fromJson('null'), /Not a Hopline workspace/);
  assert.throws(() => IO.fromJson(JSON.stringify({ format: 'hopline-workspace', version: 99, nodes: [], edges: [] })), /newer Hopline/);
  assert.throws(() => IO.fromJson(JSON.stringify({ format: 'hopline-workspace', version: 1 })), /no nodes/);
});

test('JSON import still opens files and sessions written when the project was called Orion', () => {
  assert.ok(IO.isFormat('hopline-workspace') && IO.isFormat('orion-workspace') && !IO.isFormat('orion-labels') && !IO.isFormat(undefined));
  const doc = { format: 'orion-workspace', version: 1, nodes: [{ id: 'addr:x', type: 'addr', address: 'x', label: 'old file' }], edges: [] };
  const back = IO.fromJson(JSON.stringify(doc));
  assert.equal(back.graph.nodes.get('addr:x').label, 'old file');
  assert.equal(JSON.parse(IO.toJson(back.graph, {})).format, 'hopline-workspace', 'what is written now carries the new name');
});

test('JSON import skips invalid nodes/edges and reports them', () => {
  const doc = { format: 'hopline-workspace', version: 1,
    nodes: [{ id: 'a', type: 'addr' }, { id: 'b', type: 'tx' }, { id: 'c', type: 'bogus' }, { type: 'tx' }, null],
    edges: [{ id: 'e1', source: 'a', target: 'b', kind: 'in', amount: 5 }, { id: 'e2', source: 'a', target: 'zzz', kind: 'in', amount: 5 },
            { id: 'e3', source: 'a', target: 'b', kind: 'sideways', amount: 1 }, { id: 'e4', source: 'a', target: 'b', kind: 'in', amount: 'lots' }] };
  const r = IO.fromJson(JSON.stringify(doc));
  assert.equal(r.graph.nodes.size, 2);
  assert.equal(r.graph.edges.size, 1);
  assert.equal(r.warnings.length, 2);
});

test('JSON import ignores prototype-polluting keys and does not pollute Object', () => {
  const evil = '{"format":"hopline-workspace","version":1,"nodes":[{"id":"a","type":"addr","__proto__":{"polluted":true},"constructor":{"x":1}}],"edges":[],"view":{"__proto__":{"polluted2":true}}}';
  const r = IO.fromJson(evil);
  assert.equal({}.polluted, undefined);
  assert.equal({}.polluted2, undefined);
  assert.equal(r.graph.node('a').polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(r.graph.node('a'), 'constructor'), false);
});

test('JSON import refuses oversized files', () => {
  const big = { format: 'hopline-workspace', version: 1, nodes: new Array(200001).fill({ id: 'x', type: 'tx' }), edges: [] };
  assert.throws(() => IO.fromJson(JSON.stringify(big)), /too large/);
});

test('CSV: edges and nodes have one row per item plus a header, and quoting survives a parse', () => {
  const { g, t } = sample();
  const edges = parseCsv(IO.toCsv(g, 'edges')), nodes = parseCsv(IO.toCsv(g, 'nodes'));
  assert.equal(edges.length, g.edges.size + 1);
  assert.equal(nodes.length, g.nodes.size + 1);
  assert.deepEqual(edges[0], IO.EDGE_COLS);
  assert.deepEqual(nodes[0], IO.NODE_COLS);
  edges.slice(1).forEach((r) => assert.equal(r.length, IO.EDGE_COLS.length));
  nodes.slice(1).forEach((r) => assert.equal(r.length, IO.NODE_COLS.length));
  const col = (rows, name) => rows[0].indexOf(name);
  const labelled = nodes.find((r) => r[col(nodes, 'id')] === ID.addr(t.vout[0].scriptpubkey_address));
  assert.equal(labelled[col(nodes, 'label')], 'Suspect, "wallet" #1');
  assert.equal(labelled[col(nodes, 'note')], 'line one\nline two, with comma');
  const e = edges.find((r) => r[col(edges, 'edge_id')] === ID.edgeOut(t.txid, 0));
  assert.equal(e[col(edges, 'amount_sat')], String(t.vout[0].value));
  assert.equal(e[col(edges, 'time_utc')], '2022-04-05 16:39 UTC');
  assert.equal(e[col(edges, 'target_label')], 'Suspect, "wallet" #1');
});

test('CSV: cells that would run as spreadsheet formulas are defused', () => {
  const g = new Graph();
  g.upsertNode({ id: 'addr:x', type: 'addr', address: 'x' });
  ['=HYPERLINK("http://evil","click")', '+1+1', '-2+3', '@SUM(A1)', '\t=1', '\r=1'].forEach((evil, i) => {
    g.upsertNode({ id: 'addr:' + i, type: 'addr', address: String(i), label: evil, note: evil });
  });
  const rows = parseCsv(IO.toCsv(g, 'nodes'));
  const li = rows[0].indexOf('label');
  rows.slice(1).forEach((r) => { if (r[li]) assert.ok(r[li].startsWith("'"), 'not defused: ' + JSON.stringify(r[li])); });
  assert.equal(IO.defuse('plain'), 'plain');
  assert.equal(IO.defuse('=1'), "'=1");
});

test('CSV: numbers are written as plain numbers and not defused (amounts are never negative)', () => {
  const { g } = sample();
  const rows = parseCsv(IO.toCsv(g, 'edges'));
  const i = rows[0].indexOf('amount_sat');
  rows.slice(1).forEach((r) => assert.match(r[i], /^\d+$/));
});

test('GraphML: declared keys, directed graph, one node/edge element per item, escaped text', () => {
  const { g } = sample();
  g.annotate(ID.addr(fx('tx_normal.json').vout[1].scriptpubkey_address), '<script>alert(1)</script> & "q" \'s\'', 'ctl\u0001char \ud800 lone');
  const x = IO.toGraphMl(g);
  assert.match(x, /edgedefault="directed"/);
  assert.equal((x.match(/<node /g) || []).length, g.nodes.size);
  assert.equal((x.match(/<edge /g) || []).length, g.edges.size);
  assert.ok(!x.includes('<script>'));
  assert.ok(x.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot; &apos;s&apos;'));
  assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(x));
  assert.ok(!x.includes('\ud800'));
  // every data key used is declared
  const declared = new Set([...x.matchAll(/<key id="([^"]+)"/g)].map((m) => m[1]));
  [...x.matchAll(/<data key="([^"]+)"/g)].forEach((m) => assert.ok(declared.has(m[1]), 'undeclared key ' + m[1]));
});

test('GraphML is well-formed XML (parsed by Python)', (ctx) => {
  const probe = spawnSync('python', ['-I', '-c', 'import xml.etree.ElementTree'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return ctx.skip('python not available');
  const { g } = sample();
  g.annotate(ID.addr(fx('tx_normal.json').vout[1].scriptpubkey_address), 'a<b>&"\'\u0007 😀', 'x');
  const code = 'import sys,xml.etree.ElementTree as E; r=E.fromstring(sys.stdin.buffer.read()); ns="{http://graphml.graphdrawing.org/xmlns}"; print(len(list(r.iter(ns+"node"))), len(list(r.iter(ns+"edge"))))';
  const r = spawnSync('python', ['-I', '-c', code], { input: Buffer.from(IO.toGraphMl(g), 'utf8'), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `${g.nodes.size} ${g.edges.size}`);
});

test('export of the visible subset applies to CSV and GraphML too', () => {
  const { g } = sample();
  const v = F.computeVisible(g, { minAmount: 10 ** 8 });
  assert.equal(parseCsv(IO.toCsv(g, 'edges', { only: v })).length, v.edges.size + 1);
  assert.equal((IO.toGraphMl(g, { only: v }).match(/<node /g) || []).length, v.nodes.size);
});

test('import canonicalises address case: one vertex per address however the file spelled it, edges and focus follow', () => {
  const lower = 'bc1qdg78fm9gjwwywsh3545qp4us4rpyrclm9v8udq';
  const doc = { format: 'hopline-workspace', version: 1, view: { focus: 'addr:' + lower.toUpperCase() },
    nodes: [{ id: 'addr:' + lower.toUpperCase(), type: 'addr', address: lower.toUpperCase(), label: 'x' },
            { id: 'addr:' + lower, type: 'addr', address: lower, note: 'n' },
            { id: 'addr:1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', type: 'addr', address: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2' },
            { id: 'tx:' + 'a'.repeat(64), type: 'tx', txid: 'a'.repeat(64) }],
    edges: [{ id: 'out:' + 'a'.repeat(64) + ':0', source: 'tx:' + 'a'.repeat(64), target: 'addr:' + lower.toUpperCase(), kind: 'out', amount: 5, txid: 'a'.repeat(64) }] };
  const r = IO.fromJson(JSON.stringify(doc));
  assert.equal(r.graph.nodes.size, 3, 'the two spellings are one vertex');
  const n = r.graph.node('addr:' + lower);
  assert.equal(n.address, lower);
  assert.equal(n.label, 'x'); assert.equal(n.note, 'n');
  assert.equal(r.graph.edges.get('out:' + 'a'.repeat(64) + ':0').target, 'addr:' + lower);
  assert.equal(r.view.focus, 'addr:' + lower);
  assert.ok(r.graph.node('addr:1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2'), 'base58 keeps its case');
  assert.equal(r.warnings.length, 0);
});

test('CSV and GraphML carry fiat columns when a converter is given, and leave them empty otherwise', () => {
  const { g, t } = sample();
  const fiat = (e) => (e.amount > 0 ? { value: (e.amount / 1e8 * 45000).toFixed(4), currency: 'USD', price: '45000', basis: '2022-04-05' } : null);
  const withF = parseCsv(IO.toCsv(g, 'edges', { fiat }));
  const none = parseCsv(IO.toCsv(g, 'edges'));
  const col = (rows, name) => rows[0].indexOf(name);
  assert.ok(col(withF, 'fiat_value') > 0 && col(withF, 'fiat_basis') > 0);
  const row = withF.find((r) => r[0] === ID.edgeOut(t.txid, 0));
  assert.equal(row[col(withF, 'fiat_currency')], 'USD');
  assert.equal(row[col(withF, 'fiat_price_per_btc')], '45000');
  assert.equal(Number(row[col(withF, 'fiat_value')]), Number((t.vout[0].value / 1e8 * 45000).toFixed(4)));
  assert.equal(row[col(withF, 'fiat_basis')], '2022-04-05');
  none.slice(1).forEach((r) => assert.equal(r[col(none, 'fiat_value')], ''));
  const x = IO.toGraphMl(g, { fiat });
  assert.match(x, /<data key="e_fiat_currency">USD<\/data>/);
  assert.ok(x.includes('attr.name="fiat_value" attr.type="double"'));
  assert.ok(!IO.toGraphMl(g).includes('<data key="e_fiat_value">'));
});

test('tags, colours, shapes and lookup results survive export and import', () => {
  const { g, t } = sample();
  const id = ID.addr(t.vout[0].scriptpubkey_address);
  const T = require('../public/js/hopline-tags.js'), X = require('../public/js/hopline-external.js');
  T.apply(g.node(id), { tag: 'EXCH' }); T.apply(g.node(id), { color: '#123abc' });
  g.node(id).ext = { arkham: X.toExt({ arkhamEntity: { name: 'Binance', type: 'cex' }, arkhamLabel: { name: 'Hot Wallet' } }, 1700000000) };
  const back = IO.fromJson(IO.toJson(g)).graph.node(id);
  assert.deepEqual([back.tag, back.color, back.shape], ['EXCH', '#123abc', 'hexagon']);
  assert.equal(back.ext.arkham.name, 'Binance'); assert.equal(back.ext.arkham.at, 1700000000); assert.equal(back.ext.arkham.suggest, 'EXCH');
  const rows = parseCsv(IO.toCsv(g, 'nodes')), h = rows[0], r = rows.find((x) => x[0] === id);
  assert.deepEqual([r[h.indexOf('tag')], r[h.indexOf('color')], r[h.indexOf('shape')], r[h.indexOf('ext_arkham_name')], r[h.indexOf('ext_arkham_type')], r[h.indexOf('ext_arkham_label')]],
                   ['EXCH', '#123abc', 'hexagon', 'Binance', 'cex', 'Hot Wallet']);
  const x = IO.toGraphMl(g);
  assert.match(x, /<data key="n_tag">EXCH<\/data>/); assert.match(x, /<data key="n_ext_arkham_name">Binance<\/data>/);
});

test('import refuses hostile tag, colour, shape and lookup data', () => {
  const doc = { format: 'hopline-workspace', version: 1, nodes: [
    { id: 'addr:x', type: 'addr', address: 'x', tag: '<script>alert(1)</script>', color: 'url(javascript:1)', shape: 'blob',
      ext: { arkham: { name: '<img src=x onerror=1>', tags: 'nope', suggest: 'HACK', evil: 1 }, other: { a: 1 } } },
    { id: 'addr:y', type: 'addr', address: 'y', tag: 'exch', color: '#ABCDEF', shape: 'star', ext: 'junk' }], edges: [] };
  const r = IO.fromJson(JSON.stringify(doc));
  const x = r.graph.node('addr:x'), y = r.graph.node('addr:y');
  assert.equal(x.tag, 'scriptalert1script'); assert.ok(!('color' in x) && !('shape' in x), 'no invalid colour or shape');
  assert.deepEqual(Object.keys(x.ext), ['arkham']);
  assert.ok(!('evil' in x.ext.arkham) && x.ext.arkham.suggest === '' && Array.isArray(x.ext.arkham.tags) && x.ext.arkham.tags.length === 0);
  assert.deepEqual([y.tag, y.color, y.shape], ['EXCH', '#abcdef', 'star']);
  assert.ok(!('ext' in y), 'unusable lookup data is dropped');
});

test('CSV and GraphML carry what the analysis found when it is given, and are empty without it', () => {
  const { g, t } = sample();
  const txId = ID.tx(t.txid), addrId = ID.addr(t.vout[0].scriptpubkey_address);
  const analysis = {
    node: (n) => (n.id === txId ? { patterns: 'CONSOL 6→1; PEEL 3/5', cluster: '', clusterSize: '' } : n.id === addrId ? { patterns: '', cluster: 'C2', clusterSize: 4 } : {}),
    edge: (e) => (e.id === ID.edgeOut(t.txid, 1) ? 'high' : '')
  };
  const nodes = parseCsv(IO.toCsv(g, 'nodes', { analysis })), edges = parseCsv(IO.toCsv(g, 'edges', { analysis }));
  const ncol = (name) => nodes[0].indexOf(name), ecol = (name) => edges[0].indexOf(name);
  assert.ok(ncol('patterns') > 0 && ncol('cluster') > 0 && ncol('cluster_size') > 0 && ecol('likely_change') > 0);
  const tx = nodes.find((r) => r[0] === txId), ad = nodes.find((r) => r[0] === addrId);
  assert.equal(tx[ncol('patterns')], 'CONSOL 6→1; PEEL 3/5');
  assert.equal(ad[ncol('cluster')], 'C2'); assert.equal(ad[ncol('cluster_size')], '4');
  assert.deepEqual(edges.slice(1).filter((r) => r[ecol('likely_change')]).map((r) => [r[0], r[ecol('likely_change')]]), [[ID.edgeOut(t.txid, 1), 'high']]);
  const plain = parseCsv(IO.toCsv(g, 'nodes'));
  assert.ok(plain.slice(1).every((r) => r[plain[0].indexOf('patterns')] === '' && r[plain[0].indexOf('cluster')] === ''));
  const xml = IO.toGraphMl(g, { analysis });
  assert.match(xml, /<key id="n_patterns" for="node"/); assert.match(xml, /<key id="e_likely_change" for="edge"/);
  assert.match(xml, /<data key="n_cluster">C2<\/data>/); assert.match(xml, /<data key="e_likely_change">high<\/data>/);
  assert.doesNotMatch(IO.toGraphMl(g), /n_cluster">/);
});

test('the exclusion from clustering is exported, imported, and nothing but true is accepted', () => {
  const { g, t } = sample();
  g.nodes.get(ID.tx(t.txid)).noCluster = true;
  assert.equal(parseCsv(IO.toCsv(g, 'nodes')).find((r) => r[0] === ID.tx(t.txid))[IO.NODE_COLS.indexOf('excluded_from_clustering')], 'true');
  const back = IO.fromJson(IO.toJson(g));
  assert.equal(back.graph.node(ID.tx(t.txid)).noCluster, true);
  const doc = JSON.parse(IO.toJson(g));
  doc.nodes.find((n) => n.id === ID.tx(t.txid)).noCluster = 'yes please';
  assert.equal(IO.fromJson(JSON.stringify(doc)).graph.node(ID.tx(t.txid)).noCluster, undefined);
});

test('provenance and wallet habits survive a round trip, appear in the CSV, and hostile values are dropped on import', () => {
  const { g, t } = sample();
  const id = ID.tx(t.txid), n = g.nodes.get(id);
  n.source = 'https://my-node.example/api'; n.fetchedAt = 1700000000;
  const nodes = parseCsv(IO.toCsv(g, 'nodes')), col = (name) => nodes[0].indexOf(name);
  const row = nodes.find((r) => r[0] === id);
  assert.equal(row[col('data_source')], 'https://my-node.example/api'); assert.equal(row[col('retrieved_unix')], '1700000000');
  assert.equal(row[col('retrieved_utc')], '2023-11-14 22:13:20 UTC'); assert.equal(row[col('version')], String(t.version)); assert.equal(row[col('locktime')], String(t.locktime));
  const back = IO.fromJson(IO.toJson(g)).graph.node(id);
  assert.equal(back.source, 'https://my-node.example/api'); assert.equal(back.fetchedAt, 1700000000); assert.equal(back.version, t.version);
  const doc = JSON.parse(IO.toJson(g)), bad = doc.nodes.find((x) => x.id === id);
  Object.assign(bad, { source: 'javascript:alert(1)', fetchedAt: 'yesterday', version: 1.5, locktime: -3, seqs: [1, 'x', 99999999999, 2, 3, 4, 5, 6], bip69: 'yes' });
  const clean = IO.fromJson(JSON.stringify(doc)).graph.node(id);
  assert.equal(clean.source, undefined, 'only an http(s) address is kept'); assert.equal(clean.fetchedAt, undefined);
  assert.equal(clean.version, undefined); assert.equal(clean.locktime, undefined); assert.equal(clean.bip69, undefined);
  assert.deepEqual(clean.seqs, [1, 2, 3, 4], 'at most four numbers, and only real ones');
  bad.source = 'https://ok.example/api"><img src=x>';
  assert.equal(IO.fromJson(JSON.stringify(doc)).graph.node(id).source, undefined, 'no markup characters in an address');
});

test('balances are exported, survive a round trip, and hostile values are dropped on import', () => {
  const g = new Graph();
  g.upsertNode({ id: ID.addr('A'), type: 'addr', address: 'A' });
  g.upsertNode({ id: ID.addr('B'), type: 'addr', address: 'B' });
  g.addAddressStats('A', { chain_stats: { funded_txo_sum: 900000, spent_txo_sum: 400000, tx_count: 3 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 5000, tx_count: 1 } }, { at: 1700000000, source: 'https://my-node.example/api' });
  const rows = parseCsv(IO.toCsv(g, 'nodes')), col = (name) => rows[0].indexOf(name);
  const a = rows.find((r) => r[0] === ID.addr('A')), b = rows.find((r) => r[0] === ID.addr('B'));
  assert.equal(a[col('balance_sat')], '500000'); assert.equal(a[col('balance_pending_sat')], '-5000'); assert.equal(a[col('balance_as_of_utc')], '2023-11-14 22:13:20 UTC');
  assert.equal(b[col('balance_sat')], '', 'empty, not zero, where it was never read');
  assert.match(IO.toGraphMl(g), /<data key="n_balance">500000<\/data>/); assert.doesNotMatch(IO.toGraphMl(g).split('addr:B')[1], /n_balance/);
  const back = IO.fromJson(IO.toJson(g)).graph.node(ID.addr('A'));
  assert.equal(back.fundedSum, 900000); assert.equal(back.spentSum, 400000); assert.equal(back.mempoolSpentSum, 5000); assert.equal(back.statsAt, 1700000000);
  const doc = JSON.parse(IO.toJson(g)), bad = doc.nodes.find((n) => n.id === ID.addr('A'));
  Object.assign(bad, { fundedSum: -1, spentSum: 1.5, mempoolFundedSum: 1e20, mempoolSpentSum: 'a lot', statsAt: 'yesterday', statsSource: 'javascript:alert(1)' });
  const clean = IO.fromJson(JSON.stringify(doc)).graph.node(ID.addr('A'));
  ['fundedSum', 'spentSum', 'mempoolFundedSum', 'mempoolSpentSum', 'statsAt', 'statsSource'].forEach((k) => assert.equal(clean[k], undefined, k));
  assert.equal(back.balanceOnly, true, 'a wallet whose balance alone was read stays so through a file');
  Object.assign(bad, { balanceOnly: 'yes' });
  assert.equal(IO.fromJson(JSON.stringify(doc)).graph.node(ID.addr('A')).balanceOnly, undefined, 'only true means anything');
});

test('handoffsCsv: one row per hand-off with its columns, and a name that could run as a formula is defused', () => {
  const rows = [
    { dir: 'deposit', service: '=HYPERLINK("http://x")', address: 'bc1qsvc', txid: 'ab'.repeat(32), time: 1650000000, amount: 123456789, outputs: 2, walletAddress: 'bc1qbefore', depth: 3, nIn: 1, nOut: 2, merges: false },
    { dir: 'withdrawal', service: 'Exchange, Inc', address: 'bc1qex', txid: 'cd'.repeat(32), time: null, amount: 5, outputs: 1, walletAddress: null, depth: 1, nIn: 6, nOut: 1, merges: true }
  ];
  const lines = IO.handoffsCsv(rows).split('\r\n');
  assert.equal(lines[0], IO.HANDOFF_COLS.join(','));
  assert.equal(lines[1].split(',')[1], "\"'=HYPERLINK(\"\"http://x\"\")\"", 'a name that starts with = is prefixed with a quote and quoted');
  assert.ok(lines[1].includes(',1650000000,2022-04-15 05:20 UTC,123456789,1.23456789,2,bc1qbefore,3,1,2,false'), lines[1]);
  assert.ok(lines[2].startsWith('withdrawal,"Exchange, Inc",bc1qex,'), 'a comma in a name is quoted');
  assert.ok(lines[2].includes(',,5,0.00000005,1,,1,6,1,true'), 'no time and no wallet are empty cells: ' + lines[2]);
  assert.equal(lines[3], '', 'the file ends with a line break');
  assert.equal(IO.handoffsCsv([]), IO.HANDOFF_COLS.join(',') + '\r\n');
});

test('the node CSV names what each outside source said about a wallet in one cell, source by source, that a spreadsheet cannot run', () => {
  const g = new Graph();
  g.upsertNode({ id: ID.addr('A'), type: 'addr', address: 'A', ext: { arkham: { found: true, name: '=HYPERLINK("http://x")', type: 'cex', label: 'Hot', at: 1700000000, tags: [] } } });
  g.upsertNode({ id: ID.addr('B'), type: 'addr', address: 'B', ext: { arkham: { found: false, at: 1700000000 } } });
  g.upsertNode({ id: ID.addr('C'), type: 'addr', address: 'C' });
  const rows = parseCsv(IO.toCsv(g, 'nodes')), col = rows[0].indexOf('ext_lookups');
  assert.equal(IO.NODE_COLS.indexOf('op_return_parts'), IO.NODE_COLS.length - 6 - IO.SRC_COLS.length, 'added at the end (only the src_ columns, the two basis columns and the three model-note columns come after it): the columns a script already reads stay where they were');
  assert.equal(IO.NODE_COLS.indexOf('ext_lookups') + 2, IO.NODE_COLS.indexOf('op_return_parts'), 'the two OP_RETURN columns follow the last column that existed before them');
  const by = (id) => rows.find((r) => r[0] === ID.addr(id))[col];
  assert.equal(by('A'), 'Arkham Intelligence: =HYPERLINK("http://x") · Hot (cex) [2023-11-14 22:13:20 UTC]', 'the cell starts with the source, never with the name, so a name that begins with = cannot start a formula');
  assert.equal(by('B'), 'Arkham Intelligence: no entry [2023-11-14 22:13:20 UTC]');
  assert.equal(by('C'), '', 'a wallet nobody was asked about has an empty cell');
});

const noSrc = (line) => line.replace(/(,[^,]*){6}$/, '');                       // a row without its last six cells, the source_* columns and name_basis added after "start"
test('handoffsCsv: the kind column says service, or named for a wallet a sanctions or ransomware list names', () => {
  const lines = IO.handoffsCsv([
    { kind: 'named', dir: 'deposit', service: 'Ransomware: Acme', address: 'bc1qlst', txid: 'ab'.repeat(32), time: 1650000000, amount: 100, outputs: 1, walletAddress: null, depth: 1, nIn: 1, nOut: 2, merges: false },
    { dir: 'withdrawal', service: 'Exchange', address: 'bc1qex', txid: 'cd'.repeat(32), time: 1650000000, amount: 5, outputs: 1, walletAddress: null, depth: 1, nIn: 1, nOut: 1, merges: false }]).split('\r\n');
  assert.deepEqual(IO.HANDOFF_COLS.slice(-9, -6), ['kind', 'swap_memo', 'start'], 'added at the end, so the columns a script already reads stay where they were');
  assert.deepEqual(IO.HANDOFF_COLS.slice(-6), ['source_list', 'source_licence', 'source_attribution', 'source_as_of', 'source_url', 'name_basis'], 'and the source columns, then the basis of the name, come after them');
  assert.ok(noSrc(lines[1]).endsWith(',false,named,,'), lines[1]);
  assert.ok(noSrc(lines[2]).endsWith(',false,service,,'), 'a row from before the kind existed is a service: ' + lines[2]);
});

test('the reference that was picked survives an export and an import, and an id that was changed on the way follows it', () => {
  const g = new Graph();
  g.upsertNode({ id: 'addr:bc1qabc', type: 'addr', address: 'bc1qabc' });
  const text = IO.toJson(g, { view: { routeRef: 'addr:bc1qabc', focus: 'addr:bc1qabc' } });
  assert.equal(IO.fromJson(text).view.routeRef, 'addr:bc1qabc');
});

test('handoffsCsv: a swap-memo row says so in its kind and leaves the amount and the service wallet empty', () => {
  const rows = [{ kind: 'swap', dir: 'deposit', service: 'Swap memo: into ETH.WBTC, paid out to 0xabc', address: null, txid: 'ef'.repeat(32), time: 1650000000, amount: null, outputs: 0, walletAddress: 'bc1qbefore', depth: 2, nIn: 1, nOut: 3, merges: false }];
  const line = noSrc(IO.handoffsCsv(rows).split('\r\n')[1]), cells = line.split(',');
  assert.equal(cells[cells.length - 3], 'swap memo'); assert.equal(cells[cells.length - 2], '', 'the memo column is empty when the service is the memo'); assert.equal(cells[cells.length - 1], '');   // (the six columns after the start are cut off by noSrc)
  assert.ok(line.startsWith('deposit,"Swap memo: into ETH.WBTC, paid out to 0xabc",,'), line);
  assert.ok(line.includes(',1650000000,2022-04-15 05:20 UTC,,,0,bc1qbefore,2,1,3,false,'), 'no amount, neither in satoshis nor in BTC: ' + line);
});

test('handoffsCsv: the last column carries the swap memo noted on a service hand-off, and is empty for the rest', () => {
  const rows = [{ kind: 'service', dir: 'deposit', service: 'A service', address: 'bc1qsvc', txid: 'ab'.repeat(32), time: 1650000000, amount: 5, outputs: 1, walletAddress: null, depth: 1, nIn: 1, nOut: 2, merges: false,
                  memoText: 'Cross-chain request: ID 0xabababab...ababab' }];
  assert.ok(IO.HANDOFF_COLS.indexOf('swap_memo') === IO.HANDOFF_COLS.length - 8);
  assert.ok(noSrc(IO.handoffsCsv(rows).split('\r\n')[1]).endsWith(',service,Cross-chain request: ID 0xabababab...ababab,'));
});

test('handoffsCsv: the start column says which starting point a row comes from, without the vertex prefix', () => {
  const rows = [{ kind: 'service', dir: 'deposit', service: 'S', address: 'bc1qsvc', txid: 'ab'.repeat(32), time: 1650000000, amount: 5, outputs: 1, walletAddress: null, depth: 1, nIn: 1, nOut: 2, merges: false, from: 'addr:bc1qstart' },
                { kind: 'swap', dir: 'deposit', service: 'M', address: null, txid: 'cd'.repeat(32), time: 1650000000, amount: null, outputs: 0, walletAddress: null, depth: 1, nIn: 1, nOut: 2, merges: false, from: 'tx:' + 'ee'.repeat(32) }];
  const lines = IO.handoffsCsv(rows).split('\r\n');
  assert.ok(noSrc(lines[1]).endsWith(',service,,bc1qstart'), lines[1]); assert.ok(noSrc(lines[2]).endsWith(',swap memo,,' + 'ee'.repeat(32)), lines[2]);
});

// ---- who said it: public lists kept apart from the analyst's own label, tag and note --------------------------------------
const SRC_PACKS = { 'OFAC SDN list (Bitcoin)': { source: 'U.S. Treasury OFAC SDN list', licence: 'Public domain (U.S. government work)', attribution: '', asOf: '2026-10-28', sourceUrl: 'https://sanctionslist.ofac.treas.gov/Home/SdnList' },
                    'Ransomwhere': { source: 'ransomwhe.re', licence: 'CC BY 4.0', attribution: 'Jack Cable and contributors', asOf: '2024-10-27', sourceUrl: 'https://ransomwhe.re' } };
const claimsOf = (map) => (a) => map[a] || [];
function srcGraph() {
  const g = new Graph();
  g.upsertNode({ id: ID.addr('A'), type: 'addr', address: 'A', label: 'My suspect', note: 'my hypothesis', tag: 'RANSOM' });
  g.upsertNode({ id: ID.addr('B'), type: 'addr', address: 'B' });
  g.upsertNode({ id: ID.addr('C'), type: 'addr', address: 'C' });
  g.upsertNode({ id: ID.tx('t1'), type: 'tx', txid: 't1' });
  const sources = {
    claims: claimsOf({
      A: [{ label: 'My suspect', pack: 'own', own: true, category: 'RANSOM', url: '', note: 'my hypothesis', sanctions: false },
          { label: 'Evil Corp wallet', pack: 'OFAC SDN list (Bitcoin)', category: 'CYBER2', url: 'https://sanctionssearch.ofac.treas.gov/Details.aspx?id=1', note: '', sanctions: true, asOf: '2026-10-28' },
          { label: 'Ransomware: LockBit', pack: 'Ransomwhere', category: 'RANSOM', url: 'https://ransomwhe.re/x', note: '3 payments', sanctions: false, asOf: '2024-10-27' }],
      B: [{ label: '=HYPERLINK("http://x")', pack: '', category: 'exchange', url: '', note: '', sanctions: false }],
      C: [{ label: 'Only mine', pack: 'own', own: true, category: '', url: '', note: '', sanctions: false }] }),
    packs: SRC_PACKS, meta: { generated: Date.UTC(2026, 10, 9, 12, 0, 0), generator: 'Hopline workspace abc1234', dataSource: 'https://mempool.space/api' } };
  return { g, sources };
}

test('src columns: what lists say sits in their own columns, with the list, its licence and the date of its data; your label, note and tag are not among them', () => {
  const { g, sources } = srcGraph();
  const rows = parseCsv(IO.toCsv(g, 'nodes', { sources })), c = (n) => rows[0].indexOf(n), by = (id) => rows.find((r) => r[0] === ID.addr(id));
  IO.SRC_COLS.forEach((n) => assert.ok(c(n) >= 0, n));
  const a = by('A');
  assert.equal(a[c('label')], 'My suspect', 'the analyst label is where it was'); assert.equal(a[c('note')], 'my hypothesis'); assert.equal(a[c('tag')], 'RANSOM');
  assert.equal(a[c('src_pack')], 'OFAC SDN list (Bitcoin)', 'the first list that is not yours fills the single fields');
  assert.equal(a[c('src_label')], 'Evil Corp wallet'); assert.equal(a[c('src_category')], 'CYBER2'); assert.equal(a[c('src_url')], 'https://sanctionssearch.ofac.treas.gov/Details.aspx?id=1');
  assert.equal(a[c('src_licence')], 'Public domain (U.S. government work)'); assert.equal(a[c('src_as_of')], '2026-10-28'); assert.equal(a[c('src_sanctions')], 'true'); assert.equal(a[c('src_count')], '2');
  assert.ok(a[c('src_all')].startsWith('OFAC SDN list (Bitcoin): Evil Corp wallet [CYBER2; data as of 2026-10-28; licence: Public domain (U.S. government work); sanctions list] | Ransomwhere: Ransomware: LockBit ['), a[c('src_all')]);
  assert.ok(a[c('src_all')].includes('licence: CC BY 4.0'), 'every claim carries its own licence');
  assert.ok(!a[c('src_all')].includes('My suspect') && !a[c('src_all')].includes('my hypothesis'), 'what you wrote yourself is never in the src columns');
});

test('src columns: a wallet only you named, a wallet nobody named and a transaction have them empty; the built-in list is named as such; a name that could run as a formula is defused', () => {
  const { g, sources } = srcGraph();
  const rows = parseCsv(IO.toCsv(g, 'nodes', { sources })), c = (n) => rows[0].indexOf(n), by = (id, kind) => rows.find((r) => r[0] === (kind || ID.addr)(id));
  const b = by('B');
  assert.equal(b[c('src_pack')], 'Built-in list'); assert.equal(b[c('src_sanctions')], ''); assert.equal(b[c('src_count')], '1');
  assert.equal(b[c('src_label')], "'=HYPERLINK(\"http://x\")", 'a spreadsheet cannot run it');
  IO.SRC_COLS.forEach((n) => { assert.equal(by('C')[c(n)], '', 'only you named it: ' + n); assert.equal(by('t1', ID.tx)[c(n)], '', 'a transaction: ' + n); });
  const plain = parseCsv(IO.toCsv(g, 'nodes'));
  plain.slice(1).forEach((r) => IO.SRC_COLS.forEach((n) => assert.equal(r[plain[0].indexOf(n)], '', 'no sources given, no src columns: ' + n)));
});

test('GraphML: the src attributes and the lookups carry the sources, and the file says when, by what and from where it was made and which lists it used', () => {
  const { g, sources } = srcGraph();
  const x = IO.toGraphMl(g, { sources });
  IO.SRC_COLS.forEach((n) => assert.ok(x.includes('<key id="n_' + n + '" for="node" attr.name="' + n + '"'), n));
  ['exported_utc', 'generator', 'data_source', 'field_groups', 'sources_used'].forEach((n) => assert.ok(x.includes('<key id="g_' + n + '" for="graph" attr.name="' + n + '"'), 'graph attribute ' + n));
  assert.ok(x.includes('<data key="g_exported_utc">2026-11-09T12:00:00.000Z</data>'));
  assert.ok(x.includes('<data key="g_generator">Hopline workspace abc1234</data>') && x.includes('<data key="g_data_source">https://mempool.space/api</data>'));
  const used = x.match(/<data key="g_sources_used">([^<]*)<\/data>/)[1];
  assert.ok(used.includes('OFAC SDN list (Bitcoin) - U.S. Treasury OFAC SDN list; licence: Public domain (U.S. government work); data as of 2026-10-28; https://sanctionslist.ofac.treas.gov/Home/SdnList'), used);
  assert.ok(used.includes('Ransomwhere - ransomwhe.re; licence: CC BY 4.0; credit: Jack Cable and contributors; data as of 2024-10-27') && used.includes('Built-in list'), used);
  assert.ok(!used.includes('own'), 'your own labels are not a source');
  assert.ok(/<data key="g_field_groups">[^<]*ANALYST[^<]*label, note, basis[^<]*tag[^<]*src_\* and ext_\*[^<]*HOPLINE INFERENCE[^<]*likely_change/.test(x), 'the legend says whose each group of fields is');
  const a = x.slice(x.indexOf('<node id="addr:A">'), x.indexOf('</node>', x.indexOf('<node id="addr:A">')));
  assert.ok(a.includes('<data key="n_label">My suspect</data>') && a.includes('<data key="n_src_pack">OFAC SDN list (Bitcoin)</data>') && a.includes('<data key="n_src_sanctions">true</data>') && a.includes('<data key="n_src_as_of">2026-10-28</data>'));
  const declared = new Set([...x.matchAll(/<key id="([^"]+)"/g)].map((m) => m[1]));
  [...x.matchAll(/<data key="([^"]+)"/g)].forEach((m) => assert.ok(declared.has(m[1]), 'undeclared key ' + m[1]));
});

test('GraphML: only the lists that name an exported wallet are listed as sources; with no sources given the file still says when it was made and the legend', () => {
  const { g, sources } = srcGraph();
  const only = { nodes: new Set([ID.addr('C'), ID.addr('B')]), edges: new Set() };
  const used = IO.toGraphMl(g, { sources, only }).match(/<data key="g_sources_used">([^<]*)<\/data>/)[1];
  assert.ok(used === 'Built-in list', used);
  const bare = IO.toGraphMl(g);
  assert.ok(/<data key="g_exported_utc">\d{4}-\d\d-\d\dT/.test(bare) && bare.includes('<data key="g_field_groups">') && !bare.includes('g_sources_used">'));
});

test('GraphML with sources is still well-formed XML, whatever a list wrote (parsed by Python)', (ctx) => {
  const probe = spawnSync('python', ['-I', '-c', 'import xml.etree.ElementTree'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return ctx.skip('python not available');
  const { g, sources } = srcGraph();
  sources.claims = claimsOf({ A: [{ label: 'a<b>&"\'\u0007 😀', pack: 'OFAC SDN list (Bitcoin)', category: '<x>', url: 'https://x/?a=1&b=2', note: 'n', sanctions: true, asOf: '2026-10-28' }] });
  const code = 'import sys,xml.etree.ElementTree as E; r=E.fromstring(sys.stdin.buffer.read()); ns="{http://graphml.graphdrawing.org/xmlns}"; print(len(list(r.iter(ns+"node"))), len(list(r.iter(ns+"data"))) > 0)';
  const r = spawnSync('python', ['-I', '-c', code], { input: Buffer.from(IO.toGraphMl(g, { sources }), 'utf8'), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), g.nodes.size + ' True');
});

// ---- JSON: the file keeps what public lists say apart from the analyst's own words, and says where each list came from ----------------------------------------------

test('JSON provenance: every list claim about an exported wallet, with its list, licence and date, apart from your label, tag and note', () => {
  const { g, sources } = srcGraph();
  const j = JSON.parse(IO.toJson(g, { sources, now: Date.UTC(2026, 10, 10) })), p = j.provenance;
  assert.ok(p && /^Who said it\. ANALYST/.test(p.about) && p.about.includes('provenance.wallets') && p.generator === 'Hopline workspace abc1234');
  assert.deepEqual(Object.keys(p.wallets).sort(), ['A', 'B'], 'wallets with a claim from a list: not the one only you named, not the one nobody named, not a transaction');
  assert.deepEqual(p.wallets.A.map((c) => c.list), ['OFAC SDN list (Bitcoin)', 'Ransomwhere'], 'every claim, in order, and your own is not one of them');
  const ofac = p.wallets.A[0];
  assert.deepEqual([ofac.label, ofac.category, ofac.licence, ofac.asOf, ofac.sanctions, ofac.url], ['Evil Corp wallet', 'CYBER2', 'Public domain (U.S. government work)', '2026-10-28', true, 'https://sanctionssearch.ofac.treas.gov/Details.aspx?id=1']);
  const rw = p.wallets.A[1];
  assert.deepEqual([rw.licence, rw.attribution, rw.asOf, rw.note, rw.sanctions], ['CC BY 4.0', 'Jack Cable and contributors', '2024-10-27', '3 payments', undefined]);
  assert.equal(p.wallets.B[0].list, 'Built-in list'); assert.equal(p.wallets.B[0].licence, '', 'the built-in list has no licence to name');
  const a = j.nodes.find((n) => n.id === ID.addr('A'));
  assert.deepEqual([a.label, a.note, a.tag], ['My suspect', 'my hypothesis', 'RANSOM'], 'yours stay on the vertex');
  assert.ok(!JSON.stringify(p).includes('my hypothesis') && !JSON.stringify(p).includes('My suspect'), 'and are not in the provenance');
});

test('JSON provenance: the lists used are named once each, with what each says about itself', () => {
  const { g, sources } = srcGraph();
  const lists = JSON.parse(IO.toJson(g, { sources })).provenance.lists;
  assert.deepEqual(lists.map((l) => l.list), ['OFAC SDN list (Bitcoin)', 'Ransomwhere', 'Built-in list']);
  assert.deepEqual(lists[1], { list: 'Ransomwhere', source: 'ransomwhe.re', licence: 'CC BY 4.0', attribution: 'Jack Cable and contributors', asOf: '2024-10-27', sourceUrl: 'https://ransomwhe.re' });
  assert.equal(IO.listsText(lists), IO.listsText(IO.listsUsed(Array.from(g.nodes.values()), sources)));
  const only = new Set([ID.addr('B')]);
  const some = JSON.parse(IO.toJson(g, { sources, only: { nodes: only, edges: new Set() } })).provenance;
  assert.deepEqual(some.lists.map((l) => l.list), ['Built-in list'], 'an export of part of the graph lists only what that part used');
  assert.deepEqual(Object.keys(some.wallets), ['B']);
});

test('JSON provenance: a file made without sources has none (null), and an import ignores the block either way', () => {
  const { g, sources } = srcGraph();
  assert.equal(JSON.parse(IO.toJson(g, {})).provenance, null);
  const withSources = IO.toJson(g, { sources }), r = IO.fromJson(withSources), plain = IO.fromJson(IO.toJson(g, {}));
  assert.equal(r.graph.nodes.size, plain.graph.nodes.size); assert.deepEqual(r.warnings, []);
  assert.equal(r.graph.nodes.get(ID.addr('A')).label, 'My suspect');
  assert.ok(!('provenance' in r.graph.nodes.get(ID.addr('A'))), 'nothing of it lands on a vertex: it is a record of the export, rebuilt from the lists at the next one');
  const again = JSON.parse(IO.toJson(r.graph, { sources })); assert.deepEqual(again.provenance.lists.map((l) => l.list), ['OFAC SDN list (Bitcoin)', 'Ransomwhere', 'Built-in list']);
});

test('JSON provenance: text from a list stays text (a name that could run as a formula is only stored, never defused or run)', () => {
  const { g, sources } = srcGraph();
  assert.equal(JSON.parse(IO.toJson(g, { sources })).provenance.wallets.B[0].label, '=HYPERLINK("http://x")', 'JSON is not a spreadsheet: the text is kept as it is');
});

// ---- hand-offs: what the lists say about the service wallet of a row ----------------------------------------------------------------------------------------------

const HROW = (o) => Object.assign({ kind: 'service', dir: 'deposit', service: 'Some name', address: 'B', txid: 'ab'.repeat(32), time: 1650000000, amount: 5, outputs: 1, walletAddress: null, depth: 1, nIn: 1, nOut: 2, merges: false }, o);

test('hand-offs: annotateHandoffs gives each row a source (the list, its licence, credit, date and link), or null for a wallet no list names', () => {
  const { sources } = srcGraph();
  const rows = IO.annotateHandoffs([HROW({ address: 'A', service: 'Ransomware: LockBit', kind: 'named' }), HROW({ address: 'B' }), HROW({ address: 'C', service: 'My own name' }), HROW({ address: null, kind: 'swap', service: 'Swap memo: into ETH.WBTC' })], sources);
  assert.deepEqual(rows[0].source, { list: 'OFAC SDN list (Bitcoin)', licence: 'Public domain (U.S. government work)', attribution: '', asOf: '2026-10-28', url: 'https://sanctionssearch.ofac.treas.gov/Details.aspx?id=1' }, 'the first list that names the wallet');
  assert.deepEqual(rows[1].source, { list: 'Built-in list', licence: '', attribution: '', asOf: '', url: '' });
  assert.equal(rows[2].source, null, 'a name only you gave is yours, not a list\'s');
  assert.equal(rows[3].source, null, 'a swap memo has no service wallet');
  assert.equal(rows[0].service, 'Ransomware: LockBit', 'the rest of the row is as it was');
  assert.ok(IO.annotateHandoffs([HROW({})], null)[0].source === null && IO.annotateHandoffs(null, null).length === 0, 'without sources every source is null');
});

test('hand-offs CSV: the source columns come after the start column, are filled from the sources, and are empty without them', () => {
  const { sources } = srcGraph(), c = (n) => IO.HANDOFF_COLS.indexOf(n);
  const rows = [HROW({ address: 'A', service: 'Ransomware: LockBit', kind: 'named' }), HROW({ address: 'C', service: 'My own name' })];
  const lines = IO.handoffsCsv(rows, { sources }).split('\r\n'), a = lines[1].split(','), b = lines[2].split(',');
  assert.ok(c('source_list') > c('start') && IO.HANDOFF_COLS.slice(-6).join() === 'source_list,source_licence,source_attribution,source_as_of,source_url,name_basis');
  assert.deepEqual([a[c('source_list')], a[c('source_licence')], a[c('source_as_of')]], ['OFAC SDN list (Bitcoin)', 'Public domain (U.S. government work)', '2026-10-28']);
  assert.deepEqual(b.slice(c('source_list')), ['', '', '', '', '', ''], 'a name of your own: no source');
  assert.deepEqual(IO.handoffsCsv(rows).split('\r\n')[1].split(',').slice(c('source_list')), ['', '', '', '', '', ''], 'no sources given: the columns are there and empty');
});

test('fromJson returns when the file was made, or null when it does not say', () => {
  const g = new Graph();
  g.addTx({ txid: 'a'.repeat(64), fee: 1, weight: 400, status: { confirmed: true, block_height: 1, block_time: 1 }, vin: [{ is_coinbase: true }], vout: [{ scriptpubkey_address: 'A', value: 1 }] });
  const text = IO.toJson(g, {});
  const got = IO.fromJson(text).exported;
  assert.ok(typeof got === 'number' && Math.abs(got - Date.now()) < 60000, 'the export time in milliseconds');
  const d = JSON.parse(text); delete d.exported; assert.equal(IO.fromJson(JSON.stringify(d)).exported, null);
  d.exported = 'not a date'; assert.equal(IO.fromJson(JSON.stringify(d)).exported, null);
});

test('JSON keeps the address that was asked for a transaction, and drops one that is not a plain https address', () => {
  const X = require('../public/js/hopline-external.js');
  const { g, t } = sample(), txn = g.node(ID.tx(t.txid));
  const want = 'https://api.blockcypher.com/v1/btc/main/txs/' + t.txid + '?limit=1';
  txn.ext = { blockcypher: X.toBlockcypherExt({ hash: t.txid, block_height: 1, confirmed: '2026-03-04T10:24:49Z', received: '2026-03-04T10:21:32.652Z' }, 1700000000, X.blockcypherUrl(t.txid)) };
  const text = IO.toJson(g, { now: 0 });
  assert.equal(JSON.parse(text).nodes.find((n) => n.id === txn.id).ext.blockcypher.url, want, 'in the file');
  assert.equal(IO.fromJson(text).graph.node(txn.id).ext.blockcypher.url, want, 'and back');
  const d = JSON.parse(text); d.nodes.forEach((n) => { if (n.id === txn.id) n.ext.blockcypher.url = 'javascript:alert(1)'; });
  assert.equal('url' in IO.fromJson(JSON.stringify(d)).graph.node(txn.id).ext.blockcypher, false, 'a file cannot put anything else there');
});

test('JSON keeps what an outside service said about a transaction, drops it from a wallet, and the CSV says it without the peer', () => {
  const X = require('../public/js/hopline-external.js');
  const { g, t } = sample(), txn = g.node(ID.tx(t.txid)), wal = g.node(ID.addr(t.vout[0].scriptpubkey_address));
  txn.ext = { blockcypher: X.toBlockcypherExt({ hash: t.txid, block_height: 1, confirmed: '2026-03-04T10:24:49Z', received: '2026-03-04T10:21:32.652Z', relayed_by: '203.0.113.9:8333' }, 1700000000) };
  const text = IO.toJson(g, { now: 0 }), back = IO.fromJson(text);
  assert.deepEqual(back.graph.node(ID.tx(t.txid)).ext, txn.ext, 'it comes back as it was');
  const d = JSON.parse(text); d.nodes.forEach((n) => { if (n.id === wal.id) n.ext = { blockcypher: txn.ext.blockcypher }; });
  assert.equal(IO.fromJson(JSON.stringify(d)).graph.node(wal.id).ext, undefined, 'a transaction source on a wallet is not kept');
  const rows = parseCsv(IO.toCsv(g, 'nodes')), col = rows[0].indexOf('ext_lookups'), row = rows.find((r) => r[rows[0].indexOf('id')] === ID.tx(t.txid));
  assert.match(row[col], /^BlockCypher: first seen 2026-03-04 10:21:32 UTC \(Broadcast time\) \[/);
  assert.ok(!row[col].includes('203.0.113.9'), 'the peer is an IP address: it is in the JSON file, not in a CSV that gets passed around');
});

test('JSON keeps the network that was looked up for a peer, cleans it on the way in, keeps it off a wallet, and the CSV says nothing of it', () => {
  const X = require('../public/js/hopline-external.js');
  const { g, t } = sample(), txn = g.node(ID.tx(t.txid)), wal = g.node(ID.addr(t.vout[0].scriptpubkey_address));
  const route = { status: 'ok', data: { announced: true, asns: [{ asn: 64496, holder: 'EXAMPLE-AS Example Hosting Ltd' }], resource: '203.0.113.0/24' } };
  const whois = { status: 'ok', data: { authorities: ['ripe'], records: [[{ key: 'netname', value: 'EXAMPLE-NET' }, { key: 'country', value: 'NL' }]] } };
  txn.ext = { blockcypher: X.toBlockcypherExt({ hash: t.txid, block_height: 1, confirmed: '2026-03-04T10:24:49Z', received: '2026-03-04T10:21:32.652Z', relayed_by: '203.0.113.9:8333' }, 1700000000),
              relaynet: X.toRipeExt(route, whois, '203.0.113.9:8333', 1700000001, X.ripestatUrl('prefix-overview', '203.0.113.9'), true) };
  const text = IO.toJson(g, { now: 0 }), back = IO.fromJson(text);
  assert.deepEqual(back.graph.node(ID.tx(t.txid)).ext, txn.ext, 'both come back as they were');
  const d = JSON.parse(text);
  d.nodes.forEach((n) => { if (n.id === wal.id) n.ext = { relaynet: txn.ext.relaynet }; });
  assert.equal(IO.fromJson(JSON.stringify(d)).graph.node(wal.id).ext, undefined, 'the network of a peer is not kept on a wallet');
  d.nodes.forEach((n) => { if (n.id === txn.id) { n.ext.relaynet.relay = '<img src=x onerror=alert(1)>'; n.ext.relaynet.asName = 'x'.repeat(900); n.ext.relaynet.url = 'javascript:alert(1)'; n.ext.relaynet.registry = 'evil'; } });
  const hostile = IO.fromJson(JSON.stringify(d)).graph.node(txn.id).ext.relaynet;
  assert.deepEqual([hostile.relay, hostile.asName.length, 'url' in hostile, hostile.registry], ['', 160, false, ''], 'a file cannot put anything but an address, short text and a known registry there');
  const rows = parseCsv(IO.toCsv(g, 'nodes')), col = rows[0].indexOf('ext_lookups'), row = rows.find((r) => r[rows[0].indexOf('id')] === ID.tx(t.txid));
  assert.match(row[col], /^BlockCypher: first seen /);
  assert.ok(!row[col].includes('RIPE') && !row[col].includes('64496') && !row[col].includes('EXAMPLE') && !row[col].includes('203.0.113'), 'the network is about the peer: it is in the JSON file, not in a CSV that gets passed around');
});

test('JSON keeps the facts of a time window on a transaction and never the reading of them', () => {
  const TW = require('../public/js/hopline-timewindow.js');
  const { g, t } = sample(), txn = g.node(ID.tx(t.txid)), wal = g.node(ID.addr(t.vout[0].scriptpubkey_address));
  txn.ext = { chainwindow: TW.clean({ found: true, at: 1700000000, height: 1000, blockTime: 1794000000, vsize: 200, fee: 1000, locktime: 998, seqFinal: false,
                                      prev: [{ height: 999, time: 1793999400, weight: 2000000, txCount: 1500, p25: null }], lock: { height: 998, time: 1793998750 } }) };
  const text = IO.toJson(g, { now: 0 }), back = IO.fromJson(text);
  assert.deepEqual(back.graph.node(ID.tx(t.txid)).ext, txn.ext, 'the facts come back as they were');
  const d = JSON.parse(text); d.nodes.forEach((n) => { if (n.id === txn.id) { n.ext.chainwindow.notBefore = 5; n.ext.chainwindow.after = 5; } if (n.id === wal.id) n.ext = { chainwindow: txn.ext.chainwindow }; });
  const again = IO.fromJson(JSON.stringify(d)).graph;
  assert.equal(again.node(txn.id).ext.chainwindow.notBefore, undefined, 'a reading written into a file is not kept: it is worked out from the facts');
  assert.equal(again.node(wal.id).ext, undefined, 'and a transaction source on a wallet is not kept');
  const rows = parseCsv(IO.toCsv(g, 'nodes')), col = rows[0].indexOf('ext_lookups'), row = rows.find((r) => r[rows[0].indexOf('id')] === ID.tx(t.txid));
  assert.match(row[col], /^Block data: not before about 2026-11-.. ..:..:.. UTC \(Time window\) \[/);
});

// ---- what a name rests on --------------------------------------------------------------------------------------------------------------------------------------
test('nameBasis: the analyst\'s own label rests on the basis the analyst wrote, or is said to have none', () => {
  const { g, sources } = srcGraph();
  g.annotate(ID.addr('C'), 'Only mine', '');
  assert.equal(IO.nameBasis(g.nodes.get(ID.addr('C')), sources).text, 'analyst: no basis recorded', 'a label with no basis: said so, and it is a gap');
  assert.equal(IO.nameBasis(g.nodes.get(ID.addr('C')), sources).gap, true);
  g.annotate(ID.addr('A'), 'My suspect', 'my hypothesis', 'Chainalysis report p. 4, 2026-11-02');
  const a = IO.nameBasis(g.nodes.get(ID.addr('A')), sources);
  assert.equal(a.analyst, 'analyst: Chainalysis report p. 4, 2026-11-02');
  assert.ok(a.text.startsWith('analyst: Chainalysis report p. 4, 2026-11-02 | OFAC SDN list (Bitcoin): ') && a.text.includes('data as of 2026-10-28') && a.text.includes('licence Public domain'), a.text);
  assert.ok(a.text.includes('Ransomwhere: ') && a.text.includes('data as of 2024-10-27'), 'every list that names it, each with its own date');
  assert.equal(a.gap, false, 'every basis is recorded');
  assert.equal(IO.nameBasis(g.nodes.get(ID.addr('B')), { claims: () => [] }).text, '', 'a wallet nobody named has no basis to state');
  assert.equal(IO.nameBasis(g.nodes.get(ID.tx('t1')), sources).text, '', 'only wallets are named');
  assert.equal(IO.nameBasis(null, sources).text, '');
});

test('nameBasis: an entry of the built-in list with no source and no date says so, and says where it comes from when it can', () => {
  const g = new Graph();
  g.upsertNode({ id: ID.addr('B'), type: 'addr', address: 'B' });
  const claim = (extra) => Object.assign({ label: 'Some Swap Service', pack: '', category: 'Swap', url: '', note: '', sanctions: false }, extra);
  const of = (extra) => IO.nameBasis(g.nodes.get(ID.addr('B')), { claims: () => [claim(extra)], packs: {} });
  assert.deepEqual([of().text, of().gap], ['Built-in list: no source or date recorded', true]);
  assert.deepEqual([of({ source: 'the service\'s own page', asOf: '2026-01-05' }).text, of({ asOf: '2026-01-05' }).gap], ['Built-in list: the service\'s own page, as of 2026-01-05', false]);
  assert.equal(of({ asOf: '2026-01-05' }).text, 'Built-in list: as of 2026-01-05');
  assert.equal(of({ source: 'an explorer page' }).text, 'Built-in list: an explorer page, no date recorded');
  const pack = IO.nameBasis(g.nodes.get(ID.addr('B')), { claims: () => [{ label: 'x', pack: 'Mine', category: '', sanctions: false }], packs: { Mine: { source: 'a spreadsheet', licence: 'CC0' } } });
  assert.deepEqual([pack.text, pack.gap], ['Mine: a spreadsheet, no date recorded, licence CC0', true], 'a pack with no date is a gap too');
});

test('nameBasis: a tag that only repeats what the lists say is not the analyst\'s, and the analyst\'s own tag is', () => {
  const g = new Graph();
  g.upsertNode({ id: ID.addr('X'), type: 'addr', address: 'X', tag: 'EXCH' });
  g.upsertNode({ id: ID.addr('Y'), type: 'addr', address: 'Y', tag: 'THREAT' });
  const sources = { claims: () => [{ label: 'Some exchange', pack: '', category: 'Exchange', sanctions: false, asOf: '2026-02-02' }], packs: {} };
  assert.equal(IO.nameBasis(g.nodes.get(ID.addr('X')), sources).text, 'Built-in list: as of 2026-02-02', 'EXCH came from the list: it is the list that is the basis');
  assert.equal(IO.nameBasis(g.nodes.get(ID.addr('Y')), sources).text, 'analyst: no basis recorded | Built-in list: as of 2026-02-02');
});

test('basis: annotate keeps it apart from the label and note, leaves it when not given, clears it when empty, and a file keeps it', () => {
  const g = new Graph();
  g.upsertNode({ id: ID.addr('A'), type: 'addr', address: 'A' });
  assert.equal(g.annotate(ID.addr('A'), 'Name', 'note', '  Court filing ¶12  '), true);
  assert.deepEqual([g.nodes.get(ID.addr('A')).label, g.nodes.get(ID.addr('A')).note, g.nodes.get(ID.addr('A')).basis], ['Name', 'note', 'Court filing ¶12']);
  g.annotate(ID.addr('A'), 'Name 2', 'note 2');
  assert.equal(g.nodes.get(ID.addr('A')).basis, 'Court filing ¶12', 'leaving it out leaves it as it was');
  const back = IO.fromJson(IO.toJson(g)).graph;
  assert.equal(back.nodes.get(ID.addr('A')).basis, 'Court filing ¶12', 'it survives a save and an open');
  g.annotate(ID.addr('A'), 'Name 2', 'note 2', '   ');
  assert.equal('basis' in g.nodes.get(ID.addr('A')), false, 'empty text clears it');
  g.annotate(ID.addr('A'), 'Name 2', 'note 2', 'x'.repeat(500));
  assert.equal(g.nodes.get(ID.addr('A')).basis.length, 300, 'at most 300 characters');
});

test('basis: the node CSV and GraphML carry the analyst\'s own basis and the one-line statement of what each name rests on, after the columns that existed', () => {
  const { g, sources } = srcGraph();
  g.annotate(ID.addr('A'), 'My suspect', 'my hypothesis', 'Chainalysis report p. 4'); g.annotate(ID.addr('C'), 'Only mine', '');
  const rows = parseCsv(IO.toCsv(g, 'nodes', { sources })), c = (n) => rows[0].indexOf(n), by = (id) => rows.find((r) => r[0] === ID.addr(id));
  assert.deepEqual(IO.NODE_COLS.slice(-6), ['src_all', 'basis', 'name_basis', 'note_by', 'assistant_suggestion', 'assistant_suggestion_by']);
  assert.equal(by('A')[c('basis')], 'Chainalysis report p. 4');
  assert.ok(by('A')[c('name_basis')].startsWith('analyst: Chainalysis report p. 4 | OFAC SDN list (Bitcoin): '), by('A')[c('name_basis')]);
  assert.equal(by('C')[c('basis')], ''); assert.equal(by('C')[c('name_basis')], 'analyst: no basis recorded', 'a label with nothing behind it is said so in the file');
  assert.equal(by('B')[c('name_basis')], 'Built-in list: no source or date recorded');
  const x = IO.toGraphMl(g, { sources });
  assert.ok(x.includes('<key id="n_basis" for="node" attr.name="basis"') && x.includes('<key id="n_name_basis" for="node" attr.name="name_basis"'));
  const a = x.slice(x.indexOf('<node id="addr:A">'), x.indexOf('</node>', x.indexOf('<node id="addr:A">')));
  assert.ok(a.includes('<data key="n_basis">Chainalysis report p. 4</data>') && a.includes('<data key="n_name_basis">analyst: Chainalysis report p. 4 | OFAC SDN list'), a);
  const declared = new Set([...x.matchAll(/<key id="([^"]+)"/g)].map((m) => m[1]));
  [...x.matchAll(/<data key="([^"]+)"/g)].forEach((m) => assert.ok(declared.has(m[1]), 'undeclared key ' + m[1]));
});

test('basis: a hand-off says what the name of its service wallet rests on, from the lists and from the analyst\'s own label', () => {
  const { g, sources } = srcGraph();
  g.annotate(ID.addr('A'), 'My suspect', '', 'Chainalysis report p. 4');
  const rows = [HROW({ address: 'A', service: 'My suspect' }), HROW({ address: 'B', service: '=HYPERLINK("http://x")' }), HROW({ address: 'Z', service: 'Own name only' })];
  const csv = IO.handoffsCsv(rows, { sources, graph: g }).split('\r\n'), last = (line) => parseCsv(line + '\r\n')[0].slice(-1)[0];
  assert.ok(last(csv[1]).startsWith('analyst: Chainalysis report p. 4 | OFAC SDN list (Bitcoin): '), csv[1]);
  assert.equal(last(csv[2]), 'Built-in list: no source or date recorded');
  assert.equal(last(csv[3]), '', 'a wallet that is not on the canvas and on no list: nothing to state');
  const plain = IO.handoffsCsv(rows, { sources }).split('\r\n');
  assert.ok(last(plain[1]).startsWith('OFAC SDN list (Bitcoin): '), 'without the workspace graph the analyst\'s own label is not known');
  const ann = IO.annotateHandoffs(rows, sources, g);
  assert.ok(ann[0].nameBasis.startsWith('analyst: Chainalysis report p. 4 | OFAC') && ann[1].nameBasis === 'Built-in list: no source or date recorded');
});

// ---- the workspace name in front of a file name -------------------------------------------------------------------------------------------------------------

test('fileStem and fileName: a name goes in front of the file name with an underscore, safe on every system; nothing left means the plain name', () => {
  const base = 'hopline-20261216-1530.json';
  assert.equal(IO.fileName('client', base), 'client_hopline-20261216-1530.json');
  assert.equal(IO.fileName('  Acme Corp / Case #12 ', base), 'Acme_Corp_Case_12_' + base, 'spaces, slashes and # become one _');
  assert.equal(IO.fileName('../../etc', base), 'etc_' + base, 'no way out of the folder');
  assert.equal(IO.fileName('\u202eevil\u202c', base), 'evil_' + base, 'a direction-changing character cannot hide the end of a name');
  assert.equal(IO.fileName('Müller & Söhne', base), 'Müller_Söhne_' + base, 'letters of any script stay');
  assert.equal(IO.fileName('客户-案件 7', base), '客户-案件_7_' + base);
  assert.equal(IO.fileName('.hidden', base), 'hidden_' + base, 'never a hidden file');
  ['', '   ', '...', '--', '/', null, undefined].forEach((x) => assert.equal(IO.fileName(x, base), base, JSON.stringify(x) + ' leaves the plain name'));
  assert.equal(IO.fileStem('a'.repeat(60)).length, 40, 'at most 40 characters');
  assert.ok(!/[\\/:*?"<>|\s]/.test(IO.fileStem('a\\b/c:d*e?f"g<h>i|j k')), 'nothing a file system refuses');
  assert.equal(IO.fileStem(12345), '12345', 'a number is text');
});

test('JSON can be written without the relay peers: they and their networks are gone, the times stay, the file says so, and the graph itself is untouched', () => {
  const X = require('../public/js/hopline-external.js');
  const { g, t } = sample(), txn = g.node(ID.tx(t.txid)), other = g.node(ID.tx(fx('tx_opreturn.json').txid));
  const route = { status: 'ok', data: { announced: true, asns: [{ asn: 64496, holder: 'EXAMPLE-AS Example Hosting Ltd' }], resource: '203.0.113.0/24' } };
  txn.ext = { blockcypher: X.toBlockcypherExt({ hash: t.txid, block_height: 1, confirmed: '2026-03-04T10:24:49Z', received: '2026-03-04T10:21:32.652Z', relayed_by: '203.0.113.9:8333' }, 1700000000),
              relaynet: X.toRipeExt(route, { status: 'ok', data: {} }, '203.0.113.9:8333', 1700000001, X.ripestatUrl('prefix-overview', '203.0.113.9'), false) };
  other.ext = { blockchaincom: X.toBlockchaincomExt({ time: 1772619692, block_height: 1 }, 1772620000, 1700000002, 'https://blockchain.info/rawtx/' + other.txid) };
  const kept = JSON.stringify(txn.ext);

  const plain = JSON.parse(IO.toJson(g, { now: 0 }));
  assert.ok(!('leftOut' in plain), 'by default nothing is left out and the file does not mention it');
  assert.ok(JSON.stringify(plain).includes('203.0.113.9') && JSON.stringify(plain).includes('64496'), 'the default file keeps the peer and its network, so that it opens again as it was left');

  const text = IO.toJson(g, { now: 0, leavePeersOut: true }), d = JSON.parse(text);
  assert.deepEqual(d.leftOut, { relayPeers: 1 }, 'one transaction had a peer, and the file says so');
  assert.ok(!text.includes('203.0.113.9') && !text.includes('64496') && !text.includes('EXAMPLE-AS') && !text.includes('relaynet'), 'no address, no network anywhere in the file');
  const bc = d.nodes.find((n) => n.id === txn.id).ext;
  assert.deepEqual(Object.keys(bc), ['blockcypher']);
  assert.equal(bc.blockcypher.received, txn.ext.blockcypher.received); assert.equal(bc.blockcypher.seen, true);
  assert.deepEqual(d.nodes.find((n) => n.id === other.id).ext.blockchaincom.received, other.ext.blockchaincom.received, 'a transaction that had no peer is as it was');
  assert.equal(JSON.stringify(txn.ext), kept, 'the workspace itself is not changed by writing a file');
  const back = IO.fromJson(text).graph.node(txn.id);
  assert.equal(back.ext.blockcypher.received, txn.ext.blockcypher.received, 'the file still opens, with the times');
  // a file with no peer recorded, written without them: it says 0, so that the reader knows nothing was lost by accident
  delete txn.ext;
  assert.deepEqual(JSON.parse(IO.toJson(g, { now: 0, leavePeersOut: true })).leftOut, { relayPeers: 0 });
  // only what was asked for is cut: the visible part and the option work together
  txn.ext = { blockcypher: X.toBlockcypherExt({ hash: t.txid, block_height: 1, confirmed: '2026-03-04T10:24:49Z', received: '2026-03-04T10:21:32.652Z', relayed_by: '203.0.113.9:8333' }, 1700000000) };
  const part = JSON.parse(IO.toJson(g, { now: 0, leavePeersOut: true, only: { nodes: new Set([other.id]), edges: new Set() } }));
  assert.deepEqual([part.nodes.length, part.leftOut.relayPeers], [1, 0], 'a peer that is not in the file is not counted as left out of it');
});

// ---- notes a model wrote: the file keeps them apart from the analyst's own, says who wrote them, and does not trust what it reads -----------------
function modelNotes() {
  const g = new Graph();
  g.upsertNode({ id: ID.addr('A'), type: 'addr', address: 'A' }); g.upsertNode({ id: ID.addr('B'), type: 'addr', address: 'B' }); g.upsertNode({ id: ID.addr('C'), type: 'addr', address: 'C' });
  g.annotate(ID.addr('A'), 'Kept', ''); g.suggestNote(ID.addr('A'), 'kept words', 'LLM m1', 1700000000); g.keepSuggestion(ID.addr('A'));
  g.suggestNote(ID.addr('B'), '=HYPERLINK("http://x") proposal', 'LLM m2', 1700000000);
  g.annotate(ID.addr('C'), '', 'only mine');
  return g;
}

test('model notes: a suggestion and the mark on a kept note survive a JSON round trip, and the file says which class of words each is', () => {
  const g = modelNotes(), text = IO.toJson(g, {}), d = JSON.parse(text);
  const back = IO.fromJson(text).graph;
  assert.deepEqual([back.nodes.get(ID.addr('A')).note, back.nodes.get(ID.addr('A')).noteBy, back.nodes.get(ID.addr('A')).suggestion], ['kept words', 'LLM m1', undefined]);
  assert.deepEqual(back.nodes.get(ID.addr('B')).suggestion, { text: '=HYPERLINK("http://x") proposal', by: 'LLM m2', at: 1700000000 });
  assert.equal(back.nodes.get(ID.addr('C')).noteBy, undefined, 'a note of the analyst\'s has no mark');
  assert.equal(d.nodes.find((n) => n.id === ID.addr('B')).note, undefined, 'a suggestion is not in the analyst\'s note field');
  assert.match(d.provenance === null ? IO.toJson(g, { sources: { claims: () => [], packs: {}, meta: {} } }) : text, /LANGUAGE MODEL \(words a model on the analyst's computer wrote/);
  const withSources = JSON.parse(IO.toJson(g, { sources: { claims: () => [], packs: {}, meta: {} } }));
  assert.match(withSources.provenance.about, /nodes\[\]\.suggestion is a note a model proposed and the analyst has not kept; nodes\[\]\.noteBy/);
});

test('model notes: a file is not trusted: a mark with no note, a suggestion that is not text, too long, or has no writer is cleaned', () => {
  const file = (nodes) => JSON.stringify({ format: 'hopline-workspace', version: 1, nodes, edges: [] });
  const a = (extra) => Object.assign({ id: 'addr:A', type: 'addr', address: 'A' }, extra);
  const read = (extra) => IO.fromJson(file([a(extra)])).graph.nodes.get('addr:A');
  assert.equal(read({ noteBy: 'LLM m' }).noteBy, undefined, 'a mark with no note is dropped');
  assert.equal(read({ note: 'n', noteBy: 7 }).noteBy, undefined); assert.equal(read({ note: 'n', noteBy: { x: 1 } }).noteBy, undefined);
  assert.equal(read({ note: 'n', noteBy: ' LLM\nm ' + 'z'.repeat(200) }).noteBy.length, 80); assert.ok(!/\n/.test(read({ note: 'n', noteBy: 'LLM\nm' }).noteBy));
  assert.equal(read({ suggestion: 'plain text' }).suggestion, undefined); assert.equal(read({ suggestion: ['x'] }).suggestion, undefined);
  assert.equal(read({ suggestion: { text: '   ' } }).suggestion, undefined); assert.equal(read({ suggestion: { text: 5 } }).suggestion, undefined);
  assert.deepEqual(read({ suggestion: { text: 'ok', by: 9, at: 'x' } }).suggestion, { text: 'ok', by: 'LLM', at: null }, 'a suggestion always says who wrote it');
  assert.equal(read({ suggestion: { text: 'q'.repeat(900), by: 'LLM m' } }).suggestion.text.length, 300);
  assert.deepEqual(read({ suggestion: { text: 'ok', by: 'LLM m', at: 12.7, extra: '<script>' } }).suggestion, { text: 'ok', by: 'LLM m', at: 12 }, 'only its three fields are kept');
});

test('model notes: the nodes CSV and GraphML give them their own columns after the ones that existed, and a spreadsheet cannot run them', () => {
  const g = modelNotes(), rows = parseCsv(IO.toCsv(g, 'nodes')), c = (n) => rows[0].indexOf(n), by = (id) => rows.find((r) => r[0] === ID.addr(id));
  assert.deepEqual(IO.NODE_COLS.slice(-3), ['note_by', 'assistant_suggestion', 'assistant_suggestion_by']);
  assert.deepEqual([by('A')[c('note')], by('A')[c('note_by')], by('A')[c('assistant_suggestion')]], ['kept words', 'LLM m1', '']);
  assert.deepEqual([by('B')[c('note')], by('B')[c('note_by')], by('B')[c('assistant_suggestion_by')]], ['', '', 'LLM m2'], 'a suggestion is not in the note column');
  assert.equal(by('B')[c('assistant_suggestion')], '\'=HYPERLINK("http://x") proposal', 'a formula is defused');
  assert.deepEqual([by('C')[c('note_by')], by('C')[c('assistant_suggestion')]], ['', '']);
  const x = IO.toGraphMl(g, {});
  ['note_by', 'assistant_suggestion', 'assistant_suggestion_by'].forEach((k) => assert.ok(x.includes('<key id="n_' + k + '" for="node" attr.name="' + k + '"'), k));
  const a = x.slice(x.indexOf('<node id="addr:A">'), x.indexOf('</node>', x.indexOf('<node id="addr:A">'))), b = x.slice(x.indexOf('<node id="addr:B">'), x.indexOf('</node>', x.indexOf('<node id="addr:B">')));
  assert.ok(a.includes('<data key="n_note_by">LLM m1</data>') && !a.includes('assistant_suggestion'), a);
  assert.ok(b.includes('<data key="n_assistant_suggestion_by">LLM m2</data>') && !b.includes('n_note_by'), b);
  assert.ok(b.includes('<data key="n_assistant_suggestion">=HYPERLINK(&quot;http://x&quot;) proposal</data>') && !b.includes('<data key="n_note">'), 'the proposal is in its own attribute, never in note: ' + b);
  const declared = new Set([...x.matchAll(/<key id="([^"]+)"/g)].map((m) => m[1]));
  [...x.matchAll(/<data key="([^"]+)"/g)].forEach((m) => assert.ok(declared.has(m[1]), 'undeclared key ' + m[1]));
  assert.match(x, /LANGUAGE MODEL \(words a model on the analyst&apos;s computer wrote\): assistant_suggestion/, 'the file\'s own legend names the class');
});
