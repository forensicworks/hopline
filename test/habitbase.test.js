'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Graph } = require('../public/js/hopline-model.js');
const TM = require('../public/js/hopline-timing.js');
const HB = require('../public/js/hopline-habitbase.js');

const H = 700000;
const hash = (h) => h.toString(16).padStart(64, '0');
const tid = (n) => n.toString(16).padStart(64, '0');
const adr = (name) => 'bc1q' + name.padEnd(20, 'x');
// An Esplora-shaped transaction with the habits that matter here: version, locktime, the sequence of its one input, its fee (200 vB, so a fee of 400 is 2.00 sat/vB).
function tx(n, o) {
  o = o || {};
  return { txid: tid(n), version: o.version == null ? 2 : o.version, locktime: o.locktime == null ? 0 : o.locktime, fee: o.fee == null ? 400 : o.fee, weight: 800,
           status: { confirmed: true, block_height: o.height || H, block_time: 1650000000 },
           vin: [{ txid: tid(5000 + n), vout: 0, sequence: o.seq == null ? 4294967293 : o.seq, is_coinbase: !!o.coinbase, prevout: { scriptpubkey_address: adr('p' + n), scriptpubkey_type: 'v0_p2wpkh', value: 50000 } }],
           vout: [{ scriptpubkey_address: adr('q' + n), scriptpubkey_type: 'v0_p2wpkh', value: 49000 }] };
}
// A stand-in data source: block h has `count` transactions, the page at start s holds `pages(h, s)`; every path asked is written down.
function source(opts) {
  opts = opts || {};
  const asked = [];
  const client = {
    get(path, text) {
      asked.push(path);
      if (opts.abort) return Promise.reject(Object.assign(new Error('stopped'), { kind: 'aborted' }));
      let m = /^\/block-height\/(\d+)$/.exec(path);
      if (m) return opts.noHeight && opts.noHeight.includes(+m[1]) ? Promise.reject(Object.assign(new Error('HTTP 404'), { kind: 'http' })) : Promise.resolve(opts.badHash ? 'not a hash' : hash(+m[1]));
      m = /^\/block\/([0-9a-f]{64})$/.exec(path);
      if (m) return Promise.resolve(opts.noCount ? {} : { tx_count: opts.count || 3000, timestamp: 1650000000 + (parseInt(m[1], 16) - H) * 600 });
      m = /^\/block\/([0-9a-f]{64})\/txs\/(\d+)$/.exec(path);
      if (m) return Promise.resolve(opts.page ? opts.page(parseInt(m[1], 16), +m[2]) : []);
      return Promise.reject(new Error('unexpected ' + path));
    }
  };
  return { client, asked };
}

test('pickBlocks: the first, the middle and the last of the blocks the transactions sit in, made up with earlier blocks when there are fewer than three', () => {
  assert.deepEqual(HB.pickBlocks([H + 900, H, H + 100, H + 400, H + 101, H + 5, H]), [H, H + 101, H + 900], 'six distinct heights: the first, the one at the middle of the list, the last');
  assert.deepEqual(HB.pickBlocks([H, H + 50, H + 100]), [H, H + 50, H + 100]);
  assert.deepEqual(HB.pickBlocks([H]), [H - 12, H - 6, H], 'one block: it and two before it');
  assert.deepEqual(HB.pickBlocks([H + 10, H]), [H - 6, H, H + 10], 'two: both, and one before the earlier');
  assert.deepEqual(HB.pickBlocks([4]), [4], 'no block below the first');
  assert.deepEqual(HB.pickBlocks([NaN, -1, 'x', 5.5, null, 0, 1e12, undefined]), []);
  assert.deepEqual(HB.pickBlocks('nonsense'), []);
  assert.deepEqual(HB.pickBlocks(Array.from({ length: 20 }, (_, i) => H + i * 10), 5), [H, H + 50, H + 100, H + 140, H + 190], 'five of twenty, evenly');
});

test('pageStarts: pages of 25 spread through the block, each inside it', () => {
  assert.deepEqual(HB.pageStarts(3000, 4), [0, 750, 1500, 2250]);
  assert.deepEqual(HB.pageStarts(60, 4), [0, 25, 50], 'a small block: every page');
  assert.deepEqual(HB.pageStarts(1, 4), [0]);
  assert.deepEqual([HB.pageStarts(0, 4), HB.pageStarts(NaN, 4), HB.pageStarts(-5, 4), HB.pageStarts('x', 4)], [[], [], [], []]);
  for (const n of [1, 24, 25, 26, 99, 100, 101, 2999, 3000, 3001, 4500]) {
    const s = HB.pageStarts(n, 4);
    assert.ok(s.length >= 1 && s.length <= 4 && s.every((v, i) => v % 25 === 0 && v < n && (i === 0 || v > s[i - 1])), 'n=' + n + ' ' + s);
  }
});

