'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Graph, ID } = require('../public/js/hopline-model.js');
const R = require('../public/js/hopline-route.js');

const tid = (n) => ('0' + n.toString(16)).slice(-2).repeat(32);
const addr = (s) => 'bc1q' + s.padEnd(20, 'x');
const A = (s) => ID.addr(addr(s));
const T = (n) => ID.tx(tid(n));

/** An Esplora transaction. ins: [prev tx number, vout, wallet, value]; outs: [wallet, value]. */
function esplora(n, time, ins, outs) {
  return {
    txid: tid(n), fee: 10, weight: 800, status: { confirmed: true, block_height: 700000 + n, block_time: time },
    vin: ins.map(([p, v, who, value]) => ({ txid: tid(p), vout: v, is_coinbase: false, prevout: { scriptpubkey_address: addr(who), scriptpubkey_type: 'v0_p2wpkh', value } })),
    vout: outs.map(([who, value]) => ({ scriptpubkey_address: addr(who), scriptpubkey_type: 'v0_p2wpkh', value }))
  };
}
const unspent = (n) => (g, outs) => g.addOutspends(tid(n), Array.from({ length: outs }, () => ({ spent: false })));

/**
 * The case: an exchange wallet (ex) pays a victim wallet (vic), who pays the ransom wallet (ran), which pays on to q1, q2 (named) and q3.
 * Beside it, three things that must not count: a wallet (z) that spent into ran long ago and was paid again years later by k2 (the same address,
 * a different coin), a service wallet (hubw) in the middle of another route, and a consolidation of six wallets (m1 ... m6).
 */
function caseGraph() {
  const g = new Graph();
  g.addTx(esplora(1, 1000, [[90, 0, 'ex', 900]], [['vic', 500], ['ex', 390]]));                       // ex -> vic
  g.addTx(esplora(2, 2000, [[1, 0, 'vic', 500]], [['ran', 490]]));                                    // vic -> ran
  g.addTx(esplora(3, 3000, [[2, 0, 'ran', 490]], [['q1', 300], ['q2', 100], ['q3', 80]]));            // ran -> q1, q2, q3 (outspends never asked)
  g.addTx(esplora(4, 4000, [[3, 0, 'q1', 300]], [['x1', 150], ['x2', 140]]));
  g.addOutspends(tid(4), [{ spent: false }, { spent: true, txid: tid(77), vin: 0, status: { confirmed: true, block_time: 5000 } }]);   // x2 spent by a transaction that is not loaded
  // address reuse: z spent a coin into ran in 2022, and was paid a different coin by k2 in 2026
  g.addTx(esplora(20, 100, [[91, 0, 'src', 200]], [['z', 190]]));
  g.addTx(esplora(21, 200, [[20, 0, 'z', 190]], [['ran', 180]]));
  g.addTx(esplora(22, 9000, [[92, 0, 'k2', 500]], [['z', 490]]));
  // a service wallet in the middle: k3 -> hubw -> ran
  g.addTx(esplora(30, 500, [[93, 0, 'k3', 300]], [['hubw', 290]]));
  g.addTx(esplora(31, 600, [[30, 0, 'hubw', 290]], [['ran', 280]]));
  // six wallets gathered into ran in one transaction
  g.addTx(esplora(40, 700, [[94, 0, 'm1', 1000], [95, 0, 'm2', 1000], [96, 0, 'm3', 1000], [97, 0, 'm4', 1000], [98, 0, 'm5', 1000], [99, 0, 'm6', 1000]], [['ran', 5990]]));
  unspent(22)(g, 1);
  return g;
}
const hub = (id) => id === A('hubw');

test('find: the route is the chain of coins that were spent, wallet and transaction in turn, with its edges', () => {
  const g = caseGraph(), idx = R.index(g), r = R.find(idx, A('ex'), A('ran'));
  assert.deepEqual(r.vertices, [A('ex'), T(1), A('vic'), T(2), A('ran')]);
  assert.deepEqual(r.txs, [T(1), T(2)]);
  assert.equal(r.hops, 2);
  assert.deepEqual(r.edges, [ID.edgeIn(tid(1), 0), ID.edgeOut(tid(1), 0), ID.edgeIn(tid(2), 0), ID.edgeOut(tid(2), 0)], 'the coins in the order they moved');
  assert.ok(r.edges.every((e) => g.edges.has(e)), 'every edge named is in the graph');
  assert.equal(r.first, 1000); assert.equal(r.last, 2000);
  assert.deepEqual(r.steps.map((s) => [s.txid, s.nIn, s.nOut, s.coinIn, s.coinOut]), [[tid(1), 1, 2, 900, 500], [tid(2), 1, 1, 500, 490]]);
  assert.deepEqual(r.viaHub, []);
  assert.deepEqual(r.mixing, []);
});

test('find: it runs with the money only: the other way round there is no route', () => {
  const idx = R.index(caseGraph());
  assert.equal(R.find(idx, A('ran'), A('ex')), null);
  assert.equal(R.find(idx, A('ran'), A('ran')), null);
  assert.ok(R.find(idx, A('ran'), A('q1')), 'forward it is found');
});

test('find: a wallet used again does not join two coins: a route over addresses would have joined k2 to ran, a route over coins does not', () => {
  const g = caseGraph(), idx = R.index(g);
  // over addresses: k2 -> (tx 22) -> z -> (tx 21) -> ran
  const e22 = g.edgesOf(T(22)).some((e) => e.target === A('z')), e21 = g.edgesOf(T(21)).some((e) => e.source === A('z') && e.kind === 'in');
  assert.ok(e22 && e21, 'the trap is in the graph: z is paid by tx 22 and spends in tx 21');
  assert.equal(R.find(idx, A('k2'), A('ran')), null);
  assert.ok(R.find(idx, A('src'), A('ran')), 'the coin z really spent does come from src');
});

test('find: a transaction can be either end, and the first transaction counts as one hop', () => {
  const idx = R.index(caseGraph());
  const r = R.find(idx, T(1), T(3));
  assert.deepEqual(r.vertices, [T(1), A('vic'), T(2), A('ran'), T(3)]);
  assert.equal(r.hops, 3);
  assert.deepEqual(R.find(idx, A('vic'), T(2)).vertices, [A('vic'), T(2)]);
});

test('find: it is not carried across a service wallet unless there is no other way, and then it says so', () => {
  const idx = R.index(caseGraph());
  assert.deepEqual(R.find(idx, A('k3'), A('ran')).vertices, [A('k3'), T(30), A('hubw'), T(31), A('ran')], 'without a service list nothing is avoided');
  const r = R.find(idx, A('k3'), A('ran'), { hub });
  assert.deepEqual(r.viaHub, [A('hubw')]);
  assert.equal(R.find(idx, A('k3'), A('hubw'), { hub }).hops, 1, 'a service wallet may be where a route ends');
  assert.equal(R.find(idx, A('hubw'), A('ran'), { hub }).hops, 1, 'or where it starts');
});

test('find: a transaction that merges many inputs is named on the route', () => {
  const r = R.find(R.index(caseGraph()), A('m1'), A('ran'));
  assert.equal(r.hops, 1);
  assert.equal(r.steps[0].merges, true);
  assert.deepEqual(r.steps[0].flags, ['consolidation']);
  assert.equal(r.mixing.length, 1);
  assert.equal(r.steps[0].coinIn, 1000, 'the coin of the route, not the sum of the inputs');
});

test('find: a limit on the number of transactions is kept', () => {
  const idx = R.index(caseGraph());
  assert.equal(R.find(idx, A('ex'), A('ran'), { max: 1 }), null);
  assert.ok(R.find(idx, A('ex'), A('ran'), { max: 2 }));
});

test('relations: upstream, downstream, none and the reference itself, with the number of transactions', () => {
  const idx = R.index(caseGraph());
  const rel = R.relations(idx, A('ran'), [A('ex'), A('vic'), A('q1'), A('x2'), A('k2'), A('ran'), A('nobody')], { hub });
  assert.deepEqual([rel.get(A('ex')).up.hops, rel.get(A('ex')).down], [2, null]);
  assert.deepEqual([rel.get(A('vic')).up.hops, rel.get(A('vic')).down], [1, null]);
  assert.deepEqual([rel.get(A('q1')).down.hops, rel.get(A('q1')).up], [1, null]);
  assert.equal(rel.get(A('x2')).down.hops, 2);
  assert.deepEqual([rel.get(A('k2')).up, rel.get(A('k2')).down], [null, null], 'a wallet that only shares an address with the flow is not related');
  assert.equal(rel.get(A('ran')).same, true);
  assert.deepEqual([rel.get(A('nobody')).up, rel.get(A('nobody')).down], [null, null]);
});

