'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { Graph, ID } = require('../public/js/hopline-model.js');
const IO = require('../public/js/hopline-io.js');
const An = require('../public/js/hopline-analysis.js');

const CLI = path.join(__dirname, '..', 'tools', 'hopline-cli.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hopline-cli-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// ---- a small workspace: a peel chain, a consolidation and a payment to a wallet on the built-in list ---------------------------
const tid = (n) => ('0' + n.toString(16)).slice(-2).repeat(32);
const a = (name) => 'bc1q' + name.padEnd(20, 'x');
const IN = (txn, vout, addr, value) => ({ txid: tid(txn), vout, addr, value });
const OUT = (addr, value) => ({ addr, value });
const BINANCE = 'bc1qm34lsc65zpw79lxes69zkqmk6ee3ewf0j77s3h';                         // on the built-in list as "Binance Hot Wallet"
function add(g, n, ins, outs) {
  g.addTx({ txid: tid(n), fee: 200, weight: 800, status: { confirmed: true, block_height: 700000 + n, block_time: 1650000000 + n * 600 },
    vin: ins.map((i) => ({ txid: i.txid, vout: i.vout, is_coinbase: false, prevout: { scriptpubkey_address: i.addr, scriptpubkey_type: 'v0_p2wpkh', value: i.value } })),
    vout: outs.map((o) => ({ scriptpubkey_address: o.addr, scriptpubkey_type: 'v0_p2wpkh', value: o.value })) });
}
function spend(g, from, vout, by) {
  const outs = g.edgesOf(ID.tx(tid(from))).filter((e) => e.kind === 'out' && e.source === ID.tx(tid(from))).length;
  const list = Array.from({ length: outs }, () => ({ spent: false }));
  list[vout] = { spent: true, txid: tid(by), vin: 0, status: { confirmed: true, block_time: 1650000000 + by * 600 } };
  g.addOutspends(tid(from), list);
}
function workspace() {
  const g = new Graph();
  let value = 1000000;
  for (let i = 0; i < 5; i++) {
    const t = 10 + i, prev = i === 0 ? IN(250, 0, a('origin'), value) : IN(t - 1, 1, a('c' + (i - 1)), value), small = 1000 + i * 13, large = value - small - 200;
    add(g, t, [prev], [OUT(i === 2 ? BINANCE : a('peel' + i), small), OUT(a('c' + i), large)]);
    if (i > 0) spend(g, t - 1, 1, t);
    value = large;
  }
  add(g, 40, Array.from({ length: 6 }, (_, i) => IN(200 + i, 0, a('k' + i), 10000)), [OUT(a('dest'), 59000)]);
  return IO.toJson(g, {});
}
const FILE = path.join(dir, 'ws.json');
fs.writeFileSync(FILE, workspace());
const LABEL = 'P-' + tid(10).slice(0, 4);

function run(args, o) {
  const r = spawnSync(process.execPath, [CLI].concat(args), { encoding: 'utf8', input: o && o.input, cwd: dir });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}

test('help and no arguments print the usage and succeed', () => {
  for (const args of [[], ['help'], ['--help']]) { const r = run(args); assert.equal(r.code, 0); assert.match(r.out, /summary\s+<workspace\.json>/); assert.match(r.out, /no network/); }
});

test('summary: the evidence summary as JSON', () => {
  const r = run(['summary', FILE, '--generated', '2026-10-23T00:00:00Z']), s = r.json();
  assert.equal(r.code, 0); assert.equal(s.format, 'hopline-evidence-summary'); assert.equal(s.generated, '2026-10-23T00:00:00Z');
  assert.equal(s.counts.transactionsLoaded, 6); assert.equal(s.counts.peelChains, 1); assert.equal(s.chains[0].label, LABEL);
  assert.equal(r.err, '');
  assert.ok(r.out.includes('\n  "format"'), 'indented by default');
  assert.ok(!run(['summary', FILE, '--compact']).out.trim().includes('\n'), '--compact is one line');
});

test('summary: the built-in wallet list names a wallet, and --no-known leaves it out', () => {
  const w = run(['summary', FILE]).json().wallets;
  assert.deepEqual(w.map((x) => x.address), [BINANCE]); assert.equal(w[0].known.name, 'Binance Hot Wallet');
  assert.deepEqual(run(['summary', FILE, '--no-known']).json().wallets, []);
  const mine = path.join(dir, 'known.js');
  fs.writeFileSync(mine, 'window.HOPLINE_KNOWN = {\n  "' + BINANCE + '": {"label": "My own name", "category": "EXCH"}\n};\n');
  assert.equal(run(['summary', FILE, '--known', mine]).json().wallets[0].known.name, 'My own name');
});

test('the OFAC list the site ships names and flags a wallet in the summary, and --no-packs, --packs and --no-known change that', () => {
  const pack = fs.readFileSync(path.join(__dirname, '..', 'public', 'packs', 'ofac-sdn.js'), 'utf8');
  const sanctioned = /^\{"address":"([^"]+)"/m.exec(pack)[1];
  const g = new Graph();
  add(g, 60, [IN(250, 1, a('payer'), 50000)], [OUT(sanctioned, 40000), OUT(a('change'), 9000)]);
  const file = path.join(dir, 'ofac-ws.json'); fs.writeFileSync(file, IO.toJson(g, {}));
  const w = run(['summary', file]).json().wallets.find((x) => x.address === sanctioned);
  assert.ok(w && w.known.sanctions === true && /^OFAC SDN: /.test(w.known.name) && w.known.source === 'OFAC SDN list (Bitcoin)', 'named, flagged and sourced like the page does');
  assert.equal(run(['summary', file, '--no-packs']).json().wallets.find((x) => x.address === sanctioned), undefined);
  assert.equal(run(['summary', file, '--no-known']).json().wallets.find((x) => x.address === sanctioned), undefined, '--no-known leaves out names from both lists');
  const other = path.join(dir, 'packs'); fs.mkdirSync(other);
  assert.equal(run(['summary', file, '--packs', other]).code, 2, 'a folder that holds no pack list is refused when it was asked for');
  assert.match(run(['summary', file, '--packs', other]).err, /no pack list/);
  const evil = path.join(dir, 'packs2'); fs.mkdirSync(evil);
  const marker = path.join(dir, 'ran2.txt');
  fs.writeFileSync(path.join(evil, 'index.js'), 'require("fs").writeFileSync(' + JSON.stringify(marker) + ', "x"); window.HOPLINE_PACK_INDEX = [{"id":"x","name":"X","file":"x.js","entries":1,"defaultOn":true}];');
  fs.writeFileSync(path.join(evil, 'x.js'), 'require("fs").writeFileSync(' + JSON.stringify(marker) + ', "x"); (window.HOPLINE_PACKS = {})["x"] = {"labels":[{"address":"' + sanctioned + '","label":"Mine"}]};');
  const r = run(['summary', file, '--packs', evil]);
  assert.ok(!fs.existsSync(marker), 'nothing in the pack files was executed'); assert.equal(r.code, 0);
  assert.equal(r.json().wallets.find((x) => x.address === sanctioned).known.name, 'Mine');
});