test('plan: what would be asked, and how much of it, before anything is', () => {
  assert.deepEqual(HB.plan([H]), { blocks: [H - 12, H - 6, H], requests: 18 });
  assert.deepEqual(HB.plan([]), { blocks: [], requests: 0 });
  assert.equal(HB.keyOf([H, H + 200, H + 100, H]), HB.keyOf([H + 100, H + 200, H]), 'the same blocks, the same key');
  assert.notEqual(HB.keyOf([H]), HB.keyOf([H + 1]));
});

test('tallyOf counts what the canvas counts: the same habits, the same fee-rate test, a coinbase and a broken entry left out', () => {
  const txs = [tx(1), tx(2), tx(3, { version: 1, seq: 4294967295 }), tx(4, { locktime: H - 2 }), tx(5, { fee: 450 }), tx(6, { seq: 4294967294, fee: 1000 }), tx(7, { coinbase: true })];
  const g = new Graph(); txs.forEach((t) => g.addTx(t));
  const canvas = TM.canvasTally(g), sample = HB.tallyOf(txs.concat([null, 7, 'x', {}, { vin: [] }, { vin: [{}], version: 'two' }]), H);
  assert.deepEqual(sample, canvas, 'the same tally the canvas gives for the same transactions');
  assert.equal(sample.n, 6);
  assert.equal(sample.fee.n, 6);
  assert.equal(sample.fee.whole, 5, 'a fee of 450 sat on 200 vB (2.25 sat/vB) is not whole, the five others are');
  const into = HB.tallyOf([tx(1)], H); HB.tallyOf([tx(2)], H, into);
  assert.equal(into.n, 2, 'pages add up into one tally');
  assert.equal(HB.tallyOf(Array.from({ length: 40 }, (_, i) => tx(i)), H).n, 25, 'a page holds 25: more than that is not read');
});

test('measure: asks only for block heights, hashes and pages, in order, and counts what comes back', async () => {
  const mix = (h, start) => Array.from({ length: 25 }, (_, i) => tx(start + i + (h % 1000) * 10, i % 5 === 0 ? { version: 1, seq: 4294967295, height: h } : { height: h }));
  const s = source({ page: mix });
  const r = await HB.measure(s.client, [H], { host: 'mempool.example' });
  assert.deepEqual(r.asked, [H - 12, H - 6, H]);
  assert.equal(r.requests, 18); assert.equal(s.asked.length, 18);
  assert.deepEqual(s.asked.slice(0, 6), ['/block-height/' + (H - 12), '/block/' + hash(H - 12), '/block/' + hash(H - 12) + '/txs/0', '/block/' + hash(H - 12) + '/txs/750', '/block/' + hash(H - 12) + '/txs/1500', '/block/' + hash(H - 12) + '/txs/2250']);
  assert.ok(s.asked.every((p) => /^\/block(-height)?\/[0-9a-f]+(\/txs\/\d+)?$/.test(p)), 'nothing but heights, block hashes and page numbers: ' + s.asked.join(' '));
  assert.equal(r.n, 300); assert.equal(r.tally.combo['v2|none|seq:fffffffd'], 240); assert.equal(r.tally.combo['v1|none|seq:ffffffff'], 60);
  assert.deepEqual(r.blocks.map((b) => [b.height, b.txCount, b.pages, b.read]), [[H - 12, 3000, 4, 100], [H - 6, 3000, 4, 100], [H, 3000, 4, 100]]);
  assert.equal(r.source, 'mempool.example'); assert.ok(r.at > 1.7e9);
});

test('measure: a block that cannot be read is listed with the reason and the rest are counted; none readable is an error; stopping is not swallowed', async () => {
  const page = (h, start) => Array.from({ length: 25 }, (_, i) => tx(start + i, { height: h }));
  const part = await HB.measure(source({ page, noHeight: [H - 6] }).client, [H]);
  assert.equal(part.blocks.length, 3); assert.equal(part.n, 200);
  assert.match(part.blocks.find((b) => b.height === H - 6).failed, /404/);
  assert.match(HB.sampleText(part), /1 block could not be read \(699,994\)\./);
  await assert.rejects(HB.measure(source({ badHash: true, page }).client, [H]), (e) => e.kind === 'bad' && /did not name the block/.test(e.message));
  await assert.rejects(HB.measure(source({ noCount: true, page }).client, [H]), (e) => e.kind === 'bad' && /did not say how many/.test(e.message));
  await assert.rejects(HB.measure(source({ page: () => 'not a list' }).client, [H]), (e) => e.kind === 'bad' && /no transaction to count/.test(e.message));
  await assert.rejects(HB.measure(source({ abort: true }).client, [H]), (e) => e.kind === 'aborted');
  await assert.rejects(HB.measure(null, [H]), (e) => e.kind === 'setup');
  await assert.rejects(HB.measure(source().client, []), (e) => e.kind === 'bad' && /block yet/.test(e.message));
  await assert.rejects(HB.measure(source().client, ['x', null]), (e) => e.kind === 'bad');
});