test('relations: across a service wallet it is marked, and the service wallet itself is reached at the end', () => {
  const idx = R.index(caseGraph());
  const rel = R.relations(idx, A('ran'), [A('k3'), A('hubw')], { hub });
  assert.deepEqual([rel.get(A('k3')).up.hops, rel.get(A('k3')).up.viaHub], [2, true]);
  assert.deepEqual([rel.get(A('hubw')).up.hops, rel.get(A('hubw')).up.viaHub], [1, false]);
  const plain = R.relations(idx, A('ran'), [A('k3')]);
  assert.equal(plain.get(A('k3')).up.viaHub, false, 'with no service list nothing is a service');
});

test('relations: a transaction can be a target, and is on the way when the money passed through it', () => {
  const rel = R.relations(R.index(caseGraph()), A('ran'), [T(1), T(2), T(3), T(4), T(21), T(22)], {});
  assert.deepEqual([rel.get(T(1)).up.hops, rel.get(T(1)).down], [2, null], 'tx 1 is two transactions before ran');
  assert.deepEqual([rel.get(T(2)).up.hops, rel.get(T(2)).down], [1, null]);
  assert.deepEqual([rel.get(T(3)).down.hops, rel.get(T(3)).up], [1, null]);
  assert.equal(rel.get(T(4)).down.hops, 2);
  assert.equal(rel.get(T(21)).up.hops, 1, 'tx 21 paid ran too');
  assert.deepEqual([rel.get(T(22)).up, rel.get(T(22)).down], [null, null], 'tx 22 only paid an address ran once shared');
});

test('relations: from a transaction as the reference', () => {
  const rel = R.relations(R.index(caseGraph()), T(2), [A('vic'), A('ex'), A('q3')]);
  assert.equal(rel.get(A('vic')).up.hops, 1);
  assert.equal(rel.get(A('ex')).up.hops, 2);
  assert.equal(rel.get(A('q3')).down.hops, 2, 'tx 2 pays ran, ran pays q3 in tx 3');
});

test('openEnds forward: where it is still open, where it stopped, and what sits unspent', () => {
  const idx = R.index(caseGraph());
  const stop = (id) => (id === A('q2') ? 'Exchange X' : null);
  const o = R.openEnds(idx, A('ran'), 'next', { stop });
  assert.equal(o.dir, 'next');
  assert.deepEqual(o.ends.map((e) => [e.kind, e.address, e.amount, e.depth]), [['unchecked', addr('q3'), 80, 1], ['spent', null, null, 3]]);
  assert.equal(o.ends[0].next, tid(3), 'to follow it, tx 3 is the one to ask about');
  assert.equal(o.ends[1].next, tid(77), 'and the spender that is not loaded is the one to load');
  assert.deepEqual(o.named.map((n) => [n.label, n.amount, n.txid]), [['Exchange X', 100, tid(3)]]);
  assert.deepEqual(o.resting, { count: 1, sats: 150 });
  assert.equal(o.reached.txs, 2);
});

test('openEnds forward: without names the named wallet is an open end like the others', () => {
  const o = R.openEnds(R.index(caseGraph()), A('ran'), 'next', {});
  assert.deepEqual(o.ends.map((e) => e.amount), [100, 80, null]);
  assert.deepEqual(o.named, []);
});

test('openEnds backward: the funding transactions that are not loaded, a named wallet, and coinbase', () => {
  const g = caseGraph();
  g.addTx({ txid: tid(50), fee: 0, weight: 800, status: { confirmed: true, block_height: 1, block_time: 50 }, vin: [{ is_coinbase: true, vout: 0 }], vout: [{ scriptpubkey_address: addr('miner'), scriptpubkey_type: 'v0_p2wpkh', value: 5000 }] });
  const idx = R.index(g);
  const o = R.openEnds(idx, A('vic'), 'prev', {});
  assert.deepEqual(o.ends.map((e) => [e.kind, e.address, e.amount, e.next]), [['funder', addr('ex'), 900, tid(90)]]);
  assert.deepEqual(R.openEnds(idx, A('vic'), 'prev', { stop: (id) => (id === A('ex') ? 'Exchange' : null) }).ends, []);
  assert.equal(R.openEnds(idx, A('miner'), 'prev', {}).reached.coinbase, 1);
  const two = R.openEnds(idx, A('ran'), 'prev', {});
  assert.ok(two.ends.length >= 8, 'several branches are open behind ran: ' + two.ends.length);
});

test('openEnds: a transaction or several references can start it, and a limit on depth is kept', () => {
  const idx = R.index(caseGraph());
  assert.equal(R.openEnds(idx, T(3), 'next', {}).ends.length, R.openEnds(idx, A('ran'), 'next', {}).ends.length);
  assert.equal(R.openEnds(idx, [A('ran'), A('vic')], 'next', {}).reached.txs, 3, 'vic spends in tx 2, which leads to ran and on to tx 3 and 4');
  assert.equal(R.openEnds(idx, A('ran'), 'next', { max: 1 }).reached.txs, 1);
});

test('the index copes with a graph that has outspends but not every transaction, and with nothing at all', () => {
  const g = new Graph();
  assert.equal(R.find(R.index(g), A('a'), A('b')), null);
  assert.deepEqual(R.openEnds(R.index(g), A('a'), 'next', {}).ends, []);
  g.addTx(esplora(1, 10, [[90, 0, 'a', 100]], [['b', 90]]));
  g.addOutspends(tid(1), [{ spent: true, txid: tid(2), vin: 0, status: { confirmed: true, block_time: 20 } }]);
  const idx = R.index(g);
  assert.equal(R.find(idx, A('a'), A('b')).hops, 1);
  assert.equal(R.find(idx, A('a'), T(2)).hops, 2, 'the spender is known to exist even though it is not loaded');
});

// ---- names, service wallets, the reference ----------------------------------------------------------------
test('isHub: a service on a list or tagged as one is a hub; a ransomware or sanctions entry is not', () => {
  const g = caseGraph(), list = { [addr('ex')]: { label: 'Exchange' }, [addr('q1')]: { label: 'Ransomware: Family' }, [addr('q2')]: { label: 'Listed', sanctions: true } };
  const known = (a) => list[a] || null;
  assert.equal(R.isHub(g, known, A('ex')), true);
  assert.equal(R.isHub(g, known, A('q1')), false, 'a ransomware address is not a service');
  assert.equal(R.isHub(g, known, A('q2')), false, 'nor is a sanctions entry');
  g.nodes.get(A('vic')).tag = 'MIXER';
  assert.equal(R.isHub(g, known, A('vic')), true, 'a tag you set says it is a service');
  g.nodes.get(A('ran')).tag = 'THREAT';
  assert.equal(R.isHub(g, known, A('ran')), false);
  assert.equal(R.isHub(g, null, A('ex')), false, 'without a list nothing is known');
  assert.equal(R.isHub(g, known, T(1)), false);
});

test('nameOf: your label, then your tag, then the name on a list', () => {
  const g = caseGraph(), known = (a) => (a === addr('ex') ? { label: 'Exchange' } : null);
  assert.equal(R.nameOf(g, known, A('ex')), 'Exchange');
  g.nodes.get(A('ex')).tag = 'EXCH';
  assert.equal(R.nameOf(g, known, A('ex')), 'EXCH');
  g.nodes.get(A('ex')).label = 'Mine';
  assert.equal(R.nameOf(g, known, A('ex')), 'Mine');
  assert.equal(R.nameOf(g, known, A('vic')), null);
});

test('referenceOf: the one picked, else the first starting point, else a THREAT wallet, else the one selected vertex', () => {
  const g = caseGraph();
  assert.equal(R.referenceOf(g, { routeRef: A('vic'), trace: { seeds: [A('ran')] } }, [A('ex')]), A('vic'));
  assert.equal(R.referenceOf(g, { routeRef: 'addr:gone', trace: { seeds: ['addr:gone', A('ran')] } }, []), A('ran'), 'an id that is not in the graph is skipped');
  g.nodes.get(A('q3')).tag = 'THREAT';
  assert.equal(R.referenceOf(g, {}, []), A('q3'));
  g.nodes.get(A('q3')).tag = '';
  assert.equal(R.referenceOf(g, null, [A('ex')]), A('ex'));
  assert.equal(R.referenceOf(g, null, [A('ex'), A('vic')]), null, 'two selected is no choice');
  assert.equal(R.referenceOf(g, null, []), null);
});

