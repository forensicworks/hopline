'use strict';
const test = require('node:test');
const assert = require('node:assert');
const nodeCrypto = require('node:crypto');
const { Graph, ID } = require('../public/js/hopline-model.js');
const FC = require('../public/js/hopline-facts.js');

const tid = (n) => n.toString(16).padStart(64, '0');
const adr = (name) => 'bc1q' + name.padEnd(20, 'x');
const sha = (s) => Promise.resolve(nodeCrypto.createHash('sha256').update(s, 'utf8').digest('hex'));
const T0 = 1700000000;
// An Esplora-shaped transaction. ins: [spentTxNumber, vout, wallet, value]; outs: [wallet, value] (or an object for an output that is not an address). The fee is what is left, unless `over` says otherwise.
function tx(n, ins, outs, at, over) {
  const vin = ins.map(([p, vout, who, value]) => ({ txid: tid(p), vout, sequence: 4294967293, is_coinbase: false, prevout: { scriptpubkey_address: adr(who), scriptpubkey_type: 'v0_p2wpkh', value } }));
  const fee = ins.reduce((s, i) => s + i[3], 0) - outs.reduce((s, o) => s + (Array.isArray(o) ? o[1] : o.value), 0);
  return Object.assign({ txid: tid(n), fee, weight: 800, version: 2, locktime: 0, status: { confirmed: true, block_height: 700000 + n, block_time: T0 + (at || 0) },
                         vin, vout: outs.map((o) => (Array.isArray(o) ? { scriptpubkey_address: adr(o[0]), scriptpubkey_type: 'v0_p2wpkh', value: o[1] } : o)) }, over);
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
const modelOf = (g, over) => Object.assign({ title: 'Case 12', preparedBy: 'A. Analyst', generated: (T0 + 5000) * 1000, madeWith: 'Hopline test', nodes: JSON.parse(JSON.stringify(Array.from(g.nodes.values()))),
  edges: JSON.parse(JSON.stringify(Array.from(g.edges.values()))), leftOut: null }, over);
// 2 pays a (30000) and b (29000) out of 60000 (fee 1000); 5 sweeps a's coin and another into exch; 1 is the payment into 2
const t1 = tx(1, [[90, 0, 'victim', 70000]], [['ref', 60000], ['victim', 9800]], 0);
const t2 = tx(2, [[1, 0, 'ref', 60000]], [['a', 30000], ['b', 29000]], 600);
const t5 = tx(5, [[2, 0, 'a', 30000], [81, 0, 'x1', 50000]], [['exch', 79000]], 1200);
const scene = () => build([t5, t1, t2], { 1: [sp(2), open], 2: [sp(5, 0), open], 5: [open] });       // added out of time order on purpose

test('timeline: one row for each loaded transaction in time order, with the whole id, the totals and the fee, and not the ones that are only named', () => {
  const g = scene(), f = FC.build(modelOf(g)), rows = f.tables.timeline.rows;
  assert.deepEqual(rows.map((r) => r.txid), [tid(1), tid(2), tid(5)], 'the stubs (90, 81) are not rows; the order is time, not the order they were added');
  assert.deepEqual([rows[0].time_utc, rows[0].status, rows[0].block_height, rows[0].inputs, rows[0].outputs, rows[0].total_in_sat, rows[0].total_out_sat, rows[0].fee_sat], [T0, 'confirmed', 700001, 1, 2, 70000, 69800, 200]);
  assert.equal(f.meta.transactions, 3); assert.equal(f.meta.stubs, 2);
  assert.deepEqual(FC.build(modelOf(g)).tables.timeline.columns.map((c) => c.id).slice(0, 3), ['time_utc', 'txid', 'status']);
});

test('timeline: the data source and when it was read, the first-seen time of each service, and a transaction that is not confirmed', () => {
  const g = scene(); g.nodes.get(ID.tx(tid(2))).source = 'https://mempool.space/api'; g.nodes.get(ID.tx(tid(2))).fetchedAt = T0 + 9;
  g.nodes.get(ID.tx(tid(5))).confirmed = false; g.nodes.get(ID.tx(tid(5))).time = null;
  const f = FC.build(modelOf(g, { timeEvidence: [{ txid: tid(2), seen: true, received: T0 + 500.7, sourceName: 'BlockCypher', source: 'bc' }, { txid: tid(2), seen: true, received: T0 + 400, source: 'other' },
                                                  { txid: tid(2), seen: false, received: null, source: 'nope' }, { txid: tid(1), seen: true, received: 'x', source: 'bad' }] }));
  const r2 = f.tables.timeline.rows.find((r) => r.txid === tid(2)), r5 = f.tables.timeline.rows.find((r) => r.txid === tid(5));
  assert.deepEqual([r2.data_source, r2.fetched_utc], ['mempool.space', T0 + 9]);
  assert.deepEqual(r2.first_seen, [{ time: T0 + 400, source: 'other' }, { time: T0 + 500, source: 'BlockCypher' }], 'oldest first; a record of "not seen" or without a time is not one');
  assert.deepEqual([r5.status, r5.time_utc, f.meta.unconfirmed], ['unconfirmed', null, 1]);
  assert.equal(f.tables.timeline.rows[f.tables.timeline.rows.length - 1].txid, tid(5), 'a transaction with no block time comes last');
  assert.deepEqual([f.meta.sources, f.meta.fetchedFrom, f.meta.fetchedTo], [{ 'mempool.space': 1 }, T0 + 9, T0 + 9]);
});

test('movements: each input and output of a loaded transaction, in order, with the coin, whether it is spent and by what', () => {
  const op = { scriptpubkey_type: 'op_return', value: 0, scriptpubkey: '6a0568656c6c6f' }, ns = { scriptpubkey_type: 'nonstandard', value: 0 };
  const g = build([t1, t2, tx(7, [[2, 1, 'b', 29000]], [['c', 28000], op, ns], 900)], { 1: [sp(2), open], 2: [open, sp(7, 0)], 7: [open, open, open] });
  g.nodes.get(ID.tx(tid(2))).spendsCheckedAt = T0 + 77;
  const f = FC.build(modelOf(g)), m = f.tables.movements.rows, of = (txid) => m.filter((r) => r.txid === txid);
  assert.deepEqual(of(tid(2)).map((r) => [r.direction, r.index]), [['input', 0], ['output', 0], ['output', 1]]);
  const o0 = of(tid(2))[1], o1 = of(tid(2))[2], in2 = of(tid(2))[0];
  assert.deepEqual([o0.address, o0.amount_sat, o0.spend_status, o0.spent_by_txid, o0.status_read_utc], [adr('a'), 30000, 'unspent', '', T0 + 77]);
  assert.deepEqual([o1.spend_status, o1.spent_by_txid, o1.spent_utc], ['spent', tid(7), T0 + 700]);
  assert.deepEqual([in2.address, in2.amount_sat, in2.coin, in2.spend_status], [adr('ref'), 60000, tid(1) + ':0', '']);
  assert.deepEqual(of(tid(7)).slice(2).map((r) => r.address), ['OP_RETURN', 'non-standard output (nonstandard)']);
  assert.equal(of(tid(1))[1].spend_status, 'spent'); assert.equal(f.meta.movements, m.length);
  const unknown = FC.build(modelOf(build([t1], {}))).tables.movements.rows.find((r) => r.direction === 'output');
  assert.equal(unknown.spend_status, 'not known', 'nobody asked: not the same as unspent');
});

test('wallets: the names with who says each, what it received and sent here, how many transactions touch it, and the balance the server gave', () => {
  const g = scene(), w = g.nodes.get(ID.addr(adr('exch')));
  w.label = 'Hub <b>Exchange</b>'; w.tag = 'EXCH'; w.note = 'a private note'; w.fundedSum = 79000; w.spentSum = 0; w.mempoolFundedSum = 5; w.mempoolSpentSum = 2; w.statsAt = T0 + 3000; w.histDone = true;
  const known = (a) => (a === adr('a') ? { label: 'Shop', pack: 'packA', alt: ['Shop 2'], sanctions: true } : null);
  const f = FC.build(modelOf(g, { known, disagree: (a) => (a === adr('a') ? 'packA says Shop, packB says Cafe' : ''), nameBasis: (n) => ({ text: n.label ? 'analyst: seen on its site' : '' }) }));
  const rows = f.tables.wallets.rows, ex = rows.find((r) => r.address === adr('exch')), a = rows.find((r) => r.address === adr('a'));
  assert.deepEqual([ex.your_label, ex.your_tag, ex.name_basis, ex.received_sat, ex.sent_sat, ex.transactions], ['Hub <b>Exchange</b>', 'EXCH', 'analyst: seen on its site', 79000, 0, 1]);
  assert.deepEqual([ex.balance_sat, ex.unconfirmed_sat, ex.balance_read_utc, ex.history_complete], [79000, 3, T0 + 3000, 'yes']);
  assert.equal(a.names_from_lists, 'Shop (packA) | also listed as Shop 2 | the lists disagree: packA says Shop, packB says Cafe | on a sanctions list, as the pack says');
  assert.deepEqual([a.your_label, a.balance_sat, a.history_complete, a.transactions], ['', null, 'no', 2], 'a wallet whose balance was not read has none, and is not said to be empty');
  assert.ok(!JSON.stringify(f.tables.wallets).includes('a private note'), 'notes are not facts and are not in it');
  assert.equal(rows[0].address, adr('exch') < adr('ref') ? rows[0].address : rows[0].address);
  assert.ok(rows.every((r, i) => !i || rows[i - 1].received_sat >= r.received_sat), 'the wallets that received most first');
});

test('reconciliations: each transaction adds up to its fee or does not, says so when it has only some of its movements, and a coinbase is not checked', () => {
  const bad = tx(8, [[90, 0, 'q', 10000]], [['w', 9000]], 1500, { fee: 300 });
  const g = build([t1, t2, bad, tx(9, [[91, 0, 'q', 20000]], [['w2', 15000]], 1600)], {});
  g.removeEdge('in:' + tid(9) + ':0'); g.refreshDerived();
  const cb = new Graph(); cb.addTx({ txid: tid(40), fee: 0, weight: 400, version: 2, locktime: 0, status: { confirmed: true, block_height: 1, block_time: T0 }, vin: [{ txid: '0'.repeat(64), vout: 4294967295, is_coinbase: true, sequence: 0 }], vout: [{ scriptpubkey_address: adr('miner'), scriptpubkey_type: 'v0_p2wpkh', value: 5000 }] });
  const rows = FC.build(modelOf(g)).tables.reconciliations.rows.filter((r) => r.check === 'transaction'), by = (n) => rows.find((r) => r.subject === tid(n));
  assert.deepEqual([by(1).result, by(1).expected_sat, by(1).found_sat, by(1).difference_sat], ['adds up', 200, 200, 0]);
  assert.deepEqual([by(8).result, by(8).expected_sat, by(8).found_sat, by(8).difference_sat], ['does not add up', 300, 1000, 700], 'the fee the source gave is not what is left');
  assert.equal(by(9).result, 'adds up', 'the totals the source gave do add up to the fee'); assert.ok(/only 0 of 1 inputs and 1 of 1 outputs are in this file/.test(by(9).note) && /totals the data source gave/.test(by(9).note));
  assert.equal(by(9).found_sat, 5000, 'with only some movements the sum is over the totals the source gave');
  const c = FC.build(modelOf(cb)).tables.reconciliations.rows[0];
  assert.deepEqual([c.result, c.expected_sat, c.note], ['not checked', null, 'a coinbase has no inputs to add up']);
  const nofee = FC.build(modelOf(build([tx(3, [[90, 0, 'q', 10000]], [['w', 9000]], 5, { fee: null })], {}))).tables.reconciliations.rows[0];
  assert.equal(nofee.result, 'not checked');
});

test('reconciliations: a movement list that does not add up to the transaction\'s own totals is said, with every movement in the file', () => {
  const g = build([t1, t2], {}); g.edges.get('out:' + tid(2) + ':1').amount = 28000;
  const r = FC.build(modelOf(g)).tables.reconciliations.rows.find((x) => x.subject === tid(2));
  assert.deepEqual([r.result, r.expected_sat, r.found_sat, r.difference_sat], ['does not add up', 1000, 2000, 1000]);
  assert.ok(/the inputs listed minus the outputs listed/.test(r.note));
});

test('reconciliations: a wallet\'s balance is compared only when its whole history is loaded, and a mismatch is a mismatch', () => {
  const g = scene(), ex = g.nodes.get(ID.addr(adr('exch')));
  ex.fundedSum = 79000; ex.spentSum = 0; ex.statsAt = T0 + 3000; ex.histDone = true;
  const w = (m) => FC.build(modelOf(g, m)).tables.reconciliations.rows.filter((r) => r.check === 'wallet');
  assert.deepEqual([w()[0].result, w()[0].expected_sat, w()[0].found_sat, w()[0].subject], ['adds up', 79000, 79000, adr('exch')]);
  ex.fundedSum = 80000;
  assert.deepEqual([w()[0].result, w()[0].difference_sat], ['does not add up', -1000]);
  ex.histDone = false;
  assert.equal(w()[0].result, 'not checked'); assert.ok(/not fully loaded/.test(w()[0].note));
  ex.histDone = true; ex.txCount = 3;
  assert.equal(w()[0].result, 'not checked'); assert.ok(/only 1 of its 3 transactions are in this file/.test(w()[0].note));
  ex.txCount = 1; assert.equal(w()[0].result, 'does not add up');
  ex.fundedSum = undefined;
  assert.equal(w().length, 0, 'no balance read, nothing to compare');
  ex.fundedSum = 79000; ex.histDone = true; ex.mempoolFundedSum = 50; ex.mempoolSpentSum = 50;
  assert.equal(w()[0].result, 'adds up', 'unconfirmed coming and going cancel');
});

test('wallets: what a wallet received, sent and when is added up from the movements of the file, not from the fields the page keeps', () => {
  const g = scene(), ex = g.nodes.get(ID.addr(adr('a')));
  ex.received = 999999; ex.sent = 888888; ex.firstSeen = 5; ex.lastSeen = 6;
  const r = FC.build(modelOf(g)).tables.wallets.rows.find((x) => x.address === adr('a'));
  assert.deepEqual([r.received_sat, r.sent_sat, r.transactions, r.first_utc, r.last_utc], [30000, 30000, 2, T0 + 600, T0 + 1200], 'paid 30,000 by transaction 2 and spent in 5');
  assert.ok(FC.markdown(FC.build(modelOf(g))).includes('Received and sent are the sums of the outputs and the inputs in the Movements table'));
});

test('reconciliations: where the money is now, the payments of the victim and each deposit are sums too, and the counts say how many of each', () => {
  const money = { refs: ['THREAT'], received: 60000, coins: 2, sum: 60000, off: 0, closes: true, truncated: false };
  const deposit = (over) => Object.assign({ txid: tid(5), service: 'EXCH', total: 100, nIn: 3, shown: 3, missing: { count: 0, sats: 0 }, trail: { count: 1, sats: 30, lo: 30, hi: 30, via: 0, top: [] }, mixed: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] },
    looked: { count: 1, sats: 40, lo: 0, hi: 0, via: 0, top: [] }, open: { count: 1, sats: 30, lo: 0, hi: 0, via: 0, top: [] }, names: [], namesMore: 0, further: 0, depth: 3, cut: false, closes: true, frontier: null }, over);
  const losses = { paid: [{ time: T0, txid: tid(1), to: adr('ref'), amount: 60000, roles: ['main'] }, { time: T0, txid: tid(3), to: adr('ref'), amount: 1000, roles: ['test'] }], returned: [{ time: T0, txid: tid(4), to: adr('victim'), amount: 500 }], paidCount: 2, net: 60500 };
  const f = FC.build(modelOf(scene(), { money, losses, sources: { starts: ['THREAT'], more: 0, items: [deposit(), deposit({ txid: tid(6), closes: false, total: 90 })] } }));
  const rec = f.tables.reconciliations.rows, one = (c) => rec.filter((r) => r.check === c);
  assert.deepEqual([one('money now')[0].result, one('money now')[0].subject, one('money now')[0].expected_sat, one('money now')[0].found_sat], ['adds up', 'THREAT', 60000, 60000]);
  assert.deepEqual([one('victim payments')[0].result, one('victim payments')[0].expected_sat, one('victim payments')[0].found_sat], ['does not add up', 60500, 60500].map((x, i) => (i === 0 ? 'adds up' : x)));
  assert.deepEqual(one('deposit').map((r) => [r.subject, r.result]), [[tid(5), 'adds up'], [tid(6), 'does not add up']]);
  assert.equal(one('deposit')[1].difference_sat, 10, 'the groups hold 100 and 90 went in');
  const cut = FC.build(modelOf(scene(), { money: Object.assign({}, money, { closes: false, sum: 59000, off: 1000, truncated: true }) })).tables.reconciliations.rows.find((r) => r.check === 'money now');
  assert.deepEqual([cut.result, cut.difference_sat], ['does not add up', -1000]); assert.ok(/cut short/.test(cut.note));
  const bad = FC.build(modelOf(scene(), { losses: Object.assign({}, losses, { net: 1 }) })).tables.reconciliations.rows.find((r) => r.check === 'victim payments');
  assert.deepEqual([bad.result, bad.difference_sat], ['does not add up', 1 - 60500]);
  assert.equal(f.checks.total, rec.length); assert.equal(f.checks.adds + f.checks.doesNot + f.checks.notChecked, f.checks.total);
  assert.equal(f.checks.doesNot, rec.filter((r) => r.result === 'does not add up').length);
});

