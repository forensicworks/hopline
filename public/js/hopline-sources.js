/*
 * Hopline sources: where the money that went into ONE transaction came from, as far as the loaded transactions tell.
 *
 * A deposit that sweeps hundreds of inputs (a service emptying its deposit addresses) holds a little money from the case and a lot from everybody else. `of` takes the inputs of one
 * transaction and sorts each by what the graph knows about the coin it spends, and says plainly where it knows nothing:
 *
 *   trail    the coin is one the money ledger (HoplineMoney.where) followed from the reference: all of it is money that came from the starting point, to the satoshi. So is a coin made by a
 *            transaction whose every input is such a coin (or made in turn by one), within `depth` steps: the ledger stops at a wallet with a name and does not follow what that wallet spent,
 *            but a transaction that took in nothing else made nothing else (`via` marks these)
 *   mixed    the coin may hold money from the reference but not all of it: the ledger carried a range through a spend that mixed it with others (`lo` to `hi`), or a coin of the reference lies
 *            further back behind a spend the ledger gave no range for (then `lo` is 0 and `hi` the whole coin: nothing is known beyond "it can")
 *   looked   the transaction that made the coin is loaded, and no coin of the reference was found behind it within `depth` steps back. This is what was looked at, not a finding that the money
 *            is from elsewhere: `openBelow` counts the coins further back whose own funding is not loaded, and `deeper` marks an input whose search stopped at `depth` (or at the bound of
 *            visited transactions) while loaded transactions still lay further back, so it did not reach the end of what is loaded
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
  // Steps back through loaded transactions that are searched for a coin of the reference. The ledger stops at a wallet with a name, so a coin made past one is found only by going back to the coin
  // before it, and a chain of transactions between the two can be long: at 3 steps a deposit 8 transactions from the starting point read "looked at, none found" for money that was the starting point's
  // (it was found from 6 steps on). What is searched is only what is loaded, and MAX_TX bounds the work, so the depth is generous; an input where it still stops short says so (`deeper`).
  var DEPTH = 12;
  var MAX_TX = 5000;                                                      // loaded transactions visited while searching (a bound, never a result)
  var KEEP_ROWS = 12;                                                     // rows kept per group for display (the counts are whole, `inputs` holds every input)

  function keyOf(prev) { return prev.txid + ':' + prev.vout; }

  /**
   * Where the inputs of `txid` came from. `o`: share(txid, vout) -> { lo, hi, exact } | null (HoplineMoney's result.shareOf), name(vertexId) -> a name or '' for a wallet,
   * depth (default 3), maxTx (default 5000). Returns null for a transaction that is not loaded or has no inputs to speak of (a coinbase).
   * { txid, time, total (what went in, sats), nIn (inputs the transaction has), shown (inputs the graph holds), missing { count, sats } (inputs it does not hold),
   *   trail, mixed, looked, open: { count, sats, lo, hi (mixed only), via (trail only: made only of the reference's coins past a wallet the ledger did not follow), deeper (looked only: inputs whose search stopped
   *   short of the end of what is loaded), rows (the biggest KEEP_ROWS) },
   *   inputs: every input [{ vin, id, address, amount, label, status, lo, hi, prev { txid, vout }, openBelow, reached, via, deeper }] biggest first,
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
    function over() { if (visited++ >= maxTx) { cut = true; return true; } return false; }                  // the bound on loaded transactions visited while searching

    function inputsOf(id) { return graph.edgesOf(id).filter(function (e) { return e.kind === 'in' && e.target === id && e.prev && e.prev.txid != null; }); }
    function loaded(t) { var n = graph.nodes.get(ID.tx(t)); return !!(n && n.type === 'tx' && n.loaded === true); }

    // What lies behind a coin whose funding transaction is loaded: look back through loaded transactions for a coin of the reference, and count what nobody has looked at.
    var openCoins = new Map();                                             // coin -> { txid (the transaction that made it), sats, level (steps back from this transaction: 0 = one of its own inputs) }, each coin once, at its nearest
    function open(level, e) {
      var k = keyOf(e.prev), was = openCoins.get(k);
      if (!was) openCoins.set(k, { txid: e.prev.txid, sats: e.amount, level: level });
      else if (level < was.level) was.level = level;
    }
    function behind(start) {
      var seen = new Set([start]), queue = [{ t: start, level: 1 }], reached = false, openBelow = 0, deeper = false, k;
      for (k = 0; k < queue.length; k++) {
        var cur = queue[k];
        if (over()) { deeper = true; break; }                              // the bound on visited transactions: what is left in the queue was not searched
        inputsOf(ID.tx(cur.t)).forEach(function (e) {
          var sh = share(e.prev.txid, e.prev.vout);
          if (sh && sh.hi > 0) { reached = true; return; }
          if (!loaded(e.prev.txid)) { openBelow++; open(cur.level, e); return; }
          if (cur.level >= depth) { if (!seen.has(e.prev.txid) && inputsOf(ID.tx(e.prev.txid)).length) deeper = true; return; }       // the search goes no further back than `depth` steps: say when a loaded transaction (with inputs of its own) lies beyond
          if (!seen.has(e.prev.txid)) { seen.add(e.prev.txid); queue.push({ t: e.prev.txid, level: cur.level + 1 }); }
        });
      }
      return { reached: reached, openBelow: openBelow, deeper: deeper };
    }

    // A loaded transaction made only of the reference's money: it holds every input it has (their amounts add up to what it took in) and each is a coin the ledger followed, or was made by such a transaction.
    var pureMemo = new Map();
    function pure(t, level) {
      if (pureMemo.has(t)) return pureMemo.get(t);
      var n = graph.nodes.get(ID.tx(t)), ins = inputsOf(ID.tx(t)), sum = 0, ok = !!n && n.loaded === true && ins.length > 0 && ins.length === n.nIn;                  // a coinbase has no inputs that name a coin
      ins.forEach(function (e) {
        if (!ok) return;
        sum += e.amount;
        var sh = share(e.prev.txid, e.prev.vout);
        if (sh && sh.exact) return;
        if (sh || level >= depth || over() || !pure(e.prev.txid, level + 1)) ok = false;                  // a range is not all of the coin; a transaction that is not loaded is not pure
      });
      if (ok && typeof n.valueIn === 'number' && n.valueIn !== sum) ok = false;
      pureMemo.set(t, ok);
      return ok;
    }

    var rows = [], sum = 0;
    inputsOf(tx.id).forEach(function (e) {
      var a = graph.nodes.get(e.source), r = { vin: e.vin, id: e.source, address: a && a.address ? a.address : null, amount: e.amount, label: name(e.source) || '', status: 'open', lo: 0, hi: 0, prev: { txid: e.prev.txid, vout: e.prev.vout }, openBelow: 0, reached: false, via: false, deeper: false };
      var sh = share(e.prev.txid, e.prev.vout);
      if (sh && sh.exact) { r.status = 'trail'; r.lo = r.hi = e.amount; }
      else if (sh && sh.hi > 0) { r.status = 'mixed'; r.lo = Math.min(sh.lo, e.amount); r.hi = Math.min(sh.hi, e.amount); }
      else if (loaded(e.prev.txid)) {
        if (pure(e.prev.txid, 1)) { r.status = 'trail'; r.lo = r.hi = e.amount; r.via = true; }
        else {
          var b = behind(e.prev.txid);
          if (b.reached) { r.status = 'mixed'; r.lo = 0; r.hi = e.amount; r.reached = true; }
          else { r.status = 'looked'; r.openBelow = b.openBelow; r.deeper = b.deeper; }
        }
      } else open(0, e);
      sum += e.amount; rows.push(r);
    });
    rows.sort(function (a, c) { return c.amount - a.amount || a.vin - c.vin; });

    var out = { txid: txid, time: tx.time == null ? null : tx.time, total: typeof tx.valueIn === 'number' ? tx.valueIn : sum, nIn: typeof tx.nIn === 'number' ? tx.nIn : rows.length, shown: rows.length,
                missing: { count: 0, sats: 0 }, trail: group(), mixed: group(), looked: group(), open: group(), inputs: rows, names: [], frontier: null, further: 0, closes: false, cut: cut, depth: depth };
    function group() { return { count: 0, sats: 0, lo: 0, hi: 0, via: 0, deeper: 0, rows: [] }; }
    var named = new Map();
    rows.forEach(function (r) {
      var g = out[r.status]; g.count++; g.sats += r.amount; g.lo += r.lo; g.hi += r.hi; if (r.via) g.via++; if (r.deeper) g.deeper++;
      if (g.rows.length < KEEP_ROWS) g.rows.push(r);
      if (r.label) { var w = named.get(r.label); if (!w) named.set(r.label, w = { label: r.label, count: 0, sats: 0 }); w.count++; w.sats += r.amount; }
    });
    out.names = Array.from(named.values()).sort(function (a, c) { return c.sats - a.sats || (a.label < c.label ? -1 : a.label > c.label ? 1 : 0); });
    out.missing.count = Math.max(0, out.nIn - rows.length); out.missing.sats = Math.max(0, out.total - sum);
    out.closes = out.trail.sats + out.mixed.sats + out.looked.sats + out.open.sats + out.missing.sats === out.total;

    // what looking further would load: the transactions that made the coins nearest to this one that nobody has looked at (the biggest coins first); the others are only counted
    var near = null, byTx = new Map(), farther = new Set();
    openCoins.forEach(function (c) { if (near === null || c.level < near) near = c.level; });
    openCoins.forEach(function (c) {
      if (c.level !== near) { farther.add(c.txid); return; }
      var w = byTx.get(c.txid); if (!w) byTx.set(c.txid, w = { txid: c.txid, sats: 0, coins: 0 }); w.sats += c.sats; w.coins++;
    });
    if (near !== null) {
      var list = Array.from(byTx.values()).sort(function (a, c) { return c.sats - a.sats || (a.txid < c.txid ? -1 : a.txid > c.txid ? 1 : 0); });
      out.frontier = { level: near, txids: list.map(function (x) { return x.txid; }), coins: list.reduce(function (t, x) { return t + x.coins; }, 0), sats: list.reduce(function (t, x) { return t + x.sats; }, 0) };
    }
    byTx.forEach(function (w, t) { farther.delete(t); });                                           // a transaction that is in the frontier is not one "further back" as well
    out.further = farther.size;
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
    if (res.trail.count) out.push('From the starting point: ' + plural(res.trail.count, 'input') + ', ' + btc(res.trail.sats) + ' BTC (all of each coin)' + (res.trail.via ? '; ' + res.trail.via + ' of them made only of its coins by transactions the ledger did not follow (past a wallet with a name)' : '') + '.');
    if (res.mixed.count) out.push('May include money from the starting point: ' + plural(res.mixed.count, 'input') + ', ' + btc(res.mixed.sats) + ' BTC in all, of which ' + range(res.mixed.lo, res.mixed.hi) + ' BTC can be the starting point\'s.');
    if (res.looked.count) out.push('Looked at, no coin of the starting point found within ' + plural(res.depth, 'step') + ' back: ' + plural(res.looked.count, 'input') + ', ' + btc(res.looked.sats) + ' BTC.'
      + (res.looked.deeper ? ' For ' + res.looked.deeper + ' of them the loaded transactions go on further back than that: the search stopped there, not at the end of what is loaded.' : ''));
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
    var head = ['transaction', 'input', 'status', 'amount_sat', 'least_from_start_sat', 'most_from_start_sat', 'wallet', 'name', 'funding_txid', 'funding_vout', 'coins_behind_not_looked_at', 'made_only_of_start_coins', 'loaded_further_back_than_searched'];
    var rows = res.inputs.map(function (r) { return [res.txid, r.vin, r.status, r.amount, r.lo, r.hi, r.address || '', r.label, r.prev.txid, r.prev.vout, r.openBelow, r.via ? 1 : 0, r.deeper ? 1 : 0].map(cell).join(','); });
    return [head.join(',')].concat(rows).join('\r\n') + '\r\n';
  }

  var KEYS = ['trail', 'mixed', 'looked', 'open'];
  /**
   * The result in the plain shape a report keeps and embeds: the whole count and amount of each group with its biggest `o.top` inputs (3), the wallets that have a name (the biggest 6, the rest counted),
   * and what looking further would load (how many transactions, not which). Every input is not kept: the counts are whole and a reader who needs each one has the workspace and the sources command.
   */
  function forReport(res, o) {
    var top = o && typeof o.top === 'number' ? Math.max(0, o.top) : 3, out = { txid: res.txid, time: res.time, total: res.total, nIn: res.nIn, shown: res.shown, missing: { count: res.missing.count, sats: res.missing.sats },
                                                                          names: res.names.slice(0, 6), namesMore: Math.max(0, res.names.length - 6), further: res.further, depth: res.depth, cut: res.cut, closes: res.closes,
                                                                          frontier: res.frontier ? { level: res.frontier.level, txs: res.frontier.txids.length, coins: res.frontier.coins, sats: res.frontier.sats } : null };
    KEYS.forEach(function (k) {
      var g = res[k];
      out[k] = { count: g.count, sats: g.sats, lo: g.lo, hi: g.hi, via: g.via, top: res.inputs.filter(function (r) { return r.status === k; }).slice(0, top).map(function (r) { return { address: r.address || '', amount: r.amount, label: r.label || '', lo: r.lo, hi: r.hi, via: !!r.via }; }) };
    });
    out.looked.deeper = res.looked.deeper;                                                           // of the inputs looked at, how many had loaded transactions further back than the search went
    return out;
  }

  var DEPOSITS = 12;                                                      // deposits a report lists (the count of the rest is kept)
  /**
   * Where the money of each deposit came from, for a report. `handoffs` are the rows of a trace ({ dir, txid, service }); those that put money into a wallet (`dir` is 'deposit') are taken, each
   * transaction once, in the order given (oldest first), at most `o.limit` (12) of them, and each is sorted over `graph` with `ledger` (the result of HoplineMoney.where) and measured from `starts` (vertex ids).
   * A transaction that is the only starting point is left out (measured from itself it says nothing), and so is one that is not loaded or has nothing to sort. `o.name(id)` names a wallet and
   * `o.startName(id)` a starting point; `o.next` keeps the ids of that many of the transactions a further look would load, the biggest coins first (`next`; a report does not ask for them). null when there is none; else { starts: [names], items: [forReport(...) with `service`], more (deposits past the limit) }.
   */
  function forDeposits(graph, ledger, starts, handoffs, o) {
    o = o || {};
    var limit = typeof o.limit === 'number' ? o.limit : DEPOSITS, seen = new Set(), items = [], found = 0, startName = typeof o.startName === 'function' ? o.startName : function (id) { return id; };
    (handoffs || []).forEach(function (h) {
      if (!h || h.dir !== 'deposit' || !h.txid || seen.has(h.txid)) return;
      seen.add(h.txid);
      if (starts.length === 1 && starts[0] === ID.tx(h.txid)) return;
      var r = of(graph, h.txid, { share: ledger.shareOf, name: o.name, depth: o.depth });
      if (!r || !r.shown) return;
      found++;
      if (items.length < limit) { var f = forReport(r); f.service = h.service || ''; if (o.next > 0) f.next = r.frontier ? r.frontier.txids.slice(0, o.next) : []; items.push(f); }
    });
    return items.length ? { starts: starts.map(startName), items: items, more: found - items.length } : null;
  }

  return { of: of, lines: lines, text: text, csv: csv, forReport: forReport, forDeposits: forDeposits, btc: btc, utc: utc, shortId: shortId, DEPTH: DEPTH, KEEP_ROWS: KEEP_ROWS };
}));