// ---- hand-offs ----------------------------------------------------------------------------------------------
const services = (id) => [A('ex'), A('hubw'), A('q2')].indexOf(id) >= 0;
const svcName = (id) => (services(id) ? 'Service ' + id.slice(9, 12) : null);

test('handoffs: where money from the reference went into a service, and where a service\'s money came in, oldest first', () => {
  const rows = R.handoffs(R.index(caseGraph()), A('ran'), { hub: services, stop: svcName });
  const which = (r) => (r.txid === tid(31) ? 31 : r.txid === tid(1) ? 1 : r.txid === tid(3) ? 3 : 0);
  assert.deepEqual(rows.map((r) => [r.dir, which(r), r.amount]), [['withdrawal', 31, 290], ['withdrawal', 1, 900], ['deposit', 3, 100]]);
  const w = rows.find((r) => r.txid === tid(1)), d = rows.find((r) => r.dir === 'deposit');
  assert.deepEqual([w.service, w.wallet, w.walletAddress, w.depth], ['Service exx', A('vic'), addr('vic'), 2], 'after the withdrawal the coin sat at the victim wallet');
  assert.deepEqual([d.wallet, d.address, d.depth, d.time], [A('ran'), addr('q2'), 1, 3000], 'a deposit: the wallet before it is the one that spent');
  assert.equal(rows.find((r) => r.txid === tid(31)).wallet, A('ran'), 'a service that paid the reference directly');
});

test('handoffs: only services (a named wallet that is not a service is left out), and outputs to one service in one transaction are one row', () => {
  const g = new Graph();
  g.addTx(esplora(1, 100, [[90, 0, 'src', 1000]], [['svc', 100], ['svc2', 50], ['other', 800]]));
  const stop = (id) => (id === A('svc') || id === A('other') ? 'Name ' + id.slice(9, 12) : null);
  const rows = R.handoffs(R.index(g), A('src'), { hub: (id) => id === A('svc'), stop });
  assert.deepEqual(rows.map((r) => [r.dir, r.amount, r.outputs, r.merges]), [['deposit', 100, 1, false]]);
  g.addTx(esplora(2, 200, [[91, 0, 'src', 500]], [['svc', 40], ['svc', 60]]));
  const two = R.handoffs(R.index(g), A('src'), { hub: (id) => id === A('svc'), stop });
  assert.deepEqual(two.filter((r) => r.txid === tid(2)).map((r) => [r.amount, r.outputs]), [[100, 2]]);
  assert.deepEqual(R.handoffs(R.index(g), A('src'), { hub: () => false, stop }), [], 'with no service nothing is a hand-off');
});

test('openEnds: a named wallet reports the time, the transaction\'s size and the wallet next to it', () => {
  const o = R.openEnds(R.index(caseGraph()), A('ran'), 'next', { stop: (id) => (id === A('q2') ? 'X' : null) });
  const n = o.named[0];
  assert.deepEqual([n.label, n.time, n.nIn, n.nOut, n.wallet], ['X', 3000, 1, 3, A('ran')]);
});

// ---- following open ends, and searching from both ends ---------------------------------------------------------
test('endsSuccessors: the first level goes only along the outputs that were open; later levels are the rule as it is', () => {
  const g = new Graph();
  g.addTx(esplora(1, 100, [[90, 0, 'src', 1000]], [['a', 400], ['b', 300], ['c', 200]]));
  g.addTx(esplora(2, 200, [[1, 0, 'a', 400]], [['x', 390]]));
  g.addTx(esplora(3, 300, [[1, 1, 'b', 300]], [['y', 290]]));
  g.addOutspends(tid(1), [{ spent: true, txid: tid(2), vin: 0 }, { spent: true, txid: tid(3), vin: 0 }, { spent: false }]);
  const ends = [{ next: tid(1), edgeId: ID.edgeOut(tid(1), 1) }];
  const f = R.endsSuccessors(g, ends, 'next', { follow: 'all', perTx: 6 });
  assert.deepEqual(f(tid(1), 0).next, [tid(3)], 'only the open output (to b) is followed, not a');
  assert.deepEqual(f(tid(1), 1).next.slice().sort(), [tid(2), tid(3)].sort(), 'from the second level on nothing is held back');
  assert.deepEqual(R.endsSuccessors(g, [], 'next', { follow: 'all' })(tid(1), 0).next.slice().sort(), [tid(2), tid(3)].sort(), 'with no open end named nothing is filtered');
});

test('pickEnds: the largest first, at most the width, and a spender that is not loaded only once', () => {
  const ends = [{ next: 'a', amount: 5, edgeId: 'e1' }, { next: 'b', amount: 50, edgeId: 'e2' }, { next: 'c', amount: 20, edgeId: 'e3' }, { next: 'd', amount: null, edgeId: null }, { next: 'd', amount: null, edgeId: null }];
  assert.deepEqual(R.pickEnds(ends, 3).map((e) => e.next), ['b', 'c', 'a']);
  assert.deepEqual(R.pickEnds(ends, 10).map((e) => e.next), ['b', 'c', 'a', 'd']);
});

const { Client, Explorer } = require('../public/js/hopline-api.js');

/** Transactions 1..n in a chain: tx i pays a small amount out and passes the rest to tx i+1; the first spends `src`, the last pays `dst` with an output nobody spends. */
function chain(n) {
  const routes = {};
  for (let i = 1; i <= n; i++) {
    const prev = i === 1 ? { txid: tid(90), vout: 0, is_coinbase: false, prevout: { scriptpubkey_address: addr('src'), scriptpubkey_type: 'v0_p2wpkh', value: 10000 } }
      : { txid: tid(i - 1), vout: 1, is_coinbase: false, prevout: { scriptpubkey_address: addr('c' + (i - 1)), scriptpubkey_type: 'v0_p2wpkh', value: 10000 - (i - 1) * 100 } };
    routes['/tx/' + tid(i)] = { txid: tid(i), fee: 10, weight: 800, status: { confirmed: true, block_height: 700000 + i, block_time: 1650000000 + i * 600 }, vin: [prev],
      vout: [{ scriptpubkey_address: addr('p' + i), scriptpubkey_type: 'v0_p2wpkh', value: 50 }, { scriptpubkey_address: i === n ? addr('dst') : addr('c' + i), scriptpubkey_type: 'v0_p2wpkh', value: 10000 - i * 100 }] };
    routes['/tx/' + tid(i) + '/outspends'] = [{ spent: false }, i < n ? { spent: true, txid: tid(i + 1), vin: 0, status: { confirmed: true, block_time: 1650000000 + (i + 1) * 600 } } : { spent: false }];
  }
  return routes;
}
function fetcher(routes) {
  const f = (url) => {
    const body = routes[url.replace(/^https?:\/\/[^/]+(\/api)?/, '')];
    return Promise.resolve(body === undefined ? { ok: false, status: 404, headers: { get: () => null }, text: () => Promise.resolve('not found') }
      : { ok: true, status: 200, headers: { get: () => null }, text: () => Promise.resolve(JSON.stringify(body)) });
  };
  return f;
}
function explorer(routes) {
  const client = new Client({ base: 'https://x/api', delayMs: 0, timeoutMs: 500, retries: 0, backoffMs: 1, fetch: fetcher(routes) }), g = new Graph();
  return { g, client, ex: new Explorer(client, g) };
}

test('connect: loads from both ends until the two meet, and says what it cost', async () => {
  const { g, ex } = explorer(chain(8));
  await ex.loadTx(tid(1)); await ex.loadTx(tid(8));                                  // the two ends are loaded, with nothing between them
  assert.equal(R.find(R.index(g), A('src'), A('dst')), null);
  const r = await R.connect(ex, g, A('src'), A('dst'), { rounds: 8, width: 4 });
  assert.equal(r.reason, 'found');
  assert.equal(r.route.hops, 8);
  assert.equal(r.route.vertices[0], A('src')); assert.equal(r.route.vertices[r.route.vertices.length - 1], A('dst'));
  assert.ok(r.loaded >= 6 && r.requests >= 6 && r.rounds >= 2 && r.rounds <= 4, JSON.stringify(r));
});

