/*
 * Hopline money: where the money that reached some wallets is now, with every satoshi accounted for.
 *
 * It follows COINS, not addresses: the coins that were paid to the starting wallets (or the outputs of a starting transaction) are followed to the transaction that spent each of them,
 * and the outputs of that transaction are followed in turn, as far as the loaded transactions go. Each coin ends in one of these places:
 *   resting     an unspent output (as of the time its spends were read)
 *   unchecked   an output whose spend status was never read: it may or may not still be there
 *   movedOn     spent by a transaction that is not loaded: the trail is open there
 *   named       paid to a wallet that has a name that ends a trail (an exchange, a service): `opts.stop(vertexId)` says which
 *   mixed       a transaction that spent some of these coins together with coins that are not from them: nothing is guessed about its outputs; the trail stops and says how much of each went in
 *   gap         outputs of a loaded transaction that the graph does not hold (a transaction that is only partly loaded)
 * and the fees of the transactions that were followed. The numbers are exact integers of satoshis and are added up: `closes` says whether what was received equals what is accounted for.
 * With `opts.through` the trail is also carried past the mixed spends as a BRACKET (`beyond`): for each coin the least and the most of it that can be trail money, from what went in on each
 * side and nothing else (no rule splits mixed coins, so none is used). A coin that is all trail money has a bracket of one number; where much came in from others the bracket is wide, and says so.
 * Pure functions over the graph; nothing here touches the DOM or the network.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./hopline-model.js'));
  else root.HoplineMoney = factory(root.HoplineModel);
}(typeof self !== 'undefined' ? self : this, function (Model) {
  'use strict';

  var ID = Model.ID;
  var MAX_COINS = 20000;

  function coinKey(txid, vout) { return txid + ':' + vout; }

  /**
   * Where the money that reached `refIds` (wallet ids, or a transaction id: its outputs) is now.
   * opts: { stop(vertexId) -> a name or null: a wallet with a name ends a trail (a starting wallet never does), max (coins followed, default 20000),
   *         through (also bracket the trail past the mixed spends), mix(txid) -> true for a CoinJoin-like transaction: no bracket is carried through one }
   * Returns { refs, received, coins, truncated, resting, unchecked, movedOn, named, mixed, gap, fees, txs, sum, off, closes }, where resting, unchecked, movedOn and named are
   * { count, sats, rows } with rows [{ id (the wallet), address, amount, txid, vout, readAt (when the spends of the transaction were read, or null), label (named), next (movedOn: the transaction to load) }]
   * largest first; mixed is { count, sats (what went in from these coins), foreign (what went in from others), rows: [{ txid, trailIn, foreign, time }] }; gap is { count, sats, rows: [{ txid, sats }] };
   * fees is the sum of the fees of the transactions followed and txs their number; followed lists their ids (the moves of whoever held the money, in the order they were reached).
   * beyond is null unless opts.through and there was a mixed spend; then { trail (what went into the mixed spends), txs, followed, truncated, fees: { lo, hi }, resting, unchecked, movedOn, named, gap, stopped }
   * where each place is { count, lo, hi (at most `trail` in all), rows: [{ id, address, amount (the coin), lo, hi, txid, vout, readAt, label (named), next (movedOn) }] } largest `hi` first, and stopped holds the
   * CoinJoin-like transactions the bracket was not carried through ({ txid, lo, hi }: what could have gone in).
   */
  function where(graph, refIds, opts) {
    opts = opts || {};
    var stop = opts.stop, max = opts.max || MAX_COINS;
    var refs = new Set((Array.isArray(refIds) ? refIds : [refIds]).filter(function (id) { return typeof id === 'string' && graph.nodes.has(id); }));
    var coins = new Map(), pending = [], seeds = [], candidates = new Map(), expanded = new Set(), truncated = false, shareMap = null;
    var out = { refs: Array.from(refs), received: 0, coins: 0, truncated: false, resting: bucket(), unchecked: bucket(), movedOn: bucket(), named: bucket(),
                mixed: { count: 0, sats: 0, foreign: 0, rows: [] }, gap: { count: 0, sats: 0, rows: [] }, fees: 0, txs: 0, followed: [], sum: 0, off: 0, closes: true, beyond: null };
    function bucket() { return { count: 0, sats: 0, rows: [] }; }

    function outEdges(txId) { return graph.edgesOf(txId).filter(function (e) { return e.kind === 'out' && e.source === txId; }); }
    function inEdges(txId) { return graph.edgesOf(txId).filter(function (e) { return e.kind === 'in' && e.target === txId; }); }
    function readAt(txid) { var n = graph.nodes.get(ID.tx(txid)); return n && n.spendsCheckedAt != null ? n.spendsCheckedAt : null; }
    function addCoin(e) {
      var k = coinKey(e.txid, e.vout);
      if (coins.has(k)) return;
      if (coins.size >= max) { truncated = true; return; }
      coins.set(k, e); pending.push(e);
    }

    refs.forEach(function (id) {
      var n = graph.nodes.get(id);
      (n.type === 'tx' ? outEdges(id) : graph.edgesOf(id).filter(function (e) { return e.kind === 'out' && e.target === id; })).forEach(function (e) { seeds.push(e); addCoin(e); });
    });

    function row(e, extra) {
      var t = graph.nodes.get(e.target), r = { id: e.target, address: t && t.address ? t.address : null, amount: e.amount, txid: e.txid, vout: e.vout, readAt: readAt(e.txid) };
      if (extra) Object.keys(extra).forEach(function (k) { r[k] = extra[k]; });
      return r;
    }
    function put(b, r) { b.count++; b.sats += r.amount; b.rows.push(r); }

    /** What becomes of one coin: { at: 'gap' | 'named' (label) | 'resting' | 'spent' (txid: a loaded transaction spent it) | 'movedOn' (next: a transaction that is not loaded) | 'unchecked' }. */
    function place(e) {
      var target = graph.nodes.get(e.target);
      if (!target || target.type !== 'addr') return { at: 'gap' };                                    // data and outputs with no address: counted apart
      var label = !refs.has(e.target) && stop ? stop(e.target) : null;
      if (label) return { at: 'named', label: label };
      if (e.spent === false) return { at: 'resting' };
      if (e.spent === true && e.spentBy && e.spentBy.txid) {
        var s = graph.nodes.get(ID.tx(e.spentBy.txid));
        return s && s.loaded === true ? { at: 'spent', txid: s.txid } : { at: 'movedOn', next: e.spentBy.txid };
      }
      return { at: 'unchecked' };
    }

    /** Where one coin ends, or which transaction spent it (a candidate to follow). */
    function classify(e) {
      var p = place(e);
      if (p.at === 'gap') put(out.gap, { txid: e.txid, vout: e.vout, sats: e.amount, amount: e.amount });
      else if (p.at === 'named') put(out.named, row(e, { label: p.label }));
      else if (p.at === 'resting') put(out.resting, row(e));
      else if (p.at === 'spent') { var set = candidates.get(p.txid); if (!set) candidates.set(p.txid, set = new Set()); set.add(coinKey(e.txid, e.vout)); }
      else if (p.at === 'movedOn') put(out.movedOn, row(e, { next: p.next }));
      else put(out.unchecked, row(e));
    }

    /** What went into a transaction from the coins followed so far, and what went in from others. */
    function inputsOf(txid, via) {
      var s = graph.nodes.get(ID.tx(txid)), keys = new Set(via), trailIn = 0, loadedIn = 0, byKey = new Map();
      inEdges(ID.tx(txid)).forEach(function (e) { loadedIn += e.amount; if (e.prev && e.prev.txid != null) byKey.set(coinKey(e.prev.txid, e.prev.vout), e.amount); });
      keys.forEach(function (k) { trailIn += byKey.has(k) ? byKey.get(k) : (coins.get(k) ? coins.get(k).amount : 0); });
      coins.forEach(function (e, k) { if (!keys.has(k) && byKey.has(k)) { keys.add(k); trailIn += byKey.get(k); } });         // coins that arrived by another branch
      var total = s && typeof s.valueIn === 'number' ? s.valueIn : loadedIn;
      return { trailIn: trailIn, foreign: Math.max(0, total - trailIn), total: total, node: s };
    }

    function expand(txid, inp) {
      var s = inp.node, txId = ID.tx(txid), seen = 0;
      expanded.add(txid); out.txs++; out.followed.push(txid);
      out.fees += typeof s.fee === 'number' ? s.fee : Math.max(0, (s.valueIn || 0) - (s.valueOut || 0));
      outEdges(txId).forEach(function (e) { seen += e.amount; addCoin(e); });
      var missing = (s.valueOut || 0) - seen;
      if (missing > 0) { out.gap.count++; out.gap.sats += missing; out.gap.rows.push({ txid: txid, sats: missing, amount: missing }); }
    }

    var guard = 0, progress;
    do {
      while (pending.length) classify(pending.pop());
      progress = false;
      Array.from(candidates.keys()).forEach(function (txid) {
        if (expanded.has(txid)) return;
        var inp = inputsOf(txid, candidates.get(txid));
        if (inp.foreign === 0 && inp.node) { expand(txid, inp); progress = true; }
      });
    } while ((progress || pending.length) && ++guard < 100000);

    candidates.forEach(function (via, txid) {                                                       // spent together with coins from elsewhere: nothing is guessed about what came out
      if (expanded.has(txid)) return;
      var inp = inputsOf(txid, via), n = inp.node || {};
      out.mixed.count++; out.mixed.sats += inp.trailIn; out.mixed.foreign += inp.foreign; out.mixed.rows.push({ txid: txid, trailIn: inp.trailIn, foreign: inp.foreign, time: n.time == null ? null : n.time });
    });

    // what was received from outside: the coins paid to the starting wallets by a transaction that is not itself followed (a transaction that passed change back is part of the trail, and one that was mixed is counted as mixed)
    seeds.forEach(function (e) { if (!expanded.has(e.txid) && !out.mixed.rows.some(function (m) { return m.txid === e.txid; })) out.received += e.amount; });
    [out.resting, out.unchecked, out.movedOn, out.named].forEach(function (b) { b.rows.sort(function (a, c) { return c.amount - a.amount || (a.txid < c.txid ? -1 : 1); }); });
    out.mixed.rows.sort(function (a, c) { return c.trailIn - a.trailIn; }); out.gap.rows.sort(function (a, c) { return c.sats - a.sats; });
    out.coins = coins.size; out.truncated = truncated;
    out.sum = out.resting.sats + out.unchecked.sats + out.movedOn.sats + out.named.sats + out.mixed.sats + out.gap.sats + out.fees;
    out.off = out.received - out.sum;
    out.closes = !truncated && out.off === 0;

    /**
     * Past the mixed spends: what the trail can still be, as a bracket. Nothing is guessed. A transaction that spent trail coins together with others took in T of them and F of the others
     * (T and F are themselves brackets after an earlier mixed spend). Whatever else is true, an output of `a` satoshis holds at most all of T (so at most min(a, T)) and at least what is
     * left of it when every satoshi from others (at most F) sits in it (so at least a - F, never below 0). The fee is one more output of the same transaction. The bracket is carried
     * through every later transaction the same way, in the order the coins went, and ends where a coin ends in the exact ledger (resting, not checked, moved on, named). It is wide where much
     * came in from others, and says so; it is not a share (no rule splits mixed coins: this one just says what cannot be otherwise).
     */
    function through() {
      var mixTx = typeof opts.mix === 'function' ? opts.mix : null, shares = new Map();
      shareMap = shares;
      function rb() { return { count: 0, lo: 0, hi: 0, rows: [] }; }
      var b = { trail: out.mixed.sats, txs: 0, followed: [], resting: rb(), unchecked: rb(), movedOn: rb(), named: rb(), gap: rb(), stopped: rb(), fees: { lo: 0, hi: 0 }, truncated: false };
      coins.forEach(function (e, k) { shares.set(k, { lo: e.amount, hi: e.amount }); });           // what is certain: the coins of the exact ledger are all trail money
      function rput(bucket, r) { bucket.count++; bucket.lo += r.lo; bucket.hi += r.hi; bucket.rows.push(r); }
      // every loaded transaction that the coins of a mixed spend can reach, then the order they were made in (a transaction after the ones that fed it)
      var inSet = new Set(), queue = [];
      out.mixed.rows.forEach(function (m) { inSet.add(m.txid); queue.push(m.txid); });
      while (queue.length) {
        var cur = queue.pop();
        if (mixTx && mixTx(cur)) continue;
        outEdges(ID.tx(cur)).forEach(function (e) { var p = place(e); if (p.at === 'spent' && !inSet.has(p.txid) && !expanded.has(p.txid)) { inSet.add(p.txid); queue.push(p.txid); } });
      }
      var waiting = new Map(), kids = new Map(), ready = [];
      inSet.forEach(function (t) {
        var parents = new Set();
        inEdges(ID.tx(t)).forEach(function (e) { if (e.prev && e.prev.txid != null && inSet.has(e.prev.txid)) parents.add(e.prev.txid); });
        waiting.set(t, parents.size);
        parents.forEach(function (p) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(t); });
        if (!parents.size) ready.push(t);
      });
      function lowOf(a, fMax) { return Math.max(0, a - fMax); }
      function follow(txid) {
        var s = graph.nodes.get(ID.tx(txid)); if (!s) return;
        var tLo = 0, tHi = 0, loadedIn = 0;
        inEdges(ID.tx(txid)).forEach(function (e) {
          loadedIn += e.amount;
          var sh = e.prev && e.prev.txid != null ? shares.get(coinKey(e.prev.txid, e.prev.vout)) : null;
          if (sh) { tLo += sh.lo; tHi += sh.hi; }
        });
        tHi = Math.min(tHi, b.trail);                                                                 // however the coins were split, all of them together are no more than went into the mixed spends
        if (tHi <= 0) return;                                                                         // none of the trail coins went into this one
        var total = typeof s.valueIn === 'number' ? s.valueIn : loadedIn, fMax = Math.max(0, total - tLo);
        if (mixTx && mixTx(txid)) { rput(b.stopped, { txid: txid, lo: tLo, hi: tHi, amount: tHi, time: s.time == null ? null : s.time }); return; }       // a CoinJoin-like spend: no bracket is carried through it
        if (shares.size >= max) { b.truncated = true; return; }
        b.txs++; b.followed.push(txid);
        var fee = typeof s.fee === 'number' ? s.fee : Math.max(0, (s.valueIn || 0) - (s.valueOut || 0)), seen = 0;
        b.fees.lo += lowOf(fee, fMax); b.fees.hi += Math.min(fee, tHi);
        outEdges(ID.tx(txid)).forEach(function (e) {
          seen += e.amount;
          var sh = { lo: lowOf(e.amount, fMax), hi: Math.min(e.amount, tHi) };
          if (sh.hi <= 0) return;
          if (shares.size >= max) { b.truncated = true; return; }
          shares.set(coinKey(e.txid, e.vout), sh);
          var p = place(e), r;
          if (p.at === 'spent') return;                                                               // the transaction that spent it takes it from here
          if (p.at === 'gap') { rput(b.gap, { txid: e.txid, vout: e.vout, sats: e.amount, amount: e.amount, lo: sh.lo, hi: sh.hi }); return; }
          r = row(e, { lo: sh.lo, hi: sh.hi });
          if (p.at === 'named') { r.label = p.label; rput(b.named, r); } else if (p.at === 'resting') rput(b.resting, r);
          else if (p.at === 'movedOn') { r.next = p.next; rput(b.movedOn, r); } else rput(b.unchecked, r);
        });
        var missing = (s.valueOut || 0) - seen;
        if (missing > 0) rput(b.gap, { txid: txid, sats: missing, amount: missing, lo: lowOf(missing, fMax), hi: Math.min(missing, tHi) });
      }
      var guardT = 0;
      while (ready.length && ++guardT < 1000000) {
        var t = ready.shift();
        follow(t);
        (kids.get(t) || []).forEach(function (c) { waiting.set(c, waiting.get(c) - 1); if (waiting.get(c) === 0) ready.push(c); });
      }
      var places = ['resting', 'unchecked', 'movedOn', 'named', 'gap', 'stopped'];
      // All the trail money ends somewhere: in a coin, in a fee, or in a transaction the bracket was not carried through. So a coin holds at least what is left of the trail when everything else
      // holds as much as it can, and the same for a wallet or a place (byWallet does it for a wallet from `hiTotal`). This is the same fact seen from the other side, and it needs the run to be whole.
      var hiAll = b.fees.hi; places.forEach(function (k) { hiAll += b[k].hi; });
      b.hiTotal = b.truncated ? null : hiAll;                                                        // null when the run was cut: the places are then not all of the trail
      if (!b.truncated && hiAll >= b.trail) places.forEach(function (k) {
        b[k].rows.forEach(function (r) { r.lo = Math.max(r.lo, Math.min(r.hi, b.trail - (hiAll - r.hi))); });
        b[k].lo = Math.max(b[k].rows.reduce(function (t, r) { return t + r.lo; }, 0), Math.min(b[k].hi, b.trail - (hiAll - b[k].hi)));
        b.fees.lo = Math.max(b.fees.lo, Math.min(b.fees.hi, b.trail - (hiAll - b.fees.hi)));
      });
      places.forEach(function (k) {
        b[k].rows.sort(function (a, c) { return c.hi - a.hi || c.lo - a.lo || (a.txid < c.txid ? -1 : a.txid > c.txid ? 1 : 0); });
        b[k].hi = Math.min(b[k].hi, b.trail);                                                         // together they cannot hold more than went into the mixed spends
        b[k].lo = Math.min(b[k].lo, b[k].hi);
      });
      b.fees.hi = Math.min(b.fees.hi, b.trail);
      return b;
    }
    out.beyond = opts.through && out.mixed.count ? through() : null;
    /** How much of one coin is money that came from the reference: { lo, hi, exact } (exact: a coin the ledger followed, all of it), a range past a mixed spend (opts.through), or null. Not part of the result's data (it is a function). */
    Object.defineProperty(out, 'shareOf', { enumerable: false, value: function (txid, vout) {
      var k = coinKey(txid, vout), c = coins.get(k), sh = shareMap && shareMap.get(k);
      if (c) return { lo: c.amount, hi: c.amount, exact: true };
      return sh && sh.hi > 0 ? { lo: sh.lo, hi: sh.hi, exact: false } : null;
    } });
    return out;
  }

  /** Rows of one bucket grouped by wallet, largest first: [{ id, address, amount, count, txids, readAt (the oldest) }]; rows past a mixed spend (lo, hi) add lo and hi and sort by hi: `cap` is what went into the mixed spends (a wallet holds no more) and `total` the sum of every place's most, which lifts a wallet's least to what is left when everything else holds as much as it can. */
  function byWallet(rows, cap, total) {
    var by = new Map();
    (rows || []).forEach(function (r) {
      var w = by.get(r.id); if (!w) by.set(r.id, w = { id: r.id, address: r.address, amount: 0, count: 0, txids: [], readAt: null, label: r.label || '' });
      w.amount += r.amount; w.count++; if (w.txids.indexOf(r.txid) < 0) w.txids.push(r.txid);
      if (typeof r.lo === 'number') { w.lo = (w.lo || 0) + r.lo; w.hi = (w.hi || 0) + r.hi; }                    // rows past a mixed spend carry a bracket: the least and the most of the coin that can be trail money
      if (r.readAt != null && (w.readAt == null || r.readAt < w.readAt)) w.readAt = r.readAt;
    });
    by.forEach(function (w) {
      if (typeof w.hi !== 'number') return;
      if (typeof cap === 'number' && typeof total === 'number' && total >= cap) w.lo = Math.max(w.lo, Math.min(w.hi, cap - (total - w.hi)));       // what is left of the trail when everything else holds as much as it can
      if (typeof cap === 'number') { w.hi = Math.min(w.hi, cap); w.lo = Math.min(w.lo, w.hi); }                                   // a wallet cannot hold more of the trail than went into the mixed spends
    });
    return Array.from(by.values()).sort(function (a, b) { return (typeof b.hi === 'number' ? b.hi - a.hi : b.amount - a.amount) || b.amount - a.amount || (a.id < b.id ? -1 : 1); });
  }

  /** The transactions whose spends have to be read to settle the coins of these rows (unchecked ones, and resting ones to see that they still rest): unique txids. */
  function txidsOf(rows) { var seen = {}, list = []; (rows || []).forEach(function (r) { if (!seen[r.txid]) { seen[r.txid] = 1; list.push(r.txid); } }); return list; }

  return { where: where, byWallet: byWallet, txidsOf: txidsOf, MAX_COINS: MAX_COINS };
}));