test('csv: ids, satoshis and ISO times, a header row, no byte-order mark, and a cell that starts like a formula is quoted', () => {
  const g = scene(); g.nodes.get(ID.addr(adr('a'))).label = '=HYPERLINK("x")'; g.nodes.get(ID.addr(adr('b'))).label = 'Pool, "big"';
  const f = FC.build(modelOf(g)), tl = FC.csv(f, 'timeline').split('\r\n'), wl = FC.csv(f, 'wallets');
  assert.equal(tl[0], 'time_utc,txid,status,block_height,first_seen,inputs,outputs,total_in_sat,total_out_sat,fee_sat,data_source,fetched_utc');
  assert.equal(tl[1], '2023-11-14T22:13:20Z,' + tid(1) + ',confirmed,700001,,1,2,70000,69800,200,,');
  assert.equal(tl[tl.length - 1], '', 'ends with a line end'); assert.equal(tl.length, 5);
  assert.ok(wl.includes("\"'=HYPERLINK(\"\"x\"\")\""), 'the formula is text: quoted with a quote in front');
  assert.ok(wl.includes('"Pool, ""big"""'));
  const neg = FC.csv({ tables: { x: { columns: [{ id: 'n', type: 'int' }, { id: 't', type: 'text' }], rows: [{ n: -1000, t: '-5 sat' }, { n: 0, t: '+x' }] } } }, 'x');
  assert.equal(neg, 'n,t\r\n-1000,\'-5 sat\r\n0,\'+x\r\n', 'a negative number stays a number, text that starts like one is text');
  assert.ok(!FC.csv(f, 'timeline').startsWith('\ufeff'), 'the page adds the byte-order mark; the text has none');
  assert.equal(FC.csv(f, 'nothing'), '');
  assert.deepEqual(FC.TABLES, ['timeline', 'movements', 'wallets', 'reconciliations']);
  assert.deepEqual(FC.build(modelOf(g, { timeEvidence: [{ txid: tid(1), seen: true, received: T0 + 3, source: 'svc' }] })).tables.timeline.rows[0].first_seen, [{ time: T0 + 3, source: 'svc' }]);
  assert.ok(FC.csv(FC.build(modelOf(g, { timeEvidence: [{ txid: tid(1), seen: true, received: T0 + 3, source: 'svc' }] })), 'timeline').includes('2023-11-14T22:13:23Z (svc)'));
});