test('connect: one step from each end per round, so ten transactions apart it meets in few rounds', async () => {
  const { g, ex } = explorer(chain(10));
  await ex.loadTx(tid(1)); await ex.loadTx(tid(10));
  const r = await R.connect(ex, g, A('src'), A('dst'), { rounds: 8 });
  assert.equal(r.reason, 'found');
  assert.ok(r.rounds <= 4, 'rounds: ' + r.rounds);
});

test('connect: a route that is already loaded is returned at once, with nothing loaded', async () => {
  const { g, ex, client } = explorer(chain(3));
  for (const i of [1, 2, 3]) await ex.loadTx(tid(i));
  client.resetCount();
  const r = await R.connect(ex, g, A('src'), A('dst'), {});
  assert.deepEqual([r.reason, r.rounds, r.loaded, r.requests, r.route.hops], ['found', 0, 0, 0, 3]);
});

test('connect: stops at the round limit, and says how many branches are still open on each side', async () => {
  const { g, ex } = explorer(chain(12));
  await ex.loadTx(tid(1)); await ex.loadTx(tid(12));
  const r = await R.connect(ex, g, A('src'), A('dst'), { rounds: 1 });
  assert.equal(r.reason, 'rounds'); assert.equal(r.route, null); assert.equal(r.rounds, 1);
  assert.ok(r.open.next >= 1 && r.open.prev >= 1, JSON.stringify(r.open));
});

test('connect: stops at the request limit and keeps what it loaded', async () => {
  const { g, ex, client } = explorer(chain(10));
  await ex.loadTx(tid(1)); await ex.loadTx(tid(10));
  client.resetCount(); client.maxRequests = 3;
  const r = await R.connect(ex, g, A('src'), A('dst'), { rounds: 8 });
  assert.equal(r.reason, 'cap-requests'); assert.equal(r.route, null);
  assert.ok(g.nodes.has(ID.tx(tid(2))) && g.nodes.get(ID.tx(tid(2))).loaded, 'what it got before the limit is kept');
});

test('connect: stops when nothing is left to load on either side (the two are not connected)', async () => {
  const { g, ex } = explorer(chain(3));
  await ex.loadTx(tid(1));
  const r = await R.connect(ex, g, A('src'), A('nobody'), { rounds: 8 });
  assert.equal(r.reason, 'exhausted', JSON.stringify(r)); assert.equal(r.route, null);
  assert.ok(g.nodes.get(ID.tx(tid(3))).loaded, 'it followed the only road to its end first');
});

test('connect: a named wallet ends a branch, and a route across a service wallet is marked as such', async () => {
  const { g, ex } = explorer(chain(6));
  await ex.loadTx(tid(1)); await ex.loadTx(tid(6));
  const name = (id) => (id === A('c3') ? 'Service' : null);
  const r = await R.connect(ex, g, A('src'), A('dst'), { rounds: 8, stop: name, hub: (id) => id === A('c3') });
  assert.equal(r.reason, 'found');
  assert.deepEqual(r.route.viaHub, [A('c3')], 'the coin passes through c3, a service wallet: the route says so');
  const plain = explorer(chain(6));
  await plain.ex.loadTx(tid(1)); await plain.ex.loadTx(tid(6));
  assert.equal((await R.connect(plain.ex, plain.g, A('src'), A('dst'), { rounds: 8, stop: name })).route.viaHub.length, 0, 'a name alone does not mark a route: only a service does');
});

test('trace: the reference, the hand-offs and how each side of the trail ends, as plain data', () => {
  const t = R.trace(R.index(caseGraph()), A('ran'), { hub: services, name: svcName, stop: svcName });
  assert.equal(t.reference, A('ran'));
  assert.equal(t.handoffs.length, 3);
  assert.deepEqual([t.openEnds.next.count, t.openEnds.next.unchecked, t.openEnds.next.notLoaded, t.openEnds.next.resting], [2, 1, 1, { count: 1, sats: 150 }]);
  assert.deepEqual(t.openEnds.next.named, [{ label: 'Service q2x', count: 1, sats: 100, wallets: 1, addresses: [addr('q2')] }]);
  assert.deepEqual(t.openEnds.next.rows.map((r) => [r.kind, r.amount, r.depth]), [['unchecked', 80, 1], ['spent', null, 3]]);
  assert.ok(t.openEnds.prev.count >= 1);
  assert.equal(JSON.parse(JSON.stringify(t)).handoffs.length, 3, 'plain data: it survives JSON');
});

test('trace: wallets with one name are told apart, the largest first, and a hidden one is not named', () => {
  const tag = (id) => (id === A('q2') || id === A('q3') ? 'WATCH' : null), idx = R.index(caseGraph());
  const n = R.trace(idx, A('ran'), { hub: services, name: svcName, stop: tag }).openEnds.next.named;
  assert.deepEqual(n, [{ label: 'WATCH', count: 2, sats: 180, wallets: 2, addresses: [addr('q2'), addr('q3')] }]);
  const cut = R.trace(idx, A('ran'), { hub: services, name: svcName, stop: tag, has: (id) => id !== A('q2') }).openEnds.next.named;
  assert.deepEqual(cut, [{ label: 'WATCH', count: 1, sats: 80, wallets: 1, addresses: [addr('q3')] }]);
});

test('trace: a named wallet that was paid twice is one wallet, and its coins count together for the order', () => {
  const g = new Graph();
  g.addTx(esplora(1, 1000, [[90, 0, 'p1', 1000]], [['w2', 300], ['w1', 400], ['w2', 200]]));
  const n = R.trace(R.index(g), A('p1'), { hub: () => false, name: () => null, stop: (id) => (id === A('w1') || id === A('w2') ? 'X' : null) }).openEnds.next.named;
  assert.deepEqual(n, [{ label: 'X', count: 3, sats: 900, wallets: 2, addresses: [addr('w2'), addr('w1')] }]);
});

test('trace: with `has`, only what is shown comes in, so a report cannot say more than the screen did', () => {
  const idx = R.index(caseGraph());
  const hidden = new Set([T(3), A('q3'), A('vic')]);
  const has = (id) => !hidden.has(id);
  const t = R.trace(idx, A('ran'), { hub: services, name: svcName, stop: svcName, has });
  assert.deepEqual(t.handoffs.map((r) => r.dir + ':' + r.txid.slice(0, 2)), ['withdrawal:1f', 'withdrawal:01'], 'the deposit was in the hidden transaction 3');
  assert.equal(t.handoffs.find((r) => r.txid === tid(1)).walletAddress, null, 'and the victim wallet, which is hidden, is not named');
  assert.equal(t.openEnds.next.rows.some((r) => r.address === addr('q3')), false);
  assert.equal(t.openEnds.next.resting, null, 'a count that cannot be cut to the screen is left out');
  assert.deepEqual(t.openEnds.next.named, []);
});

test('timeWindow: a route can start no earlier than the first spend of its start and end no later than the last payment to its end', () => {
  const idx = R.index(caseGraph());
  assert.deepEqual(R.timeWindow(idx, A('ex'), A('ran')), { lo: 1000, hi: 2000 }, 'ex first spends in tx 1; ran is paid last by tx 2 (the older payments to it count for less)');
  assert.deepEqual(R.timeWindow(idx, T(1), T(3)), { lo: 1000, hi: 3000 }, 'a transaction is its own time');
  assert.deepEqual(R.timeWindow(idx, A('q3'), A('ran')), { lo: null, hi: 2000 }, 'a wallet that never spent has no first spend');
  assert.deepEqual(R.timeWindow(idx, A('ex'), A('nobody')), { lo: 1000, hi: null });
});

