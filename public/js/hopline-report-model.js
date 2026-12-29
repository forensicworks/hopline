/*
 * Hopline report model: what the report and the facts appendix are both made of, as plain data.
 *
 * `build(env, opts)` takes what is on screen and works out everything the two files say about it: the vertices and movements, the analysis cut to what is shown, the money ledger, the payments
 * of the victim, the time of day of the trail, the patterns, the marked periods, the comparisons, the hand-offs of the trace, where the money of each deposit came from and what is new since an
 * earlier state. Everything is worked out over what is on screen and nothing else: a wallet the analyst hid, a note a model proposed and nobody kept, a relay peer (unless asked for) and what is
 * not drawn are in none of it. It returns { model, base, loadedTx } (null when nothing is on screen): `model` is what HoplineReport.build and HoplineFacts.build take, `base` the workspace data
 * that is embedded in the report with its `evidence` block.
 *
 * The page owns the state (the graph, the filters, the trace, the list of comparisons, the prices) and hands it over through `env`, a plain object made afresh for each call:
 *
 *   graph                   the page's graph (HoplineModel.Graph)
 *   visible()               { nodes: Set, edges: Set } of what is on screen
 *   hidden()                the Set of the ids the analyst hid, or null
 *   analysis()              the analysis of the whole graph (HoplineAnalysis.analyse)
 *   viewState()             the saved view (what the workspace file keeps of the page's settings)
 *   sourceBase()            the data source of the workspace
 *   basisSources()          { claims(address), packs, meta } for HoplineIO.nameBasis and annotateHandoffs
 *   madeWith()              "Hopline workspace f145b10"
 *   packs()                 what each label pack that is switched on says about itself
 *   known(address)          the built-in list's entry for a wallet, or null
 *   dustSats                the limit under which a balance is small
 *   fiat                    { on, state, currency, of(sats, time), loss(sats, time), note() } for the values in a report; `of` and `loss` give { text, value } or null
 *   route                   { starts(), hub(id), name(id), stopName(id), stopLabel, traceData(has), lit() }: the starting points and how the trace names things
 *   since()                 { snap } of the earlier state asked for, or null;  sinceOpts()  the options HoplineWhatsNew.compare takes
 *   groups()                the groups of the trace as plain data (already made for the report), or []
 *   patternWords(kind, p)   one pattern in words ({ left, amt, text })
 *   periods()               the periods the analyst marked on the time line
 *   comparisons()           the comparisons asked for in this session: [{ ids: [a, b] }]
 *   timing                  { label(key, g), trails(), chain(heights), words(result, chainResult) } for the comparisons
 *   image()                 the picture of the canvas as a data URL (only called when asked for)
 *
 * `opts`: { title, by } (the text of the two boxes, cleaned here), relay (keep the relay peers), since (put what is new in), withImage.
 * Pure functions over the data given to them; nothing here reads the page or the network.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./hopline-model.js'), require('./hopline-io.js'), require('./hopline-analysis.js'), require('./hopline-money.js'), require('./hopline-patterns.js'),
      require('./hopline-losses.js'), require('./hopline-external.js'), require('./hopline-report.js'), require('./hopline-whatsnew.js'), require('./hopline-sources.js'),
      require('./hopline-timewindow.js'), require('./hopline-timezone.js'), require('./hopline-periods.js'), require('./hopline-timing.js'), require('./hopline-labels.js'),
      require('./hopline-tags.js'), require('./hopline-price.js'), require('./hopline-style.js'));
  } else {
    root.HoplineReportModel = factory(root.HoplineModel, root.HoplineIO, root.HoplineAnalysis, root.HoplineMoney, root.HoplinePatterns, root.HoplineLosses, root.HoplineExternal, root.HoplineReport,
      root.HoplineWhatsNew, root.HoplineSources, root.HoplineTimeWindow, root.HoplineTimezone, root.HoplinePeriods, root.HoplineTiming, root.HoplineLabels, root.HoplineTags, root.HoplinePrice,
      root.HoplineStyle);
  }
}(typeof self !== 'undefined' ? self : this, function (M, IO, AN, MN, PT, LS, XT, RP, WN, SRC, TW, TZ, PD, TM, LB, TG, PR, S) {
  'use strict';

  var ID = M.ID;

  // ---- what the money ledger and the trace share with the command line ---------------------------------------------------------------------------------------------
  /** Whether a transaction looks like a CoinJoin or a service sweeping its deposit addresses, as a function of its id. `an` is one analysis or a list: the first to flag it counts. */
  function mixedTx(an) {
    var list = Array.isArray(an) ? an : [an];
    return function (txid) { return list.some(function (x) { var r = x && x.tx ? x.tx.get(ID.tx(txid)) : null; return !!(r && Array.isArray(r.flags) && r.flags.some(function (f) { return f.kind === 'coinjoin' || f.sweep === true; })); }); };
  }
  /** Whether a transaction is flagged as a sweep in any of the analyses given. */
  function sweepTx(an, txid) { return (Array.isArray(an) ? an : [an]).some(function (x) { var r = x && x.tx ? x.tx.get(ID.tx(txid)) : null; return !!(r && Array.isArray(r.flags) && r.flags.some(function (f) { return f.sweep === true; })); }); }
  /**
   * The wallets of a graph that stand for the two sides of a loss: those tagged VICTIM and those tagged THREAT, plus every starting point that is a wallet and not tagged either (the money
   * of a starting point is the threat's). `ids` is a list of vertex ids, `starts` the starting points.
   */
  function partiesOf(nodes, starts) {
    var victims = [], threats = [];
    nodes.forEach(function (n) { if (n.type !== 'addr') return; if (n.tag === 'VICTIM') victims.push(n.id); else if (n.tag === 'THREAT') threats.push(n.id); });
    (starts || []).forEach(function (id) { if (/^addr:/.test(id) && threats.indexOf(id) < 0 && victims.indexOf(id) < 0) threats.push(id); });
    return { victims: victims, threats: threats };
  }

  // ---- the parts, each as plain data ---------------------------------------------------------------------------------------------------------------------------------
  /** What third-party services said about the wallets in the report (what is on screen): HoplineExternal.entries of each wallet, in the order of the wallets. */
  function lookups(nodes) {
    var out = [];
    nodes.forEach(function (n) { if (n.type === 'addr' && n.ext) XT.entries(n).forEach(function (e) { out.push(e); }); });
    return out;
  }

  /**
   * The trace as the report may say it: HoplineRoute.trace with `has` already keeps only the hand-offs and open ends on screen, but the trace also names where it started (the reference, the starting
   * points) and, for each hand-off, which starting point it came from. A wallet that is not on screen (one you hid, one the filters left out) is not named by any of them: the reference and its name
   * become null and empty, the starting points listed are those on screen, and a hand-off keeps its row and loses the `from` that names the starting point. A copy; the trace given is not changed.
   */
  function traceOnScreen(trace, has) {
    if (!trace) return trace;
    var out = Object.assign({}, trace);
    if (out.reference != null && !has(out.reference)) { out.reference = null; out.referenceName = ''; }
    if (Array.isArray(out.starts)) out.starts = out.starts.filter(has);
    if (Array.isArray(out.handoffs)) out.handoffs = out.handoffs.map(function (r) { return r && r.from != null && !has(r.from) ? Object.assign({}, r, { from: null }) : r; });
    return out;
  }

  /** What the workspace holds that the report (what is on screen) leaves out: { total, left, transactions, wallets, other }, counted over the vertices of the whole graph. */
  function leftOut(graph, base) {
    var inReport = new Set(base.nodes.map(function (n) { return n.id; })), r = { total: graph.nodes.size, left: 0, transactions: 0, wallets: 0, other: 0 };
    graph.nodes.forEach(function (n) {
      if (inReport.has(n.id)) return;
      r.left++;
      if (n.type === 'tx') r.transactions++; else if (n.type === 'addr') r.wallets++; else r.other++;
    });
    return r;
  }

  /** Where the money is now as plain data for the report: the numbers, and the wallets of each place (at most 30 each) with their names. */
  function money(env, w, refs, an) {
    var graph = env.graph;
    function nameOf(x) { var n = graph.nodes.get(x.id); return (n && n.label) || (env.known(x.address) && env.known(x.address).label) || x.label || ''; }
    function wallets(bucket) { return MN.byWallet(bucket.rows).slice(0, 30).map(function (x) { return { address: x.address, name: nameOf(x), amount: x.amount, count: x.count, readAt: x.readAt }; }); }
    function place(bucket) { return { count: bucket.count, sats: bucket.sats, wallets: wallets(bucket), walletCount: MN.byWallet(bucket.rows).length }; }
    function bwallets(bucket, trail) { return MN.byWallet(bucket.rows, trail, bw && bw.hiTotal).slice(0, 30).map(function (x) { return { address: x.address, name: nameOf(x), amount: x.amount, lo: x.lo, hi: x.hi, count: x.count, readAt: x.readAt }; }); }
    function bplace(bucket, trail) { return { count: bucket.count, lo: bucket.lo, hi: bucket.hi, wallets: bwallets(bucket, trail), walletCount: MN.byWallet(bucket.rows).length }; }
    var bw = w.beyond, beyond = bw && (bw.txs || bw.stopped.count) ? { trail: bw.trail, txs: bw.txs, truncated: bw.truncated, fees: bw.fees, resting: bplace(bw.resting, bw.trail), unchecked: bplace(bw.unchecked, bw.trail), movedOn: bplace(bw.movedOn, bw.trail), named: bplace(bw.named, bw.trail),
                                                                      gap: { count: bw.gap.count, lo: bw.gap.lo, hi: bw.gap.hi }, stopped: { count: bw.stopped.count, txids: bw.stopped.rows.slice(0, 20).map(function (m) { return m.txid; }), sweeps: bw.stopped.rows.filter(function (m) { return sweepTx(an, m.txid); }).length } } : null;
    return { refs: refs.map(env.route.name), received: w.received, coins: w.coins, txs: w.txs, fees: w.fees, resting: place(w.resting), unchecked: place(w.unchecked), movedOn: place(w.movedOn), named: place(w.named),
             mixed: { count: w.mixed.count, sats: w.mixed.sats, foreign: w.mixed.foreign, txids: w.mixed.rows.slice(0, 20).map(function (m) { return m.txid; }) }, gap: { count: w.gap.count, sats: w.gap.sats }, beyond: beyond,
             sum: w.sum, off: w.off, closes: w.closes, truncated: w.truncated };
  }

  /** The transactions that spent the money as events for HoplineTimezone: the time a service first saw them when that was asked, else the time of their block. */
  function trailItems(w, graph) {
    var out = [];
    (w.followed || []).forEach(function (txid) {
      var n = graph.nodes.get('tx:' + txid), f = n && XT.firstSeen(n.ext);                // the earliest time any service recorded
      if (f) out.push({ txid: txid, time: f.time, basis: 'first seen' });
      else if (n && n.time != null) out.push({ txid: txid, time: n.time, basis: 'block time' });
    });
    return out;
  }
  /** The time of day of the trail for the report, as plain data (what is on screen). */
  function zone(mw, graph) {
    var items = trailItems(mw, graph); if (!items.length) return null;
    var z = TZ.fit(items);
    return { n: z.n, spanDays: z.spanDays, enough: z.enough, text: z.text, basis: z.basis, need: z.need,
             events: z.events.map(function (e) { return { time: e.time, basis: e.basis, txids: e.txids.slice(0, 5), count: e.txids.length }; }),
             offsets: z.offsets.map(function (o) { return { text: o.text, hours: o.hours.map(function (h) { return TZ.hourText(h); }), waking: o.waking, night: o.night, all: o.all }; }) };
  }

  /** The patterns for the report, as plain data: { test, handoff, split } each a list of { time, txids, text }, at most 200 of each. */
  function patterns(env, r) {
    function rows(kind, list, when) { return list.slice(0, 200).map(function (p) { return { time: when(p), txids: PT.idsOf(kind, p).map(function (id) { return id.slice(3); }), text: env.patternWords(kind, p).text }; }); }
    var out = { test: rows('test', r.test, function (p) { return p.main.time; }), handoff: rows('handoff', r.handoff, function (p) { return p.time; }), split: rows('split', r.split, function (p) { return p.time; }) };
    return out.test.length + out.handoff.length + out.split.length ? out : null;
  }

  /** The loss table for the report, as plain data (what is on screen): the numbers, and each payment with its value then. */
  function losses(env, r) {
    var fiat = env.fiat;
    function row(p) { var f = fiat.loss(p.amount, p.time); return { time: p.time, txid: p.txid, to: p.to, amount: p.amount, roles: p.roles, height: p.height, fiat: f ? f.text : '' }; }
    var on = fiat.on, cur = fiat.currency;
    function total(list) { var v = 0, any = false; list.forEach(function (p) { var f = p.time == null ? null : fiat.of(p.amount, p.time); if (f && f.value != null) { v += f.value; any = true; } }); return any ? v : null; }
    var at = on ? total(r.paid) : null, back = on ? total(r.returned) : null, today = on ? fiat.loss(r.net, null) : null;
    return { paid: r.paid.slice(0, 500).map(row), returned: r.returned.slice(0, 200).map(row), paidCount: r.paid.length, totalPaid: r.totalPaid, totalReturned: r.totalReturned, net: r.net, mixed: r.mixed,
             recipients: r.recipients.slice(0, 10).map(function (x) { return { address: x.address, paid: x.paid, count: x.count }; }), first: r.first, last: r.last,
             fiat: on && at != null ? { currency: cur, paid: PR.format(at, cur), returned: back != null ? PR.format(back, cur) : '', net: PR.format(at - (back || 0), cur), today: today ? today.text : '' } : null };
  }

  /** The transactions of one wallet in a graph, each with what it brought the wallet net: [{ time, net, loaded }]. A deposit is one that brought more than it took out, the same test the wallet's own list uses for its in arrow. */
  function periodRows(g, id) {
    var by = new Map(), rows = [];
    g.edgesOf(id).forEach(function (e) {
      var key = e.kind === 'out' && e.target === id ? 'recv' : e.kind === 'in' && e.source === id ? 'sent' : null;
      if (!key) return;
      var o = by.get(e.txid) || { recv: 0, sent: 0 }; o[key] += e.amount; by.set(e.txid, o);
    });
    by.forEach(function (o, txid) { var t = g.nodes.get(ID.tx(txid)); rows.push({ time: t && t.time != null ? t.time : null, net: o.recv - o.sent, loaded: !!t && t.loaded !== false }); });
    return rows;
  }
  function depositsOf(rows) { return rows.filter(function (r) { return r.net > 0; }).map(function (r) { return { time: r.time, sats: r.net }; }); }
  function periodBtc(x) { return S.fmtBtc(x) + ' BTC'; }
  /** For the report: each marked period with, for the wallets that matter (those tagged THREAT or VICTIM and the ones the trace starts from; at most 10), what the period says about their deposits in this graph. */
  function periods(env, sub, ids) {
    var marked = env.periods();
    if (!marked.length) return [];
    var wallets = ids.filter(function (id) { var n = sub.nodes.get(id); return n && n.type === 'addr'; }).slice(0, 10);
    return marked.map(function (p) {
      return { label: p.label, from: p.from, to: p.to, wallets: wallets.map(function (id) {
        var n = sub.nodes.get(id), rows = periodRows(sub, id);
        return { address: n.address, tag: n.tag || '', loaded: rows.filter(function (r) { return r.loaded; }).length, text: PD.sentence(PD.stats(depositsOf(rows), p), p, { btc: periodBtc }) };
      }) };
    });
  }

  /**
   * For the report: the group comparisons of this session, with exactly the numbers of the card on screen, in its words (HoplineTiming.describe), the numbers behind them, and the sample of the chain if one
   * was read for the same blocks. Only a comparison whose two groups are wholly in the report goes in: no wallet of either hidden, every transaction of either on screen. The others are counted as left
   * out, so that nothing hidden or off screen is named or counted. A starting point that is hidden is not named. Never more than 10.
   */
  function comparisons(env, vis, hid) {
    var cmps = env.comparisons();
    if (!cmps.length) return { items: [], off: 0 };
    var g = env.graph, full = env.analysis(), shown = TM.trailsWithout(env.timing.trails(), hid);
    function groupHidden(key) {
      if (!hid) return false;
      if (hid.has(key)) return true;
      var cl = full.clusters.list.filter(function (c) { return c.label === key; })[0];
      return !!cl && cl.addrs.some(function (a) { return hid.has(a); });
    }
    function allShown(key) { var ok = true; g.nodes.forEach(function (n, id) { if (ok && n.type === 'tx' && !vis.nodes.has(id) && TM.groupOf(g, full, id) === key) ok = false; }); return ok; }
    var items = [], off = 0;
    cmps.forEach(function (c) {
      var ka = TM.groupOf(g, full, c.ids[0]), kb = TM.groupOf(g, full, c.ids[1]);
      if (!ka || !kb || items.length >= 10 || c.ids.some(function (id) { return hid && hid.has(id); }) || groupHidden(ka) || groupHidden(kb) || !allShown(ka) || !allShown(kb)) { off++; return; }
      var r = TM.compareGroups(g, full, ka, kb, { label: env.timing.label, trails: shown });
      if (r.error) { off++; return; }
      var res = env.timing.chain(r.groups[0].heights.concat(r.groups[1].heights)), words = env.timing.words(r, res);
      items.push({ words: words, groups: r.groups.map(function (x) { return { key: x.key, label: x.label, signed: x.signed, first: x.first, last: x.last, wallets: x.wallets, trails: x.trails }; }),
                   pairs: r.pairs.slice(0, 200).map(function (p) { return { txids: p.txids, why: p.why, gapSeconds: p.gapSeconds, height: p.height }; }), pairCount: r.pairs.length, expected: r.expected,
                   habits: { rows: r.habits.rows, combination: r.habits.combination, changeMatches: r.habits.changeMatches, canvasTransactions: r.habits.canvasTransactions, minBase: r.habits.minBase },
                   startingPoints: r.startingPoints, considerations: r.considerations,
                   chain: res ? { n: res.n, blocks: res.blocks.map(function (b) { return { height: b.height, time: b.time, failed: !!b.failed }; }), source: res.source, at: res.at, requests: res.requests, tally: res.tally } : null });
    });
    return { items: items, off: off };
  }

  // ---- the whole model -------------------------------------------------------------------------------------------------------------------------------------------------
  /** See the header. `env` is what the page hands over, `opts` what the boxes of the Export menu say. Null when nothing is on screen. */
  function build(env, opts) {
    opts = opts || {};
    var g = env.graph; g.refreshDerived();
    var vis = env.visible();
    if (!vis.nodes.size) return null;
    var an = env.analysis(), title = LB.cleanText(opts.title, 120) || 'Hopline investigation report', by = LB.cleanText(opts.by, 80), route = env.route, fiat = env.fiat;
    var base = JSON.parse(IO.toJson(g, { only: vis, view: env.viewState(), source: env.sourceBase() }));
    var relayOn = !!opts.relay;
    var repSub = null, repMw = null, repStarts = [], wnRep = null, srcRep = null;                                  // the graph of the report, its money ledger and its starting points: the sections that need them are made after the trace
    var moneyRep = null, zoneRep = null, patternsRep = null, lossesRep = null, periodsRep = [], comparisonsRep = { items: [], off: 0 };                          // computed over what is on screen: the graph of the report is built from its own data
    try {
      var sub = IO.fromJson(JSON.stringify(base)).graph, subAn = AN.analyse(sub, { service: function (a) { return route.hub(ID.addr(a)); } }), onScreen = route.starts().filter(function (id) { return vis.nodes.has(id); });
      repSub = sub; repStarts = onScreen;
      if (onScreen.length) {
        var mw = MN.where(sub, onScreen, { stop: route.stopLabel ? route.stopName : null, through: true, mix: mixedTx([subAn, an]) });
        repMw = mw;
        if (mw.received > 0 || mw.coins > 0) { moneyRep = money(env, mw, onScreen, [subAn, an]); zoneRep = zone(mw, sub); }
      }
      patternsRep = patterns(env, PT.find(sub, subAn));
      var parties = partiesOf(sub.nodes, onScreen), victims = parties.victims, threats = parties.threats;
      if (victims.length && threats.length) { var lr = LS.find(sub, subAn, { victims: victims, threats: threats }); if (lr.paid.length || lr.returned.length) lossesRep = losses(env, lr); }
      periodsRep = periods(env, sub, threats.concat(victims));
      comparisonsRep = comparisons(env, vis, env.hidden());
    } catch (e) { moneyRep = zoneRep = patternsRep = lossesRep = null; periodsRep = []; comparisonsRep = { items: [], off: 0 }; }
    var suggestionsLeft = 0;                                                              // a note a model proposed and nobody kept is not the analyst's: it is not in the report or its embedded data, and the report says how many were left out
    base.nodes.forEach(function (n) { if (n.suggestion) { suggestionsLeft++; delete n.suggestion; } });
    var peersLeft = false;                                                                // whether a peer was recorded and then left out, so that the report can say so
    if (!relayOn) base.nodes.forEach(function (n) {                                // the peer that passed a transaction on is an IP address: out of the report and out of its embedded data, unless asked for
      if (n.type !== 'tx' || !n.ext) return;
      var r = XT.leavePeersOut(n.ext);                                                  // the network of the peer is about the peer: it goes with it
      if (r.had) peersLeft = true;
      if (r.ext) n.ext = r.ext; else delete n.ext;
    });
    if (base.view) { delete base.view.name; }                                  // the workspace name is for the names of files: it is not in the report
    if (base.view) base.view = RP.viewFor(base.view, new Set(base.nodes.map(function (n) { return n.id; })));       // and nothing that is not in the report is named by it (the trace's provenance, the reference, the focus, groups); what you hid is not listed
    // the report describes what is on screen: a chain or cluster is cut to the vertices that are shown, so nothing hidden leaks in through them
    var found = RP.analysisFor(an, function (id) { return vis.nodes.has(id); }), atx = found.tx, chains = found.chains, clusters = found.clusters;
    var shown = function (id) { return vis.nodes.has(id); };
    var trace = traceOnScreen(route.traceData(shown), shown), rf = route.lit();                      // how far the trace got, cut to what is on screen like the rest (and no wallet that is not on screen is named by where it started)
    if (trace && rf && rf.route.vertices.every(function (id) { return vis.nodes.has(id); })) {
      trace.route = { fromName: route.name(rf.route.from), toName: route.name(rf.route.to), viaHub: rf.route.viaHub.map(route.name),
                      steps: rf.route.steps.map(function (st) { return { txid: st.txid, time: st.time, nIn: st.nIn, nOut: st.nOut, coinOut: st.coinOut, merges: st.merges, loaded: st.loaded }; }) };
    }
    var basisSrc = env.basisSources();                                                               // what each name rests on: the analyst's own basis, or the list with its date
    if (trace && trace.handoffs && trace.handoffs.length) {
      var annotated = IO.annotateHandoffs(trace.handoffs, basisSrc, g);
      trace.handoffs = trace.handoffs.map(function (r, i) { return Object.assign({}, r, { nameBasis: annotated[i].nameBasis || '' }); });
    }
    var earlier = env.since();
    if (repSub && earlier && opts.since !== false) { try { wnRep = WN.forReport(WN.compare(earlier.snap, repSub, env.sinceOpts())); } catch (e) { wnRep = null; } }       // what is new since the earlier state, over what is on screen
    if (repSub && repMw && trace && trace.handoffs && trace.handoffs.length) { try { srcRep = SRC.forDeposits(repSub, repMw, repStarts, trace.handoffs, { name: function (id) { return route.stopName(id) || ''; }, startName: route.name }); } catch (e) { srcRep = null; } }       // where the money of each deposit came from
    var loadedTx = base.nodes.filter(function (n) { return n.type === 'tx' && n.loaded; }).length;
    var groups = env.groups();
    if (base.view && base.view.trace) { delete base.view.trace.groups; delete base.view.trace.seq; }              // the members of a group are not among this file's vertices: they are listed under groups instead
    base.evidence = { generatedBy: env.madeWith(), title: title, preparedBy: by, generated: new Date().toISOString(), source: env.sourceBase(), fiat: fiat.state,
                      counts: { nodes: base.nodes.length, edges: base.edges.length, transactionsLoaded: loadedTx },
                      analysis: { transactions: atx, chains: chains, clusters: clusters, skipped: an.clusters.skipped, thresholds: AN.DEFAULTS } };
    if (groups.length) base.evidence.groups = groups;
    if (trace) base.evidence.trace = trace;
    if (comparisonsRep.items.length) base.evidence.comparisons = { items: comparisonsRep.items, leftOut: comparisonsRep.off };
    if (wnRep) base.evidence.whatsNew = wnRep;
    if (srcRep) base.evidence.sources = srcRep;
    var left = leftOut(g, base);
    base.evidence.coverage = left;
    var image = null; if (opts.withImage) { try { image = env.image(); } catch (e) { /* a tainted or empty canvas: the report simply has no picture */ } }
    var model = { title: title, preparedBy: by, generated: Date.now(), madeWith: env.madeWith(), evidence: base, nodes: base.nodes, edges: base.edges,
                  analysis: { tx: atx, chains: chains, clusters: clusters, skipped: an.clusters.skipped }, groups: groups, trace: trace, leftOut: left, lookups: lookups(base.nodes), timeEvidence: XT.timeRows(base.nodes), timeRelay: relayOn, timePeersLeft: peersLeft, suggestionsLeft: suggestionsLeft, starts: repStarts.map(function (id) { return id.replace(/^(addr|tx):/, ''); }), periods: periodsRep, comparisons: comparisonsRep, whatsNew: wnRep, sources: srcRep, windowEvidence: TW.reportRows(base.nodes), money: moneyRep, zone: zoneRep, patterns: patternsRep, losses: lossesRep,
                  dustSats: env.dustSats, nameBasis: function (n) { return IO.nameBasis(n, basisSrc); }, known: function (a) { return env.known(a) || null; }, disagree: function (a) { var k = env.known(a), d = k ? TG.disagreement(LB.claimsOf(k)) : null; return d ? d.text : ''; }, dataLabel: function (n) { return M.dataLabel(M.dataOf(n)); }, packs: env.packs(), fiat: fiat.on ? function (s, t) { var f = fiat.of(s, t); return f ? f.text : ''; } : null, fiatNote: fiat.note(),
                  image: image, fingerprint: function (n) { var f = AN.fingerprint(n); return f ? f.text : ''; } };
    return { model: model, base: base, loadedTx: loadedTx };
  }

  return { build: build, traceOnScreen: traceOnScreen, mixedTx: mixedTx, sweepTx: sweepTx, partiesOf: partiesOf, lookups: lookups, leftOut: leftOut, money: money, trailItems: trailItems, zone: zone, patterns: patterns, losses: losses,
           periodRows: periodRows, depositsOf: depositsOf, periodBtc: periodBtc, periods: periods, comparisons: comparisons };
}));