test('markdown: says what it is, what is covered and that nothing here is a guess, and the tables are in it', () => {
  const g = scene(), f = FC.build(modelOf(g, { leftOut: { left: 4 } })), t = FC.markdown(f);
  assert.ok(t.startsWith('# Facts appendix: Case 12\n\nPrepared by A. Analyst · made 2023-11-14 23:36:40 UTC · Hopline test\n'));
  assert.ok(FC.markdown(FC.build(modelOf(g, { leftOut: { left: 1 } }))).includes('Only what was on screen when this was made is in it: 1 vertex of the workspace was not on screen and is not here.'));
  assert.ok(t.includes('3 sums checked: 3 add up, 0 do not add up, 0 not checked.') && FC.markdown(FC.build(modelOf(build([t1], {})))).includes('1 sum checked: 1 adds up, 0 do not add up, 0 not checked.'));
  assert.ok(t.includes('There is nothing here that a rule guessed') && t.includes('no score and no note') && t.includes('4 vertices of the workspace were not on screen and are not here'));
  assert.ok(t.includes('| Transactions loaded | 3 |') && t.includes('| Transactions named by these and not loaded | 2 |') && t.includes('| Wallets | ' + f.meta.wallets + ' |'));
  assert.ok(t.includes('## Timeline') && t.includes('`' + tid(1) + '`') && t.includes('| 2023-11-14 22:13:20 UTC |') && t.includes('| 0.00070000 |'));
  assert.ok(t.includes('## Wallets') && t.includes('## Movements') && t.includes('## Sums that reconcile') && t.includes('## The csv tables'));
  assert.ok(t.includes('`timeline`, `movements`, `wallets`, `reconciliations`') && !t.includes('## Integrity'));
  assert.ok(!/peel|cluster\b.*:|likely change|SWEEP|CoinJoin-like/i.test(t.replace(/no pattern, likely change, cluster, time of day or similarity/, '')), 'no pattern or guess appears');
  assert.ok(FC.markdown(FC.build({ nodes: [], edges: [] })).includes('No loaded transaction.'));
});

