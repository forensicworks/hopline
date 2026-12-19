/*
 * Hopline habit base: how common a wallet habit is on the chain around the time of the transactions that carry it.
 *
 * A habit (version, locktime kind, sequence numbers, whole-number fee rate, and the first three together) is only worth something against what ordinary traffic does. On the canvas that is
 * counted over the other loaded transactions (HoplineTiming). This asks the data source for a few public blocks near the dates of the transactions and counts the same things over a sample
 * of THEIR transactions, so a similarity can be read against the chain and not only against what happens to be on the screen.
 *
 *   plan(heights)            which blocks would be read, and how many requests that is: nothing is asked
 *   measure(client, heights) read them: { asked, blocks, tally, n, at, source, requests }
 *   shareText / sampleText   the result in words: "k of n sampled transactions do the same", and what the sample was
 *
 * A MEASUREMENT, NOT A SCORE: it counts a sample of whole blocks (some pages of 25 transactions, spread through each block), so it says what ordinary traffic did around then, with the error
 * of a small sample. It sends only block heights and page numbers: no transaction id and no address from the case. The sample may contain the transactions being compared, if they sit in
 * a sampled block; that is one transaction among thousands.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./hopline-model.js'), require('./hopline-analysis.js'), require('./hopline-timing.js'));
  else root.HoplineHabitBase = factory(root.HoplineModel, root.HoplineAnalysis, root.HoplineTiming);
}(typeof self !== 'undefined' ? self : this, function (M, AN, TM) {
  'use strict';

  var BLOCKS = 3;          // blocks read: the first, the middle and the last of the blocks the transactions sit in
  var PAGES = 4;           // pages of 25 transactions read from each block, spread through it (a block's order runs from the best paying to the worst)
  var PAGE = 25;           // what the data source returns for one page
  var PAD = 6;             // when the transactions sit in fewer than BLOCKS blocks, blocks this many apart before the earliest one make up the number (they exist; the newest may not)
  var MAX_HEIGHT = 100000000;

  function fail(kind, message) { var e = new Error(message); e.kind = kind; return e; }
  function isHeight(h) { return typeof h === 'number' && isFinite(h) && Math.floor(h) === h && h > 0 && h < MAX_HEIGHT; }

  /** The blocks that would be read, ascending: the first, middle and last of the distinct heights given, made up to the number wanted with earlier blocks. [] when no height is usable. */
  function pickBlocks(heights, max) {
    max = max > 0 ? Math.min(Math.floor(max), 12) : BLOCKS;
    var d = (Array.isArray(heights) ? heights : []).filter(isHeight).filter(function (h, i, a) { return a.indexOf(h) === i; }).sort(function (a, b) { return a - b; });
    if (!d.length) return [];
    var out = [];
    if (d.length <= max) out = d.slice();
    else for (var i = 0; i < max; i++) { var h = d[Math.round(i * (d.length - 1) / (max - 1))]; if (out.indexOf(h) < 0) out.push(h); }
    for (var k = 1; out.length < max && d[0] - PAD * k > 0; k++) out.push(d[0] - PAD * k);
    return out.sort(function (a, b) { return a - b; });
  }
  /** The first transaction of each page to read from a block of txCount transactions: up to `pages` multiples of 25, spread through the block. */
  function pageStarts(txCount, pages) {
    var total = Math.ceil(Number(txCount) / PAGE);
    if (!(total >= 1) || !isFinite(total)) return [];
    var n = Math.min(pages > 0 ? Math.floor(pages) : PAGES, total), out = [];
    for (var i = 0; i < n; i++) out.push(Math.floor(i * total / n) * PAGE);
    return out;
  }
  /** What reading would cost, before anything is asked: { blocks: [heights], requests }. Two requests find a block, one more for each page. */
  function plan(heights) {
    var b = pickBlocks(heights);
    return { blocks: b, requests: b.length * (2 + PAGES) };
  }
  /** A key for a set of blocks, so that the same plan is not read twice. */
  function keyOf(heights) { return pickBlocks(heights).join(','); }

  /** Count the habits of the transactions of one page of one block into a tally (HoplineTiming's, the same one the canvas uses). A coinbase is not a wallet's and is left out. */
  function tallyOf(txs, height, into) {
    var tally = into || TM.newTally();
    (Array.isArray(txs) ? txs : []).slice(0, PAGE).forEach(function (t) {
      if (!t || typeof t !== 'object' || !Array.isArray(t.vin) || !t.vin.length || (t.vin[0] && t.vin[0].is_coinbase)) return;
      var h = M.habitsOf(t), fp = AN.fingerprint({ type: 'tx', loaded: true, version: h.version, locktime: h.locktime, seqs: h.seqs, height: height });
      if (!fp) return;
      var vsize = t.weight ? Math.ceil(t.weight / 4) : (t.size || null), rate = typeof t.fee === 'number' && vsize > 0 ? t.fee / vsize : null;     // as the model reads a fee rate
      TM.addToTally(tally, fp, rate, rate != null && Math.abs(rate - Math.round(rate)) < 0.005);
    });
    return tally;
  }

  /**
   * Read the blocks: for each, its hash, its size, and some pages of its transactions. client.get(path, asText) -> Promise (HoplineApi's client). A block that cannot be read is listed
   * with the reason and the rest are still counted; it rejects only when no block could be read, or when the person stopped it (kind 'aborted').
   * opts: { host (named in the result), blocks, pages }.
   */
  function measure(client, heights, opts) {
    opts = opts || {};
    if (!client) return Promise.reject(fail('setup', 'There is no data source to ask.'));
    var asked = pickBlocks(heights, opts.blocks), pages = opts.pages > 0 ? Math.min(Math.floor(opts.pages), 20) : PAGES;
    if (!asked.length) return Promise.reject(fail('bad', 'None of these transactions is in a block yet, so there is no block to sample around.'));
    var tally = TM.newTally(), blocks = [], requests = 0;
    function get(path, text) { requests++; return client.get(path, text); }
    function readBlock(h) {
      return get('/block-height/' + h, true).then(function (hash) {
        hash = String(hash == null ? '' : hash).trim();
        if (!/^[0-9a-fA-F]{64}$/.test(hash)) throw fail('bad', 'The data source did not name the block at height ' + h + '.');
        return get('/block/' + hash).then(function (b) {
          var count = b && Number(b.tx_count);
          if (!(count >= 1) || !isFinite(count)) throw fail('bad', 'The data source did not say how many transactions block ' + h + ' has.');
          var starts = pageStarts(count, pages);
          return Promise.all(starts.map(function (st) { return get('/block/' + hash + '/txs/' + st); })).then(function (lists) {
            var read = 0;
            lists.forEach(function (l) { tallyOf(l, h, tally); read += Array.isArray(l) ? Math.min(l.length, PAGE) : 0; });
            blocks.push({ height: h, hash: hash, time: b && typeof b.timestamp === 'number' && isFinite(b.timestamp) ? b.timestamp : null, txCount: count, pages: starts.length, read: read });
          });
        });
      }).then(null, function (e) {
        if (e && e.kind === 'aborted') throw e;
        blocks.push({ height: h, failed: String(e && e.message ? e.message : e).slice(0, 200) });
      });
    }
    return asked.reduce(function (p, h) { return p.then(function () { return readBlock(h); }); }, Promise.resolve()).then(function () {
      blocks.sort(function (a, b) { return a.height - b.height; });
      var ok = blocks.filter(function (b) { return !b.failed; });
      if (!ok.length || !tally.n) throw fail('bad', ok.length ? 'The blocks that were read had no transaction to count.' : 'No block could be read: ' + (blocks[0] && blocks[0].failed ? blocks[0].failed : 'the data source did not answer.'));
      return { asked: asked, blocks: blocks, tally: tally, n: tally.n, at: Math.floor(Date.now() / 1000), source: opts.host || '', requests: requests };
    });
  }

  // ---- in words ------------------------------------------------------------------------------------------------------------------------

  function thousands(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function day(sec) { return typeof sec === 'number' && isFinite(sec) ? new Date(sec * 1000).toISOString().slice(0, 10) : ''; }

  /** What a habit is set against on the chain: { n, k } for one of the features of the compare card (version, lock, sequence, feeRate) or for the three together ('combo', with the key), or null. */
  function baseFor(res, feature, value) {
    if (!res || !res.tally || !res.tally.n) return null;
    if (feature === 'combo') return { n: res.tally.n, k: Math.max(0, res.tally.combo[value] || 0) };
    return TM.baseOf(res.tally, feature, value);
  }
  /** "412 of 1,180 sampled transactions on the chain do the same (35%)", or that too few were sampled to say. '' without a base. */
  function shareText(res, feature, value, minBase) {
    var b = baseFor(res, feature, value); if (!b) return '';
    var min = typeof minBase === 'number' ? minBase : TM.DEFAULTS.minBase;
    if (b.n < min) return 'only ' + b.n + ' transaction' + (b.n === 1 ? '' : 's') + ' sampled on the chain, too few to say how common it is';
    return thousands(b.k) + ' of ' + thousands(b.n) + ' sampled transactions on the chain do the same (' + (b.n ? Math.round(100 * b.k / b.n) : 0) + '%)';
  }
  /** What the sample was: how many transactions, from which blocks and days, how they were picked, where and when it was read. */
  function sampleText(res) {
    if (!res || !res.blocks) return '';
    var ok = res.blocks.filter(function (b) { return !b.failed; }), bad = res.blocks.filter(function (b) { return b.failed; });
    var list = ok.map(function (b) { return thousands(b.height) + (b.time != null ? ' (' + day(b.time) + ')' : ''); });
    var text = 'Sample: ' + thousands(res.n) + ' transactions from block' + (ok.length === 1 ? ' ' : 's ') + list.join(', ') + ', pages of ' + PAGE + ' spread through each block' + (res.source ? ', read from ' + res.source : '')
             + (res.at ? ' on ' + day(res.at) : '') + '.';
    if (bad.length) text += ' ' + bad.length + (bad.length === 1 ? ' block' : ' blocks') + ' could not be read (' + bad.map(function (b) { return thousands(b.height); }).join(', ') + ').';
    return text;
  }

  return { plan: plan, pickBlocks: pickBlocks, pageStarts: pageStarts, keyOf: keyOf, tallyOf: tallyOf, measure: measure, baseFor: baseFor, shareText: shareText, sampleText: sampleText,
           BLOCKS: BLOCKS, PAGES: PAGES, PAGE: PAGE };
}));
