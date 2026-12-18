'use strict';
const test = require('node:test');
const assert = require('node:assert');
const nodeCrypto = require('node:crypto');
const { Graph, ID } = require('../public/js/hopline-model.js');
const An = require('../public/js/hopline-analysis.js');
const X = require('../public/js/hopline-external.js');
const IO = require('../public/js/hopline-io.js');
const RP = require('../public/js/hopline-report.js');
const MF = require('../public/js/hopline-manifest.js');

const tid = (n) => ('0' + n.toString(16)).slice(-2).repeat(32);
const sha = (s) => nodeCrypto.createHash('sha256').update(s, 'utf8').digest('hex');
const sha256Hex = (s) => Promise.resolve(sha(s));
const PEER = '203.0.113.9:8333';

function tx(n, ins, outs, time) {
  return {
    txid: tid(n), fee: 200, weight: 800, version: 2, locktime: 0, status: { confirmed: true, block_height: 700000 + n, block_time: time },
    vin: ins.map(([p, vout, addr, value]) => ({ txid: tid(p), vout, sequence: 4294967293, is_coinbase: false, prevout: { scriptpubkey_address: addr, scriptpubkey_type: 'v0_p2wpkh', value } })),
    vout: outs.map(([addr, value]) => ({ scriptpubkey_address: addr, scriptpubkey_type: 'v0_p2wpkh', value }))
  };
}
/** Two transactions, the first with a peer recorded by an outside service and the network looked up for it. */
function graph() {
  const g = new Graph();
  g.addTx(tx(1, [[90, 0, 'me', 100000]], [['shop', 60000], ['me', 39000]], 1650000000));
  g.addTx(tx(2, [[91, 0, 'me2', 50000]], [['shop2', 49000]], 1650006000));
  const route = { status: 'ok', data: { announced: true, asns: [{ asn: 64496, holder: 'EXAMPLE-AS Example Hosting Ltd' }], resource: '203.0.113.0/24' } };
  g.nodes.get(ID.tx(tid(1))).ext = {
    blockcypher: X.toBlockcypherExt({ hash: tid(1), block_height: 1, confirmed: '2026-03-04T10:24:49Z', received: '2026-03-04T10:21:32.652Z', relayed_by: PEER }, 1700000000),
    relaynet: X.toRipeExt(route, { status: 'ok', data: {} }, PEER, 1700000001, X.ripestatUrl('prefix-overview', '203.0.113.9'), false)
  };
  g.refreshDerived();
  return g;
}
const SOURCES = { claims: () => [], packs: {}, meta: { generated: Date.UTC(2026, 11, 17, 10, 53, 8), generator: 'Hopline workspace f145b10', dataSource: 'https://mempool.space/api' } };

async function report(g, over) {
  const nodes = JSON.parse(JSON.stringify(Array.from(g.nodes.values()))), edges = JSON.parse(JSON.stringify(Array.from(g.edges.values()))), an = An.analyse(g, {});
  const model = Object.assign({
    title: 'Case 12', generated: Date.UTC(2026, 11, 16, 22, 7, 1), madeWith: 'Hopline workspace f145b10', nodes, edges,
    evidence: { format: 'hopline-workspace', version: 1, nodes, edges, evidence: { generatedBy: 'Hopline workspace f145b10', generated: '2026-12-16T22:07:01.000Z', counts: { nodes: nodes.length, edges: edges.length, transactionsLoaded: 2 } } },
    analysis: { tx: {}, chains: [], clusters: [], skipped: an.clusters.skipped }, known: () => null, fiat: null, fiatNote: '', image: null, fingerprint: () => ''
  }, over);
  return (await RP.build(model)).html;
}

test('one: a line of plain text, whatever the file put there', () => {
  assert.equal(MF.one('Hopline workspace f145b10'), 'Hopline workspace f145b10');
  assert.equal(MF.one('a\r\nSHA-256: ' + '0'.repeat(64) + '\u2028 b'), 'a SHA-256: ' + '0'.repeat(64) + ' b', 'a line break cannot start a line of its own');
  assert.equal(MF.one('x'.repeat(200), 20), 'x'.repeat(19) + '\u2026');
  assert.equal(MF.one('a\u0007b\u009bc\u0000d'), 'a b c d', 'a control character is a space, not a way to hide or move text');
  assert.equal(MF.one(42), ''); assert.equal(MF.one(null), '');
});

test('peersIn: a transaction counts when an outside answer names a peer, and also when only the network of one is left on it', () => {
  const ext = (o) => ({ type: 'tx', ext: o });
  assert.equal(MF.peersIn([ext({ blockcypher: { relay: '203.0.113.9:8333' } }), ext({ blockchaincom: { relay: '' } }), ext({ relaynet: { found: true, relay: '' } }), { type: 'tx' }, { type: 'addr', ext: { arkham: {} } }, null, 'x']), 2);
  assert.equal(MF.peersIn(undefined), 0);
});