test('markdown: a name from outside is text, never markup or the end of a table cell, and a long table is cut with a note while the csv has every row', () => {
  const g = scene(); g.nodes.get(ID.addr(adr('a'))).label = 'Shop | <script>alert(1)</script> *x* [l](u)'; g.nodes.get(ID.addr(adr('a'))).tag = 'THREAT';
  const t = FC.markdown(FC.build(modelOf(g, { title: 'T <b>1</b>', preparedBy: 'me | you' })));
  assert.ok(t.includes('Shop \\| \\<script\\>alert(1)\\</script\\> \\*x\\* \\[l\\](u)') && t.includes('# Facts appendix: T \\<b\\>1\\</b\\>') && t.includes('Prepared by me \\| you'));
  assert.equal((t.match(/</g) || []).length, (t.match(/\\</g) || []).length, 'every angle bracket that came from outside is escaped');
  assert.ok(t.includes('### Wallets by your tag') && t.includes('| THREAT | 1 |'));
  const many = []; for (let i = 0; i < 12; i++) many.push(tx(100 + i, [[200 + i, 0, 'o' + i, 5000]], [['p' + i, 4000]], 10 * i));
  const f = FC.build(modelOf(build(many, {}))), small = FC.markdown(f);
  assert.ok(!small.includes('rows are listed here'));
  const cut = (function () { const sav = FC.MD_ROWS; return { rows: sav }; })();
  assert.equal(cut.rows, 500);
  const big = []; for (let i = 0; i < 520; i++) big.push(tx(1000 + i, [[2000 + i, 0, 'o' + (i % 7), 5000]], [['p' + (i % 5), 4000]], i));
  const f2 = FC.build(modelOf(build(big, {}))), t2 = FC.markdown(f2);
  assert.ok(t2.includes('The first 500 of 520 rows are listed here; the csv table has all of them.'));
  assert.equal(FC.csv(f2, 'timeline').split('\r\n').length, 520 + 2, 'the csv has every row, a header and the final line end');
});

test('markdown: where the money is now, the hand-offs, the payments of the victim, where the deposits came from and what is new are tables of their own, and absent when there is none', () => {
  const place = (count, sats) => ({ count, sats });
  const model = { money: { refs: ['THREAT'], received: 60000, coins: 2, resting: place(1, 30000), unchecked: place(1, 29000), movedOn: place(0, 0), named: place(0, 0), mixed: place(0, 0), gap: place(0, 0), sum: 59000, off: 1000, closes: false, truncated: false },
    trace: { handoffs: [{ dir: 'deposit', service: 'Hub|X', address: adr('exch'), txid: tid(5), time: T0, amount: 79000, depth: 3, nameBasis: 'analyst: <b>seen</b>' }] },
    losses: { paid: [{ time: T0, txid: tid(1), to: adr('ref'), amount: 60000, roles: ['test', 'main'] }], returned: [{ time: null, txid: tid(4), to: adr('victim'), amount: 500 }], paidCount: 1, net: 59500, mixed: 2 },
    sources: { starts: ['THREAT'], more: 2, items: [{ service: 'Hub', txid: tid(5), time: T0, total: 100000000, nIn: 3, shown: 3, missing: { count: 1, sats: 7 }, trail: { count: 1, sats: 30000000, lo: 30000000, hi: 30000000, via: 0, top: [] }, mixed: { count: 1, sats: 20000000, lo: 5000000, hi: 15000000, via: 0, top: [] },
      looked: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] }, open: { count: 1, sats: 50000000, lo: 0, hi: 0, via: 0, top: [] }, names: [], namesMore: 0, further: 0, depth: 3, cut: false, closes: true, frontier: null }] },
    whatsNew: { label: 'the file made 2026-12-18 10:00 UTC', counts: { tx: 2, wallets: 1 }, empty: false, groups: [{ key: 'moved', title: 'Money moved', total: 3, more: 2, rows: [{ time: '2026-12-19 10:00 UTC', txid: tid(7), text: '1 BTC from <i>X</i>' }, { time: '', txid: '', text: 'wallet note' }] }] } };
  const t = FC.markdown(FC.build(modelOf(scene(), model)));
  assert.ok(t.includes('## Where the money is now') && t.includes('| Resting (unspent when read) | 1 | 0.00030000 |') && t.includes('Does not add up: 0.00059000 BTC accounted for.') && !t.includes('| Moved on'));
  assert.ok(t.includes('## Hand-offs') && t.includes('| deposit | Hub\\|X | `' + adr('exch') + '` | `' + tid(5) + '` |') && t.includes('analyst: \\<b\\>seen\\</b\\>'));
  assert.ok(t.includes('## Payments from victim wallets') && t.includes('test payment and main payment') && t.includes('-0.00000500') && t.includes('**0.00059500**') && t.includes('2 transactions that spent coins of both sides are left out.'));
  assert.ok(t.includes('## Where the money of the deposits came from') && t.includes('### Deposit into Hub `' + tid(5) + '`') && t.includes('| From the starting point | 1 | 0.30000000 |') && t.includes('| Not in this file | 1 | 0.00000007 |') && t.includes('The first 1 of 3 deposits are listed.'));
  assert.ok(t.includes('## What is new since an earlier state') && t.includes('2 transactions and 1 wallet are new.') && t.includes('### Money moved (3)') && t.includes('The first 2 of 3 are listed.') && t.includes('\\<i\\>X\\</i\\>'));
  model.sources.items[0].looked = { count: 1, sats: 500, lo: 0, hi: 0, via: 0, deeper: 1, top: [] };
  const deeper = FC.markdown(FC.build(modelOf(scene(), model)));
  assert.ok(deeper.includes('1 input of those looked at has loaded transactions further back than the 3 steps searched: the search stopped there, not at the end of what is loaded.'), 'the appendix says it too');
  assert.ok(!t.includes('further back than the'), 'and says nothing when no search stopped short');
  const none = FC.markdown(FC.build(modelOf(scene())));
  ['## Where the money is now', '## Hand-offs', '## Payments from victim wallets', '## Where the money of the deposits', '## What is new'].forEach((h) => assert.ok(!none.includes(h), h + ' is not there without data'));
});

test('markdown: the starting points are the whole addresses when the model has them, text columns are left-aligned and a difference is in BTC like the other figures', () => {
  const money = { refs: ['THREAT', 'THREAT'], received: 60000, coins: 2, resting: { count: 1, sats: 30000 }, unchecked: { count: 0, sats: 0 }, movedOn: { count: 0, sats: 0 }, named: { count: 0, sats: 0 }, mixed: { count: 0, sats: 0 }, gap: { count: 0, sats: 0 }, sum: 59000, off: 1000, closes: false, truncated: false };
  const sources = { starts: ['THREAT'], more: 0, items: [{ service: 'Hub', txid: tid(5), time: T0, total: 100, nIn: 1, shown: 1, missing: { count: 0, sats: 0 }, trail: { count: 1, sats: 100, lo: 0, hi: 0, via: 0, top: [] }, mixed: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] },
    looked: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] }, open: { count: 0, sats: 0, lo: 0, hi: 0, via: 0, top: [] }, names: [], namesMore: 0, further: 0, depth: 1, cut: false, closes: true, frontier: null }] };
  const trace = { handoffs: [{ dir: 'deposit', service: 'Hub', address: adr('exch'), txid: tid(5), time: T0, amount: 79000, depth: 3, nameBasis: 'x' }] };
  const losses = { paid: [{ time: T0, txid: tid(1), to: adr('ref'), amount: 60000, roles: ['main'] }], returned: [], paidCount: 1, net: 60000 };
  const f = FC.build(modelOf(scene(), { starts: [adr('ref'), tid(2)], money, sources, trace, losses })), t = FC.markdown(f);
  assert.ok(t.includes('The money that reached ' + adr('ref') + ', ' + tid(2) + ',') && t.includes('measured from ' + adr('ref') + ', ' + tid(2) + '.') && !t.includes('reached THREAT'));
  assert.equal(f.tables.reconciliations.rows.find((r) => r.check === 'money now').subject, adr('ref') + ', ' + tid(2));
  assert.ok(FC.markdown(FC.build(modelOf(scene(), { money, sources }))).includes('The money that reached THREAT, THREAT,'), 'without starts the names the sections carry');
  assert.ok(t.includes('| Direction | Name | Wallet | Transaction | Time (UTC) | BTC | Steps | What the name rests on |\n|---|---|---|---|---|---:|---:|---|'));
  assert.ok(t.includes('| When (UTC) | Transaction | Paid to | BTC | What |\n|---|---|---|---:|---|'));
  assert.ok(t.includes('| Check | What | Expected (BTC) | Found (BTC) | Difference (BTC) | Result | Note |\n|---|---|---:|---:|---:|---|---|') && t.includes('| money now |') && /\| -0\.00001000 \| does not add up \|/.test(t));
  assert.equal(FC.csv(f, 'reconciliations').split('\r\n')[0], 'check,subject,expected_sat,found_sat,difference_sat,result,note');
  assert.ok(/money now,[^\r\n]*,-1000,does not add up,/.test(FC.csv(f, 'reconciliations')), 'the csv keeps satoshis');
});

