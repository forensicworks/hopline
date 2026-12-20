/*
 * Hopline sources: where the money that went into ONE transaction came from, as far as the loaded transactions tell.
 *
 * A deposit that sweeps hundreds of inputs (a service emptying its deposit addresses) holds a little money from the case and a lot from everybody else. `of` takes the inputs of one
 * transaction and sorts each by what the graph knows about the coin it spends, and says plainly where it knows nothing:
 *
 *   trail    the coin is one the money ledger (HoplineMoney.where) followed from the reference: all of it is money that came from the starting point, to the satoshi
 *   mixed    the coin may hold money from the reference but not all of it: the ledger carried a range through a spend that mixed it with others (`lo` to `hi`), or a coin of the reference lies
 *            further back behind a spend the ledger gave no range for (then `lo` is 0 and `hi` the whole coin: nothing is known beyond "it can")
 *   looked   the transaction that made the coin is loaded, and no coin of the reference was found behind it within `depth` steps back. This is what was looked at, not a finding that the money
 *            is from elsewhere: `openBelow` counts the coins further back whose own funding is not loaded
 *   open     the transaction that made the coin is NOT loaded: nothing is known about where it came from. NOT LOOKED AT is not the same as NOT THE CASE
 *
 * The four add up to what went into the transaction (`missing` is what a partly loaded transaction does not show). `frontier` is what looking further would load: the transactions that made the
 * coins nearest to this one that nobody has looked at, the biggest first (the coins of this transaction's own inputs when there are any, else the next step back).
 * Nothing here is a share or a score: a coin is counted, and what is known about it is said in words. Pure functions over the graph; nothing here touches the DOM or the network.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./hopline-model.js'));
  else root.HoplineSources = factory(root.HoplineModel);
}(typeof self !== 'undefined' ? self : this, function (Model) {
  'use strict';

  var ID = Model.ID;
  var DEPTH = 3;                                                          // steps back through loaded transactions that are searched for a coin of the reference
  var MAX_TX = 5000;                                                      // loaded transactions visited while searching (a bound, never a result)
  var KEEP_ROWS = 12;                                                     // rows kept per group for display (the counts are whole, `inputs` holds every input)

  function keyOf(prev) { return prev.txid + ':' + prev.vout; }

  /**
   * Where the inputs of `txid` came from. `o`: share(txid, vout) -> { lo, hi, exact } | null (HoplineMoney's result.shareOf), name(vertexId) -> a name or '' for a wallet,
   * depth (default 3), maxTx (default 5000). Returns null for a transaction that is not loaded or has no inputs to speak of (a coinbase).
   * { txid, time, total (what went in, sats), nIn (inputs the transaction has), shown (inputs the graph holds), missing { count, sats } (inputs it does not hold),
   *   trail, mixed, looked, open: { count, sats, lo, hi (mixed only), rows (the biggest KEEP_ROWS) }, inputs: every input [{ vin, id, address, amount, label, status, lo, hi, prev { txid, vout }, openBelow, reached }] biggest first,
   *   names: [{ label, count, sats }] (the wallets that have a name, biggest first), frontier: null | { level, txids, coins, sats }, further (transactions beyond the frontier that nobody looked at, a count),
   *   closes (the groups and `missing` add up to `total`), depth (steps back that were searched), cut (the search stopped at its bound of visited transactions) }
   */
  function of(graph, txid, o) {
    o = o || {};
    var tx = graph.nodes.get(ID.tx(txid));
    if (!tx || tx.type !== 'tx' || tx.loaded !== true || tx.coinbase) return null;
    var share = typeof o.share === 'function' ? o.share : function () { return null; };
    var name = typeof o.name === 'function' ? o.name : function () { return ''; };
    var depth = typeof o.depth === 'number' ? Math.max(0, o.depth) : DEPTH, maxTx = o.maxTx || MAX_TX, visited = 0, cut = false;

    function inputsOf(id) { return graph.edgesOf(id).filter(function (e) { return e.kind === 'in' && e.target === id && e.prev && e.prev.txid != null; }); }
    function loaded(t) { var n = graph.nodes.get(ID.tx(t)); return !!(n && n.type === 'tx' && n.loaded === true); }

    // What lies behind a coin whose funding transaction is loaded: look back through loaded transactions for a coin of the reference, and count what nobody has looked at.
    var levels = [];                                                       // levels[k]: Map txid -> sats of coins (k = 0: the inputs of this transaction)
    function open(level, t, sats) { while (levels.length <= level) levels.push(new Map()); levels[level].set(t, (levels[level].get(t) || 0) + sats); }
    function behind(start) {
      var seen = new Set([start]), queue = [{ t: start, level: 1 }], reached = false, openBelow = 0, k;
      for (k = 0; k < queue.length; k++) {
        var cur = queue[k];
        if (visited++ >= maxTx) { cut = true; break; }
        inputsOf(ID.tx(cur.t)).forEach(function (e) {
          var sh = share(e.prev.txid, e.prev.vout);
          if (sh && sh.hi > 0) { reached = true; return; }
          if (!loaded(e.prev.txid)) { openBelow++; open(cur.level, e.prev.txid, e.amount); return; }
          if (cur.level >= depth) return;                                  // the search goes no further back than `depth` steps
          if (!seen.has(e.prev.txid)) { seen.add(e.prev.txid); queue.push({ t: e.prev.txid, level: cur.level + 1 }); }
        });
      }
      return { reached: reached, openBelow: openBelow };
    }

    var rows = [], sum = 0;
    inputsOf(tx.id).forEach(function (e) {
      var a = graph.nodes.get(e.source), r = { vin: e.vin, id: e.source, address: a && a.address ? a.address : null, amount: e.amount, label: name(e.source) || '', status: 'open', lo: 0, hi: 0, prev: { txid: e.prev.txid, vout: e.prev.vout }, openBelow: 0, reached: false };
      var sh = share(e.prev.txid, e.prev.vout);
      if (sh && sh.exact) { r.status = 'trail'; r.lo = r.hi = e.amount; }
      else if (sh && sh.hi > 0) { r.status = 'mixed'; r.lo = Math.min(sh.lo, e.amount); r.hi = Math.min(sh.hi, e.amount); }
      else if (loaded(e.prev.txid)) {
        var b = behind(e.prev.txid);
        if (b.reached) { r.status = 'mixed'; r.lo = 0; r.hi = e.amount; r.reached = true; }
        else { r.status = 'looked'; r.openBelow = b.openBelow; }
      } else open(0, e.prev.txid, e.amount);
      sum += e.amount; rows.push(r);
    });
    rows.sort(function (a, c) { return c.amount - a.amount || a.vin - c.vin; });

    var out = { txid: txid, time: tx.time == null ? null : tx.time, total: typeof tx.valueIn === 'number' ? tx.valueIn : sum, nIn: typeof tx.nIn === 'number' ? tx.nIn : rows.length, shown: rows.length,
                missing: { count: 0, sats: 0 }, trail: group(), mixed: group(), looked: group(), open: group(), inputs: rows, names: [], frontier: null, further: 0, closes: false, cut: cut, depth: depth };
    function group() { return { count: 0, sats: 0, lo: 0, hi: 0, rows: [] }; }
    var named = new Map();
    rows.forEach(function (r) {
      var g = out[r.status]; g.count++; g.sats += r.amount; g.lo += r.lo; g.hi += r.hi;
      if (g.rows.length < KEEP_ROWS) g.rows.push(r);
      if (r.label) { var w = named.get(r.label); if (!w) named.set(r.label, w = { label: r.label, count: 0, sats: 0 }); w.count++; w.sats += r.amount; }
    });
    out.names = Array.from(named.values()).sort(function (a, c) { return c.sats - a.sats || (a.label < c.label ? -1 : a.label > c.label ? 1 : 0); });
    out.missing.count = Math.max(0, out.nIn - rows.length); out.missing.sats = Math.max(0, out.total - sum);
    out.closes = out.trail.sats + out.mixed.sats + out.looked.sats + out.open.sats + out.missing.sats === out.total;

    var first = null, farther = 0;
    levels.forEach(function (m, k) {
      if (!m.size) return;
      if (first === null) {
        first = k;
        var list = Array.from(m.entries()).sort(function (a, c) { return c[1] - a[1] || (a[0] < c[0] ? -1 : 1); });
        out.frontier = { level: k, txids: list.map(function (x) { return x[0]; }), coins: list.length, sats: list.reduce(function (t, x) { return t + x[1]; }, 0) };
      } else farther += m.size;
    });
    out.further = farther;
    return out;
  }

  function btc(sats) { var s = (Math.abs(sats) / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, ''); return (sats < 0 ? '-' : '') + s; }
  function utc(sec) { return typeof sec === 'number' && isFinite(sec) ? new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'unconfirmed'; }
  function shortId(s, n) { s = String(s); return s.length > n * 2 + 1 ? s.slice(0, n) + '…' + s.slice(-4) : s; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }
  function range(lo, hi) { return lo === hi ? btc(hi) : btc(lo) + ' to ' + btc(hi); }

  /** One line per group, in words: what is known and what is not. */
  function lines(res) {
    var out = [];
    if (res.trail.count) out.push('From the starting point: ' + plural(res.trail.count, 'input') + ', ' + btc(res.trail.sats) + ' BTC (all of each coin).');
    if (res.mixed.count) out.push('May include money from the starting point: ' + plural(res.mixed.count, 'input') + ', ' + btc(res.mixed.sats) + ' BTC in all, of which ' + range(res.mixed.lo, res.mixed.hi) + ' BTC can be the starting point\'s.');
    if (res.looked.count) out.push('Looked at, no coin of the starting point found within ' + plural(res.depth, 'step') + ' back: ' + plural(res.looked.count, 'input') + ', ' + btc(res.looked.sats) + ' BTC.');
    if (res.open.count) out.push('Not looked at yet: ' + plural(res.open.count, 'input') + ', ' + btc(res.open.sats) + ' BTC. Nothing is known about where these came from; that is not the same as "not from the case".');
    if (res.missing.count || res.missing.sats) out.push('Not in this graph: ' + plural(res.missing.count, 'input') + (res.missing.sats ? ', ' + btc(res.missing.sats) + ' BTC' : '') + ' (the transaction is only partly loaded).');
    return out;
  }

  /** The sorted inputs as text, for copying: a header, the groups, then a table of every input. */
  function text(res, o) {
    o = o || {};
    var head = 'Transaction ' + res.txid + ' (' + utc(res.time) + '): ' + plural(res.nIn, 'input') + ', ' + btc(res.total) + ' BTC went in.';
    var rows = res.inputs.map(function (r) {
      return [r.vin, r.status, btc(r.amount), btc(r.lo), btc(r.hi), r.address || '', r.label, r.prev.txid + ':' + r.prev.vout].join('\t');
    });
    return [head].concat(lines(res), [res.closes ? 'The groups add up to what went in.' : 'The groups do not add up to what went in.'],
      ['', ['input', 'status', 'BTC', 'least BTC from the starting point', 'most BTC from the starting point', 'wallet', 'name', 'coin'].join('\t')], rows).join('\n');
  }

  function cell(v) {
    var s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;                                // a cell that starts like a formula is read as text
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  /** One row per input, for a spreadsheet. Amounts in satoshis. */
  function csv(res) {
    var head = ['transaction', 'input', 'status', 'amount_sat', 'least_from_start_sat', 'most_from_start_sat', 'wallet', 'name', 'funding_txid', 'funding_vout', 'coins_behind_not_looked_at'];
    var rows = res.inputs.map(function (r) { return [res.txid, r.vin, r.status, r.amount, r.lo, r.hi, r.address || '', r.label, r.prev.txid, r.prev.vout, r.openBelow].map(cell).join(','); });
    return [head.join(',')].concat(rows).join('\r\n') + '\r\n';
  }

  return { of: of, lines: lines, text: text, csv: csv, btc: btc, utc: utc, shortId: shortId, DEPTH: DEPTH, KEEP_ROWS: KEEP_ROWS };
}));