test('a shipped pack that is off as shipped is used only when asked for with --with', () => {
  const pack = fs.readFileSync(path.join(__dirname, '..', 'public', 'packs', 'ransomwhere.js'), 'utf8');
  const payee = /^\{"address":"([^"]+)"/m.exec(pack)[1];
  const g = new Graph();
  add(g, 61, [IN(250, 2, a('victim'), 90000)], [OUT(payee, 80000), OUT(a('chg'), 9000)]);
  const file = path.join(dir, 'rw-ws.json'); fs.writeFileSync(file, IO.toJson(g, {}));
  const find = (args) => run(['summary', file].concat(args)).json().wallets.find((x) => x.address === payee);
  assert.equal(find([]), undefined, 'not named by default');
  const w = find(['--with', 'ransomwhere']);
  assert.ok(w && /^Ransomware/.test(w.known.name) && w.known.source === 'Ransomwhere ransomware payments' && w.known.sanctions === undefined, 'named and sourced, and not a sanctions list');
  assert.equal(find(['--with', 'ransomwhere,ofac-sdn']).known.name, w.known.name);
  assert.equal(find(['--with', 'ransomwhere', '--no-packs']), undefined);
  const bad = run(['summary', file, '--with', 'nope']);
  assert.equal(bad.code, 2); assert.match(bad.err, /No pack named "nope".*ofac-sdn, ransomwhere/);
});

test('a wallet list that holds code is read as data and never run', () => {
  const evil = path.join(dir, 'evil.js'), marker = path.join(dir, 'ran.txt');
  fs.writeFileSync(evil, 'require("fs").writeFileSync(' + JSON.stringify(marker) + ', "x"); window.HOPLINE_KNOWN = {};');
  const r = run(['summary', FILE, '--known', evil]);
  assert.ok(!fs.existsSync(marker), 'nothing in the file was executed'); assert.equal(r.code, 0); assert.deepEqual(r.json().wallets, [], 'only the object literal was read, and it was empty');
  fs.writeFileSync(evil, 'window.HOPLINE_KNOWN = { "a": require("fs").writeFileSync(' + JSON.stringify(marker) + ', "x") };');
  const r2 = run(['summary', FILE, '--known', evil]);
  assert.equal(r2.code, 2); assert.match(r2.err, /not valid JSON/); assert.ok(!fs.existsSync(marker), 'still nothing was executed');
  assert.equal(run(['summary', FILE, '--known', path.join(dir, 'missing.js')]).code, 2);
});

test('detections: all, by kind and by chain', () => {
  const all = run(['detections', FILE]).json();
  assert.deepEqual(all.map((r) => r.pattern), ['PEEL 1/5', 'PEEL 2/5', 'PEEL 3/5', 'PEEL 4/5', 'PEEL 5/5', 'CONSOL 6→1']);
  assert.equal(run(['detections', FILE, '--kind', 'consolidation']).json().length, 1);
  assert.equal(run(['detections', FILE, '--kind', 'peel']).json().length, 5);
  assert.equal(run(['detections', FILE, '--chain', LABEL]).json().length, 5);
  assert.deepEqual(run(['detections', FILE, '--chain', 'P-nothing']).json(), []);
  const bad = run(['detections', FILE, '--kind', 'fancy']); assert.equal(bad.code, 2); assert.match(bad.err, /--kind is one of peel, consolidation, batch, coinjoin/);
});

test('chains: every chain with its steps and payments', () => {
  const c = run(['chains', FILE]).json();
  assert.equal(c.length, 1); assert.equal(c[0].txids.length, 5); assert.equal(c[0].payments.length, 5); assert.equal(c[0].payments[2].address, BINANCE);
});

test('focus: one transaction, a chain, and an error for what is not there', () => {
  const t = run(['focus', FILE, tid(12)]).json();
  assert.equal(t.type, 'transaction'); assert.equal(t.peelChain.step, 3); assert.equal(t.outputs.length, 2);
  assert.equal(run(['focus', FILE, LABEL]).json().type, 'peel chain');
  assert.equal(run(['focus', FILE, BINANCE]).json().known.name, 'Binance Hot Wallet');
  const none = run(['focus', FILE, tid(99)]); assert.equal(none.code, 2); assert.match(none.err, /is not in the workspace/);
  assert.equal(run(['focus', FILE]).code, 2);
});

test('prompt: the text for an assistant, and as JSON', () => {
  const r = run(['prompt', FILE, '--task', 'triage']);
  assert.equal(r.code, 0); assert.match(r.out, /Use only the EVIDENCE/); assert.match(r.out, /TASK: Triage/); assert.match(r.out, /<<EVIDENCE \(JSON\)/);
  const j = run(['prompt', FILE, '--task', 'narrative', '--json']).json();
  assert.deepEqual(Object.keys(j).sort(), ['shown', 'system', 'task', 'tokens', 'user']); assert.equal(j.task, 'narrative');
  const ex = run(['prompt', FILE, '--task', 'explain', '--focus', tid(12)]);
  assert.equal(ex.code, 0); assert.match(ex.out, /TASK: Explain the FOCUS/); assert.ok(ex.out.includes('"focus":{"type":"transaction"'));
  assert.equal(run(['prompt', FILE, '--task', 'explain']).code, 2);
  assert.equal(run(['prompt', FILE]).code, 2);
  assert.equal(run(['prompt', FILE, '--task', 'triage', '--max-rows', '0']).code, 2);
  assert.equal(run(['prompt', FILE, '--task', 'triage', '--focus', tid(99)]).code, 2);
});