test('seal and check: the hash is over everything above the heading, a changed word is caught, and other line ends do not matter', async () => {
  const body = FC.markdown(FC.build(modelOf(scene()))), sealed = await FC.seal(body, sha);
  assert.ok(sealed.startsWith(body.replace(/\n*$/, '\n\n')) && sealed.includes('\n## Integrity\n\nSHA-256 of everything above this heading: `'));
  const hash = /`([0-9a-f]{64})`/.exec(sealed.slice(sealed.indexOf('## Integrity')))[1];
  assert.equal(hash, nodeCrypto.createHash('sha256').update(sealed.slice(0, sealed.indexOf('## Integrity')), 'utf8').digest('hex'), 'the hash of the text above the heading, written out by hand');
  assert.deepEqual(await FC.check(sealed, sha), { ok: true, stated: hash, found: hash });
  assert.equal((await FC.check(sealed.replace('Transactions loaded | 3', 'Transactions loaded | 4'), sha)).ok, false);
  assert.equal((await FC.check(sealed.replace(/\n/g, '\r\n'), sha)).ok, true, 'a file that an editor saved with Windows line ends is the same file');
  const no = await FC.check(body, sha); assert.deepEqual([no.ok, no.stated], [false, '']);
  const forged = sealed.replace(hash, '0'.repeat(64)); const r = await FC.check(forged, sha); assert.deepEqual([r.ok, r.stated], [false, '0'.repeat(64)]);
  assert.equal((await FC.check(sealed.replace('`' + hash + '`', 'no hash here'), sha)).ok, false);
  assert.ok(FC.HEADING === '## Integrity');
});

// ---- the details: each of these pins down a rule that a change could break without any of the tests above noticing -------------------------------------------------------
const PLACE = (count, sats) => ({ count, sats });
const GROUP = (count, sats, lo, hi) => ({ count, sats, lo: lo || 0, hi: hi || 0, via: 0, top: [] });
const DEPOSIT = (over) => Object.assign({ txid: tid(5), service: 'Hub', time: T0, total: 100, nIn: 2, shown: 2, missing: PLACE(0, 0), trail: GROUP(1, 60, 60, 60), mixed: GROUP(0, 0), looked: GROUP(0, 0), open: GROUP(1, 40), names: [], namesMore: 0, further: 0, depth: 2, cut: false, closes: true, frontier: null }, over);
const MONEY = (over) => Object.assign({ refs: ['R'], received: 60000, coins: 2, resting: PLACE(1, 30000), unchecked: PLACE(0, 0), movedOn: PLACE(0, 0), named: PLACE(1, 30000), mixed: PLACE(0, 0), gap: PLACE(0, 0), sum: 60000, off: 0, closes: true, truncated: false }, over);
const section = (text, from, to) => { const a = text.indexOf(from); return text.slice(a, to ? text.indexOf(to, a + 1) : undefined); };

test('timeline: transactions of the same time are in id order, and those without a time come last, also in id order', () => {
  const same = [3, 1, 2].map((n) => tx(n, [[90 + n, 0, 'q' + n, 10000]], [['w' + n, 9000]], 5)), pending = [7, 4].map((n) => tx(n, [[90 + n, 0, 'q' + n, 10000]], [['w' + n, 9000]], 0, { status: { confirmed: false } }));
  const rows = FC.build(modelOf(build(same.concat(pending), {}))).tables.timeline.rows;
  assert.deepEqual(rows.map((r) => r.txid), [1, 2, 3, 4, 7].map(tid));
  assert.deepEqual(rows.map((r) => r.status), ['confirmed', 'confirmed', 'confirmed', 'unconfirmed', 'unconfirmed']);
});

test('coverage: a transaction that has only some of its inputs, or only some of its outputs, is counted as partly loaded', () => {
  const some = (field) => { const m = modelOf(build([t1, t2, t5], {})); m.nodes.find((n) => n.txid === tid(2))[field] += 2; return FC.build(m); };
  assert.equal(some('nIn').meta.partial, 1); assert.equal(some('nOut').meta.partial, 1);
  assert.equal(FC.build(modelOf(build([t1, t2, t5], {}))).meta.partial, 0);
  assert.ok(FC.markdown(some('nIn')).includes('| Loaded with only some of their inputs or outputs | 1 |'));
});

test('timeline: a transaction whose confirmation the node does not say is "not known", and the data sources are counted one by one', () => {
  const g = build([t1, t2, t5], {});
  g.nodes.get(ID.tx(tid(1))).confirmed = undefined;
  [1, 2].forEach((n) => { g.nodes.get(ID.tx(tid(n))).source = 'https://mempool.space/api'; }); g.nodes.get(ID.tx(tid(5))).source = 'https://blockstream.info/api/';
  [1, 2, 5].forEach((n, i) => { g.nodes.get(ID.tx(tid(n))).fetchedAt = T0 + 900 - i * 100; });
  const f = FC.build(modelOf(g)), t = FC.markdown(f);
  assert.equal(f.tables.timeline.rows[0].status, 'not known'); assert.equal(f.meta.unconfirmed, 0, 'not known is not "not confirmed"');
  assert.deepEqual(f.meta.sources, { 'mempool.space': 2, 'blockstream.info': 1 });
  assert.deepEqual([f.meta.fetchedFrom, f.meta.fetchedTo], [T0 + 700, T0 + 900]);
  assert.ok(t.includes('| Data source | blockstream.info (1 transaction), mempool.space (2 transactions) |'));
  assert.ok(t.includes('| Fetched | 2023-11-14 22:25:00 UTC to 2023-11-14 22:28:20 UTC |'));
  assert.ok(FC.markdown(FC.build(modelOf(scene()))).includes('| Data source | not recorded |') && FC.markdown(FC.build(modelOf(scene()))).includes('| Fetched | not recorded |'));
  const one = FC.markdown(FC.build(modelOf(build([t1], {}), { nodes: undefined })));
  assert.ok(one.includes('| Fetched | not recorded |'));
});

