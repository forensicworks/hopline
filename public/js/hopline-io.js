/*
 * Hopline import / export. Pure string in, string out (no DOM, no downloads), so it is testable under node.
 *
 *   JSON     the full workspace: graph, labels, notes and view settings, and (when the caller says where names come from) a "provenance" block that keeps what public lists say
 *            about the wallets apart from your own label, tag and note. The only format that imports back; an import ignores the block.
 *   CSV      nodes and edges as two tables, for spreadsheets and for Gephi / Maltego table import.
 *   GraphML  a directed graph with typed attributes, for Gephi, Maltego, yEd, Cytoscape, NetworkX.
 *
 * Exports can be limited to what is currently visible. Every exporter treats labels and notes as untrusted text:
 * CSV cells are defused against spreadsheet formula injection and XML is escaped.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./hopline-model.js'), require('./hopline-style.js'), require('./hopline-address.js'), require('./hopline-tags.js'), require('./hopline-external.js'));
  else root.HoplineIO = factory(root.HoplineModel, root.HoplineStyle, root.HoplineAddress, root.HoplineTags, root.HoplineExternal);
}(typeof self !== 'undefined' ? self : this, function (Model, Style, Addr, Tags, Ext) {
  'use strict';

  var FORMAT = 'hopline-workspace', VERSION = 1;
  var OLD_FORMATS = ['orion-workspace'];            // files and saved sessions made when the project was still called Orion
  var NODE_TYPES = { tx: 1, addr: 1, coinbase: 1, data: 1, nonstd: 1 };
  var EDGE_KINDS = { 'in': 1, out: 1 };
  var MAX_NODES = 200000, MAX_EDGES = 400000, MAX_TEXT = 20000;
  var BAD_KEYS = { '__proto__': 1, constructor: 1, prototype: 1 };

  function pick(graph, only) {
    var nodes = [], edges = [];
    graph.nodes.forEach(function (n) { if (!only || only.nodes.has(n.id)) nodes.push(n); });
    graph.edges.forEach(function (e) { if (!only || only.edges.has(e.id)) edges.push(e); });
    return { nodes: nodes, edges: edges };
  }

  // ---- JSON -----------------------------------------------------------------------------------
  /**
   * With opts.leavePeersOut the relay peers (IP addresses) that outside services named, and what was looked up about them (their networks), are not written: see HoplineExternal.leavePeersOut.
   * The file then says so, in `leftOut: { relayPeers: n }` (n transactions had one; 0 means none was recorded), so that whoever reads it knows nothing was lost by accident.
   * Without it the file keeps every answer, so that it opens again as the analyst left it.
   */
  function toJson(graph, opts) {
    opts = opts || {};
    var p = pick(graph, opts.only), nodes = p.nodes, left = 0;
    if (opts.leavePeersOut) nodes = nodes.map(function (n) {
      if (n.type !== 'tx' || !n.ext) return n;
      var r = Ext.leavePeersOut(n.ext), c = Object.assign({}, n);
      if (r.had) left++;
      if (r.ext) c.ext = r.ext; else delete c.ext;
      return c;
    });
    return JSON.stringify({
      format: FORMAT, version: VERSION,
      exported: new Date(opts.now != null ? opts.now : Date.now()).toISOString(),
      source: opts.source || null,
      view: opts.view || null,
      positions: opts.positions || null,
      provenance: provenanceBlock(nodes, opts.sources),
      leftOut: opts.leavePeersOut ? { relayPeers: left } : undefined,
      nodes: nodes, edges: p.edges
    }, null, 1);
  }

  function clean(v, depth) {
    // deep copy of plain data without prototype-polluting keys; strings are capped
    if (depth > 6) return null;
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return (typeof v === 'number' && !isFinite(v)) ? null : v;
    if (typeof v === 'string') return v.length > MAX_TEXT ? v.slice(0, MAX_TEXT) : v;
    if (Array.isArray(v)) return v.slice(0, 1000).map(function (x) { return clean(x, depth + 1); });
    if (typeof v === 'object') {
      var o = {};
      Object.keys(v).forEach(function (k) { if (!BAD_KEYS[k]) o[k] = clean(v[k], depth + 1); });
      return o;
    }
    return null;
  }

  /** Where a transaction was fetched from and the habits of its wallet: numbers and a URL only, nothing else survives an import. */
  /** The mark on a note and a suggestion from a model: only text of the right shape and length is kept, a mark without a note goes, and a suggestion always says who wrote it. */
  function cleanNotes(c) {
    if ('noteBy' in c) {
      var by = typeof c.noteBy === 'string' && typeof c.note === 'string' && c.note ? Model.oneLine(c.noteBy, Model.BY_MAX) : '';
      if (by) c.noteBy = by; else delete c.noteBy;
    }
    if ('suggestion' in c) {
      var s = c.suggestion, text = s && typeof s === 'object' && !Array.isArray(s) && typeof s.text === 'string' ? Model.oneLine(s.text, Model.SUGGESTION_MAX) : '';
      if (!text) delete c.suggestion;
      else c.suggestion = { text: text, by: (typeof s.by === 'string' && Model.oneLine(s.by, Model.BY_MAX)) || 'LLM', at: typeof s.at === 'number' && isFinite(s.at) ? Math.floor(s.at) : null };
    }
  }

  function cleanProvenance(c) {
    function int(v, lo, hi) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= lo && v <= hi; }
    if ('version' in c && !int(c.version, -2147483648, 2147483647)) delete c.version;
    if ('locktime' in c && !int(c.locktime, 0, 4294967295)) delete c.locktime;
    if ('fetchedAt' in c && !int(c.fetchedAt, 0, 4102444800)) delete c.fetchedAt;
    if ('spendsCheckedAt' in c && !int(c.spendsCheckedAt, 0, 4102444800)) delete c.spendsCheckedAt;
    ['fundedSum', 'spentSum', 'mempoolFundedSum', 'mempoolSpentSum'].forEach(function (k) { if (k in c && !int(c[k], 0, 2100000000000000)) delete c[k]; });
    if ('statsAt' in c && !int(c.statsAt, 0, 4102444800)) delete c.statsAt;
    if ('balanceOnly' in c && c.balanceOnly !== true) delete c.balanceOnly;
    if ('statsSource' in c && !(typeof c.statsSource === 'string' && c.statsSource.length <= 300 && /^https?:\/\/[^\s<>"']+$/i.test(c.statsSource))) delete c.statsSource;
    if ('source' in c && !(typeof c.source === 'string' && c.source.length <= 300 && /^https?:\/\/[^\s<>"']+$/i.test(c.source))) delete c.source;
    if ('seqs' in c) c.seqs = Array.isArray(c.seqs) ? c.seqs.filter(function (s) { return int(s, 0, 4294967295); }).slice(0, 4) : [];
    if ('bip69' in c && typeof c.bip69 !== 'boolean') delete c.bip69;
  }

  function isFormat(f) { return f === FORMAT || OLD_FORMATS.indexOf(f) >= 0; }

  /** Returns { graph, view, positions, warnings } or throws Error with a user-readable message. */
  function fromJson(text) {
    var d;
    try { d = JSON.parse(text); } catch (e) { throw new Error('Not a JSON file.'); }
    if (!d || typeof d !== 'object' || !isFormat(d.format)) throw new Error('Not a Hopline workspace file (missing format "' + FORMAT + '").');
    if (typeof d.version !== 'number' || d.version > VERSION) throw new Error('This file was written by a newer Hopline (version ' + d.version + ').');
    if (!Array.isArray(d.nodes) || !Array.isArray(d.edges)) throw new Error('The file has no nodes/edges lists.');
    if (d.nodes.length > MAX_NODES || d.edges.length > MAX_EDGES) throw new Error('The file is too large to open (limit ' + MAX_NODES + ' nodes / ' + MAX_EDGES + ' edges).');

    var warnings = [], g = new Model.Graph(), dropped = 0, idMap = new Map();
    d.nodes.forEach(function (n) {
      if (!n || typeof n.id !== 'string' || !n.id || !NODE_TYPES[n.type]) { dropped++; return; }
      var c = clean(n, 0);
      Tags.sanitize(c);                                                     // tag / colour / shape: only valid values ever reach a canvas
      if ('ext' in c) { var x = Ext.cleanExt(c.ext, c.type === 'tx' ? 'tx' : 'addr'); if (x) c.ext = x; else delete c.ext; }
      if ('noCluster' in c && c.noCluster !== true) delete c.noCluster;      // only the flag itself is meaningful
      cleanProvenance(c);
      cleanNotes(c);
      if (c.type === 'addr' && typeof c.address === 'string') {            // bech32 is case-insensitive: one vertex per address, however it was written
        var canon = Addr.normalise(c.address), cid = 'addr:' + canon;
        if (cid !== c.id) { idMap.set(c.id, cid); c.id = cid; }
        c.address = canon;
      }
      g.upsertNode(c);
    });
    var badEdges = 0;
    d.edges.forEach(function (e) {
      if (!e || typeof e.id !== 'string' || !EDGE_KINDS[e.kind] || typeof e.amount !== 'number') { badEdges++; return; }
      var c = clean(e, 0);
      if (idMap.has(c.source)) c.source = idMap.get(c.source);
      if (idMap.has(c.target)) c.target = idMap.get(c.target);
      if (!g.nodes.has(c.source) || !g.nodes.has(c.target)) { badEdges++; return; }
      g.upsertEdge(c);
    });
    g.refreshDerived();
    if (dropped) warnings.push(dropped + ' invalid node(s) skipped');
    if (badEdges) warnings.push(badEdges + ' invalid edge(s) skipped');
    var view = d.view ? clean(d.view, 0) : null;
    if (view && typeof view.focus === 'string' && idMap.has(view.focus)) view.focus = idMap.get(view.focus);
    if (view && typeof view.routeRef === 'string' && idMap.has(view.routeRef)) view.routeRef = idMap.get(view.routeRef);
    var exported = typeof d.exported === 'string' ? Date.parse(d.exported) : NaN;                          // when the file was made (ms), or null: what an update from the chain starts from
    return { graph: g, view: view, positions: d.positions ? clean(d.positions, 0) : null, warnings: warnings, exported: isFinite(exported) ? exported : null };
  }

  // ---- CSV ------------------------------------------------------------------------------------
  /** A cell that starts with = + - @ TAB CR can run as a formula in Excel/LibreOffice/Sheets: prefix it with a quote. */
  function defuse(s) { return /^[=+\-@\t\r]/.test(s) ? "'" + s : s; }

  function cell(v, numeric) {
    if (v === null || v === undefined) return '';
    if (numeric || typeof v === 'number' || typeof v === 'boolean') return String(v);
    var s = defuse(String(v));
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function row(cells) { return cells.join(','); }
  /** What outside sources said about a wallet, in one cell, source by source: "Arkham Intelligence: Binance · Hot Wallet (cex) [2026-10-29 12:00:00 UTC] | Other: no entry". */
  function lookupsText(n) {
    return Ext.entries(n).map(function (e) { return e.sourceName + ': ' + (e.found ? e.label + (e.category ? ' (' + e.category + ')' : '') : (e.none || 'no entry')) + (e.at ? ' [' + Style.fmtTimeFull(e.at) + ']' : ''); }).join(' | ');
  }

  var BUILTIN = 'Built-in list';
  /**
   * What the lists that name a wallet say about it, kept apart from the analyst's own label, tag and note: { pack, label, category, url, note, licence, attribution, asOf, sanctions, count, all } or {}.
   * `sources.claims(address)` gives every claim in order (an entry with `own` is the analyst's own and is left out here); `sources.packs` says what each pack says about itself
   * by name: { source, licence, attribution, asOf, sourceUrl }. The first claim fills the single fields; `all` has every claim, each with its list, its category, the date of its data and its licence.
   */
  function srcOf(n, sources) {
    if (!sources || typeof sources.claims !== 'function' || n.type !== 'addr' || !n.address) return {};
    var claims = (sources.claims(n.address) || []).filter(function (c) { return c && !c.own; });
    if (!claims.length) return {};
    var meta = sources.packs || {};
    function metaOf(c) { return (c.pack && meta[c.pack]) || {}; }
    var c = claims[0], pm = metaOf(c);
    var all = claims.map(function (k) {
      var m = metaOf(k), asOf = k.asOf || m.asOf, bits = [k.category, asOf ? 'data as of ' + asOf : '', m.licence ? 'licence: ' + m.licence : '', k.sanctions ? 'sanctions list' : ''].filter(Boolean);
      return (k.pack || BUILTIN) + ': ' + k.label + (bits.length ? ' [' + bits.join('; ') + ']' : '');
    });
    return { pack: c.pack || BUILTIN, label: c.label, category: c.category, url: c.url || pm.sourceUrl || '', note: c.note, licence: pm.licence || '', attribution: pm.attribution || '', source: c.source || pm.source || '',
             asOf: c.asOf || pm.asOf || '', sanctions: claims.some(function (k) { return k.sanctions === true; }), count: claims.length, all: all.join(' | ') };
  }

  /**
   * A workspace name as it goes in front of the name of a file: letters and digits of any script, and . _ - ; anything else (a space, a slash, a colon, an invisible or direction-changing
   * character) becomes _, runs of _ become one, and the ends are trimmed of . _ -; at most 40 characters. '' when nothing is left, and then a file keeps its plain name.
   */
  function fileStem(name) {
    var s = String(name == null ? '' : name);
    try { s = s.normalize('NFC'); } catch (e) { /* a browser without normalize keeps the text as typed */ }
    try { s = s.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '_'); } catch (e) { s = s.replace(/[^A-Za-z0-9._-]+/g, '_'); }
    s = s.replace(/_{2,}/g, '_').replace(/^[._-]+|[._-]+$/g, '');
    s = s.slice(0, 40).replace(/^[._-]+|[._-]+$/g, '');
    return s;
  }
  /** The name of a file: the workspace name, then _, then `base` (the name Hopline would give it). The plain `base` when the name is empty. */
  function fileName(name, base) { var stem = fileStem(name); return stem ? stem + '_' + base : base; }

  /**
   * What a name rests on, said apart from the name: { text, gap, analyst, lists }.
   * The analyst's own label or tag rests on the basis the analyst wrote (a source, a link, a date), else it is said to have none. A name from a list rests on that list: its source, the date of its data and its licence;
   * an entry of the built-in list that carries no source and no date says so. `gap` is true when anything that names the wallet has no recorded basis. A tag that only repeats what the lists say is not the analyst's.
   * `sources` as for srcOf (claims, packs). A vertex with no name has none: { text: '' }.
   */
  function nameBasis(n, sources) {
    var none = { text: '', gap: false, analyst: '', lists: '' };
    if (!n || n.type !== 'addr') return none;
    var claims = sources && typeof sources.claims === 'function' && n.address ? (sources.claims(n.address) || []).filter(function (c) { return c && !c.own; }) : [];
    var own = !!n.label || (!!n.tag && !(claims.length && Tags.isFromLists(n, { claims: claims }))), bits = [], gap = false, analyst = '', lists = [];
    if (own) { if (n.basis) analyst = 'analyst: ' + n.basis; else { analyst = 'analyst: no basis recorded'; gap = true; } bits.push(analyst); }
    var meta = (sources && sources.packs) || {};
    claims.forEach(function (c) {
      var m = (c.pack && meta[c.pack]) || {}, asOf = c.asOf || m.asOf || '', src = c.source || m.source || '', text;
      if (!c.pack) { text = BUILTIN + ': ' + (src || asOf ? [src, asOf ? 'as of ' + asOf : 'no date recorded'].filter(Boolean).join(', ') : 'no source or date recorded'); if (!src && !asOf) gap = true; }
      else { text = c.pack + ': ' + [src, asOf ? 'data as of ' + asOf : 'no date recorded', m.licence ? 'licence ' + m.licence : ''].filter(Boolean).join(', '); if (!asOf) gap = true; }
      lists.push(text);
    });
    return { text: bits.concat(lists).join(' | '), gap: gap, analyst: analyst, lists: lists.join(' | ') };
  }

  /** The lists that name the wallets among `nodes`, once each, with what each says about itself: [{ list, source, licence, attribution, asOf, sourceUrl }] (empty without `sources`). */
  function listsUsed(nodes, sources) {
    var used = new Set(), out = [];
    if (!sources || typeof sources.claims !== 'function') return out;
    nodes.forEach(function (n) {
      if (n.type !== 'addr' || !n.address) return;
      (sources.claims(n.address) || []).forEach(function (c) {
        if (!c || c.own || used.has(c.pack || BUILTIN)) return;
        used.add(c.pack || BUILTIN);
        var m = (sources.packs || {})[c.pack] || {};
        out.push({ list: c.pack || BUILTIN, source: m.source || '', licence: m.licence || '', attribution: m.attribution || '', asOf: c.asOf || m.asOf || '', sourceUrl: m.sourceUrl || '' });
      });
    });
    return out;
  }
  /** The lists as one line of text, each with its source, licence, credit, the date of its data and its link: "OFAC SDN list - US Treasury; licence: Public domain; data as of 2026-10-28 | Built-in list". */
  function listsText(lists) {
    return lists.map(function (l) {
      return l.list + [l.source, l.licence && 'licence: ' + l.licence, l.attribution && 'credit: ' + l.attribution, l.asOf && 'data as of ' + l.asOf, l.sourceUrl].filter(Boolean).map(function (b, i) { return (i ? '; ' : ' - ') + b; }).join('');
    }).join(' | ');
  }
  var JSON_ABOUT = 'Who said it. ANALYST (entered by the person who made this file): nodes[].label, note, basis (where the name the analyst gave a wallet comes from), tag, color, shape. PUBLIC OR OUTSIDE SOURCE (what a list or a service says, with its name, licence and the date of its data: a claim, not a finding): provenance.wallets and nodes[].ext. '
    + 'LANGUAGE MODEL (words a model on the analyst\'s computer wrote, which are not the analyst\'s unless kept): nodes[].suggestion is a note a model proposed and the analyst has not kept; nodes[].noteBy, when present, says the analyst\'s note includes words a model wrote and the analyst kept (for example "LLM gpt-oss:20b"). '
    + 'Hopline\'s own guesses (patterns, clusters, likely change) are not stored in this file. Everything else is on-chain data or arithmetic on it; '
    + 'nodes[].dataProtocol and dataParts are Hopline\'s reading of an OP_RETURN by fixed rules (a protocol is named by its marker and is not checked against that protocol\'s own ledger).';
  /**
   * What the lists say about the wallets in a JSON file, apart from the analyst's own label, tag and note: { about, generator, lists: [...], wallets: { address: [{ list, label, category, url, note, licence, attribution,
   * asOf, sanctions }] } } with every claim of every list that names the wallet. null without `sources` (a file made by the wallet page, which looks nothing up).
   */
  function provenanceBlock(nodes, sources) {
    if (!sources || typeof sources.claims !== 'function') return null;
    var wallets = {}, meta = sources.meta || {};
    nodes.forEach(function (n) {
      if (n.type !== 'addr' || !n.address) return;
      var claims = (sources.claims(n.address) || []).filter(function (c) { return c && !c.own; });
      if (!claims.length) return;
      wallets[n.address] = claims.map(function (c) {
        var m = (sources.packs || {})[c.pack] || {}, o = { list: c.pack || BUILTIN, label: c.label, category: c.category || '', url: c.url || m.sourceUrl || '', note: c.note || '',
                                                            licence: m.licence || '', attribution: m.attribution || '', asOf: c.asOf || m.asOf || '' };
        if (c.sanctions === true) o.sanctions = true;
        return o;
      });
    });
    return { about: JSON_ABOUT, generator: meta.generator || '', lists: listsUsed(nodes, sources), wallets: wallets };
  }

  /** What kind of OP_RETURN payload a data vertex holds when Hopline recognised its protocol (Runes, Counterparty, Open Assets, a witness commitment), and its readable parts: both are what the sender wrote, not what Hopline decoded. */
  function protocolText(n) { var p = Model.protocolInfo(n.dataProtocol); return p ? p.name : ''; }
  function partsText(n) { return (Model.dataOf(n).parts || []).join(' | '); }

  var NODE_COLS = ['id', 'type', 'label', 'note', 'address', 'txid', 'vout', 'script_type', 'time_unix', 'time_utc', 'height', 'confirmed',
                   'first_seen_unix', 'last_seen_unix', 'received_sat', 'sent_sat', 'degree', 'op_return_text', 'op_return_hex',
                   'tag', 'color', 'shape', 'ext_arkham_name', 'ext_arkham_type', 'ext_arkham_label',
                   'patterns', 'cluster', 'cluster_size', 'excluded_from_clustering', 'data_source', 'retrieved_unix', 'retrieved_utc', 'version', 'locktime', 'balance_sat', 'balance_pending_sat', 'balance_as_of_utc', 'ext_lookups', 'op_return_protocol', 'op_return_parts',
                   'src_pack', 'src_label', 'src_category', 'src_url', 'src_note', 'src_licence', 'src_attribution', 'src_as_of', 'src_sanctions', 'src_count', 'src_all', 'basis', 'name_basis', 'note_by', 'assistant_suggestion', 'assistant_suggestion_by'];
  /** The columns that say what a public list or a built-in list says about a wallet (src_*): not your label, tag or note (label, note, tag), and not a guess of Hopline's (patterns, cluster, likely_change). */
  var SRC_COLS = NODE_COLS.filter(function (c) { return c.indexOf('src_') === 0; });
  var EDGE_COLS = ['edge_id', 'txid', 'kind', 'source', 'source_label', 'target', 'target_label', 'amount_sat', 'amount_btc', 'time_unix', 'time_utc',
                   'confirmed', 'spent', 'spent_by_txid', 'fiat_value', 'fiat_currency', 'fiat_price_per_btc', 'fiat_basis', 'likely_change'];

  /**
   * opts.analysis = { node(n) -> {patterns, cluster, clusterSize}, edge(e) -> 'high'|'medium'|'' } adds what the analysis found
   * (guesses, labelled as such in the column names of the README); without it those columns are empty.
   */
  function toCsv(graph, which, opts) {
    opts = opts || {};
    var p = pick(graph, opts.only), lines = [];
    function labelOf(id) { var n = graph.nodes.get(id); return n && n.label ? n.label : ''; }
    if (which === 'edges') {
      lines.push(row(EDGE_COLS));
      p.edges.forEach(function (e) {
        var txn = graph.nodes.get(e.kind === 'out' ? e.source : e.target), t = txn && txn.time != null ? txn.time : e.time;
        var f = opts.fiat ? opts.fiat(e) : null;                       // {value, currency, price, basis} as strings, or null
        lines.push(row([cell(e.id), cell(e.txid), cell(e.kind), cell(e.source), cell(labelOf(e.source)), cell(e.target), cell(labelOf(e.target)),
                        cell(e.amount, true), cell(Style.fmtBtc(e.amount), true), cell(t), cell(t != null ? Style.fmtTime(t) : ''),
                        cell(txn && txn.confirmed != null ? txn.confirmed : ''), cell(e.spent != null ? e.spent : ''), cell(e.spentBy ? e.spentBy.txid : ''),
                        cell(f ? f.value : '', true), cell(f ? f.currency : ''), cell(f ? f.price : '', true), cell(f ? f.basis : ''),
                        cell(opts.analysis ? opts.analysis.edge(e) : '')]));
      });
    } else {
      lines.push(row(NODE_COLS));
      p.nodes.forEach(function (n) {
        var ark = (n.ext && n.ext.arkham) || {}, an = opts.analysis ? opts.analysis.node(n) : {}, bal = Model.balanceOf(n), src = srcOf(n, opts.sources);
        lines.push(row([cell(n.id), cell(n.type), cell(n.label), cell(n.note), cell(n.address), cell(n.txid), cell(n.vout), cell(n.scriptType),
                        cell(n.time), cell(n.time != null ? Style.fmtTime(n.time) : ''), cell(n.height), cell(n.confirmed),
                        cell(n.firstSeen), cell(n.lastSeen), cell(n.received), cell(n.sent), cell(n.degree), cell(n.dataText), cell(n.dataHex),
                        cell(n.tag), cell(n.color), cell(n.shape), cell(ark.name), cell(ark.type), cell(ark.label),
                        cell(an.patterns), cell(an.cluster), cell(an.clusterSize), cell(n.noCluster === true ? 'true' : ''),
                        cell(n.source), cell(n.fetchedAt), cell(n.fetchedAt != null ? Style.fmtTimeFull(n.fetchedAt) : ''), cell(n.version), cell(n.locktime),
                        cell(bal ? bal.confirmed : ''), cell(bal ? bal.pending : ''), cell(bal && n.statsAt != null ? Style.fmtTimeFull(n.statsAt) : ''), cell(lookupsText(n)), cell(protocolText(n)), cell(partsText(n)),
                        cell(src.pack), cell(src.label), cell(src.category), cell(src.url), cell(src.note), cell(src.licence), cell(src.attribution), cell(src.asOf), cell(src.sanctions ? 'true' : ''), cell(src.count, true), cell(src.all),
                        cell(n.basis), cell(nameBasis(n, opts.sources).text), cell(n.noteBy), cell(n.suggestion && n.suggestion.text), cell(n.suggestion && n.suggestion.by)]));
      });
    }
    return lines.join('\r\n') + '\r\n';
  }

  // ---- service hand-offs ------------------------------------------------------------------------
  var HANDOFF_COLS = ['direction', 'service', 'service_wallet', 'txid', 'time_unix', 'time_utc', 'amount_sat', 'amount_btc', 'outputs_to_service', 'wallet_before_or_after', 'transactions_from_reference', 'inputs', 'outputs', 'merges_inputs', 'kind', 'swap_memo', 'start', 'source_list', 'source_licence', 'source_attribution', 'source_as_of', 'source_url', 'name_basis'];
  /** What the lists say about the service wallet of a hand-off row, apart from the name the row shows (which may be your own label): { list, licence, attribution, asOf, url } or null. */
  function handoffSource(r, sources) {
    var s = r && r.address ? srcOf({ type: 'addr', address: r.address }, sources) : {};
    return s.pack ? { list: s.pack, licence: s.licence || '', attribution: s.attribution || '', asOf: s.asOf || '', url: s.url || '' } : null;
  }
  /** The rows of HoplineRoute.handoffs with a `source` on each: what the lists say about its wallet, or null (a name of your own, a swap memo, or no list). */
  function annotateHandoffs(rows, sources, graph) {
    return (rows || []).map(function (r) { var o = Object.assign({}, r, { source: handoffSource(r, sources) }), b = handoffBasis(r, sources, graph); if (b) o.nameBasis = b.text; return o; });
  }
  /** What the name of a hand-off's service wallet rests on (see nameBasis): the analyst's own label counts when the workspace's graph is given; null without an address. */
  function handoffBasis(r, sources, graph) {
    if (!r || !r.address) return null;
    var n = graph && graph.nodes ? graph.nodes.get(Model.ID.addr(r.address)) : null;
    return nameBasis(n && n.type === 'addr' ? n : { type: 'addr', address: r.address }, sources);
  }
  /** The rows of HoplineRoute.handoffs as CSV (direction: deposit = into the wallet, withdrawal = out of it; kind: service, or named for a wallet a sanctions or ransomware list names). Names from lists are defused like any other text. */
  function handoffsCsv(rows, opts) {
    var lines = [row(HANDOFF_COLS)], sources = opts && opts.sources, graph = opts && opts.graph;
    (rows || []).forEach(function (r) {
      var hs = handoffSource(r, sources) || {}, hb = handoffBasis(r, sources, graph) || {};
      lines.push(row([cell(r.dir), cell(r.service), cell(r.address), cell(r.txid), cell(r.time), cell(r.time != null ? Style.fmtTime(r.time) : ''), cell(r.amount, true), cell(r.amount == null ? null : Style.fmtBtc(r.amount), true),
                      cell(r.outputs, true), cell(r.walletAddress || ''), cell(r.depth, true), cell(r.nIn), cell(r.nOut), cell(r.merges), cell(r.kind === 'named' ? 'named' : r.kind === 'swap' ? 'swap memo' : 'service'), cell(r.memoText || ''), cell(r.from ? String(r.from).replace(/^(addr|tx):/, '') : ''),
                      cell(hs.list), cell(hs.licence), cell(hs.attribution), cell(hs.asOf), cell(hs.url), cell(hb.text || '')]));
    });
    return lines.join('\r\n') + '\r\n';
  }

  // ---- GraphML --------------------------------------------------------------------------------
  /** Drop characters that cannot appear in XML 1.0 (control characters, lone surrogates, U+FFFE/U+FFFF). */
  function xmlSafe(str) {
    var out = '';
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF) {
        var d = str.charCodeAt(i + 1);
        if (d >= 0xDC00 && d <= 0xDFFF) { out += str[i] + str[i + 1]; i++; }       // a valid pair stays
        continue;                                                                   // otherwise the lone high surrogate goes
      }
      if (c >= 0xDC00 && c <= 0xDFFF) continue;                                     // lone low surrogate
      if (c < 0x20 && c !== 9 && c !== 10 && c !== 13) continue;
      if (c === 0xFFFE || c === 0xFFFF) continue;
      out += str[i];
    }
    return out;
  }
  function xml(v) {
    return xmlSafe(String(v)).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }

  var G_NODE = [['label', 'string'], ['type', 'string'], ['note', 'string'], ['address', 'string'], ['txid', 'string'], ['script_type', 'string'],
                ['time', 'long'], ['time_utc', 'string'], ['received', 'long'], ['sent', 'long'], ['degree', 'int'], ['op_return_text', 'string'],
                ['tag', 'string'], ['color', 'string'], ['shape', 'string'], ['ext_arkham_name', 'string'], ['ext_arkham_type', 'string'],
                ['patterns', 'string'], ['cluster', 'string'], ['cluster_size', 'int'], ['excluded_from_clustering', 'boolean'], ['balance', 'long'], ['ext_lookups', 'string'], ['op_return_protocol', 'string'], ['op_return_parts', 'string'],
                ['src_pack', 'string'], ['src_label', 'string'], ['src_category', 'string'], ['src_url', 'string'], ['src_note', 'string'], ['src_licence', 'string'], ['src_attribution', 'string'],
                ['src_as_of', 'string'], ['src_sanctions', 'boolean'], ['src_count', 'int'], ['src_all', 'string'], ['basis', 'string'], ['name_basis', 'string'], ['note_by', 'string'], ['assistant_suggestion', 'string'], ['assistant_suggestion_by', 'string']];
  /** What a GraphML file says about itself (graph attributes, which Gephi shows apart, and NetworkX and yEd read): when, by what, from where, and which lists its src_* attributes came from. */
  var G_GRAPH = [['exported_utc', 'string'], ['generator', 'string'], ['data_source', 'string'], ['field_groups', 'string'], ['sources_used', 'string']];
  var FIELD_GROUPS = 'Who said it. ANALYST (entered by the person who made this file): label, note, basis (where the name the analyst gave a wallet comes from), tag, color, shape. PUBLIC OR OUTSIDE SOURCE (what a list or a service says, with its name, licence and the date of its data: a claim, not a finding): src_* and ext_*. '
    + 'LANGUAGE MODEL (words a model on the analyst\'s computer wrote): assistant_suggestion (with assistant_suggestion_by) is a note a model proposed that the analyst has not kept; note_by, when filled, says the note includes words a model wrote and the analyst kept. '
    + 'HOPLINE INFERENCE (guesses from the chain, not facts): patterns, cluster, cluster_size, excluded_from_clustering, likely_change. name_basis is the one-line statement of what each name rests on: the basis the analyst wrote, or the list with its source, the date of its data and its licence, or that none is recorded. Everything else is on-chain data or arithmetic on it; '
    + 'op_return_protocol and op_return_parts are Hopline\'s reading of an OP_RETURN by fixed rules (a protocol is named by its marker and is not checked against that protocol\'s own ledger).';
  var G_EDGE = [['kind', 'string'], ['txid', 'string'], ['amount', 'long'], ['amount_btc', 'string'], ['time', 'long'], ['time_utc', 'string'], ['spent', 'boolean'],
                ['fiat_value', 'double'], ['fiat_currency', 'string'], ['fiat_price_per_btc', 'double'], ['fiat_basis', 'string'], ['likely_change', 'string']];

  function toGraphMl(graph, opts) {
    opts = opts || {};
    var p = pick(graph, opts.only), out = [];
    out.push('<?xml version="1.0" encoding="UTF-8"?>');
    out.push('<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://graphml.graphdrawing.org/xmlns http://graphml.graphdrawing.org/xmlns/1.0/graphml.xsd">');
    G_NODE.forEach(function (k) { out.push('  <key id="n_' + k[0] + '" for="node" attr.name="' + k[0] + '" attr.type="' + k[1] + '"/>'); });
    G_EDGE.forEach(function (k) { out.push('  <key id="e_' + k[0] + '" for="edge" attr.name="' + k[0] + '" attr.type="' + k[1] + '"/>'); });
    G_GRAPH.forEach(function (k) { out.push('  <key id="g_' + k[0] + '" for="graph" attr.name="' + k[0] + '" attr.type="' + k[1] + '"/>'); });
    out.push('  <graph id="hopline" edgedefault="directed">');
    function data(prefix, name, v) { if (v !== null && v !== undefined && v !== '') out.push('      <data key="' + prefix + name + '">' + xml(v) + '</data>'); }
    var usedText = listsText(listsUsed(p.nodes, opts.sources));                           // which lists the src_* attributes of these wallets came from
    var meta = (opts.sources && opts.sources.meta) || {};
    out.push('    <data key="g_exported_utc">' + xml(new Date(meta.generated != null ? meta.generated : Date.now()).toISOString()) + '</data>');
    if (meta.generator) out.push('    <data key="g_generator">' + xml(meta.generator) + '</data>');
    if (meta.dataSource) out.push('    <data key="g_data_source">' + xml(meta.dataSource) + '</data>');
    out.push('    <data key="g_field_groups">' + xml(FIELD_GROUPS) + '</data>');
    if (usedText) out.push('    <data key="g_sources_used">' + xml(usedText) + '</data>');
    p.nodes.forEach(function (n) {
      out.push('    <node id="' + xml(n.id) + '">');
      data('n_', 'label', n.label || (n.type === 'tx' ? Style.shortId(n.txid) : n.type === 'addr' ? Style.shortId(n.address, 8) : n.type));
      data('n_', 'type', n.type); data('n_', 'note', n.note); data('n_', 'address', n.address); data('n_', 'txid', n.txid);
      data('n_', 'script_type', n.scriptType); data('n_', 'time', n.time); data('n_', 'time_utc', n.time != null ? Style.fmtTime(n.time) : null);
      data('n_', 'received', n.received); data('n_', 'sent', n.sent); data('n_', 'degree', n.degree); data('n_', 'op_return_text', n.dataText);
      data('n_', 'tag', n.tag); data('n_', 'color', n.color); data('n_', 'shape', n.shape);
      if (n.ext && n.ext.arkham) { data('n_', 'ext_arkham_name', n.ext.arkham.name || n.ext.arkham.label); data('n_', 'ext_arkham_type', n.ext.arkham.type); }
      var an = opts.analysis ? opts.analysis.node(n) : {}, bal = Model.balanceOf(n), src = srcOf(n, opts.sources);
      if (bal) data('n_', 'balance', bal.confirmed);
      data('n_', 'ext_lookups', lookupsText(n)); data('n_', 'op_return_protocol', protocolText(n)); data('n_', 'op_return_parts', partsText(n));
      data('n_', 'src_pack', src.pack); data('n_', 'src_label', src.label); data('n_', 'src_category', src.category); data('n_', 'src_url', src.url); data('n_', 'src_note', src.note);
      data('n_', 'src_licence', src.licence); data('n_', 'src_attribution', src.attribution); data('n_', 'src_as_of', src.asOf); if (src.sanctions) data('n_', 'src_sanctions', true); data('n_', 'src_count', src.count); data('n_', 'src_all', src.all);
      data('n_', 'basis', n.basis); data('n_', 'name_basis', nameBasis(n, opts.sources).text);
      data('n_', 'note_by', n.noteBy); data('n_', 'assistant_suggestion', n.suggestion && n.suggestion.text); data('n_', 'assistant_suggestion_by', n.suggestion && n.suggestion.by);
      data('n_', 'patterns', an.patterns); data('n_', 'cluster', an.cluster); data('n_', 'cluster_size', an.clusterSize); if (n.noCluster === true) data('n_', 'excluded_from_clustering', true);
      out.push('    </node>');
    });
    p.edges.forEach(function (e) {
      out.push('    <edge id="' + xml(e.id) + '" source="' + xml(e.source) + '" target="' + xml(e.target) + '">');
      var txn = graph.nodes.get(e.kind === 'out' ? e.source : e.target), t = txn && txn.time != null ? txn.time : e.time;
      data('e_', 'kind', e.kind); data('e_', 'txid', e.txid); data('e_', 'amount', e.amount); data('e_', 'amount_btc', Style.fmtBtc(e.amount));
      data('e_', 'time', t); data('e_', 'time_utc', t != null ? Style.fmtTime(t) : null); data('e_', 'spent', e.spent);
      var f = opts.fiat ? opts.fiat(e) : null;
      if (f) { data('e_', 'fiat_value', f.value); data('e_', 'fiat_currency', f.currency); data('e_', 'fiat_price_per_btc', f.price); data('e_', 'fiat_basis', f.basis); }
      if (opts.analysis) data('e_', 'likely_change', opts.analysis.edge(e));
      out.push('    </edge>');
    });
    out.push('  </graph>', '</graphml>', '');
    return out.join('\n');
  }

  return { FORMAT: FORMAT, VERSION: VERSION, isFormat: isFormat, toJson: toJson, fromJson: fromJson, toCsv: toCsv, toGraphMl: toGraphMl,
           defuse: defuse, xml: xml, NODE_COLS: NODE_COLS, SRC_COLS: SRC_COLS, EDGE_COLS: EDGE_COLS, handoffsCsv: handoffsCsv, HANDOFF_COLS: HANDOFF_COLS, annotateHandoffs: annotateHandoffs, listsUsed: listsUsed, listsText: listsText, nameBasis: nameBasis, fileStem: fileStem, fileName: fileName };
}));
