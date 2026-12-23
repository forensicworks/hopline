/*
 * Hopline "What's new": what a workspace holds now that an earlier state of it did not.
 *
 * The earlier state is a SNAPSHOT: a compact record of a graph taken before an update from the chain or before a file was merged in, or made from an older workspace file that
 * is compared with the one open. `compare` sets it against the graph as it is now and sorts what is new by what it means for a case:
 *
 *   moved      a new transaction that spends from a wallet that was already here. Those that spend coins the earlier state knew to be UNSPENT (money that was resting and moved), and those from the
 *              wallets you tag THREAT, WATCH or VICTIM or start a trace from, come first
 *   paid       a new transaction that only pays a wallet that was already here (nothing that was here was spent in it)
 *   other      any other new transaction (the funding of inputs that were followed backward, for instance)
 *   spentOut   coins that were not known to be spent and now are, by a transaction that is not new here (not loaded, or loaded before its spends were read)
 *   holds      wallets that are new and hold coins the graph knows to be unspent
 *   confirmed  transactions that were unconfirmed
 *   times      transactions that now have a first-seen time from a service
 *   named      wallets whose tag or label is new or differs
 *
 * It says what CHANGED in what is loaded, not what is true of the chain: a wallet that is not shown as spent may be spent where nobody asked, and a transaction that is "new" may
 * be old on the chain and only new to this canvas. Nothing here is a finding, and nothing here guesses who is behind a transaction.
 *
 * A transaction counts as new when it is loaded now and was not loaded in the snapshot. Pure functions over graphs; nothing here touches the DOM or the network.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./hopline-model.js'));
  else root.HoplineWhatsNew = factory(root.HoplineModel);
}(typeof self !== 'undefined' ? self : this, function (Model) {
  'use strict';

  var TRACKED_TAGS = { THREAT: true, WATCH: true, VICTIM: true };       // the tags a person gives the wallets of a case
  var KEEP_TO = 20;                                                     // outputs kept on a row (the biggest): a batch payment has hundreds
  var NAMED_MAX = 200;                                                  // rows of changed names kept (the count is always whole)

  /** A record of a graph to compare with later. `o.at` is when it was made (ms, or null), `o.label` says what it is (shown to the person), `o.firstSeen(node)` says whether a transaction has a first-seen time. */
  function snapshot(graph, o) {
    o = o || {};
    var tx = new Map(), addr = new Map(), outs = new Map(), seen = o.firstSeen || null;
    graph.nodes.forEach(function (n) {
      if (n.type === 'tx') tx.set(n.id, { loaded: n.loaded === true, confirmed: n.confirmed === true ? 1 : n.confirmed === false ? 0 : -1, seen: seen ? seen(n) != null : false });
      else if (n.type === 'addr') addr.set(n.id, { tag: n.tag || '', label: n.label || '' });
    });
    graph.edges.forEach(function (e) { if (e.kind === 'out') outs.set(e.id, e.spent === true ? 2 : e.spent === false ? 1 : 0); });    // 0 not known, 1 known unspent, 2 spent
    return { label: String(o.label || ''), at: typeof o.at === 'number' ? o.at : null, nodes: graph.nodes.size, edges: graph.edges.size, tx: tx, addr: addr, outs: outs };
  }

  function priority(r) { return r.tracked || r.restingCoins > 0 ? 1 : 0; }            // what to read first: a wallet of the case, or money that was resting and moved
  function byTimeThen(a, b) { return (a.time || 0) - (b.time || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); }

  /** What is new in `graph` since `snap`. `o`: name(id) the name of a wallet ('' if none), hub(id) whether it is a service wallet, tracked(id) whether it is one of the case's, starts (ids of the starting points), firstSeen(node). */
  function compare(snap, graph, o) {
    o = o || {};
    var name = o.name || function () { return ''; }, hub = o.hub || function () { return false; }, seen = o.firstSeen || null, starts = new Set(o.starts || []);
    function tagOf(id) { var n = graph.nodes.get(id); return n && n.type === 'addr' ? n.tag || '' : ''; }
    function tracked(id) { return starts.has(id) || !!TRACKED_TAGS[tagOf(id)] || !!(o.tracked && o.tracked(id)); }

    var newTx = [], newAddr = [], common = 0, isNew = new Set();
    graph.nodes.forEach(function (n) {
      if (n.type === 'tx') {
        var was = snap.tx.get(n.id);
        if (n.loaded === true && !(was && was.loaded)) { newTx.push(n.id); isNew.add(n.id); }
        if (was) common++;
      } else if (n.type === 'addr') {
        if (!snap.addr.has(n.id)) newAddr.push(n.id); else common++;
      }
    });
    var gone = 0; snap.tx.forEach(function (v, id) { if (!graph.nodes.has(id)) gone++; }); snap.addr.forEach(function (v, id) { if (!graph.nodes.has(id)) gone++; });

    var res = { baseline: { label: snap.label, at: snap.at, nodes: snap.nodes, edges: snap.edges }, now: { nodes: graph.nodes.size, edges: graph.edges.size },
                common: common, gone: gone, moved: [], paid: [], other: [], spentOut: [], holds: [], confirmed: [], times: [], named: [], namedMore: 0 };

    // each new transaction, by what it did to the wallets that were already here
    var spentBy = new Map();                                              // id of a new transaction -> { resting: coins the earlier state knew to be unspent, unknown: coins it did not know either way, restingAmount }
    var spentOutRows = new Map();                                         // txid of a spender that is not new -> row
    graph.edges.forEach(function (e) {
      if (e.kind !== 'out' || e.spent !== true) return;
      var was = snap.outs.get(e.id);
      if (was === undefined || was === 2) return;                         // the coin was not here, or was known to be spent already
      var by = e.spentBy && e.spentBy.txid, sid = by ? 'tx:' + by : null;
      if (sid && isNew.has(sid)) {
        var sb = spentBy.get(sid); if (!sb) { sb = { resting: 0, unknown: 0, restingAmount: 0 }; spentBy.set(sid, sb); }
        if (was === 1) { sb.resting++; sb.restingAmount += e.amount || 0; } else sb.unknown++;
        return;
      }
      var row = spentOutRows.get(by || e.id);
      if (!row) { row = { id: sid, txid: by || '', loaded: !!(sid && graph.nodes.get(sid) && graph.nodes.get(sid).loaded), time: e.spentBy && e.spentBy.time != null ? e.spentBy.time : null, wallets: [], amount: 0, coins: 0, restingCoins: 0 }; spentOutRows.set(by || e.id, row); }
      row.coins++; row.amount += e.amount || 0; if (was === 1) row.restingCoins++;
      var t = graph.nodes.get(e.target);                                   // the wallet that held the coin is the output's target
      if (t && t.type === 'addr' && row.wallets.indexOf(e.target) < 0) row.wallets.push(e.target);
    });
    spentOutRows.forEach(function (r) { r.tracked = r.wallets.some(tracked); r.names = r.wallets.map(function (id) { return name(id); }); res.spentOut.push(r); });
    res.spentOut.sort(function (a, b) { return priority(b) - priority(a) || byTimeThen(a, b); });

    newTx.forEach(function (id) {
      var n = graph.nodes.get(id), from = [], to = [], fromNew = 0, inHave = 0, outHave = 0, coinbase = false, fromAmount = 0, toAmount = 0, toOldAmount = 0, toService = [], toTracked = false;
      graph.edgesOf(id).forEach(function (e) {
        if (e.kind === 'in' && e.target === id) {
          inHave++;
          var s = graph.nodes.get(e.source);
          if (!s) return;
          if (s.type === 'coinbase') { coinbase = true; return; }
          if (s.type !== 'addr') return;
          if (snap.addr.has(s.id)) { from.push({ id: s.id, amount: e.amount || 0, name: name(s.id), tag: tagOf(s.id), tracked: tracked(s.id) }); fromAmount += e.amount || 0; } else fromNew++;
        } else if (e.kind === 'out' && e.source === id) {
          outHave++;
          var t = graph.nodes.get(e.target);
          if (!t || t.type !== 'addr') return;
          var old = snap.addr.has(t.id), nm = name(t.id), h = hub(t.id), tr = tracked(t.id);
          to.push({ id: t.id, amount: e.amount || 0, name: nm, hub: h, tag: tagOf(t.id), isNew: !old, tracked: tr });
          toAmount += e.amount || 0;
          if (h) { if (toService.indexOf(nm || t.id) < 0) toService.push(nm || t.id); }
          if (old) toOldAmount += e.amount || 0;
          if (old && tr) toTracked = true;
        }
      });
      to.sort(function (a, b) { return b.amount - a.amount; });
      var toOld = to.some(function (x) { return !x.isNew; }), sbRow = spentBy.get(id);
      var row = { id: id, txid: n.txid, time: n.time != null ? n.time : null, confirmed: n.confirmed === true, nIn: typeof n.nIn === 'number' ? n.nIn : inHave, nOut: typeof n.nOut === 'number' ? n.nOut : outHave, inHave: inHave, outHave: outHave,
                  coinbase: coinbase, from: from, fromNew: fromNew, fromAmount: fromAmount, to: to.slice(0, KEEP_TO), toCount: to.length, toAmount: toAmount, toOldAmount: toOldAmount, service: toService,
                  spentCoins: sbRow ? sbRow.resting + sbRow.unknown : 0, restingCoins: sbRow ? sbRow.resting : 0, restingAmount: sbRow ? sbRow.restingAmount : 0, tracked: from.some(function (x) { return x.tracked; }) || toTracked, kind: from.length ? 'moved' : toOld ? 'paid' : 'other' };
      res[row.kind].push(row);
    });
    ['moved', 'paid', 'other'].forEach(function (k) { res[k].sort(function (a, b) { return priority(b) - priority(a) || byTimeThen(a, b); }); });

    // new wallets that hold coins known to be unspent
    var held = new Map();
    graph.edges.forEach(function (e) {
      if (e.kind !== 'out' || e.spent !== false) return;
      if (snap.addr.has(e.target)) return;
      var t = graph.nodes.get(e.target); if (!t || t.type !== 'addr') return;
      held.set(e.target, (held.get(e.target) || 0) + (e.amount || 0));
    });
    held.forEach(function (amount, id) { if (amount > 0) res.holds.push({ id: id, amount: amount, name: name(id), tag: tagOf(id), tracked: tracked(id) }); });
    res.holds.sort(function (a, b) { return (b.tracked ? 1 : 0) - (a.tracked ? 1 : 0) || b.amount - a.amount || (a.id < b.id ? -1 : 1); });

    snap.tx.forEach(function (was, id) { var n = graph.nodes.get(id); if (n && n.type === 'tx' && was.confirmed === 0 && n.confirmed === true) res.confirmed.push(id); });
    if (seen) graph.nodes.forEach(function (n) { if (n.type === 'tx') { var was = snap.tx.get(n.id); if (was && !was.seen && seen(n) != null) res.times.push(n.id); } });
    graph.nodes.forEach(function (n) {
      if (n.type !== 'addr') return;
      var was = snap.addr.get(n.id), tag = n.tag || '', label = n.label || '';
      if (!tag && !label) return;
      if (was && was.tag === tag && was.label === label) return;
      if (res.named.length < NAMED_MAX) res.named.push({ id: n.id, tag: tag, label: label, beforeTag: was ? was.tag : '', beforeLabel: was ? was.label : '', isNew: !was }); else res.namedMore++;
    });
    res.confirmed.sort(); res.times.sort();

    res.newTx = newTx; res.newAddr = newAddr;
    res.counts = { tx: newTx.length, wallets: newAddr.length, moved: res.moved.length, trackedMoved: res.moved.filter(function (r) { return r.tracked; }).length, restingMoved: res.moved.filter(function (r) { return r.restingCoins > 0; }).length + res.spentOut.filter(function (r) { return r.restingCoins > 0; }).length, paid: res.paid.length, other: res.other.length,
                   spentOut: res.spentOut.length, holds: res.holds.length, confirmed: res.confirmed.length, times: res.times.length, named: res.named.length + res.namedMore };
    res.ids = newTx.concat(newAddr);
    res.empty = !res.ids.length && !res.spentOut.length && !res.confirmed.length && !res.times.length && !res.named.length;
    return res;
  }

  // ---- words -------------------------------------------------------------------------------------
  function btc(sats) { var s = (Math.abs(sats) / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, ''); return (sats < 0 ? '-' : '') + s; }
  function utc(sec) { return typeof sec === 'number' && isFinite(sec) ? new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'unconfirmed'; }
  function shortId(s, n) { s = String(s); return s.length > n * 2 + 1 ? s.slice(0, n) + '…' + s.slice(-4) : s; }
  function addrOf(id) { return String(id).replace(/^addr:/, ''); }
  function who(x, full) { return (x.name || x.tag ? (x.name || x.tag) + ' ' : '') + (full ? addrOf(x.id) : shortId(addrOf(x.id), 8)); }

  /**
   * One line for a row of moved, paid or other, as the page and the command line both say it. `o.bare` leaves out the time and the transaction (a report gives them a column of their own),
   * `o.full` writes whole addresses where the page shortens them.
   */
  function lineOf(row, o) {
    o = o || {};
    var full = !!o.full, w = function (x) { return who(x, full); };
    var bits = o.bare ? [] : [utc(row.time), 'tx ' + shortId(row.txid, 8)], dest = row.to.filter(function (x) { return x.hub || x.name || x.tag; });
    if (row.from.length) bits.push(btc(row.fromAmount) + ' BTC from ' + (row.from.length <= 2 ? row.from.map(w).join(', ') : row.from.length + ' wallets that were here (' + row.from.slice(0, 2).map(w).join(', ') + ', …)'));
    if (row.kind === 'paid') {
      var old = row.to.filter(function (x) { return !x.isNew; });
      bits.push(btc(row.toOldAmount) + ' BTC to ' + (old.length <= 2 ? old.map(w).join(', ') : old.length + ' wallets that were here (' + old.slice(0, 2).map(w).join(', ') + ', …)'));
    } else if (row.service.length) bits.push('to ' + row.service.join(', '));
    else if (row.to.length === 1) bits.push('to ' + w(row.to[0]) + (row.to[0].isNew ? ' (new)' : ''));
    else if (row.toCount) bits.push('to ' + row.toCount + ' wallets' + (dest.length ? ' (' + dest.slice(0, 2).map(w).join(', ') + (dest.length > 2 ? ', …' : '') + ')' : ''));
    if (row.restingCoins) bits.push(row.restingCoins === 1 ? 'it spent a coin that was unspent in the earlier state' : 'it spent ' + row.restingCoins + ' coins that were unspent in the earlier state');
    if (row.nIn > row.inHave) bits.push('only ' + row.inHave + ' of its ' + row.nIn + ' inputs are loaded');
    if (!row.confirmed) bits.push('unconfirmed');
    return bits.join(' · ');
  }
  /** The short form of a row for a narrow list: { text, amount } (the long form is lineOf). */
  function brief(row) {
    var dest = row.service.length ? row.service.join(', ') : row.to.length === 1 ? who(row.to[0]) : row.toCount + ' wallets';
    if (row.kind === 'moved') return { text: (row.from.length === 1 ? who(row.from[0]) : row.from.length + ' wallets') + ' → ' + dest, amount: btc(row.fromAmount) + ' BTC' };
    if (row.kind === 'paid') { var old = row.to.filter(function (x) { return !x.isNew; }); return { text: '→ ' + (old.length === 1 ? who(old[0]) : old.length + ' wallets'), amount: btc(row.toOldAmount) + ' BTC' }; }
    return { text: 'tx ' + shortId(row.txid, 6) + ' → ' + dest, amount: btc(row.toAmount) + ' BTC' };
  }
  /** One line for a coin that is now spent by a transaction that is not new here. */
  function spentLine(r, o) {
    o = o || {};
    var names = r.wallets.slice(0, 2).map(function (id, i) { var a = o.full ? addrOf(id) : shortId(addrOf(id), 8); return r.names[i] ? r.names[i] + ' ' + a : a; });
    return (o.bare ? [] : [r.time != null ? utc(r.time) : 'time not known']).concat([btc(r.amount) + ' BTC (' + r.coins + (r.coins === 1 ? ' coin' : ' coins') + ') of ' + names.join(', ') + (r.wallets.length > 2 ? ', …' : '') + (o.bare ? ' spent' : ' spent in tx ' + shortId(r.txid, 8)) + (r.loaded ? '' : ' (not loaded)') + (r.restingCoins ? ' · ' + (r.restingCoins === coinsWord(r) ? 'they were' : r.restingCoins + ' of them were') + ' unspent in the earlier state' : '')]).join(' · ');
  }
  function coinsWord(r) { return r.coins; }
  function holdLine(r, o) { return btc(r.amount) + ' BTC unspent · ' + who(r, !!(o && o.full)); }

  /** One line for a wallet whose tag or label is new or differs. */
  function namedLine(r, o) { return (o && o.full ? addrOf(r.id) : shortId(addrOf(r.id), 8)) + ': ' + [r.tag, r.label].filter(Boolean).join(' ') + (r.beforeTag || r.beforeLabel ? ' (was ' + [r.beforeTag, r.beforeLabel].filter(Boolean).join(' ') + ')' : ' (new)'); }

  /** The whole comparison as lines of text (for the command line and a copy button). */
  function text(res) {
    var c = res.counts, out = [];
    out.push('New since ' + (res.baseline.label || 'the earlier state') + ': ' + (res.empty ? 'nothing' : c.tx + ' transactions, ' + c.wallets + ' wallets'));
    if (c.restingMoved) out.push(c.restingMoved + (c.restingMoved === 1 ? ' entry spends' : ' entries spend') + ' coins that were unspent in the earlier state (listed first).');
    if (!res.common && res.baseline.nodes) out.push('Nothing in common: no vertex of the earlier state is in this one, so this is probably not the same case.');
    function section(title, rows, fn, cap) {
      if (!rows.length) return;
      out.push('', title + ' (' + rows.length + ')');
      rows.slice(0, cap || rows.length).forEach(function (r) { out.push('  ' + fn(r)); });
      if (cap && rows.length > cap) out.push('  … and ' + (rows.length - cap) + ' more');
    }
    section('Money moved from wallets that were already here', res.moved, lineOf);
    section('Coins now spent by a transaction that is not new here', res.spentOut, spentLine);
    section('New payments to wallets that were already here', res.paid, lineOf);
    section('New wallets that hold unspent coins', res.holds, holdLine);
    section('Other new transactions', res.other, lineOf);
    if (res.confirmed.length) out.push('', 'Confirmed since: ' + res.confirmed.length + ' transactions');
    if (res.times.length) out.push('', 'First-seen times added: ' + res.times.length + ' transactions');
    section('Names and tags that are new or changed', res.named, function (r) { return namedLine(r); });
    if (res.gone) out.push('', res.gone + ' vertices of the earlier state are not in this one.');
    return out;
  }

  var CSV_HEAD = ['group', 'time_utc', 'txid', 'wallets_before', 'amount_btc', 'to', 'tracked', 'note'];
  function cell(v) { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  /** One row for each moved, paid, other, spent-out and holding entry, as CSV text. A cell that would start a formula in a spreadsheet gets a quote in front. */
  function csv(res) {
    var rows = [CSV_HEAD];
    function tx(group, r) { rows.push([group, utc(r.time), r.txid, r.from.map(who).join('; '), btc(group === 'paid' ? r.toOldAmount : group === 'moved' ? r.fromAmount : r.toAmount), r.service.length ? r.service.join('; ') : r.to.map(who).join('; '), r.tracked ? 'yes' : '', [r.restingCoins ? 'spent ' + r.restingCoins + ' coins unspent in the earlier state' : '', r.nIn > r.inHave ? 'only ' + r.inHave + ' of ' + r.nIn + ' inputs loaded' : ''].filter(Boolean).join('; ')]); }
    res.moved.forEach(function (r) { tx('moved', r); });
    res.spentOut.forEach(function (r) { rows.push(['spent', r.time != null ? utc(r.time) : '', r.txid, r.wallets.map(function (id, i) { return (r.names[i] ? r.names[i] + ' ' : '') + addrOf(id); }).join('; '), btc(r.amount), '', r.tracked ? 'yes' : '', [r.restingCoins ? r.restingCoins + ' of ' + r.coins + ' coins unspent in the earlier state' : '', r.loaded ? '' : 'spending transaction not loaded'].filter(Boolean).join('; ')]); });
    res.paid.forEach(function (r) { tx('paid', r); });
    res.holds.forEach(function (r) { rows.push(['holds', '', '', (r.name ? r.name + ' ' : '') + addrOf(r.id), btc(r.amount), '', r.tracked ? 'yes' : '', 'unspent coins known to the graph']); });
    res.other.forEach(function (r) { tx('other', r); });
    return rows.map(function (r) { return r.map(cell).join(','); }).join('\r\n') + '\r\n';
  }

  var REPORT_ROWS = 40;                                                 // rows of each group a report lists (the counts are always whole)
  /**
   * The comparison in the plain shape a report keeps and embeds: each group with its first `o.cap` rows (40), written with whole addresses and with the time and the transaction apart, and how many
   * rows were left out; the counts of the comparison; how many transactions were confirmed and how many got a first-seen time. The earlier state is named by its label only.
   * { label, at, nodes (vertices the earlier state held), common (vertices in both), empty, counts, confirmed, times, groups: [{ key, title, total, more, rows: [{ time, txid, text }] }] }
   */
  function forReport(res, o) {
    var cap = o && typeof o.cap === 'number' ? Math.max(0, o.cap) : REPORT_ROWS, w = { bare: true, full: true };
    function when(t) { return t != null ? utc(t) : ''; }
    function group(key, title, rows, fn, extra) {
      var total = rows.length + (extra || 0);
      return { key: key, title: title, total: total, more: Math.max(0, total - cap), rows: rows.slice(0, cap).map(fn) };
    }
    function txRow(r) { return { time: when(r.time), txid: r.txid, text: lineOf(r, w) }; }
    var groups = [
      group('moved', 'Money moved from wallets that were already here', res.moved, txRow),
      group('spentOut', 'Coins now spent by a transaction that is not new here', res.spentOut, function (r) { return { time: when(r.time), txid: r.txid, text: spentLine(r, w) }; }),
      group('paid', 'New payments to wallets that were already here', res.paid, txRow),
      group('holds', 'New wallets that hold unspent coins', res.holds, function (r) { return { time: '', txid: '', text: holdLine(r, w) }; }),
      group('other', 'Other new transactions', res.other, txRow),
      group('named', 'Names and tags that are new or changed', res.named, function (r) { return { time: '', txid: '', text: namedLine(r, w) }; }, res.namedMore)
    ].filter(function (g) { return g.total; });
    return { label: res.baseline.label, at: res.baseline.at, nodes: res.baseline.nodes, common: res.common, empty: res.empty, counts: Object.assign({}, res.counts), confirmed: res.confirmed.length, times: res.times.length, groups: groups };
  }

  return { snapshot: snapshot, compare: compare, forReport: forReport, text: text, csv: csv, lineOf: lineOf, brief: brief, spentLine: spentLine, holdLine: holdLine, btc: btc, utc: utc, shortId: shortId, TRACKED_TAGS: TRACKED_TAGS };
}));