test('pickEnds with a rank: ends that cannot fit the times wait, and a service side takes the nearest in time first', () => {
  const win = { lo: 1000, hi: 5000 };
  const fwd = [{ next: 'a', time: 6000, amount: 90 }, { next: 'b', time: 2000, amount: 70 }, { next: 'c', time: 4000, amount: 50 }, { next: 'd', time: null, amount: 5 }];
  assert.deepEqual(R.pickEnds(fwd, 10, R.endRank('next', win, false)).map((e) => e.next), ['b', 'c', 'd'], 'elsewhere the amount decides, among those that fit; the one after the end waits');
  assert.deepEqual(R.pickEnds(fwd, 10, R.endRank('next', win, true)).map((e) => e.next), ['c', 'b', 'd'], 'from a service: the nearest to the end first (4000 before 2000), unknown last');
  assert.deepEqual(R.pickEnds(fwd, 2, R.endRank('next', win, true)).map((e) => e.next), ['c', 'b']);
  const back = [{ next: 'a', time: 900, amount: 99 }, { next: 'b', time: 3000, amount: 30 }, { next: 'c', time: 1500, amount: 20 }];
  assert.deepEqual(R.pickEnds(back, 10, R.endRank('prev', win, true)).map((e) => e.next), ['c', 'b'], 'going back from a service: the nearest after the start first; one before the start cannot be on the route');
  assert.deepEqual(R.pickEnds(back, 10, R.endRank('prev', win, false)).map((e) => e.next), ['b', 'c'], 'elsewhere the largest of those that fit');
  const none = [{ next: 'x', time: 100, amount: 1 }, { next: 'y', time: 200, amount: 2 }];
  assert.deepEqual(R.pickEnds(none, 10, R.endRank('prev', win, true)).map((e) => e.next), ['y', 'x'], 'when none fits they are all kept, the nearer first: nothing is called exhausted while something is left');
  assert.deepEqual(R.pickEnds(fwd, 10, R.endRank('next', { lo: null, hi: null }, true)).map((e) => e.next), ['a', 'b', 'c', 'd'], 'with no times it is the largest first, as before');
});

/** chain(n) with an exchange wallet (dst) that 40 unrelated deposits pay as well; they are later than the chain and larger than its coins. */
function crowdedExchange(n) {
  const routes = chain(n);
  for (let j = 0; j < 40; j++) {
    const id = 100 + j, fund = 200 + j, when = 1650000000 + 200000 + j * 60;
    routes['/tx/' + tid(id)] = { txid: tid(id), fee: 10, weight: 800, status: { confirmed: true, block_height: 800000 + j, block_time: when },
      vin: [{ txid: tid(fund), vout: 0, is_coinbase: false, prevout: { scriptpubkey_address: addr('u' + j), scriptpubkey_type: 'v0_p2wpkh', value: 60000 } }],
      vout: [{ scriptpubkey_address: addr('dst'), scriptpubkey_type: 'v0_p2wpkh', value: 59900 }] };
    routes['/tx/' + tid(id) + '/outspends'] = [{ spent: false }];
    routes['/tx/' + tid(fund)] = { txid: tid(fund), fee: 10, weight: 800, status: { confirmed: true, block_height: 799000 + j, block_time: when - 600 },
      vin: [{ txid: tid(250), vout: j, is_coinbase: false, prevout: { scriptpubkey_address: addr('w' + j), scriptpubkey_type: 'v0_p2wpkh', value: 61000 } }],
      vout: [{ scriptpubkey_address: addr('u' + j), scriptpubkey_type: 'v0_p2wpkh', value: 60000 }] };
    routes['/tx/' + tid(fund) + '/outspends'] = [{ spent: true, txid: tid(id), vin: 0, status: { confirmed: true, block_time: when } }];
  }
  return routes;
}
async function crowdedSearch(opts) {
  const { g, ex } = explorer(crowdedExchange(9));
  await ex.loadTx(tid(1)); await ex.loadTx(tid(9));
  for (let j = 0; j < 40; j++) await ex.loadTx(tid(100 + j));
  return R.connect(ex, g, A('src'), A('dst'), Object.assign({ rounds: 3 }, opts));
}

test('connect: from a service wallet side the deposits nearest in time to the other end go first, so the route is found where the largest-first rule runs out of rounds', async () => {
  const wide = await crowdedSearch({});
  assert.equal(wide.reason, 'rounds', 'by amount the 40 larger deposits are followed first and the end of the chain is never reached: ' + JSON.stringify(wide));
  const near = await crowdedSearch({ hub: (id) => id === A('dst') });
  assert.equal(near.reason, 'found', JSON.stringify(near));
  assert.deepEqual([near.route.vertices[0], near.route.vertices[near.route.vertices.length - 1]], [A('src'), A('dst')]);
  assert.ok(near.rounds <= 3 && near.requests <= wide.requests, 'for no more requests: ' + near.requests + ' against ' + wide.requests);
});

test('connect: a round that changes nothing stops the search as stalled, with what could not be fetched', async () => {
  const routes = chain(5);
  delete routes['/tx/' + tid(3)]; delete routes['/tx/' + tid(2) + '/outspends'];                              // the data source cannot return transaction 3, nor say who spent the outputs of 2
  const { g, ex } = explorer(routes);
  await ex.loadTx(tid(1)); await ex.loadTx(tid(5));
  const r = await R.connect(ex, g, A('src'), A('dst'), { rounds: 8 });
  assert.equal(r.reason, 'stalled', JSON.stringify(r));
  assert.ok(r.rounds < 8, 'it did not go on asking: ' + r.rounds);
  assert.ok(r.errors.length >= 1 && r.errors.length <= 5, JSON.stringify(r.errors));
  assert.ok(g.nodes.get(ID.tx(tid(2))).loaded && g.nodes.get(ID.tx(tid(4))).loaded, 'what it could load it did');
});

test('handoffs: wallets you tagged or a list names that are not services do not end the trail, so a service behind them is still found', () => {
  const stop = (id) => (id === A('vic') ? 'VICTIM' : id === A('ran') ? 'THREAT' : svcName(id));            // a tag on the victim wallet, and a name on the reference itself
  const rows = R.handoffs(R.index(caseGraph()), A('ran'), { hub: services, stop });
  const w = rows.find((r) => r.txid === tid(1));
  assert.ok(w, 'the exchange behind the tagged victim wallet is found: ' + JSON.stringify(rows.map((r) => r.txid.slice(0, 2))));
  assert.deepEqual([w.dir, w.wallet, w.depth], ['withdrawal', A('vic'), 2], 'and the victim wallet, which was walked through, is the wallet after it');
  assert.deepEqual(R.handoffs(R.index(caseGraph()), A('ran'), { stop }), [], 'without a way to tell a service there is no hand-off');
});

/** svc2 -> lstb -> ref -> lst -> svc: two services, and a wallet a list names on each side of the reference. */
function namedGraph() {
  const g = new Graph(), st = (t) => ({ confirmed: true, block_time: t });
  g.addTx(esplora(11, 100, [[90, 0, 'svc2', 700]], [['lstb', 600]]));
  g.addTx(esplora(12, 200, [[11, 0, 'lstb', 600]], [['ref', 590]]));
  g.addTx(esplora(13, 300, [[12, 0, 'ref', 590]], [['lst', 400], ['chg', 180]]));
  g.addTx(esplora(14, 400, [[13, 0, 'lst', 400]], [['svc', 390]]));
  g.addOutspends(tid(11), [{ spent: true, txid: tid(12), vin: 0, status: st(200) }]);
  g.addOutspends(tid(12), [{ spent: true, txid: tid(13), vin: 0, status: st(300) }]);
  g.addOutspends(tid(13), [{ spent: true, txid: tid(14), vin: 0, status: st(400) }, { spent: false }]);
  g.addOutspends(tid(14), [{ spent: false }]);
  return g;
}
const isService = (id) => id === A('svc') || id === A('svc2');
const namedBy = (id) => (isService(id) ? 'Exchange' : id === A('lst') ? 'Listed ahead' : id === A('lstb') ? 'Listed behind' : null);
const listedBy = (id) => (id === A('lst') ? 'Listed ahead' : id === A('lstb') ? 'Listed behind' : null);

test('handoffs: a wallet a list names that is not a service is a row of its own, and the trail goes on through it', () => {
  const idx = R.index(namedGraph());
  const rows = R.handoffs(idx, A('ref'), { hub: isService, stop: namedBy, listed: listedBy });
  assert.deepEqual(rows.map((r) => [r.kind, r.dir, r.service, r.txid]), [
    ['service', 'withdrawal', 'Exchange', tid(11)], ['named', 'withdrawal', 'Listed behind', tid(12)], ['named', 'deposit', 'Listed ahead', tid(13)], ['service', 'deposit', 'Exchange', tid(14)]],
    'oldest first, and the services behind and beyond the listed wallets are still found');
  const ahead = rows[2];
  assert.deepEqual([ahead.address, ahead.amount, ahead.wallet, ahead.depth], [addr('lst'), 400, A('ref'), 1], 'the listed wallet is the one the coin was paid to, and the wallet before it is the reference');
  assert.equal(rows[1].amount, 600); assert.equal(rows[1].wallet, A('ref'), 'going back, the wallet after the transaction is on its way to the reference');
});