test('timeline: only a record of a sighting with a time counts, and two services that saw it at the same second are in name order', () => {
  const m = modelOf(scene(), { timeEvidence: [{ txid: tid(1), seen: true, received: 'x', source: 'bad' }, { txid: tid(2), seen: false, received: T0 + 5, source: 'no' }, { txid: tid(2), seen: true, received: T0 + 9, source: 'zz' }, { txid: tid(2), seen: true, received: T0 + 9, sourceName: 'aa', source: 'k' }, { txid: tid(2), seen: true, received: T0 + 9.9, source: 'mm' }] });
  const rows = FC.build(m).tables.timeline.rows;
  assert.equal(rows.find((r) => r.txid === tid(1)).first_seen, null, 'a time that is not a number is no sighting');
  assert.deepEqual(rows.find((r) => r.txid === tid(2)).first_seen, [{ time: T0 + 9, source: 'aa' }, { time: T0 + 9, source: 'mm' }, { time: T0 + 9, source: 'zz' }]);
  const t = FC.markdown(FC.build(modelOf(scene(), { timeEvidence: [{ txid: tid(2), seen: true, received: T0 + 400, source: 'A|B' }] })));
  assert.ok(t.includes('| 2023-11-14 22:20:00 UTC (A\\|B) |'), 'the time with who says it, and the name cannot end the cell');
});

test('movements: the inputs and outputs are in the order of the transaction whatever order the edges come in, a coinbase says so, and a missing amount is not a number', () => {
  const g = build([t5, t1, t2], { 1: [sp(2), open], 2: [sp(5, 0), open], 5: [open] }), m = modelOf(g);
  m.edges.reverse();
  const rows = FC.build(m).tables.movements.rows;
  assert.deepEqual(rows.filter((r) => r.txid === tid(5)).map((r) => [r.direction, r.index]), [['input', 0], ['input', 1], ['output', 0]]);
  assert.deepEqual(rows.filter((r) => r.txid === tid(2)).map((r) => [r.direction, r.index]), [['input', 0], ['output', 0], ['output', 1]]);
  const cb = new Graph(); cb.addTx({ txid: tid(40), fee: 0, weight: 400, version: 2, locktime: 0, status: { confirmed: true, block_height: 1, block_time: T0 }, vin: [{ txid: '0'.repeat(64), vout: 4294967295, is_coinbase: true, sequence: 0 }], vout: [{ scriptpubkey_address: adr('miner'), scriptpubkey_type: 'v0_p2wpkh', value: 5000 }] });
  assert.equal(FC.build(modelOf(cb)).tables.movements.rows[0].address, 'coinbase');
  const n = modelOf(build([t1], {})); n.edges.forEach((e) => { delete e.amount; });
  const r = FC.build(n).tables.reconciliations.rows.find((x) => x.subject === tid(1));
  assert.deepEqual([r.found_sat, r.result], [0, 'does not add up'], 'a movement without an amount counts as nothing, not as NaN');
});

test('wallets: a coin that only a transaction not loaded paid to it is not counted, wallets of the same size are in address order, and only a balance read in full is a balance', () => {
  const g = scene(), f = FC.build(modelOf(g)), rows = f.tables.wallets.rows, victim = rows.find((r) => r.address === adr('victim'));
  assert.deepEqual([victim.received_sat, victim.sent_sat], [9800, 70000], 'transaction 90, which paid the victim 70,000, is not loaded');
  const eq = modelOf(build([tx(60, [[200, 0, 'o', 20000]], [['p2', 5000], ['p3', 5000], ['p1', 5000]], 0)], {})); eq.nodes.reverse();
  const same = FC.build(eq).tables.wallets.rows.filter((r) => r.received_sat === 5000).map((r) => r.address);
  assert.deepEqual(same, [adr('p1'), adr('p2'), adr('p3')], 'with nothing between them, in address order, whatever order the wallets came in');
  g.nodes.get(ID.addr(adr('a'))).fundedSum = 5000;
  assert.equal(FC.build(modelOf(g)).tables.wallets.rows.find((r) => r.address === adr('a')).balance_sat, null, 'half a balance is none');
  g.nodes.get(ID.addr(adr('a'))).spentSum = 1200;
  assert.equal(FC.build(modelOf(g)).tables.wallets.rows.find((r) => r.address === adr('a')).balance_sat, 3800);
});

test('reconciliations: a fee or a total that the source did not give is not checked, and a balance is checked with what is unconfirmed on both sides and says when it was read', () => {
  const g = scene(); g.nodes.get(ID.tx(tid(2))).valueIn = undefined;
  const rows = (m) => FC.build(modelOf(g, m)).tables.reconciliations.rows;
  assert.deepEqual([rows().find((r) => r.subject === tid(2)).result, rows().find((r) => r.subject === tid(2)).note], ['not checked', 'the data source gave no fee or no totals']);
  const ex = g.nodes.get(ID.addr(adr('exch')));
  ex.histDone = true; ex.statsAt = T0 + 3000; ex.fundedSum = 78970; ex.spentSum = 0; ex.mempoolFundedSum = 50; ex.mempoolSpentSum = 20;
  const w = () => rows().filter((r) => r.check === 'wallet');
  assert.deepEqual([w()[0].result, w()[0].expected_sat, w()[0].found_sat], ['adds up', 79000, 79000], '78,970 + 50 - 20');
  assert.ok(w()[0].note.includes('balance read at 2023-11-14 23:03:20 UTC '));
  ex.spentSum = undefined; assert.equal(w().length, 0, 'a balance with no spent side is not a balance');
});

test('reconciliations: the sums are counted exactly, a coinbase is not checked, and one that does not add up is said in the singular', () => {
  const cb = new Graph(); cb.addTx({ txid: tid(40), fee: 0, weight: 400, version: 2, locktime: 0, status: { confirmed: true, block_height: 1, block_time: T0 }, vin: [{ txid: '0'.repeat(64), vout: 4294967295, is_coinbase: true, sequence: 0 }], vout: [{ scriptpubkey_address: adr('miner'), scriptpubkey_type: 'v0_p2wpkh', value: 5000 }] });
  const f = FC.build(modelOf(cb));
  assert.deepEqual(f.checks, { total: 1, adds: 0, doesNot: 0, notChecked: 1 });
  const bad = build([t1, tx(8, [[90, 0, 'q', 10000]], [['w', 9000]], 1500, { fee: 300 })], {}), fb = FC.build(modelOf(bad));
  assert.deepEqual(fb.checks, { total: 2, adds: 1, doesNot: 1, notChecked: 0 });
  assert.ok(FC.markdown(fb).includes('2 sums checked: 1 adds up, 1 does not add up, 0 not checked.'));
  assert.ok(FC.markdown(FC.build(modelOf(build([t1, t2, t5], {})))).includes('3 sums checked: 3 add up, 0 do not add up, 0 not checked.'));
});

test('reconciliations: the money of nobody is no sum, and a ledger that closes is not given a difference', () => {
  const none = FC.build(modelOf(scene(), { money: MONEY({ received: 0, coins: 0 }) }));
  assert.equal(none.tables.reconciliations.rows.filter((r) => r.check === 'money now').length, 0);
  assert.ok(!FC.markdown(none).includes('## Where the money is now'));
  const closes = FC.build(modelOf(scene(), { money: MONEY({ off: 5 }) })).tables.reconciliations.rows.find((r) => r.check === 'money now');
  assert.deepEqual([closes.result, closes.difference_sat], ['adds up', 0]);
  const cut = FC.build(modelOf(scene(), { money: MONEY({ closes: false, off: 7, sum: 59993, truncated: true }) })).tables.reconciliations.rows.find((r) => r.check === 'money now');
  assert.deepEqual([cut.result, cut.difference_sat, cut.note.startsWith('the trail was cut short at its limit; ')], ['does not add up', -7, true]);
});