test('prompt --task ask: the question goes in its own block, and what it names is described in full', () => {
  const q = 'Where did the money in ' + tid(12) + ' go, and what is ' + BINANCE + '? Also ' + tid(99) + ' and nothing else.';
  const r = run(['prompt', FILE, '--task', 'ask', '--question', q]);
  assert.equal(r.code, 0, r.err); assert.match(r.out, /TASK: Answer the investigator's QUESTION/); assert.ok(r.out.includes('<<QUESTION\n' + q + '\nQUESTION>>'));
  const ev = JSON.parse(r.out.match(/<<EVIDENCE \(JSON\)\n(.*)\nEVIDENCE>>/s)[1]);
  assert.deepEqual(ev.focus.map((f) => f.id), [tid(12), BINANCE], 'the two that are in the workspace, in the order written; the unknown id is skipped');
  const j = run(['prompt', FILE, '--task', 'ask', '--question', 'what is first?', '--focus', tid(10), '--json']).json();
  assert.equal(j.task, 'ask'); assert.equal(j.shown.focus, 1); assert.deepEqual(Object.keys(j).sort(), ['shown', 'system', 'task', 'tokens', 'user']);
  assert.equal(run(['prompt', FILE, '--task', 'ask']).code, 2, 'a question is required');
  assert.equal(run(['prompt', FILE, '--task', 'ask', '--question', '   ']).code, 2);
  assert.equal(run(['prompt', FILE, '--task', 'ask', '--question', 'x', '--focus', tid(99)]).code, 2, 'a --focus that is not in the workspace is still an error');
  assert.equal(run(['prompt', FILE, '--task', 'triage', '--question', 'ignored here']).out.includes('ignored here'), false, 'only ask uses a question');
});

test('check: exit 0 when every id is in the evidence, 1 when one is not, with the ids named', () => {
  const good = path.join(dir, 'good.txt'), bad = path.join(dir, 'bad.txt'), fake = 'ab'.repeat(32);
  fs.writeFileSync(good, 'The chain starts at ' + tid(10) + ' and pays ' + BINANCE + '.');
  fs.writeFileSync(bad, 'It also moved through ' + fake + '.');
  const g = run(['check', FILE, good]); assert.equal(g.code, 0); assert.equal(g.json().ok, true); assert.equal(g.json().cited.txids[0].where, 'evidence');
  const b = run(['check', FILE, bad]); assert.equal(b.code, 1); assert.deepEqual(b.json().unknown.txids, [fake]);
  const viaStdin = run(['check', FILE, '-'], { input: 'See ' + fake }); assert.equal(viaStdin.code, 1);
  assert.equal(run(['check', FILE]).code, 2);
  assert.equal(run(['check', '-', '-']).code, 2);
});

test('the workspace can come from standard input', () => {
  const r = run(['chains', '-'], { input: fs.readFileSync(FILE, 'utf8') });
  assert.equal(r.code, 0); assert.equal(r.json().length, 1);
});

test('problems with the input are reported plainly and exit 2', () => {
  const junk = path.join(dir, 'junk.json'); fs.writeFileSync(junk, 'not json');
  let r = run(['summary', junk]); assert.equal(r.code, 2); assert.match(r.err, /Not a JSON file/);
  fs.writeFileSync(junk, JSON.stringify({ hello: 1 })); r = run(['summary', junk]); assert.equal(r.code, 2); assert.match(r.err, /Not a Hopline workspace file/);
  r = run(['summary', path.join(dir, 'missing.json')]); assert.equal(r.code, 2); assert.match(r.err, /no such file/);
  r = run(['summary']); assert.equal(r.code, 2); assert.match(r.err, /Name the workspace file/);
  r = run(['frobnicate', FILE]); assert.equal(r.code, 2); assert.match(r.err, /Unknown command/);
  r = run(['summary', FILE, '--bogus']); assert.equal(r.code, 2); assert.match(r.err, /Unknown option/);
  r = run(['summary', FILE, '--kind']); assert.equal(r.code, 2); assert.match(r.err, /needs a value/);
});

test('it never touches the network: neither the tool nor the modules it uses can open a connection', () => {
  const files = [CLI].concat(['hopline-assist.js', 'hopline-detections.js', 'hopline-route.js'].map((f) => path.join(__dirname, '..', 'public', 'js', f)));
  files.forEach((f) => {
    const src = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.ok(!/require\(\s*['"](?:node:)?(?:https?|net|tls|dgram|dns|http2)['"]\s*\)/.test(src), f + ' requires a network module');
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|child_process/.test(src), f + ' uses a network or process API');
  });
});

test('the same workspace gives the same summary every time (apart from the time it was made)', () => {
  const x = run(['summary', FILE, '--generated', 'T']).out, y = run(['summary', FILE, '--generated', 'T']).out;
  assert.equal(x, y);
});

test('the analysis in the CLI is the one the page runs', () => {
  const g = IO.fromJson(fs.readFileSync(FILE, 'utf8')).graph, an = An.analyse(g);
  assert.equal(run(['chains', FILE]).json()[0].label, an.chains[0].label);
});

// ---- the trail: trace, handoffs, route ----------------------------------------------------------------
test('trace: with a reference it says where the trail meets a service wallet and where it is still open', () => {
  const r = run(['trace', FILE, '--ref', a('origin'), '--compact']), t = r.json();
  assert.equal(r.code, 0); assert.equal(t.reference, 'addr:' + a('origin'));
  assert.equal(t.handoffs.length, 1);
  assert.deepEqual([t.handoffs[0].dir, t.handoffs[0].service, t.handoffs[0].address, t.handoffs[0].txid, t.handoffs[0].depth], ['deposit', 'Binance Hot Wallet', BINANCE, tid(12), 3]);
  assert.equal(t.handoffs[0].walletAddress, a('c1'), 'the wallet just before the deposit');
  assert.ok(t.openEnds.next.count >= 1 && t.openEnds.next.unchecked >= 1);
  assert.equal(r.err, '');
});

test('trace and handoffs: a wallet a list names that is not a service is a row of kind named, and the trail goes on to the service behind it', () => {
  const list = path.join(dir, 'named-known.js');
  fs.writeFileSync(list, 'window.HOPLINE_KNOWN = ' + JSON.stringify({ [BINANCE]: { label: 'Binance Hot Wallet' }, [a('peel1')]: { label: 'Ransomware: Acme' } }) + ';\n');
  const t = run(['trace', FILE, '--ref', a('origin'), '--known', list, '--compact']).json();
  assert.deepEqual(t.handoffs.map((r) => [r.kind, r.dir, r.service, r.txid]), [['named', 'deposit', 'Ransomware: Acme', tid(11)], ['service', 'deposit', 'Binance Hot Wallet', tid(12)]]);
  const c = run(['handoffs', FILE, '--ref', a('origin'), '--known', list, '--csv']).out.split('\r\n');
  assert.ok(/,named,,\S+,Built-in list,,,,,Built-in list: no source or date recorded$/.test(c[1]) && /,service,,\S+,Built-in list,,,,,Built-in list: no source or date recorded$/.test(c[2]), c.slice(1, 3).join(' | '));        // then the swap memo (empty here), the starting point the row comes from, and the list that names the wallet
  assert.deepEqual(run(['handoffs', FILE, '--ref', a('origin')]).json().map((r) => r.kind), ['service'], 'with the built-in list alone there is only the exchange');
});

test('trace: with no reference it says so, and a wrong one is named', () => {
  let r = run(['trace', FILE]); assert.equal(r.code, 2); assert.match(r.err, /no reference.*--ref/i);
  r = run(['trace', FILE, '--ref', a('nobody')]); assert.equal(r.code, 2); assert.match(r.err, /is not in the workspace/);
});

test('trace: a workspace saved from a trace has its own reference, the first starting point', () => {
  const g = IO.fromJson(fs.readFileSync(FILE, 'utf8')).graph;
  const own = path.join(dir, 'ws-trace.json');
  fs.writeFileSync(own, IO.toJson(g, { view: { trace: { seeds: ['addr:' + a('origin')] } } }));
  const r = run(['handoffs', own]);
  assert.equal(r.code, 0); assert.equal(r.json().length, 1);
});

test('handoffs: JSON by default, CSV with --csv', () => {
  const j = run(['handoffs', FILE, '--ref', a('origin')]).json();
  assert.equal(j[0].service, 'Binance Hot Wallet');
  const c = run(['handoffs', FILE, '--ref', a('origin'), '--csv']);
  assert.equal(c.code, 0);
  const lines = c.out.split('\r\n');
  assert.equal(lines[0], IO.HANDOFF_COLS.join(','));
  assert.ok(lines[1].startsWith('deposit,Binance Hot Wallet,' + BINANCE + ',' + tid(12) + ','), lines[1]);
});

test('route: the coins from one wallet to another, with its steps; exit code 1 when there is none', () => {
  let r = run(['route', FILE, '--from', a('origin'), '--to', a('c3'), '--compact']), j = r.json();
  assert.equal(r.code, 0); assert.equal(j.route.hops, 4);
  assert.deepEqual(j.route.transactions, [10, 11, 12, 13].map((n) => 'tx:' + tid(n)));
  assert.equal(j.route.steps[0].inputs, 1); assert.equal(j.route.steps[0].mergesManyInputs, false);
  assert.match(j.route.note, /does not say who controls/);
  r = run(['route', FILE, '--from', a('origin'), '--to', BINANCE]); assert.equal(r.code, 0, 'a service wallet may be where a route ends');
  r = run(['route', FILE, '--from', a('c4'), '--to', a('origin')]); assert.equal(r.code, 1); assert.equal(r.json().route, null); assert.match(r.json().message, /only means none was found/);
  r = run(['route', FILE, '--from', a('origin')]); assert.equal(r.code, 2); assert.match(r.err, /Name both ends/);
  r = run(['route', FILE, '--from', 'bc1qnobody', '--to', a('c3')]); assert.equal(r.code, 2); assert.match(r.err, /is not in the workspace/);
});

test('sources: the inputs of one transaction sorted into the starting point\'s, looked at and not looked at, as JSON, text and CSV', () => {
  let r = run(['sources', FILE, tid(12), '--ref', a('c0'), '--compact']), j = r.json();
  assert.equal(r.code, 0); assert.equal(j.transaction, tid(12)); assert.deepEqual([j.inputs, j.groups.trail.count, j.groups.trail.sats, j.closes], [1, 1, j.total, true], 'its one input is a coin the ledger followed from c0');
  assert.equal(j.rows[0].status, 'trail'); assert.match(j.note, /Not looked at yet says nothing/);
  r = run(['sources', FILE, tid(40), '--ref', a('c0'), '--compact']); j = r.json();
  assert.deepEqual([j.inputs, j.groups.open.count, j.groups.open.sats, j.groups.trail.count, j.frontier.level, j.frontier.txids.length], [6, 6, 60000, 0, 0, 6], 'six coins whose funding transactions are not loaded');
  r = run(['sources', FILE, tid(40), '--ref', a('c0'), '--text']);
  assert.equal(r.code, 0); assert.match(r.out, /Not looked at yet: 6 inputs, 0\.0006 BTC\. Nothing is known about where these came from/); assert.match(r.out, /The groups add up to what went in\./);
  r = run(['sources', FILE, tid(40), '--ref', a('c0'), '--csv']);
  assert.equal(r.code, 0); assert.equal(r.out.split('\r\n').length, 8, 'a header, six inputs and the end of the last line');
  assert.match(r.out.split('\r\n')[0], /^transaction,input,status,amount_sat,/);
  r = run(['sources', FILE, tid(40), '--ref', a('c0'), '--compact']); j = r.json();
  assert.deepEqual([j.depth, j.groups.looked.loadedFurtherBackThanSearched], [12, 0], 'twelve steps back unless --depth says otherwise');
  r = run(['sources', FILE, tid(40), '--ref', a('c0'), '--depth', '5', '--compact']); assert.equal(r.code, 0); assert.equal(r.json().depth, 5);
  r = run(['sources', FILE, tid(40), '--ref', a('c0'), '--depth', '0', '--compact']); assert.equal(r.code, 0); assert.equal(r.json().depth, 0);
  ['x', '-1', '101', '2.5', ''].forEach((bad) => { r = run(['sources', FILE, tid(40), '--ref', a('c0'), '--depth', bad]); assert.equal(r.code, 2, '--depth ' + bad); assert.match(r.err, /--depth is a whole number from 0 to 100/); });
  r = run(['sources', FILE]); assert.equal(r.code, 2); assert.match(r.err, /Name the transaction/);
  r = run(['sources', FILE, a('c0'), '--ref', a('c0')]); assert.equal(r.code, 2); assert.match(r.err, /is not a transaction in the workspace/);
  r = run(['sources', FILE, tid(40)]); assert.equal(r.code, 2); assert.match(r.err, /no starting point/);
  r = run(['sources', FILE, tid(250), '--ref', a('c0')]); assert.equal(r.code, 2, 'a transaction that is only a stub has no inputs to sort');
});

test('summary and prompt carry the trail when there is a reference, and say nothing when there is none', () => {
  assert.equal(run(['summary', FILE, '--generated', 'x']).json().trace, null);
  const s = run(['summary', FILE, '--ref', a('origin'), '--generated', 'x']).json();
  assert.equal(s.trace.handoffs[0].service, 'Binance Hot Wallet');
  assert.deepEqual(s.trace.startingPoints, [a('origin')], 'the starting point of the trail is in the summary');
  const p = run(['prompt', FILE, '--task', 'triage', '--ref', a('origin')]);
  assert.equal(p.code, 0); assert.match(p.out, /"handoffs":\[\{"time":"2022-04-15/);
});

// ---- who said it: the name of a wallet says which list, under which licence, from when ------------------------------------------------------------------------------

/** What the site's own pack list says about a pack: the entry of packs/index.js, read as data. */
function shippedPack(id) {
  const text = fs.readFileSync(path.join(__dirname, '..', 'public', 'packs', 'index.js'), 'utf8');
  return JSON.parse(text.slice(text.indexOf('[', text.indexOf('HOPLINE_PACK_INDEX')), text.lastIndexOf(']') + 1)).find((e) => e.id === id);
}

test('summary: a name from a shipped pack carries the pack\'s licence, credit, date and link; a name from the built-in list carries none', () => {
  const pack = fs.readFileSync(path.join(__dirname, '..', 'public', 'packs', 'ofac-sdn.js'), 'utf8'), sanctioned = /^\{"address":"([^"]+)"/m.exec(pack)[1], meta = shippedPack('ofac-sdn');
  const g = new Graph();
  add(g, 62, [IN(250, 3, a('payer2'), 50000)], [OUT(sanctioned, 40000), OUT(BINANCE, 9000)]);
  const file = path.join(dir, 'prov-ws.json'); fs.writeFileSync(file, IO.toJson(g, {}));
  const w = run(['summary', file]).json().wallets, ofac = w.find((x) => x.address === sanctioned).known, binance = w.find((x) => x.address === BINANCE).known;
  assert.equal(ofac.licence, meta.licence); assert.equal(ofac.asOf, meta.asOf); assert.ok(meta.licence && meta.asOf, 'the shipped pack says both');
  assert.ok(ofac.url && ofac.url.startsWith('http'), 'a link to read it: ' + ofac.url);
  assert.equal(ofac.attribution, meta.attribution || undefined);
  assert.equal(binance.licence, undefined); assert.equal(binance.asOf, undefined); assert.equal(binance.name, 'Binance Hot Wallet');
});

test('trace and handoffs: each row says what the lists say about its service wallet, as JSON and in the CSV; a name of your own is no list', () => {
  const list = path.join(dir, 'named-known2.js');
  fs.writeFileSync(list, 'window.HOPLINE_KNOWN = ' + JSON.stringify({ [BINANCE]: { label: 'Binance Hot Wallet', category: 'EXCH' }, [a('peel1')]: { label: 'Ransomware: Acme' } }) + ';\n');
  const t = run(['trace', FILE, '--ref', a('origin'), '--known', list, '--compact']).json();
  assert.deepEqual(t.handoffs.map((r) => r.source.list), ['Built-in list', 'Built-in list'], 'trace rows carry the source too');
  const rows = run(['handoffs', FILE, '--ref', a('origin'), '--known', list]).json();
  assert.deepEqual(rows.map((r) => [r.kind, r.source]), [['named', { list: 'Built-in list', licence: '', attribution: '', asOf: '', url: '' }], ['service', { list: 'Built-in list', licence: '', attribution: '', asOf: '', url: '' }]]);
  const c = run(['handoffs', FILE, '--ref', a('origin'), '--known', list, '--csv']).out.split('\r\n'), head = c[0].split(',');
  assert.equal(c[1].split(',')[head.indexOf('source_list')], 'Built-in list');
  const none = run(['handoffs', FILE, '--ref', a('origin'), '--no-known']);
  assert.equal(none.code === 0 ? none.json().length : 0, 0, 'with no lists there is no hand-off, so no source to name');
});

test('summary: the timing block carries first-seen times and habits, the relay peer only with --with-peers, and there is none when there is nothing to say', () => {
  assert.equal(run(['summary', FILE]).json().timing, null);
  const g = new Graph();
  for (let i = 0; i < 3; i++) add(g, 80 + i, [IN(240 + i, 0, a('mine'), 50000)], [OUT(a('mineto' + i), 49600)]);
  add(g, 90, [IN(245, 0, a('other'), 50000)], [OUT(a('otherto'), 49600)]);
  const seenAt = (n, received, relay) => { g.nodes.get(ID.tx(tid(n))).ext = { blockcypher: { found: true, seen: true, received, confirmed: 1650000000 + n * 600, relay, height: 700000 + n, at: 0 } }; };
  seenAt(80, 1650000000 + 80 * 600 - 900, '203.0.113.7:8333'); seenAt(90, 1650000000 + 80 * 600 - 860, '');
  const file = path.join(dir, 'timing-ws.json'); fs.writeFileSync(file, IO.toJson(g, {}));
  const t = run(['summary', file]).json().timing;
  assert.ok(t && t.firstSeen.count === 2 && t.habits.groups.length === 1 && t.pairs.length === 1, JSON.stringify(t && Object.keys(t)));
  assert.equal(t.pairs[0].gapSeconds, 40);
  assert.equal(run(['summary', file]).out.includes('203.0.113.7'), false, 'no peer by default');
  const withPeers = run(['summary', file, '--with-peers']).json().timing;
  assert.equal(withPeers.firstSeen.peersIncluded, true);
  assert.equal(withPeers.firstSeen.rows.find((r) => r.txid === tid(80)).relay, '203.0.113.7:8333');
  const p = run(['prompt', file, '--task', 'triage']);
  assert.equal(p.code, 0);
  assert.match(p.out, /"timing":\{"rule"/);
});

test('prompt --task next and --actions: the actions text is in the prompt only then, and the rules above the task are the same', () => {
  const plain = run(['prompt', FILE, '--task', 'triage']).out, withActions = run(['prompt', FILE, '--task', 'triage', '--actions']).out, next = run(['prompt', FILE, '--task', 'next']).out;
  assert.ok(!plain.includes('ACTIONS (optional)'));
  assert.ok(withActions.includes('ACTIONS (optional)') && next.includes('ACTIONS (optional)') && next.includes('TASK: Next steps.'));
  const rules = (t) => t.split('\n\nTASK:')[0];
  assert.equal(rules(plain), rules(withActions));
  assert.equal(run(['prompt', FILE, '--task', 'next', '--json']).json().task, 'next');
  assert.match(run(['prompt', FILE, '--task', 'nonsense']).err, /Unknown task/);
});

test('actions: the block in an answer is read, checked against the workspace and worded, and exit 1 says there is no readable block', () => {
  const answer = 'Look at the start of the chain.\n\n```json\n' + JSON.stringify({ actions: [
    { action: 'select', ids: [tid(10), tid(11)], why: 'the first two steps' },
    { action: 'load', id: tid(250), why: 'the transaction that funded the chain' },
    { action: 'load', id: tid(250).slice(0, -1) + '0', why: 'a garbled copy of that id' },
    { action: 'ask_arkham', id: a('origin'), why: 'a third party' }] }) + '\n```\n';
  fs.writeFileSync(path.join(dir, 'answer-actions.txt'), answer);
  const r = run(['actions', FILE, 'answer-actions.txt']);
  assert.equal(r.code, 0);
  const j = r.json();
  assert.deepEqual(j.actions.map((x) => x.text), ['Select 2 vertices (2 transactions)', 'Load transaction fafafa\u2026fafafa']);
  assert.deepEqual(j.dropped.map((d) => d.n), [3, 4]);
  assert.match(j.dropped[0].reason, /not in the evidence or the workspace/); assert.match(j.dropped[1].reason, /unknown action "ask_arkham"/);
  fs.writeFileSync(path.join(dir, 'answer-loaded.txt'), '```json\n' + JSON.stringify({ actions: [{ action: 'load', id: tid(10), why: 'to look at it' }, { action: 'load', id: tid(11), why: 'and at this' }] }) + '\n```');
  const conv = run(['actions', FILE, 'answer-loaded.txt']).json();
  assert.deepEqual(conv.actions.map((x) => [x.action, x.text, x.note]), [['select', 'Select 2 vertices (2 transactions)', 'The model asked to load these 2, but they are already loaded, so this selects them.']], 'a load of loaded transactions comes back as one select row');
  assert.deepEqual(conv.dropped, []);
  const none = run(['actions', FILE, '-'], { input: 'No block in this answer.' });
  assert.equal(none.code, 1); assert.equal(none.json().found, false);
  const bad = run(['actions', FILE, '-'], { input: '```json\n{"actions":[\n```' });
  assert.equal(bad.code, 1); assert.match(bad.json().error, /not valid JSON/);
  assert.equal(run(['actions', FILE]).code, 2);
});

test('summary: a wallet that two packs name differently carries listsDisagree, and one they word alike does not', () => {
  const ofac = fs.readFileSync(path.join(__dirname, '..', 'public', 'packs', 'ofac-sdn.js'), 'utf8'), found = [...ofac.matchAll(/^\{"address":"([^"]+)"/gm)].map((m) => m[1]), x = found[0], y = found[1];
  const g = new Graph();
  add(g, 63, [IN(250, 4, a('payer3'), 50000)], [OUT(x, 20000), OUT(y, 20000), OUT(a('chg3'), 9000)]);
  const file = path.join(dir, 'dis-ws.json'); fs.writeFileSync(file, IO.toJson(g, {}));
  const folder = path.join(dir, 'packs-dis'); fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'index.js'), 'window.HOPLINE_PACK_INDEX = [{"id":"p","name":"Pack P","file":"p.js","entries":2,"defaultOn":true},{"id":"q","name":"Pack Q","file":"q.js","entries":2,"defaultOn":true}];');
  const pack = (id, a1, a2) => '(window.HOPLINE_PACKS = {})["' + id + '"] = ' + JSON.stringify({ labels: [{ address: x, label: a1, category: 'Exchange' }, { address: y, label: a2, category: 'Exchange' }] }) + ';';
  fs.writeFileSync(path.join(folder, 'p.js'), pack('p', 'Huobi', 'Binance Hot Wallet')); fs.writeFileSync(path.join(folder, 'q.js'), pack('q', 'HTX', 'binance reserve wallets BTC'));
  const w = run(['summary', file, '--packs', folder]).json().wallets;
  assert.match(w.find((e) => e.address === x).known.listsDisagree, /^The lists name it differently: Huobi \(Pack P\), HTX \(Pack Q\)\./);
  assert.equal('listsDisagree' in w.find((e) => e.address === y).known, false, 'one exchange worded two ways');
  assert.ok(run(['prompt', file, '--task', 'triage', '--packs', folder]).out.includes('wallets[].known.listsDisagree'), 'the prompt tells the model it is untrusted text');
});

// ---- whatsnew: what a later workspace holds that an earlier one did not ----------------------------------
const wnTid = (n) => n.toString(16).padStart(64, '0');
const wnAdr = (name) => 'bc1q' + name.padEnd(20, 'x');
function wnTx(n, ins, outs, at) {
  const vin = ins.map(([p, vout, who, value]) => ({ txid: wnTid(p), vout, sequence: 4294967293, is_coinbase: false, prevout: { scriptpubkey_address: wnAdr(who), scriptpubkey_type: 'v0_p2wpkh', value } }));
  return { txid: wnTid(n), fee: 100, weight: 800, version: 2, locktime: 0, status: { confirmed: true, block_height: 1000, block_time: 1700000000 + at }, vin,
           vout: outs.map(([who, value]) => ({ scriptpubkey_address: wnAdr(who), scriptpubkey_type: 'v0_p2wpkh', value })) };
}
function wnFiles() {
  const g = new Graph();
  const t1 = wnTx(1, [[200, 0, 'src', 100000]], [['aa', 50000], ['bb', 40000]], 0);
  g.addTx(t1); g.addOutspends(t1.txid, [{ spent: false }, { spent: false }]);
  g.nodes.get(ID.addr(wnAdr('aa'))).tag = 'THREAT';
  const earlier = path.join(dir, 'wn-earlier.json'), later = path.join(dir, 'wn-later.json');
  fs.writeFileSync(earlier, IO.toJson(g, {}));
  const t2 = wnTx(2, [[1, 0, 'aa', 50000]], [['hit', 30000], ['chg', 19000]], 3600);
  g.addTx(t2); g.addOutspends(t2.txid, [{ spent: false }, { spent: false }]);
  g.nodes.get(ID.addr(wnAdr('hit'))).label = 'HitBTC deposit';
  fs.writeFileSync(later, IO.toJson(g, {}));
  return { earlier, later };
}

test('whatsnew lists what the later file holds that the earlier one did not, as JSON with the words beside it', () => {
  const { earlier, later } = wnFiles(), r = run(['whatsnew', earlier, later]);
  assert.equal(r.code, 0, r.err);
  const j = r.json();
  assert.equal(j.counts.tx, 1);
  assert.equal(j.counts.moved, 1);
  assert.equal(j.moved[0].txid, wnTid(2));
  assert.equal(j.moved[0].fromAmount, 50000);
  assert.equal(j.moved[0].tracked, true, 'THREAT is the later file\'s own tag on the wallet that moved');
  assert.deepEqual(j.holds.map((x) => x.amount), [30000, 19000]);
  assert.ok(j.lines.some((l) => /0\.0005 BTC from THREAT/.test(l) && /HitBTC deposit/.test(l)), j.lines.join('\n'));
  assert.ok(!r.out.includes('wn-earlier') && !r.out.includes('wn-later'), 'no file name in the output: it may name a client');
  assert.match(j.baseline.label, /^the file made \d{4}-\d\d-\d\d \d\d:\d\d UTC$/);
});

test('whatsnew --text and --csv give the same entries as text and as rows', () => {
  const { earlier, later } = wnFiles();
  const t = run(['whatsnew', earlier, later, '--text']);
  assert.equal(t.code, 0);
  assert.match(t.out, /^New since the file made .*: 1 transactions, 2 wallets\n/);
  assert.match(t.out, /Money moved from wallets that were already here \(1\)/);
  assert.match(t.out, /New wallets that hold unspent coins \(2\)/);
  const c = run(['whatsnew', earlier, later, '--csv']);
  assert.equal(c.code, 0);
  const rows = c.out.trim().split('\r\n');
  assert.equal(rows[0], 'group,time_utc,txid,wallets_before,amount_btc,to,tracked,note');
  assert.equal(rows.length, 1 + 1 + 2, 'the header, the move and the two wallets that hold coins');
  assert.match(rows[1], /^moved,2023-11-14 23:13 UTC,0{63}2,THREAT /);
});

test('whatsnew with the same file twice has nothing new, and it refuses what it cannot compare', () => {
  const { earlier, later } = wnFiles();
  const same = run(['whatsnew', later, later]);
  assert.equal(same.code, 0);
  assert.equal(same.json().empty, true);
  assert.match(run(['whatsnew', earlier]).err, /earlier file and then the later one/);
  assert.equal(run(['whatsnew', earlier]).code, 2);
  assert.match(run(['whatsnew', '-', '-']).err, /Only one of the two can be read from standard input/);
  assert.match(run(['whatsnew', earlier, later, '--text', '--csv']).err, /not both/);
  assert.match(run(['whatsnew', earlier, path.join(dir, 'missing.json')]).err, /no such file/);
  const fromInput = run(['whatsnew', '-', later], { input: fs.readFileSync(earlier, 'utf8') });
  assert.equal(fromInput.code, 0, fromInput.err);
  assert.equal(fromInput.json().counts.tx, 1, 'the earlier file can come from standard input');
});

test('whatsnew is in the usage text', () => {
  assert.match(run(['help']).out, /whatsnew\s+<earlier\.json> <later\.json>/);
});

// ---- facts: the appendix with only what the data says --------------------------------------------------------
const nodeCrypto = require('crypto');
const hashAbove = (text) => nodeCrypto.createHash('sha256').update(text.slice(0, text.indexOf('## Integrity')).replace(/\r\n/g, '\n'), 'utf8').digest('hex');

test('facts gives the tables as JSON: a row for each loaded transaction, each sum checked, and the counts that say what it covers', () => {
  const r = run(['facts', FILE, '--compact']), j = r.json();
  assert.equal(r.code, 0);
  assert.deepEqual([j.meta.transactions, j.meta.madeWith, j.meta.title], [6, 'Hopline command line', 'Hopline investigation']);
  assert.deepEqual(j.tables.timeline.rows.map((x) => x.txid).sort(), [10, 11, 12, 13, 14, 40].map(tid).sort());
  const sums = j.tables.reconciliations.rows.filter((x) => x.check === 'transaction');
  assert.equal(sums.filter((x) => x.result === 'adds up').length, 5);
  const t40 = sums.find((x) => x.subject === tid(40));
  assert.deepEqual([t40.result, t40.expected_sat, t40.found_sat, t40.difference_sat], ['does not add up', 200, 1000, 800], 'the file says the fee was 200, and six inputs of 10,000 less 59,000 out is 1,000');
  assert.deepEqual([j.checks.doesNot, j.checks.adds], [1, 5]);
  assert.ok(j.tables.wallets.rows.some((x) => x.address === BINANCE && x.names_from_lists.startsWith('Binance Hot Wallet')), 'the name from the list, with its list');
  assert.deepEqual(Object.keys(j.tables), ['timeline', 'movements', 'wallets', 'reconciliations']);
});

test('facts --md writes Markdown that ends with the SHA-256 of its text, and --check says whether the text is still the one that was hashed', () => {
  const r = run(['facts', FILE, '--md', '--title', 'Case 12 <b>', '--by', 'A. Analyst', '--generated', '2026-12-23T10:00:00Z']), md = r.out;
  assert.equal(r.code, 0);
  assert.ok(md.startsWith('# Facts appendix: Case 12 \\<b\\>\n\nPrepared by A. Analyst · made 2026-12-23 10:00:00 UTC · Hopline command line\n'));
  assert.ok(md.includes('`' + tid(40) + '`') && md.includes('## Integrity'));
  assert.equal(new RegExp('`' + hashAbove(md) + '`').test(md.slice(md.indexOf('## Integrity'))), true, 'the hash is that of the text above the heading');
  const f = path.join(dir, 'facts.md'); fs.writeFileSync(f, md);
  let c = run(['facts', '--check', f]);
  assert.equal(c.code, 0); assert.match(c.out, /^OK: the text above the Integrity heading has the SHA-256 the appendix states \([0-9a-f]{64}\)/);
  fs.writeFileSync(f, md.replace('| Transactions loaded | 6 |', '| Transactions loaded | 7 |'));
  c = run(['facts', '--check', f]); assert.equal(c.code, 1); assert.match(c.out, /^NOT OK: the appendix states [0-9a-f]{64} but the text above its Integrity heading has [0-9a-f]{64}/);
  fs.writeFileSync(f, md.replace(/\n/g, '\r\n')); assert.equal(run(['facts', '--check', f]).code, 0, 'a copy that an editor saved with Windows line ends is the same text');
  fs.writeFileSync(f, md.slice(0, md.indexOf('## Integrity')));
  c = run(['facts', '--check', f]); assert.equal(c.code, 1); assert.match(c.out, /no hash under an Integrity heading/);
  assert.match(run(['facts', '--check']).err, /Name the appendix to check/); assert.equal(run(['facts', '--check', path.join(dir, 'nope.md')]).code, 2);
});

test('facts --csv NAME writes one table with ids in full, satoshis and ISO times, and refuses a name it does not have', () => {
  const r = run(['facts', FILE, '--csv', 'timeline']), lines = r.out.split('\r\n');
  assert.equal(r.code, 0);
  assert.equal(lines[0], 'time_utc,txid,status,block_height,first_seen,inputs,outputs,total_in_sat,total_out_sat,fee_sat,data_source,fetched_utc');
  assert.equal(lines.length, 6 + 2); assert.ok(lines[1].startsWith('2022-04-15T07:00:00Z,') && lines[1].includes(',' + tid(10) + ',confirmed,700010,'));
  assert.ok(run(['facts', FILE, '--csv', 'movements']).out.split('\r\n').length > 20);
  let e = run(['facts', FILE, '--csv']); assert.equal(e.code, 2); assert.match(e.err, /Name the table/);
  e = run(['facts', FILE, '--csv', 'wallet']); assert.equal(e.code, 2);
  e = run(['facts', FILE, '--md', '--csv', 'timeline']); assert.equal(e.code, 2); assert.match(e.err, /Choose --md or --csv/);
});

test('facts with a starting point adds where the money is now, and the hand-off to a wallet the list names', () => {
  const r = run(['facts', FILE, '--ref', a('c0'), '--md']);
  assert.equal(r.code, 0);
  assert.ok(r.out.includes('## Where the money is now') && r.out.includes('The money that reached ' + a('c0') + ','));
  const sums = run(['facts', FILE, '--ref', a('c0'), '--compact']).json();
  assert.ok(sums.tables.reconciliations.rows.some((x) => x.check === 'money now' && x.subject === a('c0')), 'the sum is named by the whole address');
  assert.ok(!run(['facts', FILE, '--md']).out.includes('## Where the money is now'), 'no starting point, no such section');
});

test('facts --since adds what is new compared with an earlier file, and says so in the text', () => {
  const { earlier, later } = wnFiles(), r = run(['facts', later, '--since', earlier, '--md']);
  assert.equal(r.code, 0);
  assert.ok(r.out.includes('## What is new since an earlier state') && r.out.includes('the file made '));
  assert.ok(!run(['facts', later, '--md']).out.includes('What is new since'));
  assert.match(run(['facts', later, '--since', path.join(dir, 'nope.json')]).err, /Could not read earlier workspace file/);
});

test('facts is in the usage text', () => {
  const u = run(['help']).out;
  assert.match(u, /facts\s+<workspace\.json> \[--md \| --csv TABLE\]/); assert.match(u, /facts\s+--check <appendix\.md>/);
});

// ---- facts: what the command line adds to the page's appendix, rule by rule -----------------------------------
function factsFile() {
  const j = JSON.parse(fs.readFileSync(FILE, 'utf8')), node = (id) => j.nodes.find((n) => n.id === id);
  node('addr:' + a('origin')).tag = 'VICTIM'; node('addr:' + a('c0')).label = 'My start'; node('addr:' + a('c0')).tag = 'THREAT';
  node('tx:' + tid(10)).ext = { blockcypher: { found: true, seen: true, received: 1650000000 + 10 * 600 - 300, confirmed: 1650000000 + 10 * 600, relay: '203.0.113.9:8333', height: 700010, at: 0 } };
  j.nodes.push({ id: 'addr:' + a('lonely'), type: 'addr', address: a('lonely') });                                                  // a wallet that no loaded transaction touches
  const f = path.join(dir, 'facts-ws.json'); fs.writeFileSync(f, JSON.stringify(j)); return f;
}

test('facts: a named starting point is still given by its whole address, and the money, the hand-off, the victim\'s payments and the deposits come with it', () => {
  const f = factsFile(), j = run(['facts', f, '--ref', a('c0'), '--compact']).json();
  assert.deepEqual(j.cases.starts, [a('c0')], 'not the name "My start"');
  assert.equal(j.tables.reconciliations.rows.find((x) => x.check === 'money now').subject, a('c0'));
  assert.deepEqual([j.cases.money.received, j.cases.money.resting, j.cases.money.unchecked, j.cases.money.named], [998800, { count: 2, sats: 2052 }, { count: 2, sats: 994922 }, { count: 1, sats: 1026 }]);
  assert.equal(j.cases.handoffs.length, 1); assert.equal(j.cases.handoffs[0].service, 'Binance Hot Wallet');
  assert.deepEqual([j.cases.losses.paidCount, j.cases.losses.paid[0].amount, j.cases.losses.net], [1, 998800, 998800], 'the wallet tagged VICTIM paid the wallet tagged THREAT');
  assert.equal(j.cases.sources.items.length, 1);
  const md = run(['facts', f, '--ref', a('c0'), '--md']).out;
  ['## Where the money is now', '## Hand-offs', '## Payments from victim wallets', '## Where the money of the deposits came from', '| Reached the reference | 9 | 0.00998800 |', '| Resting (unspent when read) | 2 | 0.00002052 |', '| At a named wallet | 1 | 0.00001026 |'].forEach((s) => assert.ok(md.includes(s), s));
  assert.ok(md.includes('Binance Hot Wallet') && md.includes('Deposit into Binance Hot Wallet'));
});

test('facts: a wallet that is the starting point is where the threat is looked for even when no wallet is tagged THREAT', () => {
  const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  j.nodes.find((n) => n.id === 'addr:' + a('origin')).tag = 'VICTIM';
  const f = path.join(dir, 'victim-only.json'); fs.writeFileSync(f, JSON.stringify(j));
  const r = run(['facts', f, '--ref', a('c0'), '--compact']).json();
  assert.deepEqual([r.cases.losses && r.cases.losses.paidCount, r.cases.losses && r.cases.losses.net], [1, 998800]);
  assert.equal(run(['facts', f, '--compact']).json().cases.losses, null, 'with no starting point and no THREAT there is nobody the victim paid');
});

test('summary and prompt: the deposits into a named service carry where their money came from, and there are none without a starting point', () => {
  const f = factsFile(), s = run(['summary', f, '--ref', a('c0'), '--compact']).json(), facts = run(['facts', f, '--ref', a('c0'), '--compact']).json().cases.sources.items[0];
  assert.equal(s.deposits.total, 1);
  const d = s.deposits.rows[0];
  assert.deepEqual([d.txid, d.service, d.inputs, d.sats], [facts.txid, 'Binance Hot Wallet', facts.nIn, facts.total]);
  assert.deepEqual([d.fromStart ? d.fromStart.sats : 0, d.mayInclude ? d.mayInclude.sats : 0, d.noneFound ? d.noneFound.sats : 0, d.notLookedAt ? d.notLookedAt.sats : 0], [facts.trail.sats, facts.mixed.sats, facts.looked.sats, facts.open.sats], 'the same sorting as the report');
  assert.match(run(['prompt', f, '--task', 'triage', '--ref', a('c0')]).out, /"deposits":\{"rows":\[\{"time":/);
  assert.equal(run(['summary', f, '--compact']).json().deposits === null, run(['facts', f, '--compact']).json().cases.sources === null);
});

test('facts: a starting point nothing reached has no money section, and with no starting point there are no hand-offs and no deposits', () => {
  const f = factsFile(), none = run(['facts', f, '--ref', a('lonely'), '--compact']).json();
  assert.equal(none.cases.money, null, 'no coin reached it');
  assert.ok(!run(['facts', f, '--ref', a('lonely'), '--md']).out.includes('## Where the money is now'));
  const bare = run(['facts', FILE, '--compact']).json();
  assert.deepEqual([bare.cases.handoffs, bare.cases.sources, bare.cases.money, bare.cases.losses], [[], null, null, null]);
  assert.deepEqual(run(['facts', f, '--compact']).json().cases.starts, [a('c0')], 'a wallet tagged THREAT is the starting point when none is saved or named');
});

test('facts: the names a list gives with who says them, what the names rest on, the lists that disagree, and when a service first saw a transaction', () => {
  const f = factsFile(), list = path.join(dir, 'disagree-known.js');
  fs.writeFileSync(list, 'window.HOPLINE_KNOWN = ' + JSON.stringify({ [BINANCE]: { label: 'Binance Hot Wallet', category: 'EXCH', pack: 'one', claims: [{ label: 'Binance Hot Wallet', category: 'EXCH', pack: 'one' }, { label: 'Kraken', category: 'EXCH', pack: 'two' }] } }) + ';\n');
  const j = run(['facts', f, '--known', list, '--no-packs', '--compact']).json(), w = j.tables.wallets.rows.find((x) => x.address === BINANCE);
  assert.ok(w.names_from_lists.startsWith('Binance Hot Wallet') && w.names_from_lists.includes('the lists disagree: '), w.names_from_lists);
  assert.ok(w.name_basis.includes('one: ') && w.name_basis.includes('two: '), w.name_basis);
  const mine = j.tables.wallets.rows.find((x) => x.address === a('c0'));
  assert.deepEqual([mine.your_label, mine.your_tag], ['My start', 'THREAT']);
  assert.deepEqual(j.tables.timeline.rows.find((x) => x.txid === tid(10)).first_seen, [{ time: 1650000000 + 10 * 600 - 300, source: 'BlockCypher' }]);
  assert.ok(!run(['facts', f, '--md']).out.includes('203.0.113.9'), 'the relay peer is not in it');
  assert.ok(!JSON.stringify(j).includes('203.0.113.9'));
});

test('facts: the title and the name of who prepared it are cut at the lengths of the page', () => {
  const md = run(['facts', FILE, '--md', '--title', 'T'.repeat(130), '--by', 'B'.repeat(90)]).out;
  assert.ok(md.startsWith('# Facts appendix: ' + 'T'.repeat(120) + '\n') && md.includes('Prepared by ' + 'B'.repeat(80) + ' ·'));
});


test('prompt --after: what became of earlier actions goes into the prompt, only with actions on, and a file that holds nothing readable is refused', () => {
  const FILE = path.join(dir, 'ws.json');
  const earlier = path.join(dir, 'earlier.json');
  fs.writeFileSync(earlier, JSON.stringify({ rounds: [{ actions: [{ action: 'load', id: tid(9), outcome: 'applied', requests: 3, verticesAdded: 7, why: 'SECRET REASON' }, { action: 'select', ids: [tid(10)], outcome: 'declined' }] }] }));
  const r = run(['prompt', FILE, '--task', 'triage', '--actions', '--after', earlier]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /<<EARLIER \(JSON, written by Hopline\)/);
  assert.ok(r.out.includes('"outcome":"applied"') && r.out.includes('"verticesAdded":7') && !r.out.includes('SECRET REASON'));
  assert.ok(run(['prompt', FILE, '--task', 'next', '--after', earlier]).out.includes('<<EARLIER'), 'the next-steps task is the list itself');
  assert.equal(run(['prompt', FILE, '--task', 'triage', '--after', earlier]).code, 2, 'without actions it means nothing');
  const bad = path.join(dir, 'bad.json'), none = path.join(dir, 'none.json');
  fs.writeFileSync(bad, '{not json'); fs.writeFileSync(none, JSON.stringify({ rounds: [{ actions: [{ action: 'ask_blockcypher', id: tid(1), outcome: 'applied' }] }] }));
  assert.equal(run(['prompt', FILE, '--task', 'triage', '--actions', '--after', bad]).code, 2);
  assert.equal(run(['prompt', FILE, '--task', 'triage', '--actions', '--after', none]).code, 2);
  assert.equal(run(['prompt', FILE, '--task', 'triage', '--actions', '--after', path.join(dir, 'missing.json')]).code, 2);
  assert.equal(run(['prompt', FILE, '--task', 'triage', '--actions', '--after']).code, 2, 'the option needs a file');
});