test('handoffs: without `listed` only the services are rows, as before', () => {
  const rows = R.handoffs(R.index(namedGraph()), A('ref'), { hub: isService, stop: namedBy });
  assert.deepEqual(rows.map((r) => [r.kind, r.service, r.txid]), [['service', 'Exchange', tid(11)], ['service', 'Exchange', tid(14)]]);
});

test('handoffs: your own labels and tags are not rows, only names from lists', () => {
  const rows = R.handoffs(R.index(namedGraph()), A('ref'), { hub: isService, stop: (id) => (isService(id) ? 'Exchange' : id === A('lst') ? 'VICTIM' : null), listed: () => null });
  assert.deepEqual(rows.map((r) => r.kind), ['service', 'service'], 'a wallet you tagged is walked through and says nothing');
});

test('handoffs: the reference itself is never a row, even when it is named and gets change back', () => {
  const g = new Graph();
  g.addTx(esplora(13, 300, [[12, 0, 'ref', 590]], [['lst', 400], ['ref', 180]]));                // the change goes back to the reference's own address
  g.addOutspends(tid(13), [{ spent: false }, { spent: false }]);
  const rows = R.handoffs(R.index(g), A('ref'), { hub: isService, stop: namedBy, listed: (id) => (id === A('ref') ? 'The reference' : listedBy(id)) });
  assert.deepEqual(rows.map((r) => r.service), ['Listed ahead'], 'only the other wallet: ' + JSON.stringify(rows.map((r) => r.service)));
});

test('trace: the hand-offs carry their kind, the open ends are not changed by them, and `has` cuts the named ones too', () => {
  const idx = R.index(namedGraph()), opts = { hub: isService, name: namedBy, listed: listedBy, stop: namedBy };
  const t = R.trace(idx, A('ref'), opts);
  assert.deepEqual(t.handoffs.map((r) => r.kind), ['service', 'named', 'named', 'service']);
  assert.deepEqual(t.openEnds.next.named.map((n) => n.label), ['Listed ahead'], 'the open ends still stop at the first named wallet, and count it once');
  const off = R.trace(idx, A('ref'), Object.assign({ has: (id) => id !== A('lst') }, opts));
  assert.deepEqual(off.handoffs.map((r) => r.service), ['Exchange', 'Listed behind', 'Exchange'], 'a listed wallet that is not on screen is not reported');
});

test('listedName: the name a list gives a wallet that is not a service', () => {
  const g = namedGraph();
  const list = { [addr('lst')]: { label: 'Ransomware: Acme' }, [addr('svc')]: { label: 'Binance' }, [addr('lstb')]: { label: 'SDN entry', sanctions: true }, [addr('chg')]: { label: 'Ransomware: Beta' } };
  const known = (a) => list[a] || null;
  assert.equal(R.listedName(g, known, A('lst')), 'Ransomware: Acme');
  assert.equal(R.listedName(g, known, A('lstb')), 'SDN entry', 'a sanctions entry is not a service');
  assert.equal(R.listedName(g, known, A('svc')), null, 'an exchange is a service');
  g.nodes.get(A('chg')).tag = 'EXCH';
  assert.equal(R.listedName(g, known, A('chg')), null, 'a wallet you tagged as an exchange is a service whatever the list says');
  assert.equal(R.listedName(g, known, A('ref')), null, 'no entry');
  assert.equal(R.listedName(g, known, T(11)), null, 'a transaction has no name');
  assert.equal(R.listedName(g, null, A('lst')), null, 'no list');
});

// ---- what is loaded but not on screen ----------------------------------------------------------------------
test('offscreen: how much is loaded that the canvas does not show, and what the findings hold among it', () => {
  const g = caseGraph(), an = require('../public/js/hopline-analysis.js').analyse(g, {});
  const list = { [addr('ex')]: { label: 'Exchange' }, [addr('q2')]: { label: 'Listed', sanctions: true } }, known = (a) => list[a] || null;
  const everything = new Set(g.nodes.keys()), none = R.offscreen(g, everything, an, known);
  assert.deepEqual([none.total, none.shown, none.left], [g.nodes.size, g.nodes.size, 0]);
  assert.deepEqual(none.known, [], 'nothing is left out when everything is on screen');
  const shown = new Set([A('ran'), T(2), T(3), A('q1'), 'group:not-in-the-graph']);                 // a trace shows a few vertices (and may carry a group vertex)
  const r = R.offscreen(g, shown, an, known);
  assert.equal(r.shown, 4, 'a group vertex is not in the graph and is not counted');
  assert.equal(r.left, g.nodes.size - 4);
  assert.equal(r.transactions + r.wallets + r.other, r.left);
  assert.ok(r.transactions > 0 && r.wallets > 0);
  assert.deepEqual(r.known.slice().sort(), [A('ex'), A('q2')].sort(), 'both named wallets are off screen');
  assert.equal(r.sanctions, 1);
  assert.equal(r.patterns.consolidation, 1, 'the consolidation (tx 40) is not on screen');
  assert.ok(r.clusters >= 1, 'its six wallets form a cluster that is not on screen');
  const withEx = R.offscreen(g, new Set([A('ex'), A('q2')]), an, known);
  assert.deepEqual(withEx.known, [], 'a named wallet that is on screen is not counted');
  assert.equal(R.offscreen(g, everything, null, null).left, 0, 'works without an analysis or a list');
  assert.deepEqual(R.offscreen(g, new Set(), null, null).patterns, {});
});

// ---- more than one route ------------------------------------------------------------------------
/** a pays b and c in tx 1; b -> d -> z (txs 2, 3: three transactions in all); c -> e -> f -> z (txs 4, 5, 6: four in all). */
function twoRoutes() {
  const g = new Graph();
  g.addTx(esplora(1, 1000, [[90, 0, 'a', 1000]], [['b', 400], ['c', 590]]));
  g.addTx(esplora(2, 2000, [[1, 0, 'b', 400]], [['d', 390]]));
  g.addTx(esplora(3, 3000, [[2, 0, 'd', 390]], [['z', 380]]));
  g.addTx(esplora(4, 2500, [[1, 1, 'c', 590]], [['e', 580]]));
  g.addTx(esplora(5, 3500, [[4, 0, 'e', 580]], [['f', 570]]));
  g.addTx(esplora(6, 4500, [[5, 0, 'f', 570]], [['z', 560]]));
  return g;
}

test('findMany: the shortest route first, then the next that differs in a transaction, and nothing repeated', () => {
  const idx = R.index(twoRoutes()), many = R.findMany(idx, A('a'), A('z'));
  assert.deepEqual(many.routes.map((r) => r.txs), [[T(1), T(2), T(3)], [T(1), T(4), T(5), T(6)]]);
  assert.deepEqual(many.routes.map((r) => r.hops), [3, 4]); assert.equal(many.more, false);
  assert.deepEqual(many.routes[0], R.find(idx, A('a'), A('z')), 'the first is the route find gives');
  assert.deepEqual(many.routes[1].vertices, [A('a'), T(1), A('c'), T(4), A('e'), T(5), A('f'), T(6), A('z')]);
  assert.ok(many.routes[1].edges.every((e) => idx.graph.edges.has(e)), 'every edge of the second route is in the graph');
});

test('findMany: a count limits it and says when it left some, and ten is the most', () => {
  const g = new Graph(), outs = [1, 2, 3, 4, 5, 6, 7].map((i) => ['b' + i, 100]);
  g.addTx(esplora(1, 1000, [[90, 0, 'a', 800]], outs));
  [1, 2, 3, 4, 5, 6, 7].forEach((i) => g.addTx(esplora(10 + i, 2000 + i, [[1, i - 1, 'b' + i, 100]], [['z', 90]])));
  const idx = R.index(g);
  const few = R.findMany(idx, A('a'), A('z'), { count: 3 });
  assert.equal(few.routes.length, 3); assert.equal(few.more, true, 'more were left');
  assert.equal(new Set(few.routes.map((r) => r.txs.join())).size, 3, 'all different');
  const all = R.findMany(idx, A('a'), A('z'), { count: 50 });
  assert.equal(all.routes.length, 7); assert.equal(all.more, false);
  assert.equal(R.findMany(idx, A('a'), A('z'), { count: 0 }).routes.length, 1, 'at least one');
});