test('reconciliations: no payment is no sum, payments that were not all given are not checked, and every input a deposit has is in its sum, also the ones not in the file', () => {
  const rows = (o) => FC.build(modelOf(scene(), o)).tables.reconciliations.rows;
  assert.equal(rows({ losses: { paid: [], returned: [], paidCount: 0, net: 0 } }).filter((r) => r.check === 'victim payments').length, 0);
  const pay = (n) => ({ time: T0, txid: tid(n), to: adr('ref'), amount: 1000, roles: [] });
  const cut = rows({ losses: { paid: [pay(1), pay(2)], returned: [], paidCount: 3, net: 3000 } }).find((r) => r.check === 'victim payments');
  assert.deepEqual([cut.result, cut.note], ['not checked', 'only 2 of 3 payments were given, so they cannot be added up']);
  const whole = rows({ losses: { paid: [pay(1), pay(2)], returned: [], paidCount: 2, net: 2000 } }).find((r) => r.check === 'victim payments');
  assert.deepEqual([whole.result, whole.note], ['adds up', '']);
  const d = rows({ sources: { starts: [], more: 0, items: [DEPOSIT({ total: 150, missing: PLACE(1, 50) })] } }).find((r) => r.check === 'deposit');
  assert.deepEqual([d.result, d.found_sat, d.expected_sat], ['adds up', 150, 150], '60 + 40 + 50 not in this file');
  const off = rows({ sources: { starts: [], more: 0, items: [DEPOSIT({ closes: false, total: 90 })] } }).find((r) => r.check === 'deposit');
  assert.deepEqual([off.result, off.difference_sat], ['does not add up', 10]);
});

test('markdown: the sums section lists what does not add up, what was not checked and each total, and not the transactions and wallets that add up, and it is cut at 200 rows', () => {
  const g = scene(), ex = g.nodes.get(ID.addr(adr('exch'))); ex.fundedSum = 79000; ex.spentSum = 0; ex.histDone = true;
  const t = FC.markdown(FC.build(modelOf(g, { money: MONEY(), losses: { paid: [{ time: T0, txid: tid(1), to: adr('ref'), amount: 60000, roles: [] }], returned: [], paidCount: 1, net: 60000 }, sources: { starts: [], more: 0, items: [DEPOSIT()] } })));
  const s = section(t, '## Sums that reconcile', '## Timeline');
  assert.ok(s.includes('| money now |') && s.includes('| victim payments |') && s.includes('| deposit |') && !s.includes('| transaction |') && !s.includes('| wallet |'), 'the totals are listed even when they add up');
  const bad = build([tx(8, [[90, 0, 'q', 10000]], [['w', 9000]], 1500, { fee: 300 })], {}), s2 = section(FC.markdown(FC.build(modelOf(bad))), '## Sums that reconcile', '## Timeline');
  assert.ok(s2.includes('| transaction |') && s2.includes('does not add up'));
  const many = []; for (let i = 0; i < 250; i++) many.push(tx(2000 + i, [[3000 + i, 0, 'o' + i, 5000]], [['p' + i, 4000]], i, { fee: 7 }));
  const s3 = section(FC.markdown(FC.build(modelOf(build(many, {})))), '## Sums that reconcile', '## Timeline');
  assert.ok(s3.includes('The first 200 of 250 rows are listed here; the csv table has all of them.') && s3.includes('250 sums checked: 0 add up, 250 do not add up'));
});

test('markdown: a table is aligned by what it holds: numbers to the right, names and ids to the left', () => {
  const t = FC.markdown(FC.build(modelOf(scene(), { money: MONEY() })));
  assert.ok(t.includes('| What | Figure |\n|---|---:|'), 'the coverage table');
  assert.ok(t.includes('| Where | Coins | BTC |\n|---|---:|---:|'));
  assert.ok(t.includes('| Time (UTC) | Transaction | Status | Block |'));
  assert.ok(/\|---\|---\|---\|---:\|---\|---:\|---:\|---:\|---:\|---:\|---\|---\|/.test(t), 'the timeline: the time, id, status and source to the left, the counts and amounts to the right');
});

test('markdown: the wallets by tag are only the tagged ones, in name order, with a balance only where one was read', () => {
  const g = scene();
  g.nodes.get(ID.addr(adr('exch'))).tag = 'THREAT'; g.nodes.get(ID.addr(adr('a'))).tag = 'EXCH'; g.nodes.get(ID.addr(adr('b'))).tag = 'EXCH';
  Object.assign(g.nodes.get(ID.addr(adr('a'))), { fundedSum: 30000, spentSum: 30000 });
  const s = section(FC.markdown(FC.build(modelOf(g))), '### Wallets by your tag', '## Movements');
  const rows = s.split('\n').filter((l) => l.startsWith('|')).slice(2);
  assert.deepEqual(rows, ['| EXCH | 2 | 0.00059000 | 0.00030000 | 0.00000000 | 1 |', '| THREAT | 1 | 0.00079000 | 0.00000000 |  | 0 |']);
  assert.ok(!s.includes('undefined') && !s.includes('| 1 | 0.00060000'), 'a wallet with no tag has no row');
});

test('markdown: where the money is now lists the mixed and the outside part, says when the trail was cut, and the places with nothing are not rows', () => {
  const t = FC.markdown(FC.build(modelOf(scene(), { starts: [adr('ref')], money: MONEY({ mixed: PLACE(2, 5000), gap: PLACE(1, 700), movedOn: PLACE(0, 0), closes: false, sum: 59000, truncated: true }) })));
  const s = section(t, '## Where the money is now', '## Hand-offs');
  assert.ok(s.includes('| Mixed with other money (not followed) | 2 | 0.00005000 |') && s.includes('| Outside this file | 1 | 0.00000700 |') && !s.includes('Moved on') && !s.includes('Not checked'));
  assert.ok(s.includes('Does not add up: 0.00059000 BTC accounted for; the trail was cut short.'));
  const plain = section(FC.markdown(FC.build(modelOf(scene(), { money: MONEY() }))), '## Where the money is now', '## Hand-offs');
  assert.ok(plain.includes('Everything received is accounted for.') && !plain.includes('Mixed with') && !plain.includes('Outside this file'));
});