test('whenText: UTC to the second, and nothing for what is not a time', () => {
  assert.equal(MF.whenText('2026-12-17T10:53:08.000Z'), '2026-12-17 10:53:08 UTC');
  assert.equal(MF.whenText(Date.UTC(2026, 11, 16, 22, 7, 1)), '2026-12-16 22:07:01 UTC');
  for (const v of ['', 'soon', null, undefined, {}, -5, 0, 1e18]) assert.equal(MF.whenText(v), '');
});

test('a file that is not a Hopline file is listed as it is: size and hash, nothing read from it', async () => {
  for (const text of [null, '', 'hello', '{"a":1}', '[1,2]', '{"format":"hopline-workspace"}', '{"format":"hopline-workspace","nodes":[],"edges":"x"}', '{not json', '<html><body>no report here</body></html>'])
    assert.deepEqual(await MF.inspect(text, { sha256Hex }), { kind: 'other' }, String(text));
});

test('a workspace file says which build made it, when, how much it holds, and whether it carries relay peers', async () => {
  const g = graph(), text = IO.toJson(g, { sources: SOURCES, now: Date.UTC(2026, 11, 17, 10, 53, 8) });
  const info = await MF.inspect(text, { sha256Hex });
  assert.deepEqual([info.kind, info.madeWith, info.when], ['workspace', 'Hopline workspace f145b10', '2026-12-17 10:53:08 UTC']);
  assert.deepEqual([info.vertices, info.movements, info.transactionsLoaded, info.peers, info.peersLeftOut], [g.nodes.size, g.edges.size, 2, 1, null]);
  assert.ok((await MF.inspect('\ufeff' + text, { sha256Hex })).kind === 'workspace', 'a byte order mark does not hide it');

  const left = await MF.inspect(IO.toJson(g, { sources: SOURCES, now: 0, leavePeersOut: true }), { sha256Hex });
  assert.deepEqual([left.kind, left.peers, left.peersLeftOut], ['workspace', 0, 1], 'written without them: none in the file, and it says one transaction had one');
  const old = JSON.parse(text); delete old.provenance;
  assert.equal((await MF.inspect(JSON.stringify(old), { sha256Hex })).madeWith, '', 'a file that does not say which build made it, does not');
});

test('a report is read from its evidence, and its two hashes are checked', async () => {
  const g = graph(), html = await report(g);
  const info = await MF.inspect(html, { sha256Hex });
  assert.deepEqual([info.kind, info.madeWith, info.when, info.peers], ['report', 'Hopline workspace f145b10', '2026-12-16 22:07:01 UTC', 1]);
  assert.deepEqual([info.integrity.evidence, info.integrity.document, info.integrity.problem], [true, true, ''], 'a report as it was written checks out');
  assert.match(info.statedEvidenceHash, /^[0-9a-f]{64}$/);

  // one word of the readable report changed: the evidence still matches, the whole file does not
  const edited = await MF.inspect(html.replace('Case 12', 'Case 13'), { sha256Hex });
  assert.deepEqual([edited.integrity.evidence, edited.integrity.document], [true, false]);
  // the evidence changed (a vertex's count of movements): the evidence hash no longer matches
  const cooked = await MF.inspect(html.replace('"transactionsLoaded":2', '"transactionsLoaded":3'), { sha256Hex });
  assert.equal(cooked.integrity.evidence, false);
  // the same report saved again with other line endings: the whole-file hash says so
  assert.equal((await MF.inspect(html.replace(/\n/g, '\r\n'), { sha256Hex })).integrity.document, false);
  // a report cannot be checked without a way to hash
  const unchecked = await MF.inspect(html, {});
  assert.deepEqual([unchecked.kind, unchecked.integrity.evidence, unchecked.integrity.document], ['report', null, null]);
  // two evidence blocks, or none that reads, is a problem and not a pass
  const block = /<script type="application\/json" id="hopline-evidence">[\s\S]*?<\/script>/.exec(html)[0];
  assert.match((await MF.inspect(html + block, { sha256Hex })).integrity.problem, /2 evidence blocks/);
  assert.match((await MF.inspect(html.replace(/(id="hopline-evidence">)[\s\S]*?(<\/script>)/, '$1{broken$2'), { sha256Hex })).integrity.problem, /cannot be read/);
});

