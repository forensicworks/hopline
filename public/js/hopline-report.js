/*
 * Hopline report: turns what is on screen into one self-contained HTML file an investigator can hand over: findings, the
 * transactions in time order with their inputs and outputs, the wallets, the graph as a picture, how every finding was reached,
 * where and when each transaction was fetched, and a SHA-256 of the evidence data embedded in the file so a reader can
 * check that it was not changed afterwards (tools/verify_report.py does that).
 *
 * Pure: it builds text from the model it is given. Everything that came from outside (labels, notes, names from a label
 * pack, an imported file) goes through esc() before it reaches the HTML; the file contains no script except the inert JSON
 * data block, whose text is escaped so it cannot end early.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./hopline-style.js'), require('./hopline-address.js'));
  else root.HoplineReport = factory(root.HoplineStyle, root.HoplineAddress);
}(typeof self !== 'undefined' ? self : this, function (Style, Addr) {
  'use strict';

  var MAX_TX = 500, MAX_WALLETS = 1000, MAX_ROWS = 60;

  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }
  /**
   * What the money ledger says about the transactions it did not carry a range through: `count` of them, `sweeps` of which are a service sweeping its deposit addresses
   * (the others are CoinJoin-like). Returns { noun, why }; with no sweep it is the wording that was always used.
   */
  function stoppedWords(count, sweeps) {
    sweeps = sweeps > 0 ? Math.min(sweeps, count) : 0;
    if (!sweeps) return { noun: plural(count, 'CoinJoin-like transaction'), why: 'the coins of several owners are mixed on purpose' };            // the caller adds what follows: "... there" or ", so a range there would say nothing"
    var noun = sweeps === count ? plural(count, 'sweep of deposit addresses', 'sweeps of deposit addresses') : plural(count, 'transaction') + ' (' + sweeps + ' of them ' + (sweeps === 1 ? 'a sweep' : 'sweeps') + ' of deposit addresses, the rest CoinJoin-like)';
    return { noun: noun, why: 'the coins of many owners go into one output there (a service sweeping its deposit addresses collects them, a CoinJoin mixes them on purpose)' };
  }
  function host(url) { return String(url || '').replace(/^https?:\/\//i, '').replace(/\/api\/?$/, ''); }
  function t(unix) { return unix == null ? 'unknown' : Style.fmtTimeFull(unix); }
  function fmtInt(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

  /**
   * The view as the report embeds it, cut to the vertices that are in the report (`ids`, a Set of vertex ids). The view is written from the whole workspace, so a vertex that was hidden or is not
   * on screen would be named in it by the way the trace reached another vertex (`prov`), by the reference or the focus, or as a member of a group. Every such place is cut; the rest of the view
   * (layout, colours, filters, periods) is kept as it is, and what you hid is not listed. Plain data in, a copy out.
   */
  function viewFor(view, ids) {
    if (!view || typeof view !== 'object') return view;
    var has = function (id) { return typeof id === 'string' && ids.has(id); }, out = JSON.parse(JSON.stringify(view));
    delete out.hidden;
    if (out.routeRef != null && !has(out.routeRef)) delete out.routeRef;
    if (out.focus != null && !has(out.focus)) delete out.focus;
    var t = out.trace;
    if (t && typeof t === 'object') {
      var shown = (Array.isArray(t.shown) ? t.shown : []).filter(has);
      if (!shown.length) delete out.trace;
      else {
        var seeds = (Array.isArray(t.seeds) ? t.seeds : []).filter(has), seed = has(t.seed) ? t.seed : (seeds[0] || shown[0]), pos = {}, prov = {};
        if (seeds.indexOf(seed) < 0) seeds.unshift(seed);
        Object.keys(t.pos || {}).forEach(function (id) { if (has(id)) pos[id] = t.pos[id]; });
        Object.keys(t.prov || {}).forEach(function (id) { var p = t.prov[id]; if (has(id) && Array.isArray(p) && has(p[0])) prov[id] = p; });          // how a vertex was reached names the vertex it was reached from
        out.trace = Object.assign({}, t, { seed: seed, seeds: seeds, shown: shown, pos: pos, prov: prov });
        delete out.trace.groups; delete out.trace.seq;                                         // the members of a group are not among the report's vertices: they are listed under groups instead
      }
    }
    if (Array.isArray(out.vgroups)) {
      out.vgroups = out.vgroups.filter(function (g) { return g && has(g.anchor); }).map(function (g) { return Object.assign({}, g, { members: (Array.isArray(g.members) ? g.members : []).filter(has) }); })
        .filter(function (g) { return g.members.length >= 2; });                                 // a group needs two members; those that are not on screen are not named
      if (!out.vgroups.length) delete out.vgroups;
    }
    return out;
  }

  /**
   * The findings of an analysis (HoplineAnalysis.analyse), cut to the vertices that are in the report: has(vertexId) says which. A chain or a cluster keeps only
   * those vertices, so nothing left out can come in through it. Returns the shape build() takes as model.analysis, without `skipped`: { tx, chains, clusters }.
   */
  function analysisFor(an, has) {
    var tx = {};
    an.tx.forEach(function (r, id) {
      if (!has(id) || !(r.flags.length || r.change || r.chain)) return;
      tx[id] = { flags: r.flags.map(function (f) { var o = { kind: f.kind, short: f.short, title: f.title }; if (f.sweep) o.sweep = true; return o; }),
                 change: r.change && has(r.change.id) ? { vout: r.change.vout, edgeId: r.change.edgeId, address: r.change.address, confidence: r.change.confidence, reasons: r.change.reasons } : null, chain: r.chain };
    });
    var chains = an.chains.filter(function (c) { return c.ids.some(has); }).map(function (c) {
      return { label: c.label, ids: c.ids.filter(has), start: c.start, end: c.end, totalPeeled: c.totalPeeled, continues: c.continues };
    });
    var clusters = an.clusters.list.filter(function (c) { return c.addrs.some(has); }).map(function (c) {
      var keep = function (txid) { return has('tx:' + txid); }, o = { label: c.label, size: c.size, addrs: c.addrs.filter(has), txs: c.txs.filter(keep) };
      if (c.service) { o.service = true; o.sweeps = c.sweeps.filter(keep); }
      return o;
    });
    return { tx: tx, chains: chains, clusters: clusters };
  }

  /** The text embedded in the report: compact JSON in which < is escaped, so it can never end the script element. */
  function evidenceText(evidence) {
    return JSON.stringify(evidence).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  }

  function hex(bytes) { return Array.prototype.map.call(bytes, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join(''); }
  /** SHA-256 of a text (UTF-8), as lower-case hex. */
  function sha256Hex(text) {
    var bytes = new TextEncoder().encode(text);
    function pure() { return hex(Addr.sha256(Array.from(bytes))); }
    if (typeof crypto !== 'undefined' && crypto.subtle && crypto.subtle.digest) {
      try { return crypto.subtle.digest('SHA-256', bytes).then(function (d) { return hex(new Uint8Array(d)); }, function () { return pure(); }); } catch (e) { /* fall through */ }
    }
    return Promise.resolve(pure());
  }

  var CSS = 'body{font:14px/1.45 Calibri,Arial,sans-serif;color:#1b1b1f;max-width:1100px;margin:24px auto;padding:0 16px}h1{margin:0 0 4px;font-size:26px}h2{margin:28px 0 8px;font-size:19px;border-bottom:2px solid #1b1b1f;padding-bottom:3px}h3{margin:0;font-size:14px}'
    + '.meta,.hint{color:#555;font-size:12.5px}.notice{border:1px solid #c9a227;background:#fff8dc;padding:8px 12px;border-radius:6px;margin:12px 0;font-size:13px}'
    + 'table{border-collapse:collapse;width:100%;font-size:12.5px;margin:6px 0}th,td{border:1px solid #bbb;padding:3px 6px;text-align:left;vertical-align:top}th{background:#eee}td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}td.gap{background:#fff8dc}'
    + 'code{font:12px Consolas,monospace;overflow-wrap:anywhere}.tx{border:1px solid #888;border-radius:6px;margin:12px 0;padding:8px 10px;page-break-inside:avoid}.tx header{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:baseline;margin-bottom:4px}'
    + '.chip{display:inline-block;border:1px solid #555;border-radius:10px;padding:0 7px;font-size:11.5px;font-weight:700;margin-right:4px}.cols{display:grid;grid-template-columns:1fr 1fr;gap:10px}@media(max-width:700px){.cols{grid-template-columns:1fr}}'
    + '.chg{background:#fff1d6}.fp{font-size:12px;color:#444}.hash{font:13px Consolas,monospace;overflow-wrap:anywhere;background:#f1f1f1;padding:6px 8px;border-radius:4px}img.graph{max-width:100%;border:1px solid #888;background:#1c141d}'
    + 'ul.reasons{margin:2px 0 4px;padding-left:18px;font-size:12px;color:#444}@media print{body{margin:0}.tx{break-inside:avoid}}';

  function walletName(model, n) {
    var parts = [];
    if (n.label) parts.push(n.label);
    var k = model.known && n.address ? model.known(n.address) : null;
    if (k && k.label && k.label !== n.label) parts.push('known: ' + k.label + (k.pack ? ' (' + k.pack + ')' : ''));
    if (k) (k.alt || []).forEach(function (a) { parts.push('also listed as: ' + a); });
    var dn = model.disagree && n.address ? model.disagree(n.address) : '';                       // the lists that name it do not agree
    if (dn) parts.push('THE LISTS DISAGREE: ' + dn);
    if (k && k.sanctions) parts.push('ON A SANCTIONS LIST (as the pack says)');
    if (n.tag) parts.push('tag ' + n.tag);
    return parts.join(' · ');
  }

  /** One line for each label pack that names a wallet in the report: the pack, where its data came from, its licence, who to credit and the date of its data. `model.packs` carries what each pack says about itself. */
  function packSources(model, wallets) {
    var used = new Set();
    wallets.forEach(function (n) {
      var k = model.known && n.address ? model.known(n.address) : null;
      if (k) (k.claims && k.claims.length ? k.claims : [{ pack: k.pack || '' }]).forEach(function (c) { if (c.pack) used.add(c.pack); });
    });
    return (model.packs || []).filter(function (p) { return used.has(p.name); }).map(function (p) {
      var bits = [p.source, p.licence && 'licence: ' + p.licence, p.attribution && 'credit: ' + p.attribution, p.asOf && 'data as of ' + p.asOf].filter(Boolean);
      return p.name + (bits.length ? ' - ' + bits.join('; ') : '');
    });
  }

  /**
   * The outside look-ups in the report: what third-party services said about wallets on screen, asked for one wallet at a time on request (HoplineExternal.entries).
   * `model.lookups` is [{ address, source, sourceName, found, label, category, tags, note, at }]. Returns { sources: [text per source], rows }, or null when there are none.
   */
  function lookupInfo(model) {
    var list = (model.lookups || []).filter(function (l) { return l && l.address && l.source; });
    if (!list.length) return null;
    var by = {}, order = [];
    list.forEach(function (l) {
      var b = by[l.source]; if (!b) { b = by[l.source] = { name: l.sourceName || l.source, asked: 0, named: 0, first: null, last: null }; order.push(l.source); }
      b.asked++; if (l.found) b.named++;
      if (l.at) { b.first = b.first == null ? l.at : Math.min(b.first, l.at); b.last = b.last == null ? l.at : Math.max(b.last, l.at); }
    });
    return { sources: order.map(function (id) {
      var b = by[id], when = b.first == null ? '' : b.first === b.last ? ', asked ' + Style.fmtTimeFull(b.first) : ', asked between ' + Style.fmtTimeFull(b.first) + ' and ' + Style.fmtTimeFull(b.last);
      return b.name + ' - ' + plural(b.asked, 'wallet') + ' asked, ' + b.named + ' named' + when;
    }), rows: list };
  }

  /**
   * When a service first saw some of the transactions, from the look-ups asked on request (HoplineExternal.timeRows). `model.timeEvidence` is [{ txid, time, source, sourceName, found, seen,
   * received, confirmed, relay, height, url, at, network }]; the peers (and, under each, the network RIPE NCC gave for it) are shown only when `model.timeRelay` is true (`model.timePeersLeft` says that some were recorded and left out); `url` is the address that was asked, shown as text. Returns { sources: [text per source], rows }, or null when there are none.
   */
  function timeInfo(model) {
    var list = (model.timeEvidence || []).filter(function (r) { return r && r.txid && r.source; });
    if (!list.length) return null;
    var by = {}, order = [];
    list.forEach(function (r) {
      var b = by[r.source]; if (!b) { b = by[r.source] = { name: r.sourceName || r.source, asked: 0, seen: 0, first: null, last: null }; order.push(r.source); }
      b.asked++; if (r.seen) b.seen++;
      if (r.at) { b.first = b.first == null ? r.at : Math.min(b.first, r.at); b.last = b.last == null ? r.at : Math.max(b.last, r.at); }
    });
    return { sources: order.map(function (id) {
      var b = by[id], when = b.first == null ? '' : b.first === b.last ? ', asked ' + Style.fmtTimeFull(b.first) : ', asked between ' + Style.fmtTimeFull(b.first) + ' and ' + Style.fmtTimeFull(b.last);
      return b.name + ' - ' + plural(b.asked, 'transaction') + ' asked, ' + b.seen + ' with a first-seen time, ' + (b.asked - b.seen) + ' with no record from before the block' + when;
    }), rows: list.slice().sort(function (a, b) { return (a.time == null ? Infinity : a.time) - (b.time == null ? Infinity : b.time); }) };
  }
  function gapWords(sec) {
    sec = Math.round(Math.abs(sec));
    return sec < 60 ? sec + ' s' : sec < 3600 ? Math.floor(sec / 60) + ' min ' + (sec % 60) + ' s' : Math.floor(sec / 3600) + ' h ' + Math.floor(sec % 3600 / 60) + ' min';
  }

  function amountCell(model, sats, time) {
    var fx = model.fiat ? model.fiat(sats, time) : '';
    return esc(Style.fmtBtc(sats)) + ' BTC' + (fx ? ' <span class="hint">· ' + esc(fx) + '</span>' : '');
  }

  /** What a wallet held when the server was asked (its confirmed balance, with the time), or "not read". */
  function balanceCell(model, n) {
    if (n.fundedSum == null || n.spentSum == null) return '<span class="hint">not read</span>';
    var pending = (n.mempoolFundedSum || 0) - (n.mempoolSpentSum || 0);
    return amountCell(model, n.fundedSum - n.spentSum, n.statsAt) + '<div class="hint">as of ' + esc(n.statsAt != null ? t(n.statsAt) : 'an unknown time') + (pending ? '; ' + (pending > 0 ? '+' : '') + esc(Style.fmtBtc(pending)) + ' BTC unconfirmed' : '') + '</div>';
  }

  /** One sentence on the balances in the table: how many wallets had theirs read and what they held then. A wallet not read is not counted as empty. */
  function balanceSummary(model, wallets) {
    var min = model.dustSats > 0 ? model.dustSats : 0, holds = 0, small = 0, empty = 0, unread = 0, oldest = null;
    wallets.forEach(function (n) {
      if (n.fundedSum == null || n.spentSum == null) { unread++; return; }
      var c = n.fundedSum - n.spentSum;
      if (c <= 0) empty++; else if (min && c < min) small++; else holds++;
      if (n.statsAt != null && (oldest == null || n.statsAt < oldest)) oldest = n.statsAt;
    });
    var read = holds + small + empty;
    if (!read) return '';
    return '<p class="hint">Balances were read for ' + read + ' of ' + plural(wallets.length, 'wallet') + (oldest != null ? ' (the oldest read ' + esc(t(oldest)) + ')' : '') + ': ' + holds + ' held funds' + (min ? ' (' + esc(Style.fmtBtc(min)) + ' BTC or more), ' + small + ' a smaller amount' : '')
      + ', ' + empty + ' held nothing.' + (unread ? ' The ' + unread + ' not read are not counted as empty.' : '') + ' A balance is what the server said when it was read, for that address only.</p>';
  }

  /** What a data vertex says in a line: its text, else what kind of payload it is (a protocol, readable parts) and the start of its hex. */
  function dataText(model, n) {
    if (n.dataText) return n.dataText;
    var label = model.dataLabel ? model.dataLabel(n) : '', hex = n.dataHex ? n.dataHex.slice(0, 40) : '';
    return label && hex ? label + ' · ' + hex : label || hex || 'empty';
  }

  function vertexText(model, nodes, id) {
    var n = nodes.get(id);
    if (!n) return esc(id);
    if (n.type === 'addr') { var nm = walletName(model, n); return '<code>' + esc(n.address) + '</code>' + (nm ? ' <b>' + esc(nm) + '</b>' : ''); }
    if (n.type === 'coinbase') return 'coinbase (newly created coins)';
    if (n.type === 'data') return 'OP_RETURN ' + esc(dataText(model, n));
    if (n.type === 'nonstd') return 'non-standard output';
    return '<code>' + esc(id) + '</code>';
  }

  /** "3", or "1 of 3 shown" when part of a transaction's inputs or outputs was not on screen (the embedded data has what was). */
  function countText(shown, total) { return total != null && shown < total ? shown + ' of ' + total + ' shown' : String(shown); }

  function txBlock(model, nodes, edgesByTx, n) {
    var a = model.analysis && model.analysis.tx && model.analysis.tx[n.id] || { flags: [], change: null, chain: null };
    var es = edgesByTx.get(n.txid) || { ins: [], outs: [] };
    var h = '<section class="tx" id="tx-' + esc(n.txid) + '"><header><h3>' + esc(t(n.time)) + '</h3><code>' + esc(n.txid) + '</code>'
      + '<span>' + (n.confirmed ? 'block ' + esc(n.height) : n.confirmed === false ? 'unconfirmed' : '') + '</span>'
      + '<span>' + (n.fee != null ? 'fee ' + esc(n.fee) + ' sat' : '') + '</span></header>';
    if (a.flags.length) h += '<p>' + a.flags.map(function (f) { return '<span class="chip" title="' + esc(f.title) + '">' + esc(f.short) + '</span>'; }).join('') + '</p>' + '<ul class="reasons">' + a.flags.map(function (f) { return '<li>' + esc(f.title) + '</li>'; }).join('') + '</ul>';
    h += '<div class="cols"><table><tr><th colspan="2">Inputs (' + countText(es.ins.length, n.nIn) + ')</th></tr>';
    es.ins.slice(0, MAX_ROWS).forEach(function (e) { h += '<tr><td>' + vertexText(model, nodes, e.source) + '</td><td class="num">' + amountCell(model, e.amount, n.time) + '</td></tr>'; });
    if (es.ins.length > MAX_ROWS) h += '<tr><td colspan="2" class="hint">… and ' + (es.ins.length - MAX_ROWS) + ' more (all of them are in the embedded data)</td></tr>';
    h += '</table><table><tr><th colspan="2">Outputs (' + countText(es.outs.length, n.nOut) + ')</th></tr>';
    es.outs.slice(0, MAX_ROWS).forEach(function (e) {
      var isChange = a.change && a.change.edgeId === e.id;
      var spent = e.spent === true ? 'spent by <code>' + esc(e.spentBy ? e.spentBy.txid.slice(0, 12) + '…' : '?') + '</code>' : e.spent === false ? 'unspent' : 'spending unknown';
      h += '<tr class="' + (isChange ? 'chg' : '') + '"><td>' + vertexText(model, nodes, e.target) + '<div class="hint">' + spent + (isChange ? ' · <b>' + (a.change.confidence === 'high' ? 'likely' : 'possible') + ' change</b> (' + esc(a.change.confidence) + ' confidence)' : '') + '</div></td><td class="num">' + amountCell(model, e.amount, n.time) + '</td></tr>';
    });
    if (es.outs.length > MAX_ROWS) h += '<tr><td colspan="2" class="hint">… and ' + (es.outs.length - MAX_ROWS) + ' more</td></tr>';
    h += '</table></div>';
    if (a.change) h += '<p><b>' + (a.change.confidence === 'high' ? 'Likely' : 'Possible') + ' change:</b> output ' + esc(a.change.vout) + ' (a guess, ' + esc(a.change.confidence) + ' confidence). Reasons:</p><ul class="reasons">' + a.change.reasons.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul>'
      + (a.change.confidence === 'high' ? '' : '<p class="hint">' + (a.change.reasons.length === 1 ? 'Only one sign points to this output. ' : '') + 'Treat it as a lead to check, not as the change: both outputs should be followed before relying on it.</p>');
    if (a.chain && !a.flags.some(function (f) { return f.kind === 'peel'; })) h += '<p class="hint">Step ' + esc(a.chain.step) + ' of ' + esc(a.chain.of) + ' in the possible peel chain ' + esc(a.chain.label) + '.</p>';
    if (n.fingerprintText) h += '<p class="fp">Wallet habits: ' + esc(n.fingerprintText) + '</p>';
    h += '<p class="hint">Retrieved ' + (n.fetchedAt != null ? esc(t(n.fetchedAt)) + (n.source ? ' from ' + esc(host(n.source)) : '') : 'at an unknown time (loaded before provenance was recorded, or imported)')
      + (n.spendsCheckedAt != null ? '; spent/unspent status as of ' + esc(t(n.spendsCheckedAt)) : '') + '.</p></section>';
    return h;
  }

  /**
   * model = {
   *   title, preparedBy, generated (ms),
   *   evidence: the object to embed (a workspace export of what is on screen plus an `evidence` block),
   *   nodes: [vertex objects], edges: [edge objects]  (what is on screen),
   *   analysis: { tx: {id: {flags:[{short,title}], change:{vout,edgeId,confidence,reasons}, chain:{label,step,of}}}, chains:[...], clusters:[...], skipped:{...} },
   *   known(address) -> {label, pack} | null,  fiat(sats, time) -> text | '',  fiatNote, image (a PNG data URL) | null,
   *   fingerprint(node) -> text | ''
   *   madeWith (the page that made it, 'Hopline workspace' when left out), scopeText (what the report covers, "what was on screen" when left out)
   * }
   * Resolves to { html, hash, docHash, text }:
   *   text      the embedded evidence, hash = its SHA-256 (robust: it covers one line of JSON, so line endings do not matter)
   *   docHash   the SHA-256 of the whole file with the document hash itself written as 64 zeros (strict: it covers every
   *             word of the report, so any edit to the readable part shows, and so does re-saving it with other line endings)
   */
  /**
   * What the report says, sorted by how it is known: read from the chain, worked out from what was read, guessed by a rule, or said by someone. Each row is a statement the report makes with
   * what it rests on and what would weaken it, all counted from this model (what is in the report, so what was left out is not in it). No score: a row says what it rests on, not how sure to be.
   * Returns [{ level, title, intro, rows: [{ what, rests, weakens: [text] }] }], the levels that have a row, in that order.
   */
  var LEVELS = [
    { level: 'chain', title: 'Read from the chain', intro: 'Facts the data source returned, as of the time each was fetched. They are as good as the source.' },
    { level: 'worked', title: 'Worked out from what was read', intro: 'Arithmetic and following spends on those facts. Nothing is guessed, but it holds only as far as what was loaded goes.' },
    { level: 'guess', title: 'Guessed by a rule', intro: 'Shapes and habits that point somewhere. Each rule can be wrong, and ordinary software produces the same shapes: these are things to look at, not leads.' },
    { level: 'claim', title: 'Said by someone', intro: 'A name, a note or an outside look-up is somebody\'s claim, a list\'s, a service\'s or the analyst\'s. It is not on the chain.' }
  ];
  function ledger(model) {
    var nodes = model.nodes || [], edges = model.edges || [], an = model.analysis || { tx: {}, chains: [], clusters: [], skipped: {} }, out = { chain: [], worked: [], guess: [], claim: [] };
    var txs = nodes.filter(function (n) { return n.type === 'tx' && n.loaded; }), stubs = nodes.filter(function (n) { return n.type === 'tx' && !n.loaded; }).length;
    var ins = new Map(), outs = new Map();
    edges.forEach(function (e) { if (e.kind === 'out') outs.set(e.source, (outs.get(e.source) || 0) + 1); else if (e.kind === 'in') ins.set(e.target, (ins.get(e.target) || 0) + 1); });
    var partial = txs.filter(function (n) { return typeof n.nIn === 'number' && typeof n.nOut === 'number' && ((ins.get(n.id) || 0) < n.nIn || (outs.get(n.id) || 0) < n.nOut); }).length;
    var unconf = txs.filter(function (n) { return n.confirmed === false; }).length;
    var bt = function (sats) { return Style.fmtBtc(sats) + ' BTC'; };

    if (txs.length) {
      var hosts = {}, fetched = txs.map(function (n) { return n.fetchedAt; }).filter(function (x) { return x != null; });
      txs.forEach(function (n) { if (n.source) hosts[host(n.source)] = true; });
      var weak = [];
      if (stubs) weak.push(plural(stubs, 'more transaction') + ' named by these ' + (stubs === 1 ? 'was' : 'were') + ' not loaded: nothing here says what ' + (stubs === 1 ? 'it holds' : 'they hold') + '.');
      if (partial) weak.push(plural(partial, 'transaction') + (partial === 1 ? ' is' : ' are') + ' loaded with only some of its inputs or outputs (a canvas link keeps only what was on screen): nothing is concluded from ' + (partial === 1 ? 'it' : 'them') + '.');
      if (unconf) weak.push(plural(unconf, 'transaction') + (unconf === 1 ? ' is' : ' are') + ' not confirmed yet, so ' + (unconf === 1 ? 'it' : 'they') + ' can still change or drop out.');
      if (model.leftOut && model.leftOut.left > 0) weak.push(fmtInt(model.leftOut.left) + ' vertices of the workspace were not on screen and are not in this report.');
      weak.push('A mistake or a delay of the source is not checked here; "unspent" means unspent when its status was last read.');
      out.chain.push({ what: plural(txs.length, 'transaction') + ' with their amounts, times and which output was spent by which transaction.',
                       rests: (Object.keys(hosts).length ? Object.keys(hosts).join(', ') : 'a data source that was not recorded') + (fetched.length ? ', fetched between ' + t(Math.min.apply(null, fetched)) + ' and ' + t(Math.max.apply(null, fetched)) : '') + '.', weakens: weak });
    }

    var mo = model.money;
    if (mo && (mo.received > 0 || mo.coins > 0)) {
      var wk = [];
      if (mo.unchecked && mo.unchecked.count) wk.push(plural(mo.unchecked.count, 'coin') + ' (' + bt(mo.unchecked.sats) + ') ' + (mo.unchecked.count === 1 ? 'was' : 'were') + ' not checked: nobody asked the server whether ' + (mo.unchecked.count === 1 ? 'it is' : 'they are') + ' spent.');
      if (mo.resting && mo.resting.count) wk.push('Resting means unspent when the spends were read, at the time shown beside it, not now.');
      if (mo.mixed && mo.mixed.count) wk.push(plural(mo.mixed.count, 'transaction') + ' spent these coins together with ' + bt(mo.mixed.foreign) + ' from others: the exact ledger stops there' + (mo.beyond ? ' and the part past it is a range for each coin, not a split' : '') + '.');
      if (mo.gap && mo.gap.count) wk.push(plural(mo.gap.count, 'coin') + ' went to outputs the report does not hold.');
      if (mo.closes === false) wk.push('What was received does not equal what is accounted for' + (mo.off ? ' (' + bt(Math.abs(mo.off)) + ' apart)' : '') + (mo.truncated ? '; the run was cut short at its limit' : '') + '.');
      out.worked.push({ what: bt(mo.received) + ' reached ' + ((mo.refs || []).join(', ') || 'the reference') + '; where each of ' + plural(mo.coins, 'coin') + ' is now.',
                        rests: 'The transactions in this report, followed coin by coin: each step is the transaction that spent the coin before it, never a match of addresses.', weakens: wk });
    }
    var tr = model.trace;
    if (tr && tr.route && tr.route.steps) {
      var rt = tr.route, merges = rt.steps.filter(function (st) { return st.merges; }).length, nl = rt.steps.filter(function (st) { return st.loaded === false; }).length, wr = [];
      if (rt.viaHub && rt.viaHub.length) wr.push('Only found across ' + rt.viaHub.join(', ') + ', a service wallet that mixes everyone\'s coins: this is not evidence of a link.');
      if (merges) wr.push(plural(merges, 'step') + ' merge' + (merges === 1 ? 's' : '') + ' many inputs, where coins of other origins join.');
      if (nl) wr.push(plural(nl, 'step') + (nl === 1 ? ' is' : ' are') + ' not loaded and known only from the spends on either side.');
      wr.push('A route shows that the money could have travelled that way, not that it did, and not that one person moved it.');
      out.worked.push({ what: 'A route from ' + rt.fromName + ' to ' + rt.toName + ' through ' + plural(rt.steps.length, 'transaction') + '.', rests: 'Each step is the transaction that spent the coin before it.', weakens: wr });
    }
    if (tr && tr.handoffs && tr.handoffs.length) out.worked.push({ what: plural(tr.handoffs.length, 'place') + ' where the trail meets a wallet that a list names as a service.', rests: 'The spends into and out of that wallet; that it is a service is a name, a claim listed under Said by someone.',
                                                                     weakens: ['A deposit address of a service is not the service\'s own wallet: what happened inside the service is not on the chain.'] });

    var wn = model.whatsNew;
    if (wn && wn.counts) {
      var wsince = wn.label || 'the earlier state', wcn = wn.counts, wnWeak = ['A transaction that is new here may be old on the chain and only new to this canvas, and a coin that is not shown as spent may have been spent where nobody looked.',
                                                                              'Only what is in this report was compared: a transaction that was hidden or not on screen is neither new nor old here.'];
      if (!wn.common && wn.nodes) wnWeak.unshift('No vertex of the earlier state is in this report: it is probably not the same case.');
      out.worked.push({ what: wn.empty ? 'Nothing is new since ' + wsince + '.' : plural(wcn.tx, 'transaction') + ' and ' + plural(wcn.wallets, 'wallet') + ' are new since ' + wsince + (wcn.spentOut ? ', and ' + plural(wcn.spentOut, 'spend') + ' of coins that were not known to be spent' : '') + '.',
                        rests: 'A comparison of this report with an earlier state of the same workspace, named by its label. Nothing was asked of the chain for it.', weakens: wnWeak });
    }
    var sr = model.sources;
    if (sr && sr.items && sr.items.length) {
      var tot = { n: 0, trail: 0, mixed: 0, looked: 0, deeper: 0, open: 0, cut: 0, off: 0 }, sw = [];
      sr.items.forEach(function (x) { tot.n += x.shown; tot.trail += x.trail.count; tot.mixed += x.mixed.count; tot.looked += x.looked.count; tot.deeper += x.looked.deeper || 0; tot.open += x.open.count; if (x.cut) tot.cut++; if (!x.closes) tot.off++; });
      if (tot.open) sw.push(plural(tot.open, 'input') + ' not looked at yet: nothing is known about where ' + (tot.open === 1 ? 'it' : 'they') + ' came from, and that is not the same as not from the case.');
      if (tot.mixed) sw.push(plural(tot.mixed, 'input') + ' may include money from the starting point: a range, not a split.');
      if (tot.deeper) sw.push(plural(tot.deeper, 'input') + ' looked at with none found ' + (tot.deeper === 1 ? 'has' : 'have') + ' loaded transactions further back than the ' + plural(sr.items[0].depth, 'step') + ' searched: that search stopped at its depth, not at the end of what is loaded.');
      if (tot.cut) sw.push('The search stopped at its limit of transactions in ' + plural(tot.cut, 'deposit') + '.');
      if (tot.off) sw.push('The groups do not add up to what went in for ' + plural(tot.off, 'deposit') + '.');
      sw.push('Only what is in this report was looked at, ' + plural(sr.items[0].depth, 'step') + ' back at most: money can have come from the starting point by a way that is not loaded.');
      out.worked.push({ what: 'Where the money of ' + plural(sr.items.length, 'deposit') + ' came from: of ' + plural(tot.n, 'input') + ', ' + tot.trail + ' from the starting point, ' + tot.mixed + ' may include it, ' + tot.looked + ' looked at with none found, ' + tot.open + ' not looked at yet.',
                        rests: 'The coin-by-coin ledger of where the money is now, and the transactions that made each input. Each input is counted and put in one group: there is no share and no score.', weakens: sw });
    }

    var flagged = txs.filter(function (n) { return (an.tx[n.id] || { flags: [] }).flags.length; }), kinds = {};
    flagged.forEach(function (n) { an.tx[n.id].flags.forEach(function (f) { kinds[f.short] = (kinds[f.short] || 0) + 1; }); });
    if (flagged.length) out.guess.push({ what: plural(flagged.length, 'transaction') + ' carry a pattern: ' + Object.keys(kinds).sort().map(function (k) { return k + ' ' + kinds[k]; }).join(', ') + '.',
                                         rests: 'Rules over the loaded transactions, listed under Method and limits.', weakens: ['Ordinary software produces the same shapes, and a pattern says nothing about who is behind it.'] });
    if (an.chains.length) out.guess.push({ what: plural(an.chains.length, 'possible peel chain') + '.', rests: 'A run of linked one-input, two-output transactions whose small output is the payment.', weakens: ['An ordinary wallet paying from one coin looks the same.'] });
    var changeTx = txs.filter(function (n) { return (an.tx[n.id] || {}).change; }), one = changeTx.filter(function (n) { return an.tx[n.id].change.reasons.length === 1; }).length, poss = changeTx.filter(function (n) { return an.tx[n.id].change.confidence !== 'high'; }).length;
    if (changeTx.length) out.guess.push({ what: plural(changeTx.length, 'output') + ' named as the likely change' + (poss ? ' (' + poss + ' of them only possible)' : '') + '.', rests: 'The reasons listed beside each, which are signs, not proof.',
                                          weakens: [one ? plural(one, 'guess') + ' rest' + (one === 1 ? 's' : '') + ' on one sign only.' : '', 'A payment that is also a round amount, or a wallet that pays itself, breaks it.'].filter(Boolean) });
    if (an.clusters.length) {
      var sk = an.skipped || {};
      out.guess.push({ what: plural(an.clusters.length, 'address cluster') + '.', rests: 'The common-input rule: addresses spent together as inputs of one transaction usually share an owner.',
                       weakens: ['A CoinJoin, a PayJoin or a shared wallet breaks it' + (sk.coinjoin || sk.excluded ? ' (' + (sk.coinjoin || 0) + ' CoinJoin-like and ' + (sk.excluded || 0) + ' excluded by hand were left out)' : '') + '.',
                                 an.clusters.some(function (c) { return c.service; }) ? plural(an.clusters.filter(function (c) { return c.service; }).length, 'cluster') + ' joined by what looks like a service sweeping its deposit addresses: its owner is probably the service, and the people who paid into those addresses are not linked by it.' : ''].filter(Boolean) });
    }
    var zn = model.zone;
    if (zn && zn.n > 0) out.guess.push({ what: 'The time of day of ' + plural(zn.n, 'event') + ' in which the money moved, read as the local time of whoever sent them.', rests: 'The block time or, where a service was asked, the time it first saw the transaction.',
                                         weakens: ['A block time is the miner\'s, not the sender\'s; a script, a shift pattern or travel looks different, and a few events say little.'] });
    var pt = model.patterns, np = pt ? pt.test.length + pt.handoff.length + pt.split.length : 0;
    if (np) out.guess.push({ what: plural(np, 'shape') + ' that are common in ordinary use (test payment, hand-off before confirming, split and collect).', rests: 'Rules over the amounts and the order of the transactions.', weakens: ['They are context, not findings: each is a thing to look at.'] });

    var wallets = nodes.filter(function (n) { return n.type === 'addr'; }), noted = wallets.filter(function (n) { return n.label || n.tag || n.note || (model.known && model.known(n.address)); });
    if (noted.length) {
      var gaps = 0, disagree = 0;
      noted.forEach(function (n) { var b = typeof model.nameBasis === 'function' ? model.nameBasis(n) : null; if (b && b.gap) gaps++; if (typeof model.disagree === 'function' && model.disagree(n.address)) disagree++; });
      var wc = [];
      if (gaps) wc.push(plural(gaps, 'name') + ' rest' + (gaps === 1 ? 's' : '') + ' on nothing recorded (no basis, or no source or date).');
      if (disagree) wc.push(plural(disagree, 'wallet') + ' ' + (disagree === 1 ? 'is' : 'are') + ' named differently by different lists.');
      wc.push('A name is a claim: a wallet can be reused, sold or mislabelled.');
      out.claim.push({ what: plural(noted.length, 'wallet') + ' with a name, a tag or a note.', rests: 'The basis the analyst wrote, or the list that gives it with the date of its data (see the table of labelled wallets).', weakens: wc });
    }
    var byModel = nodes.filter(function (n) { return n.noteBy && n.note; }).length;
    if (byModel) out.claim.push({ what: plural(byModel, 'note') + ' that include' + (byModel === 1 ? 's' : '') + ' words a language model wrote.', rests: 'The analyst read them and kept them; each is marked beside it.', weakens: ['A model\'s words are not a source: they are as good as the evidence they were written from, and a model can be wrong.'] });
    var lk = lookupInfo(model);
    if (lk) out.claim.push({ what: plural(lk.rows.length, 'answer') + ' from outside look-up services.', rests: 'Each wallet was sent to the service on request, one at a time.', weakens: ['It is the service\'s claim, shown with the service and the time; it is not on the chain.'] });
    var te = timeInfo(model);
    if (te) out.claim.push({ what: plural(te.rows.length, 'first-seen time') + ' asked of an outside service.', rests: 'What the service recorded when it saw the transaction on the network.', weakens: ['A service that saw it late, or has no record, says nothing about when it was sent.'] });

    return LEVELS.map(function (l) { return { level: l.level, title: l.title, intro: l.intro, rows: out[l.level] }; }).filter(function (l) { return l.rows.length; });
  }

  var ZERO = new Array(65).join('0'), DOC_P = '<p class="hash" id="document-hash">' + ZERO + '</p>';
  function build(model) {
    var text = evidenceText(model.evidence);
    return sha256Hex(text).then(function (hash) {
      var html = render(model, text, hash);
      return sha256Hex(html).then(function (docHash) { return { html: html.replace(DOC_P, function () { return DOC_P.replace(ZERO, docHash); }), hash: hash, docHash: docHash, text: text }; });
    });
  }

  function render(model, text, hash) {
    var nodes = new Map(), edgesByTx = new Map();
    model.nodes.forEach(function (n) { nodes.set(n.id, n); });
    model.edges.forEach(function (e) {
      var tx = nodes.get(e.kind === 'out' ? e.source : e.target); if (!tx || tx.type !== 'tx') return;
      var rec = edgesByTx.get(tx.txid) || { ins: [], outs: [] }; edgesByTx.set(tx.txid, rec);
      (e.kind === 'out' ? rec.outs : rec.ins).push(e);
    });
    edgesByTx.forEach(function (r) { r.ins.sort(function (a, b) { return (a.vin || 0) - (b.vin || 0); }); r.outs.sort(function (a, b) { return (a.vout || 0) - (b.vout || 0); }); });
    var txs = model.nodes.filter(function (n) { return n.type === 'tx' && n.loaded; }).sort(function (a, b) { return (a.time == null ? Infinity : a.time) - (b.time == null ? Infinity : b.time) || (a.txid < b.txid ? -1 : 1); });
    var stubs = model.nodes.filter(function (n) { return n.type === 'tx' && !n.loaded; }).length;
    var wallets = model.nodes.filter(function (n) { return n.type === 'addr'; });
    var an = model.analysis || { tx: {}, chains: [], clusters: [], skipped: { coinjoin: 0, excluded: 0 } };
    var times = txs.map(function (n) { return n.time; }).filter(function (x) { return x != null; });
    var fetched = txs.map(function (n) { return n.fetchedAt; }).filter(function (x) { return x != null; });
    var sources = {}; txs.forEach(function (n) { if (n.source) sources[host(n.source)] = (sources[host(n.source)] || 0) + 1; });
    var title = model.title || 'Hopline investigation report', h = [];
    model.nodes.forEach(function (n) { if (n.type === 'tx' && n.loaded && model.fingerprint) n.fingerprintText = model.fingerprint(n) || ''; });

    h.push('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + esc(title) + '</title><style>' + CSS + '</style></head><body>');
    h.push('<h1>' + esc(title) + '</h1><p class="meta">' + (model.preparedBy ? 'Prepared by ' + esc(model.preparedBy) + ' · ' : '') + 'generated ' + esc(t(Math.floor((model.generated || Date.now()) / 1000))) + ' · made with ' + esc(model.madeWith || 'Hopline workspace') + ' · all times UTC · a transaction\'s time is the time of its block</p>');
    h.push('<div class="notice"><b>Read this first.</b> The facts here (transactions, amounts, times, which output was spent by which transaction) come from the blockchain data source named below and were fetched at the times shown. The <i>findings</i> (patterns, likely change, address clusters) are heuristics: they are guesses with their reasons stated, not proof of who controls what.</div>');
    if (model.leftOut && model.leftOut.left > 0) {                              // the workspace holds more than was on screen: say how much this report leaves out
      var lo = model.leftOut;
      h.push('<div class="notice"><b>Not everything that was loaded is in this report.</b> ' + esc(fmtInt(lo.left)) + ' of the ' + esc(fmtInt(lo.total)) + ' vertices in the workspace (' + esc(fmtInt(lo.transactions)) + (lo.transactions === 1 ? ' transaction' : ' transactions') + ', ' + esc(fmtInt(lo.wallets)) + (lo.wallets === 1 ? ' wallet' : ' wallets') + (lo.other ? ', ' + esc(fmtInt(lo.other)) + ' of other kinds' : '')
        + ') were not on screen when it was made, so nothing about them is here, including any finding that rests on them. To keep all of it, export the workspace as JSON without <i>Visible part only</i>, or show them and make the report again.</div>');
    }

    h.push('<h2>Summary</h2><table><tr><th>What is covered</th><td>' + plural(txs.length, 'transaction') + ' loaded' + (stubs ? ' (and ' + stubs + ' more referenced but not loaded)' : '') + ', ' + plural(wallets.length, 'wallet') + ', ' + plural(model.edges.length, 'movement') + '. ' + esc(model.scopeText || 'This is what was on screen when the report was made.') + '</td></tr>'
      + '<tr><th>Time span</th><td>' + (times.length ? esc(t(Math.min.apply(null, times))) + ' to ' + esc(t(Math.max.apply(null, times))) : 'no confirmed transaction') + '</td></tr>'
      + '<tr><th>Data source</th><td>' + (Object.keys(sources).length ? Object.keys(sources).map(function (k) { return esc(k) + ' (' + plural(sources[k], 'transaction') + ')'; }).join(', ') : 'not recorded') + (fetched.length ? '; fetched between ' + esc(t(Math.min.apply(null, fetched))) + ' and ' + esc(t(Math.max.apply(null, fetched))) : '') + '</td></tr>'
      + (model.fiatNote ? '<tr><th>Fiat values</th><td>' + esc(model.fiatNote) + '</td></tr>' : '') + '</table>');

    var lg = ledger(model);
    if (lg.length) {
      h.push('<h2>What the evidence supports</h2><p class="hint">The statements of this report by how each is known, with what it rests on and what would weaken it, counted from what is in this report. It is not a score: a row says what to check, not how sure to be.</p>');
      lg.forEach(function (l) {
        h.push('<h3>' + esc(l.title) + '</h3><p class="hint">' + esc(l.intro) + '</p><table class="ledger"><tr><th>What the report says</th><th>It rests on</th><th>What would weaken it</th></tr>');
        l.rows.forEach(function (r) { h.push('<tr><td>' + esc(r.what) + '</td><td>' + esc(r.rests) + '</td><td><ul class="reasons">' + r.weakens.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul></td></tr>'); });
        h.push('</table>');
      });
    }

    var wnr = model.whatsNew;
    if (wnr && wnr.counts) {
      var wsn = wnr.label || 'the earlier state', wcc = wnr.counts;
      h.push('<h2>What is new since an earlier state</h2><p class="hint">What the transactions and wallets of this report hold that <b>' + esc(wsn) + '</b> did not. It says what changed in what is loaded, not what is true of the chain: a transaction that is new here may be old on the chain and only new to this canvas, and a coin that is not shown as spent may have been spent where nobody looked. Nothing here is a finding.</p>');
      if (!wnr.common && wnr.nodes) h.push('<p class="notice">No vertex of the earlier state is in this report: this is probably not the same case.</p>');
      if (wnr.empty) h.push('<p>Nothing is new since ' + esc(wsn) + '.</p>');
      else {
        h.push('<p>' + esc(plural(wcc.tx, 'transaction')) + ' and ' + esc(plural(wcc.wallets, 'wallet')) + ' are new' + (wcc.restingMoved ? ', and ' + esc(plural(wcc.restingMoved, 'entry', 'entries')) + (wcc.restingMoved === 1 ? ' spends' : ' spend') + ' coins that were unspent in the earlier state (listed first)' : '') + '.</p>');
        wnr.groups.forEach(function (g) {
          h.push('<h3>' + esc(g.title) + ' (' + esc(g.total) + ')</h3>');
          if (g.rows.some(function (r) { return r.txid; })) h.push('<table><tr><th>When (UTC)</th><th>Transaction</th><th>What</th></tr>' + g.rows.map(function (r) { return '<tr><td>' + esc(r.time) + '</td><td>' + (r.txid ? '<code>' + esc(r.txid) + '</code>' : '') + '</td><td>' + esc(r.text) + '</td></tr>'; }).join('') + '</table>');
          else h.push('<ul>' + g.rows.map(function (r) { return '<li>' + esc(r.text) + '</li>'; }).join('') + '</ul>');
          if (g.more) h.push('<p class="hint">The first ' + esc(g.rows.length) + ' of ' + esc(g.total) + ' are listed.</p>');
        });
        if (wnr.confirmed) h.push('<p>' + esc(plural(wnr.confirmed, 'transaction')) + (wnr.confirmed === 1 ? ' was' : ' were') + ' not confirmed in the earlier state and ' + (wnr.confirmed === 1 ? 'is' : 'are') + ' now.</p>');
        if (wnr.times) h.push('<p>' + esc(plural(wnr.times, 'transaction')) + (wnr.times === 1 ? ' has' : ' have') + ' a first-seen time from an outside service that the earlier state did not have.</p>');
      }
    }

    h.push('<h2>Key findings</h2>');
    var flagged = txs.filter(function (n) { return (an.tx[n.id] || { flags: [] }).flags.length; });
    if (!flagged.length && !an.chains.length && !an.clusters.length && !wallets.some(function (n) { return n.label || n.tag || (model.known && n.address && model.known(n.address)); })) h.push('<p>Nothing notable was flagged in this selection.</p>');
    if (flagged.length) {
      h.push('<h3>Transaction patterns (' + flagged.length + ')</h3><table><tr><th>Time</th><th>Transaction</th><th>Pattern and why</th></tr>');
      flagged.slice(0, 200).forEach(function (n) { h.push('<tr><td>' + esc(t(n.time)) + '</td><td><a href="#tx-' + esc(n.txid) + '"><code>' + esc(n.txid.slice(0, 16)) + '…</code></a></td><td>' + an.tx[n.id].flags.map(function (f) { return '<span class="chip">' + esc(f.short) + '</span> ' + esc(f.title); }).join('<br>') + '</td></tr>'); });
      h.push('</table>');
    }
    if (an.chains.length) {
      h.push('<h3>Possible peel chains (' + an.chains.length + ')</h3><p class="hint">A run of transactions that each pay a smaller amount out of a single coin and pass the rest on. Ordinary wallets paying from one coin look the same.</p><table><tr><th>Chain</th><th>Transactions</th><th>Started with</th><th>Peeled off</th><th>Ended with</th><th>Last coin</th></tr>');
      an.chains.forEach(function (c) { h.push('<tr><td>' + esc(c.label) + '</td><td class="num">' + esc(c.ids.length) + '</td><td class="num">' + amountCell(model, c.start, null) + '</td><td class="num">' + amountCell(model, c.totalPeeled, null) + '</td><td class="num">' + amountCell(model, c.end, null) + '</td><td>' + esc(c.continues) + '</td></tr>'); });
      h.push('</table>');
    }
    if (an.clusters.length) {
      h.push('<h3>Address clusters (' + an.clusters.length + ')</h3><p class="hint">Addresses that were spent together as inputs of one transaction, which usually means one owner. CoinJoin-like transactions and any you excluded are not used'
        + (an.skipped && (an.skipped.coinjoin || an.skipped.excluded) ? ' (' + (an.skipped.coinjoin || 0) + ' CoinJoin-like, ' + (an.skipped.excluded || 0) + ' excluded by hand)' : '') + '.'
        + (an.clusters.some(function (c) { return c.service; }) ? ' A cluster marked <i>service sweep</i> is joined by a transaction that looks like a service sweeping its deposit addresses: its addresses are probably the service\'s own, so the people who paid into them are not linked to each other by it.' : '') + '</p><table><tr><th>Cluster</th><th>Addresses</th><th>Linked by</th></tr>');
      an.clusters.slice(0, 100).forEach(function (c) {
        h.push('<tr><td>' + esc(c.label) + (c.service ? '<div class="hint">service sweep: ' + c.sweeps.length + ' of ' + c.txs.length + ' links</div>' : '') + (c.size > c.addrs.length ? '<div class="hint">' + c.addrs.length + ' of ' + c.size + ' shown</div>' : '') + '</td><td>' + c.addrs.slice(0, 12).map(function (id) { return '<code>' + esc(id.replace(/^addr:/, '')) + '</code>'; }).join('<br>') + (c.addrs.length > 12 ? '<br>… and ' + (c.addrs.length - 12) + ' more' : '') + '</td><td>' + plural(c.txs.length, 'transaction') + ' shown</td></tr>');
      });
      h.push('</table>');
    }
    var noted = wallets.filter(function (n) { return n.label || n.tag || n.note || (model.known && model.known(n.address)); });
    if (noted.length) {
      var withBasis = typeof model.nameBasis === 'function';
      h.push('<h3>Labelled wallets (' + noted.length + ')</h3><table><tr><th>Address</th><th>Name</th><th>Note</th>' + (withBasis ? '<th>What the name rests on</th>' : '') + '</tr>');
      noted.slice(0, MAX_WALLETS).forEach(function (n) {
        var k = model.known && model.known(n.address), nb = withBasis ? model.nameBasis(n) : null;
        h.push('<tr><td><code>' + esc(n.address) + '</code></td><td>' + esc(walletName(model, n)) + (k && k.category ? ' <span class="hint">[' + esc(k.category) + ']</span>' : '') + '</td><td>' + esc(n.note || (k && k.note) || '') + (n.note && n.noteBy ? ' <span class="hint">[includes words written by ' + esc(n.noteBy) + ', kept by the analyst]</span>' : '') + '</td>'
          + (withBasis ? '<td' + (nb && nb.gap ? ' class="gap"' : '') + '>' + esc(nb ? nb.text : '') + '</td>' : '') + '</tr>');
      });
      h.push('</table>' + (withBasis ? '<p class="hint">A name is a claim. What it rests on is the basis the analyst wrote for it, or the list that gives it with the date of its data; a name with <i>no basis recorded</i>, or on the built-in list with <i>no source or date recorded</i>, is a claim nobody here can trace.</p>' : ''));
      var src = packSources(model, noted);
      if (src.length) h.push('<h3>Sources of the names</h3><ul class="reasons">' + src.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ul>');
    }

    if (model.trace) {                                                         // how far the trace got: the lit route, the hand-offs to services, where the trail is still open
      var tr = model.trace, plainId = function (id) { return String(id).replace(/^(addr|tx):/, ''); };
      h.push('<h2>How far the trace got</h2><p class="hint">Money is followed coin by coin: each step is the transaction that spent the coin before it, never a match of addresses. Only what is on screen and was loaded is covered, so a missing row only means none was found there. ' + (tr.reference ? 'Reference: <b>' + esc(tr.referenceName || plainId(tr.reference)) + '</b> <code>' + esc(plainId(tr.reference)) + '</code>.' : 'The reference is not on screen, so it is not named here.') + '</p>');
      if (tr.route) {
        var rt = tr.route;
        h.push('<h3>Route: ' + esc(rt.fromName) + ' to ' + esc(rt.toName) + ' (' + plural(rt.steps.length, 'transaction') + ')</h3>'
          + (rt.viaHub && rt.viaHub.length ? '<div class="notice"><b>Only found across ' + esc(rt.viaHub.join(', ')) + '</b>, a service wallet that mixes everyone\'s coins: this is not evidence of a link.</div>' : '')
          + '<table><tr><th>#</th><th>Transaction</th><th>Time</th><th>Inputs → outputs</th><th>The coin</th><th>Note</th></tr>');
        rt.steps.forEach(function (st, i) {
          h.push('<tr><td>' + (i + 1) + '</td><td><a href="#tx-' + esc(st.txid) + '"><code>' + esc(st.txid.slice(0, 16)) + '…</code></a></td><td>' + esc(t(st.time)) + '</td><td class="num">' + esc((st.nIn == null ? '?' : st.nIn) + ' → ' + (st.nOut == null ? '?' : st.nOut))
            + '</td><td class="num">' + (st.coinOut == null ? '' : amountCell(model, st.coinOut, st.time)) + '</td><td>' + [st.merges ? 'merges many inputs: coins of other origins join the route here' : '', st.loaded === false ? 'not loaded: known from the spends on either side of it' : ''].filter(Boolean).join('; ') + '</td></tr>');
        });
        h.push('</table>');
      }
      if (tr.handoffs && tr.handoffs.length) {
        var anyNamed = tr.handoffs.some(function (r) { return r.kind === 'named'; });
        h.push('<h3>' + (anyNamed ? 'Hand-offs' : 'Service hand-offs') + ' (' + tr.handoffs.length + ')</h3><p class="hint">Where the trail meets a wallet that a list names as a service: money going into it (a deposit) or coming out of it (a withdrawal), oldest first. The wallet just before a deposit, or just after a withdrawal, is a candidate for the deposit address or the customer\'s wallet; a request to the service names the transaction, the time and the amount. '
          + (anyNamed ? 'A row marked <i>named</i> is a wallet a sanctions or ransomware list names, not a service: the trail goes on through it. ' : '') + 'A name is the list\'s claim, not proof.</p>'
          + '<table><tr><th>Direction</th><th>' + (anyNamed ? 'Name' : 'Service') + '</th><th>' + (anyNamed ? 'Wallet' : 'Service wallet') + '</th><th>Transaction</th><th>Time</th><th>Amount</th><th>Wallet before / after</th><th>Steps</th><th>What the name rests on</th></tr>');
        tr.handoffs.slice(0, MAX_ROWS * 2).forEach(function (r) {
          var nm = r.kind === 'named', dep = r.dir === 'deposit';
          h.push('<tr><td>' + (nm ? (dep ? 'into the wallet' : 'out of the wallet') : (dep ? 'deposit (into the service)' : 'withdrawal (out of the service)')) + '</td><td>' + (nm ? '<i>named</i> ' : '') + esc(r.service) + '</td><td><code>' + esc(r.address) + '</code></td><td><a href="#tx-' + esc(r.txid) + '"><code>' + esc(r.txid.slice(0, 16)) + '…</code></a></td><td>'
            + esc(t(r.time)) + '</td><td class="num">' + amountCell(model, r.amount, r.time) + '</td><td>' + (r.walletAddress ? '<code>' + esc(r.walletAddress) + '</code>' : '') + '</td><td class="num">' + esc(r.depth) + '</td><td>' + esc(r.nameBasis || '') + '</td></tr>');
        });
        h.push('</table>' + (tr.handoffs.length > MAX_ROWS * 2 ? '<p class="hint">The first ' + (MAX_ROWS * 2) + ' of ' + tr.handoffs.length + ' are listed.</p>' : ''));
      }
      [['next', 'Where the money went'], ['prev', 'Where the money came from']].forEach(function (d) {
        var o = tr.openEnds && tr.openEnds[d[0]];
        if (!o || !(o.count || (o.named && o.named.length))) return;
        h.push('<h3>' + d[1] + ': open ends (' + o.count + ')</h3>');
        if (o.count) h.push('<p class="hint">' + plural(o.count, 'branch', 'branches') + (o.sats ? ' (' + esc(Style.fmtBtc(o.sats)) + ' BTC in the outputs)' : '') + ' could be followed further: ' + (d[0] === 'next'
          ? (o.unchecked ? plural(o.unchecked, 'output') + ' never looked up to see whether it was spent' : '') + (o.unchecked && o.notLoaded ? ', ' : '') + (o.notLoaded ? plural(o.notLoaded, 'spender') + ' not loaded' : '')
          : plural(o.count, 'input') + ' whose funding transaction is not loaded') + '.</p>');
        if (o.named && o.named.length) h.push('<p class="hint">Branches that ended at a named wallet: ' + o.named.map(function (n) { return esc(n.label) + ' (' + esc(Style.fmtBtc(n.sats)) + ' BTC)'; }).join(', ') + '.</p>');
        if (o.rows && o.rows.length) {
          h.push('<table><tr><th>Wallet</th><th>Amount</th><th>Transaction</th><th>Steps from the reference</th></tr>');
          o.rows.forEach(function (r) {
            h.push('<tr><td>' + (r.address ? '<code>' + esc(r.address) + '</code>' : 'spender not loaded') + '</td><td class="num">' + (r.amount == null ? '' : amountCell(model, r.amount, null)) + '</td><td><a href="#tx-' + esc(r.txid) + '"><code>' + esc(String(r.txid).slice(0, 16)) + '…</code></a></td><td class="num">' + esc(r.depth) + '</td></tr>');
          });
          h.push('</table>' + (o.count > o.rows.length ? '<p class="hint">The first ' + o.rows.length + ' of ' + o.count + ' are listed; the embedded data has the transactions.</p>' : ''));
        }
      });
    }

    if (model.groups && model.groups.length) {                                 // vertices on the screen that stood for several others: say what, and list every one of them
      h.push('<h2>Groups shown as one vertex</h2><p class="hint">On the screen each of these was a single vertex standing for several transactions or outputs that were not drawn one by one. They are listed here in full: none was left out.</p>');
      model.groups.forEach(function (g) {
        h.push('<h3>' + esc(g.label ? g.label + ' (' + g.text + ')' : g.text) + '</h3>' + (g.tag || g.note ? '<p>' + (g.tag ? '<span class="chip">' + esc(g.tag) + '</span> ' : '') + esc(g.note || '') + '</p>' : '') + '<p class="hint">' + plural(g.count, 'member') + ' · ' + esc(Style.fmtBtc(g.total)) + ' BTC in total (each ' + esc(Style.fmtBtc(g.min)) + ' to ' + esc(Style.fmtBtc(g.max)) + ') · '
          + (g.first == null ? 'times unknown' : esc(t(g.first)) + (g.last !== g.first ? ' to ' + esc(t(g.last)) : '')) + ' · ' + (g.dir === 'next' ? 'forward from' : 'behind') + ' <code>' + esc(String(g.anchor).replace(/^(tx|addr):/, '')) + '</code></p>'
          + '<table><tr><th>Member</th><th>Amount</th><th>Time</th></tr>');
        g.members.slice(0, MAX_TX).forEach(function (m) { h.push('<tr><td><code>' + esc(String(m.id).replace(/^(tx|addr):/, '')) + '</code></td><td class="num">' + amountCell(model, m.amount, m.time) + '</td><td>' + esc(t(m.time)) + '</td></tr>'); });
        h.push('</table>' + (g.members.length > MAX_TX ? '<p class="hint">The first ' + MAX_TX + ' of ' + g.members.length + ' are listed; the embedded data has them all.</p>' : ''));
      });
    }

    if (model.image) h.push('<h2>The graph</h2><p class="hint">The view as it was on screen.</p><img class="graph" alt="The transaction graph as it was on screen" src="' + esc(model.image) + '">');

    var mo = model.money;
    if (mo && (mo.received > 0 || mo.coins > 0)) {
      var bt = function (sats) { return esc(Style.fmtBtc(sats)) + ' BTC'; };
      var place = function (label, p, hint) {
        if (!p || !p.count) return '';
        return '<tr><td>' + esc(label) + (hint ? ' <span class="hint">' + esc(hint) + '</span>' : '') + '</td><td class="num">' + p.count + '</td><td class="num">' + bt(p.sats) + '</td><td>'
          + p.wallets.slice(0, 6).map(function (x) { return '<code>' + esc(x.address) + '</code>' + (x.name ? ' ' + esc(x.name) : '') + ' <span class="hint">' + bt(x.amount) + (x.readAt != null ? ', read ' + esc(t(x.readAt)) : '') + '</span>'; }).join('<br>')
          + (p.walletCount > 6 ? '<br><span class="hint">… and ' + (p.walletCount - 6) + ' more wallets</span>' : '') + '</td></tr>';
      };
      h.push('<h2>Where the money is now</h2><p class="hint">The money that reached ' + esc((mo.refs || []).join(', ')) + ' (' + bt(mo.received) + ' in this report), followed coin by coin through the transactions in this report to where each coin is now. '
        + 'What is <i>resting</i> was unspent when the spends of its transaction were read (the time is shown); it is not a finding, because the server\'s answer changes. A coin <i>not checked</i> is one nobody asked the server about, which is not the same as still there. '
        + 'A coin <i>moved on</i> was spent by a transaction that is not in this report, so the trail is open there. A transaction that spent these coins together with others is <i>mixed</i>: nothing is guessed about its outputs.</p>'
        + '<table><tr><th>Where</th><th>Coins</th><th>Amount</th><th>Wallets</th></tr>'
        + place('Resting (unspent)', mo.resting) + place('Not checked', mo.unchecked, 'not known whether spent') + place('Moved on, not followed', mo.movedOn, 'spent by a transaction that is not in this report') + place('Named wallets', mo.named, 'a name that ends a trail')
        + (mo.mixed && mo.mixed.count ? '<tr><td>Mixed with other money <span class="hint">not followed</span></td><td class="num">' + mo.mixed.count + '</td><td class="num">' + bt(mo.mixed.sats) + '</td><td><span class="hint">together with ' + bt(mo.mixed.foreign) + ' from others, in ' + mo.mixed.txids.map(function (x) { return '<code>' + esc(x) + '</code>'; }).join(', ') + '</span></td></tr>' : '')
        + (mo.gap && mo.gap.count ? '<tr><td>Not in this report <span class="hint">outputs of partly loaded transactions</span></td><td class="num">' + mo.gap.count + '</td><td class="num">' + bt(mo.gap.sats) + '</td><td></td></tr>' : '')
        + '<tr><td>Fees on the way</td><td class="num">' + mo.txs + '</td><td class="num">' + esc(fmtInt(mo.fees)) + ' sat</td><td></td></tr>'
        + '<tr><th>Received</th><th></th><th class="num">' + bt(mo.received) + '</th><th>' + (mo.closes ? 'Everything received is accounted for.' : mo.truncated ? 'The trail was cut short: the numbers do not add up.' : 'Does not add up: ' + bt(mo.sum) + ' accounted for, ' + esc(fmtInt(Math.abs(mo.off))) + ' sat ' + (mo.off > 0 ? 'unaccounted' : 'too many') + '.') + '</th></tr></table>');
      var by = mo.beyond;
      if (by && (by.txs || (by.stopped && by.stopped.count))) {
        var range = function (lo, hi) { return lo === hi ? bt(hi) : esc(Style.fmtBtc(lo)) + ' to ' + bt(hi); };
        var bplace = function (label, p, hint) {
          if (!p || !p.count) return '';
          return '<tr><td>' + esc(label) + (hint ? ' <span class="hint">' + esc(hint) + '</span>' : '') + '</td><td class="num">' + p.count + '</td><td class="num">' + range(p.lo, p.hi) + '</td><td>'
            + p.wallets.slice(0, 6).map(function (x) { return '<code>' + esc(x.address) + '</code>' + (x.name ? ' ' + esc(x.name) : '') + ' <span class="hint">' + range(x.lo, x.hi) + (x.readAt != null ? ', read ' + esc(t(x.readAt)) : '') + '</span>'; }).join('<br>')
            + (p.walletCount > 6 ? '<br><span class="hint">… and ' + (p.walletCount - 6) + ' more wallets</span>' : '') + '</td></tr>';
        };
        h.push('<h3>Past the mixed spends</h3><p class="hint">' + bt(by.trail) + ' of these coins went into the mixed spends above, together with money from others. Nothing is guessed about how the two were split, so for each coin the least and the most of it that can be this money are shown: '
          + 'at the least what is left when every satoshi that came in from others sits in that coin, at the most all of it, and the same is carried through every later transaction. A wide range means much came in from others. It is a range, not a share, and not a finding about who holds the money.</p>'
          + '<table><tr><th>Where</th><th>Coins</th><th>Could be (least to most)</th><th>Wallets</th></tr>'
          + bplace('Resting (unspent)', by.resting) + bplace('Not checked', by.unchecked, 'not known whether spent') + bplace('Moved on, not followed', by.movedOn, 'spent by a transaction that is not in this report') + bplace('Named wallets', by.named, 'a name that ends a trail')
          + (by.gap && by.gap.count ? '<tr><td>Not in this report <span class="hint">outputs of partly loaded transactions</span></td><td class="num">' + by.gap.count + '</td><td class="num">' + range(by.gap.lo, by.gap.hi) + '</td><td></td></tr>' : '')
          + '<tr><td>Fees on the way</td><td class="num">' + by.txs + '</td><td class="num">' + range(by.fees.lo, by.fees.hi) + '</td><td></td></tr></table>'
          + (by.stopped && by.stopped.count ? '<p class="hint">Not carried through ' + stoppedWords(by.stopped.count, by.stopped.sweeps).noun + ' (' + by.stopped.txids.map(function (x) { return '<code>' + esc(x) + '</code>'; }).join(', ') + '): ' + stoppedWords(by.stopped.count, by.stopped.sweeps).why + ' there.</p>' : '')
          + (by.truncated ? '<p class="hint">The trail was cut short, so this is not all of it.</p>' : ''));
      }
    }

    var srr = model.sources;
    if (srr && srr.items && srr.items.length) {
      var sbt = function (sats) { return esc(Style.fmtBtc(sats)) + ' BTC'; }, sdepth = srr.items[0].depth;
      h.push('<h2>Where the money of the deposits came from</h2><p class="hint">For each transaction where the trail went into a wallet that a list names (the hand-offs under How far the trace got), its inputs sorted by what the loaded transactions say about the coin each one spends, measured from ' + esc((srr.starts || []).join(', ') || 'the starting point') + '. '
        + 'A deposit that sweeps many inputs holds money of many people: this says how much of it is traced to the starting point and how much nobody has looked at. It is not a finding and there is no share or score: <i>not looked at yet</i> is not the same as <i>not from there</i>. Only what is on screen when the report is made was looked at: a transaction that was loaded but is not drawn counts as not looked at yet, and an input that is not on screen is counted as not in this report.</p>');
      var SG = [['trail', 'From the starting point', 'The ledger followed all of each of these coins from the starting point.'],
                ['mixed', 'May include it', 'The money was mixed with others\' on the way, or lies behind a spend that gave no range: part of the coin can be the starting point\'s.'],
                ['looked', 'Looked at, none found', 'The transaction that made each coin is loaded, and no coin of the starting point was found within ' + plural(sdepth, 'step') + ' back.'],
                ['open', 'Not looked at yet', 'The transaction that made each coin is not loaded: nothing is known about where it came from.']];
      srr.items.forEach(function (x) {
        h.push('<h3>' + esc(x.service ? 'Deposit into ' + x.service : 'Transaction') + '</h3><p><code>' + esc(x.txid) + '</code> · ' + esc(x.time != null ? t(x.time) : 'not in a block') + ' · ' + esc(plural(x.nIn, 'input')) + ' put ' + sbt(x.total) + ' into it.</p>');
        h.push('<table><tr><th>Inputs</th><th>Count</th><th>Amount</th><th>What it means</th><th>The biggest</th></tr>' + SG.filter(function (g) { return x[g[0]].count; }).map(function (g) {
          var q = x[g[0]];
          return '<tr><td>' + esc(g[1]) + '</td><td class="num">' + esc(q.count) + '</td><td class="num">' + sbt(q.sats) + (g[0] === 'mixed' ? '<div class="hint">of which ' + (q.lo === q.hi ? sbt(q.hi) : esc(Style.fmtBtc(q.lo)) + ' to ' + sbt(q.hi)) + ' can be the starting point\'s</div>' : '') + '</td><td>' + esc(g[2])
            + (g[0] === 'trail' && q.via ? ' ' + esc(plural(q.via, 'input')) + (q.via === 1 ? ' was' : ' were') + ' made only of its coins by transactions the ledger did not follow (past a wallet with a name).' : '') + '</td><td>'
            + q.top.map(function (r) { return (r.address ? '<code>' + esc(r.address) + '</code> ' : '') + sbt(r.amount) + (r.label ? ' <span class="hint">' + esc(r.label) + '</span>' : ''); }).join('<br>') + (q.count > q.top.length ? '<br><span class="hint">and ' + esc(q.count - q.top.length) + ' more</span>' : '') + '</td></tr>';
        }).join('') + '</table>');
        if (x.missing.count || x.missing.sats) h.push('<p class="hint">' + esc(plural(x.missing.count, 'input')) + (x.missing.sats ? ' (' + sbt(x.missing.sats) + ')' : '') + ' of this transaction are not in this report, so nothing is said of where they came from: they were not on screen, or the transaction is only partly loaded.</p>');
        if (x.names.length) h.push('<p class="hint">Wallets with a name: ' + x.names.map(function (n) { return esc(n.label) + ' × ' + esc(n.count) + ' (' + sbt(n.sats) + ')'; }).join(', ') + (x.namesMore ? ' and ' + esc(x.namesMore) + ' more' : '') + '.</p>');
        if (x.frontier) h.push('<p class="hint">Looking further back would load ' + esc(plural(x.frontier.txs, 'transaction')) + ' (' + esc(plural(x.frontier.coins, 'coin')) + ', ' + sbt(x.frontier.sats) + ')' + (x.further ? ', and ' + esc(plural(x.further, 'more transaction')) + (x.further === 1 ? ' lies' : ' lie') + ' beyond those' : '') + '.</p>');
        if (x.looked.deeper) h.push('<p class="hint">' + esc(plural(x.looked.deeper, 'input')) + ' of those looked at ' + (x.looked.deeper === 1 ? 'has' : 'have') + ' loaded transactions further back than the ' + esc(plural(sdepth, 'step')) + ' searched: the search stopped there, not at the end of what is loaded.</p>');
        if (x.cut) h.push('<p class="hint">The search stopped at its limit of transactions: this may not be all that was found.</p>');
        if (!x.closes) h.push('<p class="notice">The groups do not add up to what went in.</p>');
      });
      if (srr.more) h.push('<p class="hint">The first ' + esc(srr.items.length) + ' of ' + esc(srr.items.length + srr.more) + ' deposits are listed.</p>');
    }

    var ls = model.losses;
    if (ls && (ls.paid.length || ls.returned.length)) {
      var lb = function (sats) { return esc(Style.fmtBtc(sats)) + ' BTC'; };
      h.push('<h2>Payments from victim wallets</h2><p class="hint">What wallets tagged VICTIM (and the wallets spent together with them) paid to the wallets tagged THREAT or chosen as the reference. The tags are the analyst\'s: Hopline does not find who is whose. '
        + 'Each amount is what the transaction paid to that wallet, not what the victim\'s wallet spent, so change that went back is not counted; a payment that was a small test and the larger one that followed it are named. '
        + (ls.fiat ? 'Values are indicative, at the time of each transaction' + (model.fiatNote ? ': ' + esc(model.fiatNote) : '') + '. ' : '')
        + (ls.mixed ? plural(ls.mixed, 'transaction') + ' that spent coins of both sides ' + (ls.mixed === 1 ? 'is' : 'are') + ' left out. ' : '') + '</p>'
        + '<table><tr><th>When (UTC)</th><th>Transaction</th><th>Paid to</th><th>Amount</th>' + (ls.fiat ? '<th>Value then (' + esc(ls.fiat.currency) + ')</th>' : '') + '<th>What</th></tr>'
        + ls.paid.map(function (p) { return '<tr><td>' + esc(p.time != null ? t(p.time) : 'not in a block') + '</td><td><code>' + esc(p.txid) + '</code></td><td><code>' + esc(p.to) + '</code></td><td class="num">' + lb(p.amount) + '</td>' + (ls.fiat ? '<td class="num">' + esc(p.fiat) + '</td>' : '') + '<td>' + esc(p.roles.map(function (x) { return x === 'test' ? 'test payment' : 'main payment'; }).join(' and ')) + '</td></tr>'; }).join('')
        + ls.returned.map(function (p) { return '<tr><td>' + esc(p.time != null ? t(p.time) : 'not in a block') + '</td><td><code>' + esc(p.txid) + '</code></td><td><code>' + esc(p.to) + '</code></td><td class="num">-' + lb(p.amount) + '</td>' + (ls.fiat ? '<td class="num">' + esc(p.fiat) + '</td>' : '') + '<td>returned to the victim</td></tr>'; }).join('')
        + '<tr><th>Net</th><th></th><th></th><th class="num">' + lb(ls.net) + '</th>' + (ls.fiat ? '<th class="num">' + esc(ls.fiat.net) + '</th>' : '') + '<th>' + plural(ls.paidCount, 'payment') + ' paid' + (ls.returned.length ? ', ' + plural(ls.returned.length, 'return') : '') + (ls.fiat && ls.fiat.today ? '; worth ' + esc(ls.fiat.today) + ' today' : '') + '</th></tr></table>'
        + (ls.paidCount > ls.paid.length ? '<p class="hint">The first ' + ls.paid.length + ' of ' + ls.paidCount + ' payments are listed; the embedded data has them all.</p>' : '')
        + (ls.recipients.length > 1 ? '<p class="hint">By receiving wallet: ' + ls.recipients.map(function (x) { return '<code>' + esc(x.address) + '</code> ' + lb(x.paid) + ' in ' + plural(x.count, 'payment'); }).join('; ') + '.</p>' : ''));
    }

    var zn = model.zone;
    if (zn && zn.n > 0) {
      var days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], few = zn.events.length <= 8;
      h.push('<h2>When the trail moved</h2><p class="hint">The time of day of the transactions that spent the money: those within half an hour of each other count as one event, and a time is when a service first saw the transaction where that was asked, else the time of its block, which can be minutes or hours after it was sent. '
        + 'This is a hypothesis about the local time of whoever sent them, not a finding: people work nights, scripts run at any hour, and a few events fit many offsets.</p><p>' + esc(zn.text) + '</p>'
        + '<table><tr><th>Event (UTC)</th><th>Weekday</th><th>Time is</th><th>Transactions</th></tr>'
        + zn.events.slice(0, 40).map(function (e) { return '<tr><td>' + esc(t(Math.floor(e.time))) + '</td><td>' + days[new Date(e.time * 1000).getUTCDay()] + '</td><td>' + esc(e.basis) + '</td><td>' + e.txids.map(function (x) { return '<code>' + esc(x) + '</code>'; }).join(', ') + (e.count > e.txids.length ? ' <span class="hint">and ' + (e.count - e.txids.length) + ' more</span>' : '') + '</td></tr>'; }).join('')
        + '</table>' + (zn.events.length > 40 ? '<p class="hint">The first 40 of ' + zn.events.length + ' events are listed.</p>' : '')
        + '<table><tr><th>Offset</th>' + (few ? zn.events.map(function (e, i) { return '<th>Event ' + (i + 1) + '</th>'; }).join('') : '') + '<th>In waking hours (07:00 to 22:59)</th><th>At night (00:00 to 05:59)</th></tr>'
        + zn.offsets.map(function (o) { return '<tr' + (o.all ? ' class="fit"' : '') + '><td>' + esc(o.text) + '</td>' + (few ? o.hours.map(function (x) { return '<td class="num">' + esc(x) + '</td>'; }).join('') : '') + '<td class="num">' + o.waking + ' of ' + zn.n + (o.all ? ' (all)' : '') + '</td><td class="num">' + o.night + '</td></tr>'; }).join('')
        + '</table>');
    }
    var pt = model.patterns;
    if (pt && pt.test.length + pt.handoff.length + pt.split.length) {
      h.push('<h2>Patterns that are context</h2><p class="hint">Shapes found in the transactions of this report that are common in ordinary use and say nothing about who is behind them. They are not findings and are not counted with them: each is a thing to look at, not a lead.</p>');
      [['Test payment', pt.test, 'A small payment and soon after a much larger one from the same sender to the same wallet (at least 50 times as much, within a week or in the same block). People often send a small amount first to see that it arrives; a scam often asks for one.'],
       ['Hand-off before confirming', pt.handoff, 'Chains of at least two transactions in one block, each spending coins that the one before had paid to a different owner, so the coins were passed on before the first payment was confirmed. A script watching the mempool does it; so does anybody in a hurry. Spending your own unconfirmed change is not counted, and a single hand-off is too common to list.'],
       ['Split and collect', pt.split, 'A run of at least three transactions with one input and two outputs that each pay the same wallet and pass the rest on, listed when the amounts are round or the pieces were later spent together.']].forEach(function (g) {
        if (!g[1].length) return;
        h.push('<h3>' + esc(g[0]) + ' (' + g[1].length + ')</h3><p class="hint">' + esc(g[2]) + '</p><table><tr><th>When (UTC)</th><th>Transactions</th><th>What</th></tr>'
          + g[1].map(function (r) { return '<tr><td>' + esc(r.time != null ? t(r.time) : '') + '</td><td>' + r.txids.map(function (x) { return '<code>' + esc(x) + '</code>'; }).join('<br>') + '</td><td>' + esc(r.text) + '</td></tr>'; }).join('') + '</table>');
      });
    }

    h.push('<h2>Transactions in time order</h2><p class="hint">Inputs are the wallets whose coins were spent, outputs the wallets that received them.' + (txs.length > MAX_TX ? ' Only the first ' + MAX_TX + ' of ' + txs.length + ' are listed here; the embedded data has them all.' : '') + '</p>');
    txs.slice(0, MAX_TX).forEach(function (n) { h.push(txBlock(model, nodes, edgesByTx, n)); });
    if (!txs.length) h.push('<p>No loaded transaction in this selection.</p>');

    h.push('<h2>Wallets</h2><table><tr><th>Address</th><th>Name</th><th>First on chain</th><th>Last on chain</th><th>Received</th><th>Sent</th><th>Balance</th><th>Cluster</th></tr>');
    var clusterOf = {}; (an.clusters || []).forEach(function (c) { c.addrs.forEach(function (id) { clusterOf[id] = c.label; }); });
    wallets.slice().sort(function (a, b) { return (b.received || 0) - (a.received || 0); }).slice(0, MAX_WALLETS).forEach(function (n) {
      h.push('<tr><td><code>' + esc(n.address) + '</code></td><td>' + esc(walletName(model, n)) + '</td><td>' + esc(n.firstSeen != null ? t(n.firstSeen) : '') + '</td><td>' + esc(n.lastSeen != null ? t(n.lastSeen) : '') + '</td><td class="num">' + amountCell(model, n.received || 0, n.firstSeen) + '</td><td class="num">' + amountCell(model, n.sent || 0, n.lastSeen) + '</td><td class="num">' + balanceCell(model, n) + '</td><td>' + esc(clusterOf[n.id] || '') + '</td></tr>');
    });
    h.push('</table>' + balanceSummary(model, wallets) + (wallets.length > MAX_WALLETS ? '<p class="hint">Showing the ' + MAX_WALLETS + ' wallets that received most; the embedded data has all ' + wallets.length + '.</p>' : ''));

    var lk = lookupInfo(model);
    if (lk) {
      h.push('<h2>Outside look-ups</h2><p class="hint">What third-party services said about wallets in this report. Each wallet was sent to the service on request, one at a time, and nothing a service said was applied to a wallet automatically. A name is that service\'s claim, not proof.</p><ul>'
        + lk.sources.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>'
        + '<table><tr><th>Address</th><th>Source</th><th>Said</th><th>Category</th><th>Tags</th><th>Asked</th></tr>');
      lk.rows.slice(0, MAX_WALLETS).forEach(function (l) {
        h.push('<tr><td><code>' + esc(l.address) + '</code></td><td>' + esc(l.sourceName || l.source) + '</td><td>' + (l.found ? esc(l.label || '') + (l.note ? ' <span class="hint">' + esc(l.note) + '</span>' : '') : '<span class="hint">no entry</span>') + '</td><td>'
          + esc(l.category || '') + '</td><td>' + esc((l.tags || []).join(', ')) + '</td><td>' + esc(l.at ? t(l.at) : '') + '</td></tr>');
      });
      h.push('</table>' + (lk.rows.length > MAX_WALLETS ? '<p class="hint">The first ' + MAX_WALLETS + ' of ' + lk.rows.length + ' are listed; the embedded data has them all.</p>' : ''));
    }

    var te = timeInfo(model);
    if (te) {
      var anyPeer = te.rows.some(function (r) { return r.relay; }) || model.timePeersLeft === true;           // the peers are taken out of the rows before the report is made: the flag says that some were there
      h.push('<h2>When transactions were first seen</h2><p class="hint">A transaction\'s time above is the time of the block that holds it. A service that watches the network as it happens can say when it first saw a transaction, which is nearer to when it was sent. '
        + 'That is the service\'s record, asked for on request and kept with the time it was asked; it is not part of the blockchain. <i>No record</i> means the service learned of the transaction from its block, which says nothing about when it was sent. '
        + (model.timeRelay ? 'The peer is the first node that passed the transaction to the service; it is not necessarily the sender, and an address in a network range says who runs the range, not who used it.'
          + (te.rows.some(function (r) { return r.network; }) ? ' The network under a peer is what RIPE NCC\'s RIPEstat said on the day it was asked: the network that announces the address, the prefix and the name the registry lists. It is today\'s answer, not necessarily the one when the transaction was sent.' : '') : 'The peers that passed the transactions on were left out of this report' + (anyPeer ? ', but the reply at the address given with each transaction may still name its peer, and anyone who opens that address can read it' : ' (none was recorded)') + '.') + '</p><ul>'
        + te.sources.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>'
        + '<table><tr><th>Transaction</th><th>Block time</th><th>First seen</th><th>Before its block</th>' + (model.timeRelay ? '<th>Peer</th>' : '') + '<th>Source, asked, and the address asked</th></tr>');
      te.rows.slice(0, MAX_WALLETS).forEach(function (r) {
        h.push('<tr><td><code>' + esc(r.txid) + '</code></td><td>' + esc(r.time != null ? t(r.time) : '') + '</td><td>' + (r.seen ? esc(t(Math.floor(r.received))) : '<span class="hint">no record</span>') + '</td><td>'
          + (r.seen && r.confirmed != null ? (r.received <= r.confirmed ? esc(gapWords(r.confirmed - r.received)) : '<span class="hint">none</span>') : '') + '</td>' + (model.timeRelay ? '<td>' + (r.relay ? '<code>' + esc(r.relay) + '</code>' + (r.network ? '<br><span class="hint">' + esc(r.network) + '</span>' : '') : '') + '</td>' : '')
          + '<td>' + esc(r.sourceName || r.source) + (r.at ? ', ' + esc(t(r.at)) : '') + (r.url ? '<br><code class="url">' + esc(r.url) + '</code>' : '') + '</td></tr>');
      });
      h.push('</table>' + (te.rows.length > MAX_WALLETS ? '<p class="hint">The first ' + MAX_WALLETS + ' of ' + te.rows.length + ' are listed; the embedded data has them all.</p>' : ''));
    }

    var wi = (model.windowEvidence || []).filter(function (r) { return r && r.txid; });
    if (wi.length) {
      h.push('<h2>Time window from block data</h2><p class="hint">A transaction\'s time above is the time of its block. The blocks before it show how much earlier it can have been sent: a miner builds a block from what it has seen and takes the best paying first, '
        + 'so a transaction that the block before would have taken, had it been waiting, was sent after that block was built. And a wallet that sets a transaction\'s locktime to the height of the newest block signed it after that block was found. '
        + 'This is Hopline\'s reading of the blocks the data source gave, not a measurement and not part of the blockchain; a margin of a few minutes is taken off because a miner builds a block before it finds it and sets the time stamp itself. '
        + 'Where there is no window, the blocks before did not allow one (for example because they were full and the transaction paid little above what they took).</p>'
        + '<table><tr><th>Transaction</th><th>Not before (about)</th><th>Not after (its block)</th><th>Window</th><th>From the blocks before</th><th>From its locktime</th><th>Asked</th></tr>');
      wi.slice(0, MAX_WALLETS).forEach(function (r) {
        h.push('<tr><td><code>' + esc(r.txid) + '</code></td><td>' + (r.notBefore != null ? esc(t(r.notBefore)) : '<span class="hint">no window</span>') + '</td><td>' + esc(r.blockTime != null ? t(r.blockTime) : '') + '</td><td>'
          + (r.window != null ? esc(gapWords(r.window)) : '') + '</td><td>' + (r.after != null ? 'about ' + esc(t(r.after)) + '. ' : '') + esc(r.because || '') + '</td><td>'
          + (r.signedBlock != null ? 'about ' + esc(t(r.signedAfter)) + ', after block ' + esc(String(r.signedBlock)) + ', if its wallet sets the locktime to the height of the newest block' : '') + '</td><td>' + esc(r.at ? t(r.at) : '') + '</td></tr>');
      });
      h.push('</table>' + (wi.length > MAX_WALLETS ? '<p class="hint">The first ' + MAX_WALLETS + ' of ' + wi.length + ' are listed; the embedded data has them all.</p>' : ''));
    }

    var mp = (model.periods || []).filter(function (x) { return x && x.from != null && x.to != null; });
    if (mp.length) {
      h.push('<h2>Marked periods</h2><p class="hint">Stretches of time the analyst marked, such as a reported incident window or the time a payment was demanded. A period is the analyst\'s own mark: a deposit inside it says when money came, not why, and nothing here shows that it was paid because of the event. '
        + 'The counts cover only the transactions of that wallet that are in this report. Times are UTC.</p>');
      mp.forEach(function (x) {
        h.push('<h3>' + esc(x.label || 'Unnamed period') + '</h3><p>' + esc(t(x.from)) + ' to ' + esc(t(x.to)) + '</p>');
        var ws = (x.wallets || []).filter(function (w) { return w && w.address; });
        if (!ws.length) { h.push('<p class="hint">No wallet that the trace starts from or that is tagged THREAT or VICTIM is in this report, so there are no deposits to count against it.</p>'); return; }
        h.push('<table><tr><th>Wallet</th><th>Loaded</th><th>Deposits against this period</th></tr>');
        ws.forEach(function (w) { h.push('<tr><td><code>' + esc(w.address) + '</code>' + (w.tag ? ' <span class="hint">' + esc(w.tag) + '</span>' : '') + '</td><td>' + esc(String(w.loaded)) + '</td><td>' + esc(w.text) + '</td></tr>'); });
        h.push('</table>');
      });
    }

    var cm = ((model.comparisons && model.comparisons.items) || []).filter(function (x) { return x && x.words && !x.words.error; });
    var llmNotes = (model.nodes || []).filter(function (n) { return n.noteBy && n.note; }).length;
    if (cm.length) {
      h.push('<h2>Similarities to weigh, not findings</h2><p class="hint">Two groups of wallets put side by side by the analyst: the transactions of one that sit close in time to transactions of the other, how many such pairs chance alone would give, and the habits '
        + 'of the software that signed them. This is what the analyst looked at, in the words of the screen it was read from. A similarity is not a link: many wallets share the common habits, a block holds thousands of transactions, '
        + 'and a time is a claim of the service that gave it. Nothing here says who controls either group.' + (model.comparisons.off ? ' ' + esc(plural(model.comparisons.off, 'other comparison')) + ' made in this session ' + (model.comparisons.off === 1 ? 'is' : 'are') + ' not here: a wallet or a transaction of ' + (model.comparisons.off === 1 ? 'it is' : 'them is') + ' hidden or not on screen.' : '') + '</p>');
      cm.forEach(function (x) {
        var w = x.words;
        h.push('<h3>' + esc(w.title) + '</h3><p class="hint">' + esc(w.intro) + '</p>');
        h.push('<table>' + (x.groups || []).map(function (g, i) { return '<tr><th>Group ' + (i === 0 ? 'A' : 'B') + '</th><td><code>' + esc(g.key) + '</code>' + (g.label ? ' ' + esc(g.label) : '') + ' <span class="hint">· ' + esc(plural(g.wallets, 'wallet')) + '</span></td></tr>'; }).join('')
          + (w.facts || []).map(function (f) { return '<tr><th>' + esc(f[0]) + '</th><td>' + esc(f[1]) + '</td></tr>'; }).join('') + '</table>');
        if ((w.pairs || []).length) {
          h.push('<ul>' + w.pairs.map(function (p) { return '<li><code>' + esc(p.txids[0]) + '</code> \u2194 <code>' + esc(p.txids[1]) + '</code> \u00B7 ' + esc(p.why) + ' \u00B7 ' + esc(p.gap)
            + (p.considerations || []).map(function (c) { return '<br><span class="hint">' + esc(c) + '</span>'; }).join('') + '</li>'; }).join('') + '</ul>'
            + (w.pairsMore ? '<p class="hint">\u2026 and ' + w.pairsMore + ' more (the embedded data has them all).</p>' : ''));
        }
        if ((w.habits || []).length || w.combination || (w.changes || []).length) {
          h.push('<h4>Habits</h4><ul>' + (w.habits || []).concat(w.combination ? [w.combination] : [], w.changes || []).map(function (c) { return '<li>' + esc(c) + '</li>'; }).join('') + '</ul>');
        }
        (w.considerations || []).forEach(function (c) { h.push('<p class="hint">' + esc(c) + '</p>'); });
        if (w.chainNote) h.push('<p class="hint">' + esc(w.chainNote) + '</p>');
      });
    }

    h.push('<h2>Method and limits</h2><ul>'
      + '<li><b>Data:</b> transactions, amounts, times and spending status were read from the source named in the summary at the retrieval times shown. "Unspent" means unspent when its status was last checked, not now. A wallet\'s <i>Received</i> and <i>Sent</i> count only the transactions in this report; its <i>Balance</i> is what the server reported for the whole address at the time shown, and is not read for every wallet.</li>'
      + '<li><b>Times:</b> a transaction\'s time is the time of the block that holds it, which the miner sets: the transaction may have been sent minutes or hours earlier.' + (te ? ' A first-seen time is what an outside service recorded; it is that service\'s claim and is not part of the chain.' : '') + (wi.length ? ' A time window is Hopline\'s reading of the blocks before the transaction\'s block, with a margin of a few minutes; it is an inference and says when a transaction can have been sent, not when it was.' : '') + '</li>'
      + '<li><b>Patterns</b> are rules over the loaded transactions: consolidation (5 or more inputs into 1 or 2 outputs; one of 10 or more inputs from different addresses into a single output, to a wallet that a list or tag names as a service or that has 500 or more transactions, is marked SWEEP: it looks like a service collecting its deposit addresses, and an owner tidying up their own coins into a busy wallet looks the same), batch payment (up to 3 inputs, 6 or more outputs), CoinJoin-like (3 or more input wallets and several outputs of exactly the same value to different addresses), peel chain (4 or more linked one-input, two-output transactions whose small output is at most half the large one and not dust-sized), round amount (an output of at least 0.01 BTC that is a multiple of 0.0001 BTC, in a transaction that is none of the others, does not spend from a service wallet and does not pay the same amount to three or more recipients: a number somebody chose, not a statement of who), Omni Layer instruction (an OP_RETURN that holds an instruction of the Omni Layer, such as a send of Tether\'s USDT: the tokens move on the Omni ledger, not in the bitcoin amounts, and Hopline cannot check that the ledger carried it out), swap or bridge memo (an OP_RETURN in THORChain\'s format that asks for the payment to be swapped into an asset on another chain, with the address it is to be paid out to; the OUT: or REFUND: memo THORChain writes on a payment it makes, with the hash it names; the request ID of a cross-chain service such as Relay; or a Rootstock peg-in with its destination address: what the sender wrote, not proof that anything was carried out).</li>'
      + '<li><b>Likely change</b> weighs: the output address is also an input; the only output of the same address type as the inputs; a round payment amount; the other output paying a known or tagged wallet; an output smaller than every input; the spender having the same wallet habits. Each reason is listed beside the finding. Close calls are not named, and neither are two outputs within 1% of each other unless one address is also an input (an even split looks like two payments). Only a strong guess is called likely; the rest are called possible, and a lead to follow from both outputs.</li>'
      + '<li><b>Clusters</b> use the common-input rule (inputs spent together share an owner). A CoinJoin, a PayJoin or a shared wallet can break it. A cluster joined by a SWEEP is a service\'s deposit addresses: its owner is probably the service, not the people who paid in.</li>'
      + (cm.length ? '<li><b>Group comparisons</b> are the analyst\'s own choice of two groups. Two transactions close in time, or in one block, are a coincidence to weigh: the number a random spread would give is a yardstick and activity comes in bursts, so the real chance is higher. A habit (version, locktime, sequence, shape, fee rate) is a setting of the wallet software that many wallets share; "what most wallets do" and the share of the transactions on the canvas or in the sampled blocks that do the same say how little or how much agreement is worth. Neither says who controls a wallet.</li>' : '')
      + (model.money && model.money.beyond ? '<li><b>Where the money is now</b> follows coins, never addresses. When a transaction spent these coins together with others, the exact ledger stops there and says how much of each went in. The part headed <i>Past the mixed spends</i> carries on as a range for each coin: the least is what is left when every satoshi from others sits in that coin, the most is all of the money that went in. It uses no rule for how mixed coins are split, so a wide range is the honest answer where much came in from others, and it is not carried through a CoinJoin-like transaction.</li>' : '')
      + (model.trace ? '<li><b>Routes, hand-offs and open ends</b> follow each coin to the transaction that spent it (never a match of addresses), within what was loaded and on screen. A route is not carried across a service wallet unless there is no other way, and then it says so; a step that merges many inputs is named, because coins of other origins join there. A route shows that the money could have travelled that way, not who controls the wallets between. "No route" and a missing hand-off only mean none was found in the loaded transactions.</li>' : '')
      + (model.whatsNew && model.whatsNew.counts ? '<li><b>What is new</b> compares the vertices of this report with an earlier state of the workspace (a record the page kept before an update from the chain or before a file was merged in, or an older workspace file that was only read for the comparison). A transaction is new when it is loaded now and was not loaded then. It says what changed in what is loaded, never what is true of the chain, and it asked nothing of the chain.</li>' : '')
      + (model.sources && model.sources.items && model.sources.items.length ? '<li><b>Where a deposit\'s money came from</b> sorts the inputs of a transaction by the coin each one spends: followed to the starting point by the ledger of where the money is now, or made only of such coins by a transaction (' + plural(model.sources.items[0].depth, 'step') + ' back at most), or looked at with none found, or not looked at because the transaction that made the coin is not loaded. Each input is counted once, in one group. There is no share and no score, and not looked at is not the same as not from the case.</li>' : '')
      + '<li>Only loaded transactions can be analysed; loading more can add, change or remove a finding. Names from label packs' + (lk ? ' and from outside look-ups' : '') + ' are third-party claims, shown with the pack or the service they came from.</li>'
      + (llmNotes || model.suggestionsLeft ? '<li><b>Notes from a language model:</b> ' + (llmNotes ? plural(llmNotes, 'note') + (llmNotes === 1 ? ' here includes' : ' here include') + ' words that a model on the analyst\'s own computer wrote and the analyst kept; each says so beside it, and none is a source.' : '')
          + (model.suggestionsLeft ? (llmNotes ? ' ' : '') + plural(model.suggestionsLeft, 'note') + ' a model suggested and the analyst did not keep ' + (model.suggestionsLeft === 1 ? 'is' : 'are') + ' not in this report or its embedded data.' : '') + '</li>' : '')
      + (model.fiatNote ? '<li><b>Fiat values</b> are indicative: ' + esc(model.fiatNote) + ' Quote an exchange\'s price for the exact moment where it matters.</li>' : '') + '</ul>');

    h.push('<h2>Integrity</h2><p>The evidence data embedded in this file (every vertex and movement above, with where and when it was fetched, and the settings used) has this SHA-256:</p><p class="hash" id="evidence-hash">' + esc(hash) + '</p>'
      + '<p>The whole of this file, with the line below written as 64 zeros, has this SHA-256 (it changes if a single word of the readable report is edited, or if the file is re-saved with other line endings):</p>' + DOC_P
      + '<p class="hint">To check that nothing was changed since the report was made, run <code>python tools/verify_report.py this-file.html</code> from the Hopline repository, or hash the text of the <code>hopline-evidence</code> data block at the end of this file yourself and compare. Do not open and re-save the file in an editor. The block is a workspace file: save its text as .json and Hopline\'s Import opens it.</p>');
    h.push('<script type="application/json" id="hopline-evidence">' + text + '</script></body></html>');
    return h.join('\n');
  }

  return { build: build, render: render, ledger: ledger, analysisFor: analysisFor, viewFor: viewFor, stoppedWords: stoppedWords, esc: esc, evidenceText: evidenceText, sha256Hex: sha256Hex, ZERO: ZERO };
}));
