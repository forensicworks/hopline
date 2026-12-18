/*
 * Hopline file list: the files you are about to hand over, with their size and SHA-256, and what each one says about itself. Pure text in, text out (no DOM, no file reading), so it is testable under node.
 *
 * Why: a workspace file and a report are passed on separately, and a reader needs a way to tell that they are the files that were made, and which build of Hopline made them. A hash of a file shows that
 * it is the same file, never that what it says is true. The list is made from the files as they are when you choose them, not from what this page remembers having written, so it works after the page
 * was closed and for files written by an older version.
 *
 * For a Hopline workspace file (JSON) it reads: the build that wrote it, when, how many vertices and movements, and whether it carries relay peers (IP addresses) or says that they were left out.
 * For a Hopline report (HTML) it reads the same from the evidence embedded in it, and checks the two hashes the report states about itself (the evidence data and the whole file), as
 * tools/verify_report.py does. Any other file is listed with its size and hash only. Everything read from a file is untrusted text: it is cut to one short line and never kept as it came.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HoplineManifest = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var EVIDENCE = /<script type="application\/json" id="(?:hopline|orion)-evidence">([\s\S]*?)<\/script>/g;
  var STATED = /<p class="hash" id="evidence-hash">([0-9a-f]{64})<\/p>/g;
  var DOC = /(<p class="hash" id="document-hash">)([0-9a-f]{64})(<\/p>)/g;
  var ZERO = new Array(65).join('0');
  var FORMATS = { 'hopline-workspace': 1, 'orion-workspace': 1 };

  function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }
  /** One short line of plain text from something a file said: control characters and line breaks become spaces, and it is cut. */
  function one(v, max) {
    if (typeof v !== 'string') return '';
    var s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s.length > (max || 80) ? s.slice(0, (max || 80) - 1) + '\u2026' : s;
  }
  function count(v) { return typeof v === 'number' && isFinite(v) && v >= 0 && Math.floor(v) === v ? v : null; }
  function grouped(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function plural(n, one_, many) { return grouped(n) + ' ' + (n === 1 ? one_ : many || one_ + 's'); }
  /** "2026-12-17 10:53:08 UTC" from an ISO time or a number of milliseconds, or '' when it is not a time. */
  function whenText(v) {
    var ms = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
    return isFinite(ms) && ms > 0 && ms < 4102444800000 ? new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '';
  }

  /** How many transactions among these vertices carry a relay peer: an outside answer with a `relay`, or the network that was looked up for one. */
  function peersIn(nodes) {
    var n = 0;
    (Array.isArray(nodes) ? nodes : []).forEach(function (v) {
      if (!isObj(v) || v.type !== 'tx' || !isObj(v.ext)) return;
      var has = Object.keys(v.ext).some(function (k) { var a = v.ext[k]; return k === 'relaynet' || (isObj(a) && typeof a.relay === 'string' && a.relay !== ''); });
      if (has) n++;
    });
    return n;
  }

  /** What a workspace (or the evidence of a report, which is one) says about itself. */
  function describeData(d, kind) {
    var nodes = Array.isArray(d.nodes) ? d.nodes : [], edges = Array.isArray(d.edges) ? d.edges : [], ev = isObj(d.evidence) ? d.evidence : {}, pv = isObj(d.provenance) ? d.provenance : {};
    return {
      kind: kind,
      madeWith: one(pv.generator || ev.generatedBy, 60),
      when: whenText(ev.generated || d.exported),
      vertices: nodes.length, movements: edges.length,
      transactionsLoaded: nodes.filter(function (v) { return isObj(v) && v.type === 'tx' && v.loaded === true; }).length,
      peers: peersIn(nodes),
      peersLeftOut: isObj(d.leftOut) ? count(d.leftOut.relayPeers) : null
    };
  }

  /** Every match of a global pattern as [whole match, first group, second group]. */
  function matches(re, text) { var all = []; text.replace(re, function (m, a, b) { all.push([m, a, b]); return m; }); return all; }

  /**
   * What a file is, from its text (null for a file that was not read as text): Promise of
   * { kind: 'workspace' | 'report' | 'other', madeWith, when, vertices, movements, transactionsLoaded, peers, peersLeftOut, integrity }.
   * `integrity` is for a report only: { evidence: true|false|null, document: true|false|null, problem } (null = could not be checked).
   * opts.sha256Hex(text) -> Promise of the lower-case hex SHA-256 of the text as UTF-8; without it a report is read but not checked.
   */
  function inspect(text, opts) {
    opts = opts || {};
    if (typeof text !== 'string') return Promise.resolve({ kind: 'other' });
    var blocks = matches(EVIDENCE, text);
    if (blocks.length) return reportInfo(text, blocks, opts);
    var t = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text, d = null;
    if (/^\s*\{/.test(t)) { try { d = JSON.parse(t); } catch (e) { d = null; } }
    if (isObj(d) && FORMATS[d.format] === 1 && Array.isArray(d.nodes) && Array.isArray(d.edges)) return Promise.resolve(describeData(d, 'workspace'));
    return Promise.resolve({ kind: 'other' });
  }

  function reportInfo(html, blocks, opts) {
    var data = null, block = blocks[0][1];
    try { data = JSON.parse(block); } catch (e) { data = null; }
    var info = isObj(data) && Array.isArray(data.nodes) && Array.isArray(data.edges) ? describeData(data, 'report') : { kind: 'report', madeWith: '', when: '', vertices: null, movements: null, transactionsLoaded: null, peers: null, peersLeftOut: null };
    var stated = matches(STATED, html), docs = matches(DOC, html), problem = '';
    if (blocks.length !== 1) problem = 'the file holds ' + blocks.length + ' evidence blocks, not one';
    else if (!data) problem = 'the evidence data in the file cannot be read';
    else if (stated.length !== 1 || docs.length !== 1) problem = 'the file does not state its hashes once each';
    info.integrity = { evidence: null, document: null, problem: problem };
    if (problem || typeof opts.sha256Hex !== 'function') return Promise.resolve(info);
    var zeroed = html.replace(DOC, function (m, a, h, c) { return a + ZERO + c; });
    return Promise.all([opts.sha256Hex(block), opts.sha256Hex(zeroed)]).then(function (h) {
      info.integrity.evidence = h[0] === stated[0][1]; info.integrity.document = h[1] === docs[0][2];
      info.statedEvidenceHash = stated[0][1];
      return info;
    }, function () { info.integrity.problem = 'the hashes could not be worked out here'; return info; });
  }

  /** The lines about one file. */
  function entry(i, f) {
    var info = f.info || { kind: 'other' }, lines = [];
    lines.push((i + 1) + '. ' + (one(f.name, 120) || '(no name)'));
    lines.push('   Size: ' + plural(f.size, 'byte'));
    lines.push('   SHA-256: ' + f.sha256);
    if (info.kind === 'other') { lines.push('   What it is: not a Hopline workspace file or report, so nothing more is said about it.'); return lines; }
    var what = info.kind === 'report' ? 'Hopline investigation report (HTML)' : 'Hopline workspace file (JSON)';
    lines.push('   What it is: ' + what + (info.madeWith ? ', made with ' + info.madeWith : ', and it does not say which build made it')
      + (info.when ? ', ' + (info.kind === 'report' ? 'generated ' : 'exported ') + info.when : '') + '.');
    if (info.vertices != null) lines.push('   Holds: ' + plural(info.vertices, 'vertex', 'vertices') + ' (' + grouped(info.transactionsLoaded) + ' transactions loaded) and ' + plural(info.movements, 'movement') + '.');
    if (info.kind === 'report' && info.integrity) {
      var g = info.integrity;
      lines.push('   Integrity: ' + (g.problem ? 'not checked, ' + g.problem + '.'
        : g.evidence === null ? 'not checked.'
        : (g.evidence ? 'the evidence data matches the SHA-256 the report states (' + info.statedEvidenceHash + ')' : 'the evidence data does NOT match the SHA-256 the report states') + '; '
          + (g.document ? 'the whole file matches its document hash.' : 'the whole file does NOT match its document hash: something was changed after it was made, or it was saved again with other line endings.')));
    }
    if (info.peers != null) {
      lines.push('   Relay peers (IP addresses): ' + (info.peers ? 'recorded on ' + plural(info.peers, 'transaction') + ' in this file'
        : info.peersLeftOut != null ? 'none, and the file says that they were left out on purpose' + (info.peersLeftOut ? ' (' + plural(info.peersLeftOut, 'transaction') + ' had one)' : ' (none had been recorded)')
        : 'none in this file'));
    }
    return lines;
  }

  /**
   * The list as plain text. files: [{ name, size, sha256, info }]; opts: { now (ms), madeWith (the page that made the list) }.
   */
  function build(files, opts) {
    opts = opts || {};
    var out = ['Files and their SHA-256 hashes', '',
      'Listed ' + (whenText(opts.now != null ? opts.now : Date.now()) || 'now') + (opts.madeWith ? ' with ' + one(opts.madeWith, 60) : '') + '.',
      'Each hash is of the file as it was when it was chosen for this list: if a file changes by a single byte, its hash changes. A hash shows that a file is the same one, not that what it says is true.', ''];
    (files || []).forEach(function (f, i) { entry(i, f).forEach(function (l) { out.push(l); }); out.push(''); });
    out.push('File names are written as they are. If a name says more about the case than you mean to pass on, rename the file before you list it.');
    return out.join('\n') + '\n';
  }

  return { inspect: inspect, build: build, peersIn: peersIn, whenText: whenText, one: one };
}));