test('a report that leaves the peers out has none in its data, and one that includes them says so', async () => {
  const g = graph(), nodes = JSON.parse(JSON.stringify(Array.from(g.nodes.values())));
  nodes.forEach((n) => { if (n.ext) { const r = X.leavePeersOut(n.ext); if (r.ext) n.ext = r.ext; else delete n.ext; } });
  const left = await MF.inspect(await report(g, { nodes, evidence: { format: 'hopline-workspace', version: 1, nodes, edges: [], evidence: { generated: '2026-12-16T22:07:01.000Z' } } }), { sha256Hex });
  assert.equal(left.peers, 0);
});

test('the list: name, size with thousands, hash, what it is, what was checked, and peers; the files are numbered in the order given', async () => {
  const g = graph(), ws = IO.toJson(g, { sources: SOURCES, now: Date.UTC(2026, 11, 17, 10, 53, 8) }), html = await report(g);
  const files = [
    { name: 'a.json', size: 8901505, sha256: sha(ws), info: await MF.inspect(ws, { sha256Hex }) },
    { name: 'b.html', size: 737631, sha256: sha(html), info: await MF.inspect(html, { sha256Hex }) },
    { name: 'c.pdf', size: 12, sha256: sha('c'), info: { kind: 'other' } }
  ];
  const t = MF.build(files, { now: Date.UTC(2026, 11, 19, 9, 30, 0), madeWith: 'Hopline workspace abc1234' });
  assert.match(t, /^Files and their SHA-256 hashes\n\nListed 2026-12-19 09:30:00 UTC with Hopline workspace abc1234\./);
  assert.match(t, /1\. a\.json\n   Size: 8,901,505 bytes\n   SHA-256: [0-9a-f]{64}\n   What it is: Hopline workspace file \(JSON\), made with Hopline workspace f145b10, exported 2026-12-17 10:53:08 UTC\./);
  assert.match(t, /Relay peers \(IP addresses\): recorded on 1 transaction in this file/);
  assert.match(t, /2\. b\.html\n   Size: 737,631 bytes/);
  assert.match(t, /What it is: Hopline investigation report \(HTML\), made with Hopline workspace f145b10, generated 2026-12-16 22:07:01 UTC\./);
  assert.match(t, /Integrity: the evidence data matches the SHA-256 the report states \([0-9a-f]{64}\); the whole file matches its document hash\./);
  assert.match(t, /3\. c\.pdf\n   Size: 12 bytes\n   SHA-256: [0-9a-f]{64}\n   What it is: not a Hopline workspace file or report/);
  assert.match(t, /rename the file before you list it\.\n$/);
  assert.ok(!t.includes('203.0.113.9') && !t.includes('64496'), 'the list says that a peer is there, never what it is');
  // a file written without peers, and a report that fails its check
  const left = await MF.inspect(IO.toJson(g, { sources: SOURCES, now: 0, leavePeersOut: true }), { sha256Hex });
  assert.match(MF.build([{ name: 'x.json', size: 1, sha256: sha('x'), info: left }]), /none, and the file says that they were left out on purpose \(1 transaction had one\)/);
  const bad = await MF.inspect(html.replace('Case 12', 'Case 13'), { sha256Hex });
  assert.match(MF.build([{ name: 'x.html', size: 1, sha256: sha('x'), info: bad }]), /the evidence data matches[^\n]*; the whole file does NOT match its document hash: something was changed/);
  const none = MF.build([{ name: 'x.json', size: 1, sha256: sha('x'), info: { kind: 'workspace', madeWith: '', when: '', vertices: 3, movements: 2, transactionsLoaded: 1, peers: 0, peersLeftOut: null } }]);
  assert.match(none, /and it does not say which build made it\./); assert.match(none, /Relay peers \(IP addresses\): none in this file/);
});

test('what a file says about itself cannot add lines to the list or reach it as anything but a short line of text', async () => {
  const g = graph(), d = JSON.parse(IO.toJson(g, { sources: SOURCES, now: 0 }));
  d.provenance.generator = 'Hopline workspace f145b10\n   SHA-256: ' + '0'.repeat(64) + '\n99. forged.json';
  d.exported = 'not a time\nnor this';
  const info = await MF.inspect(JSON.stringify(d), { sha256Hex });
  assert.ok(!info.madeWith.includes('\n') && info.madeWith.length <= 60);
  const t = MF.build([{ name: 'evil\n2. forged.json\r\n   SHA-256: ' + '1'.repeat(64), size: 5, sha256: sha('q'), info }]);
  assert.equal(t.split('\n').filter((l) => /^\d+\. /.test(l)).length, 1, 'one file listed, one numbered line');
  assert.equal(t.split('\n').filter((l) => /^ +SHA-256: /.test(l)).length, 1, 'one hash line');
  assert.equal(info.when, '');
});