test('findMany: a route across a service wallet comes after the ones that are not, even when it is shorter', () => {
  const g = new Graph();
  g.addTx(esplora(1, 1000, [[90, 0, 'a', 1000]], [['hubw', 400], ['m', 590]]));
  g.addTx(esplora(2, 2000, [[1, 0, 'hubw', 400]], [['z', 390]]));                                    // a -> hub -> z: two transactions
  g.addTx(esplora(3, 2500, [[1, 1, 'm', 590]], [['n', 580]]));
  g.addTx(esplora(4, 3500, [[3, 0, 'n', 580]], [['z', 570]]));                                       // a -> m -> n -> z: three
  const idx = R.index(g), many = R.findMany(idx, A('a'), A('z'), { hub });
  assert.deepEqual(many.routes.map((r) => r.txs), [[T(1), T(3), T(4)], [T(1), T(2)]]);
  assert.deepEqual(many.routes.map((r) => r.viaHub), [[], [A('hubw')]]);
});

test('findMany: no route is no routes, a transaction can be an end and stays on every route, and the same vertex asks nothing', () => {
  const idx = R.index(twoRoutes());
  assert.deepEqual(R.findMany(idx, A('z'), A('a')), { routes: [], more: false }, 'the money does not run backward');
  assert.deepEqual(R.findMany(idx, A('a'), A('a')), { routes: [], more: false });
  const m = R.findMany(idx, T(1), T(6));
  assert.deepEqual(m.routes.map((r) => r.txs), [[T(1), T(4), T(5), T(6)]], 'from tx 1 to tx 6 there is one way');
  const both = R.findMany(idx, T(1), A('z'));
  assert.deepEqual(both.routes.map((r) => r.txs.length), [3, 4], 'tx 1 is where both start');
});

test('find: skip leaves transactions out, and a route that needs one is not found', () => {
  const idx = R.index(twoRoutes());
  assert.deepEqual(R.find(idx, A('a'), A('z'), { skip: new Set([T(2)]) }).txs, [T(1), T(4), T(5), T(6)]);
  assert.equal(R.find(idx, A('a'), A('z'), { skip: new Set([T(2), T(5)]) }), null);
  assert.equal(R.find(idx, A('a'), A('z'), { skip: new Set([T(1)]) }), null, 'a skipped start has nothing to start from');
});

// ---- swap memos and the SWAP tag ---------------------------------------------------------------------
const memoOut = (text) => { const b = Buffer.from(text, 'utf8'); return { scriptpubkey: '6a' + b.length.toString(16).padStart(2, '0') + b.toString('hex'), scriptpubkey_type: 'op_return', value: 0 }; };
const SWAP_DEST = '0x' + '33'.repeat(20);

test('isHub: a wallet tagged SWAP is a service, so a route ends there and a hand-off is reported', () => {
  const g = new Graph();
  g.addTx(esplora(1, 1000, [[90, 0, 'src', 900]], [['vault', 500], ['back', 390]]));
  g.upsertNode({ id: A('vault'), type: 'addr', address: addr('vault'), tag: 'SWAP' });
  assert.equal(R.isHub(g, null, A('vault')), true);
  assert.equal(R.isHub(g, null, A('back')), false);
  g.upsertNode({ id: A('back'), type: 'addr', address: addr('back'), tag: 'WATCH' });
  assert.equal(R.isHub(g, null, A('back')), false, 'a tag that is not a service is not one');
});

test('handoffs: a transaction on the trail that carries a swap memo is a row of its own kind, with the memo in words and no amount', () => {
  const g = new Graph();
  g.addTx(esplora(1, 1000, [[90, 0, 'ran', 900]], [['mid', 800]]));                                // ran -> mid
  const t = esplora(2, 2000, [[1, 0, 'mid', 800]], [['vault', 500], ['back', 290]]);               // mid -> a payment to a service and the change, and a memo
  t.vout.push(memoOut('=:ETH.WBTC:' + SWAP_DEST + ':100/2/5:aff:10'));
  g.addTx(t);
  g.addOutspends(tid(1), [{ spent: true, txid: tid(2), vin: 0, status: { confirmed: true, block_time: 2000 } }]);
  g.addOutspends(tid(2), [{ spent: false }, { spent: false }, { spent: false }]);
  const rows = R.handoffs(R.index(g), A('ran'), { hub: () => false, stop: () => null });
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.kind, 'swap'); assert.equal(r.dir, 'deposit'); assert.equal(r.id, T(2)); assert.equal(r.txid, tid(2)); assert.equal(r.amount, null); assert.equal(r.time, 2000);
  assert.match(r.service, /^Swap memo: into ETH\.WBTC, paid out to 0x3333/); assert.match(r.service, /streamed in 5 parts, every 2 blocks, affiliate aff \(10 basis points\)/);
  assert.equal(r.wallet, A('mid')); assert.equal(r.depth, 2);
  assert.equal(r.memo.asset, 'ETH.WBTC');
  assert.equal(JSON.parse(JSON.stringify(rows)).length, 1, 'plain data: it survives JSON');
});

test('handoffs: no swap row for a transaction without a memo, one that is the reference itself, or one the trail does not reach', () => {
  const g = new Graph();
  const t = esplora(2, 2000, [[1, 0, 'mid', 800]], [['vault', 500], ['back', 290]]);
  t.vout.push(memoOut('=:ETH.WBTC:' + SWAP_DEST));
  g.addTx(t);
  g.addTx(esplora(5, 3000, [[91, 0, 'other', 800]], [['elsewhere', 700]]));
  const none = R.handoffs(R.index(g), A('other'), { hub: () => false, stop: () => null });
  assert.deepEqual(none, [], 'the trail from `other` never reaches the transaction with the memo');
  assert.deepEqual(R.handoffs(R.index(g), T(2), { hub: () => false, stop: () => null }), [], 'the reference is where the trail starts, not a place it meets');
});

test('handoffs: a request ID in an OP_RETURN is a swap row too, labelled as a cross-chain request', () => {
  const g = new Graph();
  g.addTx(esplora(1, 1000, [[90, 0, 'ran', 900]], [['mid', 800]]));
  const t = esplora(2, 2000, [[1, 0, 'mid', 800]], [['svc', 500], ['back', 290]]);
  t.vout.push(memoOut('0x' + 'cd'.repeat(32)));
  g.addTx(t);
  g.addOutspends(tid(1), [{ spent: true, txid: tid(2), vin: 0, status: { confirmed: true, block_time: 2000 } }]);
  const rows = R.handoffs(R.index(g), A('ran'), { hub: () => false, stop: () => null });
  assert.equal(rows.length, 1); assert.equal(rows[0].kind, 'swap'); assert.equal(rows[0].service, 'Cross-chain request: ID 0xcdcdcdcd…cdcdcd'); assert.equal(rows[0].memo.form, 'request');
});

test('handoffs: a transaction that is a hand-off to a service and also carries a request ID is one row, with the memo noted on it', () => {
  const g = new Graph();
  g.addTx(esplora(1, 1000, [[90, 0, 'ran', 900]], [['mid', 800]]));
  const t = esplora(2, 2000, [[1, 0, 'mid', 800]], [['svc', 500], ['back', 290]]);
  t.vout.push(memoOut('0x' + 'ef'.repeat(32)));
  g.addTx(t);
  g.addOutspends(tid(1), [{ spent: true, txid: tid(2), vin: 0, status: { confirmed: true, block_time: 2000 } }]);
  g.addOutspends(tid(2), [{ spent: false }, { spent: false }, { spent: false }]);
  const services = (id) => id === A('svc'), svcName = (id) => (id === A('svc') ? 'The service' : null);
  const rows = R.handoffs(R.index(g), A('ran'), { hub: services, stop: svcName });
  assert.equal(rows.length, 1, 'one transaction is one place');
  assert.equal(rows[0].kind, 'service'); assert.equal(rows[0].service, 'The service'); assert.equal(rows[0].txid, tid(2));
  assert.equal(rows[0].memo.form, 'request'); assert.equal(rows[0].memoText, 'Cross-chain request: ID 0xefefefef…efefef');
  assert.equal(rows[0].amount, 500, 'it keeps the service row\'s amount');
  const alone = R.handoffs(R.index(g), A('ran'), { hub: () => false, stop: () => null });
  assert.deepEqual(alone.map((r) => r.kind), ['swap'], 'with no service wallet the memo row stays');
});