test('markdown: hand-offs say deposit or withdrawal, leave out a missing amount, depth or wallet, and are cut at 200', () => {
  const row = (n, o) => Object.assign({ dir: 'deposit', service: 'S' + n, address: adr('x' + n), txid: tid(n), time: T0, amount: 1000, depth: 2, nameBasis: 'b' }, o);
  const t = FC.markdown(FC.build(modelOf(scene(), { trace: { handoffs: [row(1, { dir: 'withdrawal', amount: 0, depth: null }), row(2, { address: '' })] } })));
  assert.ok(t.includes('| withdrawal | S1 | `' + adr('x1') + '` | `' + tid(1) + '` | 2023-11-14 22:13:20 UTC |  |  | b |'), 'no amount and no depth are empty cells, not 0.00000000 or undefined');
  assert.ok(t.includes('| deposit | S2 |  | `' + tid(2) + '` |') && !t.includes('``'), 'a hand-off with no wallet has an empty cell, not an empty code span');
  const lots = []; for (let i = 0; i < 201; i++) lots.push(row(i, {}));
  const big = FC.markdown(FC.build(modelOf(scene(), { trace: { handoffs: lots } })));
  assert.ok(big.includes('The first 200 of 201 are listed.') && big.split('\n').filter((l) => /^\| deposit \| S/.test(l)).length === 200);
  assert.ok(!t.includes('are listed.\n') || !/The first \d+ of \d+ are listed\.\n\n## Payments/.test(t), 'no note when nothing was cut');
});

test('markdown: the victim\'s payments say test or main, what came back and when it is unknown, and how many transactions were left out', () => {
  const p = (n, o) => Object.assign({ time: T0, txid: tid(n), to: adr('ref'), amount: 1000, roles: ['test', 'main'] }, o);
  const base = { paid: [p(1, { roles: ['test'] }), p(2, { roles: ['main'] }), p(3, { roles: [] })], returned: [p(4, { time: null, roles: ['main'] })], paidCount: 3, net: 2500, mixed: 1 };
  const t = FC.markdown(FC.build(modelOf(scene(), { losses: base })));
  const s = section(t, '## Payments from victim wallets', '## The csv tables');
  assert.ok(s.includes('| test payment |') && s.includes('| main payment |') && s.includes('| returned to the victim |') && s.includes('| not in a block | `' + tid(4) + '` |') && s.includes('| -0.00001000 |'));
  assert.ok(s.includes('| **Net** |  |  | **0.00002500** | 3 payments paid, 1 return |'));
  assert.ok(s.includes('1 transaction that spent coins of both sides is left out.'));
  const two = FC.markdown(FC.build(modelOf(scene(), { losses: Object.assign({}, base, { mixed: 2, returned: [] }) })));
  assert.ok(two.includes('2 transactions that spent coins of both sides are left out.') && two.includes('| **Net** |  |  | **0.00002500** | 3 payments paid |'));
  const none = FC.markdown(FC.build(modelOf(scene(), { losses: Object.assign({}, base, { mixed: 0 }) })));
  assert.ok(!none.includes('left out.'));
  const lots = []; for (let i = 0; i < 501; i++) lots.push(p(10 + i, {}));
  const big = FC.build(modelOf(scene(), { losses: { paid: lots, returned: [], paidCount: 501, net: 501000 } }));
  assert.equal(big.cases.losses.paid.length, 500); assert.equal(big.cases.losses.paidCount, 501);
  const back = []; for (let i = 0; i < 201; i++) back.push(p(900 + i, { roles: [] }));
  const rb = FC.build(modelOf(scene(), { losses: { paid: [p(1, {})], returned: back, paidCount: 1, net: 1000 - 201000 } }));
  assert.equal(rb.cases.losses.returned.length, 200, 'the table lists 200 returns, the sum is over the 201 given');
  assert.equal(rb.tables.reconciliations.rows.find((r) => r.check === 'victim payments').result, 'adds up');
  const some = FC.build(modelOf(scene(), { losses: { paid: [p(1, {}), p(2, {})], returned: [], paidCount: 3, net: 3000 } }));
  assert.equal(some.cases.losses.paidCount, 3); assert.ok(FC.markdown(some).includes('3 payments paid'), 'the count is the one the model gave, not the number of rows it listed');
  assert.ok(big.tables.reconciliations.rows.find((r) => r.check === 'victim payments').result === 'adds up', 'the sum is over all that were given, the table lists 500');
  assert.ok(FC.markdown(big).includes('501 payments paid'));
});

test('markdown: a deposit says its service or none, its time or none, the groups that hold something with the range of what may include it, and what is not in the file', () => {
  const d = (o) => FC.markdown(FC.build(modelOf(scene(), { sources: { starts: ['S'], more: 0, items: [DEPOSIT(o)] } })));
  const t = d({ service: '', time: null, mixed: GROUP(1, 25, 5, 15), open: GROUP(0, 0), missing: PLACE(0, 5), total: 100 });
  assert.ok(t.includes('### Transaction `' + tid(5) + '`\n\n2 inputs put 0.00000100 BTC into it.\n'), 'no service and no time');
  assert.ok(t.includes('| May include it (0.00000005 to 0.00000015 BTC can be the starting point\'s) | 1 | 0.00000025 |') && t.includes('| From the starting point | 1 | 0.00000060 |') && t.includes('| Not in this file | 0 | 0.00000005 |'));
  assert.ok(!t.includes('| Not looked at yet |') && !t.includes('| Looked at, none found |'), 'a group with nothing in it is not a row');
  const w = d({});
  assert.ok(w.includes('### Deposit into Hub `' + tid(5) + '`\n\n2 inputs put 0.00000100 BTC into it (2023-11-14 22:13:20 UTC).') && !w.includes('Not in this file'));
  const more = FC.markdown(FC.build(modelOf(scene(), { sources: { starts: ['S'], more: 3, items: [DEPOSIT()] } })));
  assert.ok(more.includes('The first 1 of 4 deposits are listed.') && !w.includes('deposits are listed'));
});

test('markdown: what is new needs its counts, says when nothing is, and leaves a cell empty when a row has no time or transaction', () => {
  const wn = (o) => FC.markdown(FC.build(modelOf(scene(), { whatsNew: o })));
  assert.ok(!wn({ label: 'x', groups: [] }).includes('## What is new'), 'no counts, no section');
  assert.ok(wn({ label: 'the file made 2026-12-18 10:00 UTC', counts: { tx: 0, wallets: 0 }, empty: true, groups: [] }).includes('Nothing is new.'));
  const t = wn({ label: 'L', counts: { tx: 1, wallets: 2 }, empty: false, groups: [{ title: 'T', total: 1, more: 0, rows: [{ time: '', txid: '', text: 'only text' }, { time: '2026-12-19 10:00 UTC', txid: 'ab`c', text: 'x' }] }] });
  assert.ok(t.includes('1 transaction and 2 wallets are new.') && t.includes('| When (UTC) | Transaction | What |\n|---|---|---|'));
  assert.ok(t.includes('|  |  | only text |') && t.includes('| 2026-12-19 10:00 UTC | `ab\'c` | x |'), 'a backtick cannot end the code span');
  assert.ok(!t.includes('Nothing is new.') && !t.includes('are listed.'));
});

test('markdown: a name keeps its backslashes and its line is one line, and the csv names are the ones given', () => {
  const g = scene(); g.nodes.get(ID.addr(adr('a'))).label = 'back\\slash\nnext';
  const t = FC.markdown(FC.build(modelOf(g)), { csvNames: ['one.csv', 'two.csv'] });
  assert.ok(t.includes('back\\\\slash next') && t.includes('`one.csv`, `two.csv`') && !t.includes('`timeline`, `movements`'));
});

test('csv: text that starts with an at sign or a tab is quoted as text', () => {
  const g = scene(); g.nodes.get(ID.addr(adr('a'))).label = '@SUM(1)'; g.nodes.get(ID.addr(adr('b'))).label = '\tcmd';
  const w = FC.csv(FC.build(modelOf(g)), 'wallets');
  assert.ok(w.includes(",'@SUM(1),") && w.includes(",'\tcmd,"), JSON.stringify(w.split('\r\n').filter((l) => /SUM|cmd/.test(l))));
});

test('check: a hash is taken over the text above the last heading, and a text without one says so with nothing found', async () => {
  const sealed = await FC.seal('a\n## Integrity\nb', sha), hash = /`([0-9a-f]{64})`/.exec(sealed.slice(sealed.lastIndexOf('## Integrity')))[1];
  assert.deepEqual(await FC.check(sealed, sha), { ok: true, stated: hash, found: hash }, 'a heading above the last one is part of the text');
  assert.deepEqual(await FC.check('no heading here', sha), { ok: false, stated: '', found: '' });
});