test('shareText: k of n in words, too few to say when the sample is small, nothing when there is nothing', () => {
  const txs = [].concat(Array.from({ length: 12 }, (_, i) => tx(i)), Array.from({ length: 8 }, (_, i) => tx(20 + i, { version: 1, seq: 4294967295, fee: 450 })));
  const res = { tally: HB.tallyOf(txs, H), blocks: [], n: 20 };
  assert.equal(HB.shareText(res, 'version', 'v2'), '12 of 20 sampled transactions on the chain do the same (60%)');
  assert.equal(HB.shareText(res, 'lock', 'none'), '20 of 20 sampled transactions on the chain do the same (100%)');
  assert.equal(HB.shareText(res, 'sequence', 'ffffffff'), '8 of 20 sampled transactions on the chain do the same (40%)');
  assert.equal(HB.shareText(res, 'combo', 'v2|none|seq:fffffffd'), '12 of 20 sampled transactions on the chain do the same (60%)');
  assert.equal(HB.shareText(res, 'combo', 'v9|none|seq:00'), '0 of 20 sampled transactions on the chain do the same (0%)', 'a combination nobody uses is a count of none, not a missing answer');
  assert.equal(HB.shareText(res, 'feeRate', 'whole numbers'), '12 of 20 sampled transactions on the chain do the same (60%)');
  assert.equal(HB.shareText(res, 'feeRate', 'fractions'), '8 of 20 sampled transactions on the chain do the same (40%)');
  assert.equal(HB.shareText({ tally: HB.tallyOf(txs.slice(0, 4), H) }, 'version', 'v2'), 'only 4 transactions sampled on the chain, too few to say how common it is');
  assert.equal(HB.shareText({ tally: HB.tallyOf(txs.slice(0, 10), H) }, 'version', 'v2'), '10 of 10 sampled transactions on the chain do the same (100%)', 'ten is enough: the least that is enough is the least, not one more');
  assert.equal(HB.shareText({ tally: HB.tallyOf(txs.slice(0, 9), H) }, 'version', 'v2'), 'only 9 transactions sampled on the chain, too few to say how common it is');
  assert.equal(HB.shareText({ tally: HB.tallyOf(txs.slice(0, 1), H) }, 'version', 'v2'), 'only 1 transaction sampled on the chain, too few to say how common it is');
  assert.equal(HB.shareText({ tally: HB.tallyOf([].concat(txs.slice(0, 8), txs.slice(12, 16)), H) }, 'version', 'v2'), '8 of 12 sampled transactions on the chain do the same (67%)', 'rounded, not cut off');
  assert.equal(HB.shareText(null, 'version', 'v2'), '');
  assert.equal(HB.shareText({ tally: HB.tallyOf([], H) }, 'version', 'v2'), '');
  assert.equal(HB.shareText(res, 'shape', 'x'), '', 'a feature the sample does not count');
  assert.equal(HB.shareText({ tally: HB.tallyOf(txs.slice(0, 6), H) }, 'version', 'v2', 5), '6 of 6 sampled transactions on the chain do the same (100%)', 'the least that is enough can be set');
});

test('sampleText: how many, from which blocks and days, how they were picked, where and when', () => {
  const res = { n: 1180, source: 'mempool.example', at: 1766102400, blocks: [{ height: 700010, time: 1650000000, txCount: 3000 }, { height: 700200, time: 1650100000 }, { height: 700390, failed: 'HTTP 404' }] };
  assert.equal(HB.sampleText(res), 'Sample: 1,180 transactions from blocks 700,010 (2022-04-15), 700,200 (2022-04-16), pages of 25 spread through each block, read from mempool.example on 2025-12-19. 1 block could not be read (700,390).');
  assert.equal(HB.sampleText({ n: 100, blocks: [{ height: 5, time: null }] }), 'Sample: 100 transactions from block 5, pages of 25 spread through each block.');
  assert.equal(HB.sampleText(null), '');
});