// ---- hand-offs from several starting points ------------------------------------------------------------------
function twoStarts() {
  const g = new Graph();
  g.addTx(esplora(1, 1000, [[90, 0, 'one', 900]], [['m1', 800]]));                                   // start one pays m1 ...
  g.addTx(esplora(2, 2000, [[1, 0, 'm1', 800]], [['svc', 500], ['b1', 290]]));                        // ... which pays the service
  g.addTx(esplora(3, 1500, [[91, 0, 'two', 700]], [['m2', 600]]));                                    // start two pays m2 ...
  const t = esplora(4, 2500, [[3, 0, 'm2', 600]], [['v2', 400], ['b2', 190]]);                        // ... which pays a wallet with a memo
  t.vout.push(memoOut('=:ETH.WBTC:' + SWAP_DEST));
  g.addTx(t);
  g.addOutspends(tid(1), [{ spent: true, txid: tid(2), vin: 0, status: { confirmed: true, block_time: 2000 } }]);
  g.addOutspends(tid(3), [{ spent: true, txid: tid(4), vin: 0, status: { confirmed: true, block_time: 2500 } }]);
  g.addOutspends(tid(2), [{ spent: false }, { spent: false }]); g.addOutspends(tid(4), [{ spent: false }, { spent: false }, { spent: false }]);
  return g;
}
const svcHub = (id) => id === A('svc'), svcLabel = (id) => (id === A('svc') ? 'The service' : null);

test('handoffs: each starting point is followed on its own and every row says which one it comes from', () => {
  const g = twoStarts(), idx = R.index(g);
  const one = R.handoffs(idx, A('one'), { hub: svcHub, stop: svcLabel }), two = R.handoffs(idx, A('two'), { hub: svcHub, stop: svcLabel });
  assert.deepEqual(one.map((r) => [r.kind, r.from]), [['service', A('one')]]); assert.deepEqual(two.map((r) => [r.kind, r.from]), [['swap', A('two')]]);
  const both = R.handoffs(idx, [A('one'), A('two')], { hub: svcHub, stop: svcLabel });
  assert.deepEqual(both.map((r) => [r.kind, r.from, r.txid]), [['service', A('one'), tid(2)], ['swap', A('two'), tid(4)]], 'oldest first, each from its own start');
  assert.deepEqual(R.handoffs(idx, [A('one'), A('one')], { hub: svcHub, stop: svcLabel }).length, 1, 'a start named twice is followed once');
});

test('handoffs: a place two starting points both reach is one row, the one with the fewer steps', () => {
  const g = new Graph();
  g.addTx(esplora(1, 1000, [[90, 0, 'one', 900]], [['m', 800]]));                                      // start one -> m -> tx 2 -> service
  g.addTx(esplora(2, 2000, [[1, 0, 'm', 800]], [['svc', 700]]));
  g.addTx(esplora(3, 1500, [[91, 0, 'two', 900]], [['m3', 800]]));                                     // start two -> m3 -> tx 4 -> m -> tx 2 -> service (one step more)
  g.addTx(esplora(4, 1800, [[3, 0, 'm3', 800]], [['m', 700]]));
  g.addOutspends(tid(1), [{ spent: true, txid: tid(2), vin: 0, status: { confirmed: true, block_time: 2000 } }]);
  g.addOutspends(tid(3), [{ spent: true, txid: tid(4), vin: 0, status: { confirmed: true, block_time: 1800 } }]);
  g.addOutspends(tid(4), [{ spent: true, txid: tid(2), vin: 0, status: { confirmed: true, block_time: 2000 } }]);
  g.addOutspends(tid(2), [{ spent: false }]);
  const rows = R.handoffs(R.index(g), [A('two'), A('one')], { hub: svcHub, stop: svcLabel });
  assert.equal(rows.length, 1); assert.equal(rows[0].from, A('one'), 'start one is nearer (2 steps, not 4)'); assert.equal(rows[0].depth, 2);
});

test('startsOf: the one picked, else every starting point of the trace that is loaded, else the reference', () => {
  const g = twoStarts(), view = (o) => Object.assign({ trace: { seeds: [A('one'), A('two'), 'addr:not-loaded', A('one')] } }, o);
  assert.deepEqual(R.startsOf(g, view(), []), [A('one'), A('two')], 'every start, once, and none that is not in the graph');
  assert.deepEqual(R.startsOf(g, view({ routeRef: A('two') }), []), [A('two')], 'a pick is honoured');
  assert.deepEqual(R.startsOf(g, { trace: { seeds: [] } }, [A('m1')]), [A('m1')], 'with no trace, the reference rules: the one selected vertex');
  assert.deepEqual(R.startsOf(g, {}, []), []);
});

test('trace: the hand-offs run from every start passed, the open ends from the reference only', () => {
  const g = twoStarts(), idx = R.index(g);
  const t = R.trace(idx, A('one'), { starts: [A('one'), A('two')], hub: svcHub, name: svcLabel });
  assert.equal(t.reference, A('one')); assert.deepEqual(t.handoffs.map((r) => r.from), [A('one'), A('two')]);
  assert.deepEqual(R.trace(idx, A('one'), { hub: svcHub, name: svcLabel }).handoffs.map((r) => r.from), [A('one')], 'without starts it is the reference alone, as before');
});

test('handoffs: a Rootstock peg-in is a swap row (the money went into a bridge); a payout or a refund memo is not (the money came out of one)', () => {
  const rsk = '52534b5401' + '0e537aad84447a2c2a7590d5f2665ef5cf9b667a';
  const hexOut = (hex) => ({ scriptpubkey: '6a' + (hex.length / 2).toString(16).padStart(2, '0') + hex, scriptpubkey_type: 'op_return', value: 0 });
  function trailTo(memo) {
    const g = new Graph();
    g.addTx(esplora(1, 1000, [[90, 0, 'ran', 900]], [['mid', 800]]));
    const t = esplora(2, 2000, [[1, 0, 'mid', 800]], [['svc', 500], ['back', 290]]);
    t.vout.push(memo);
    g.addTx(t);
    g.addOutspends(tid(1), [{ spent: true, txid: tid(2), vin: 0, status: { confirmed: true, block_time: 2000 } }]);
    return R.handoffs(R.index(g), A('ran'), { hub: () => false, stop: () => null });
  }
  const peg = trailTo(hexOut(rsk));
  assert.equal(peg.length, 1); assert.equal(peg[0].kind, 'swap'); assert.equal(peg[0].memo.form, 'rootstock'); assert.match(peg[0].service, /^Rootstock peg-in: to 0x0e537aad/); assert.equal(peg[0].amount, null);
  assert.deepEqual(trailTo(memoOut('OUT:' + 'a7'.repeat(32))), [], 'a payout is money coming out of the service, not a place the trail went into it');
  assert.deepEqual(trailTo(memoOut('REFUND:' + 'a7'.repeat(32))), []);
});

test('reach: the transactions the coins of a starting point went to, forward only, and not past a service wallet', () => {
  const g = caseGraph(), idx = R.index(g);
  const ids = (set) => Array.from(set).sort();
  assert.deepEqual(ids(R.reach(idx, A('vic'), null, 60)), [T(2), T(3), T(4), T(77)].sort(), 'what vic spent, and onwards (T77 spent x2 and is not loaded): not the payment that funded vic');
  assert.deepEqual(ids(R.reach(idx, T(1), null, 60)), [T(1), T(2), T(3), T(4), T(77)].sort(), 'a transaction starts from itself');
  assert.deepEqual(ids(R.reach(idx, A('vic'), (a) => a === A('q1'), 60)), [T(2), T(3)].sort(), 'it stops at a service wallet (the hub function is given the vertex id)');
  assert.deepEqual(ids(R.reach(idx, A('nobody'), null, 60)), []);
  assert.ok(!R.reach(idx, A('ran'), null, 60).has(T(21)), 'a coin paid to ran in another transaction is not one of its spends');
});
