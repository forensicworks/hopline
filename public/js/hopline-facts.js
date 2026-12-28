/*
 * Hopline facts appendix: the facts a report rests on, as tables to copy into a document, with no guesses in them.
 *
 * `build(model)` takes what the report takes (HoplineReport.build: the vertices and movements of what is on screen, the money ledger, the hand-offs, the payments of the victim, where the money of the
 * deposits came from, what is new) and returns four tables and the numbers that go with them:
 *
 *   timeline         one row for each loaded transaction, in time order: the full id, its time (the time of its block), when a service first saw it, how many inputs and outputs it has, what went
 *                    in, what came out, the fee, and which data source gave it and when
 *   movements        one row for each input and output of those transactions: the wallet, the amount, which transaction spent an output (or that it is unspent, or not known) and when that was read
 *   wallets          one row for each wallet: its address, the names it has and who says each (yours, a list's, with the basis), what it received and sent in these transactions, how many of them touch it,
 *                    and the balance the server reported with the time
 *   reconciliations  every sum the report relies on, said to the satoshi as "adds up", "does not add up" or "not checked": inputs minus outputs against the fee of each transaction, a wallet's balance
 *                    against what these transactions give when its history is complete, where the money is now, the payments of the victim, the groups of each deposit against what went in
 *
 * The markdown form has the same four tables, a header that says what is covered and what is not, the wallets by tag, and (when the report has them) the hand-offs, where the money is now, the payments
 * of the victim, where the money of the deposits came from and what is new. It ends with the SHA-256 of everything above the last heading, so a copy that was edited can be told from one that was not.
 *
 * Only facts are here: what a data source returned, and arithmetic over it. Nothing a rule guessed (patterns, the likely change, clusters, the time of day, similarities), no score, and no notes. A name
 * is a claim and is shown with who says it. Pure functions; nothing here touches the DOM or the network.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HoplineFacts = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LOSS_PAID = 500, LOSS_RETURNED = 200;                              // the payments of the victim the markdown lists (the sum is over all that were given)
  var MD_ROWS = 500;                                                     // rows of a table the markdown lists (the csv has them all)
  var TABLES = ['timeline', 'movements', 'wallets', 'reconciliations'];
  var HEADING = '## Integrity';

  // ---- small helpers ------------------------------------------------------------------------------------------
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function iso(sec) { return typeof sec === 'number' && isFinite(sec) ? new Date(sec * 1000).toISOString().slice(0, 19) + 'Z' : ''; }
  function utc(sec) { return typeof sec === 'number' && isFinite(sec) ? new Date(sec * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : ''; }
  function btc(sats) { return typeof sats === 'number' && isFinite(sats) ? (sats < 0 ? '-' : '') + Math.floor(Math.abs(sats) / 1e8) + '.' + String(Math.abs(sats) % 1e8).padStart(8, '0') : ''; }
  function host(url) { return String(url || '').replace(/^https?:\/\//i, '').replace(/\/api\/?$/, ''); }
  function byTime(a, b) { return (a.time == null ? Infinity : a.time) - (b.time == null ? Infinity : b.time) || (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : 0); }
  /** The starting points of the money and deposit sections, as the whole addresses and ids when the model gave them (names can repeat), else as the names the sections carry. */
  function starts(m, sec) { return (Array.isArray(m.starts) && m.starts.length ? m.starts : (sec && sec.refs) || (sec && sec.starts) || []).join(', '); }
  function sum(list, f) { return list.reduce(function (t, x) { return t + (f(x) || 0); }, 0); }
  function md(s) { return String(s == null ? '' : s).replace(/\r?\n/g, ' ').replace(/([\\`*_{}\[\]<>|#~])/g, '\\$1'); }       // text from outside is text, never markup, and never ends a table cell
  function code(s) { s = String(s == null ? '' : s); return s ? '`' + s.replace(/`/g, "'") + '`' : ''; }
  function csvCell(v, isNumber) {
    var s = v == null ? '' : String(v);
    if (!isNumber && /^[=+\-@\t\r]/.test(s)) s = "'" + s;               // text that would start a formula in a spreadsheet is read as text; a number, which may be negative, is a number
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  // ---- the tables ---------------------------------------------------------------------------------------------
  // a column: id (the csv header), label (the markdown header), type: text | id (a code span in markdown) | time | sat (satoshis in the csv, bitcoin in markdown) | int | seen (first-seen times with their source)
  function col(id, label, type) { return { id: id, label: label, type: type || 'text' }; }
  function csvValue(c, v) {
    if (v == null || v === '') return '';
    if (c.type === 'time') return iso(v);
    if (c.type === 'seen') return v.map(function (s) { return iso(s.time) + ' (' + s.source + ')'; }).join('; ');
    return v;
  }
  function mdValue(c, v) {
    if (v == null || v === '') return '';
    if (c.type === 'time') return utc(v);
    if (c.type === 'sat') return btc(v);
    if (c.type === 'id') return code(v);
    if (c.type === 'seen') return v.map(function (s) { return utc(s.time) + ' (' + md(s.source) + ')'; }).join('; ');
    if (c.type === 'int') return String(v);
    return md(v);
  }

  var TIMELINE = [col('time_utc', 'Time (UTC)', 'time'), col('txid', 'Transaction', 'id'), col('status', 'Status'), col('block_height', 'Block', 'int'), col('first_seen', 'First seen by a service', 'seen'),
                  col('inputs', 'Inputs', 'int'), col('outputs', 'Outputs', 'int'), col('total_in_sat', 'In (BTC)', 'sat'), col('total_out_sat', 'Out (BTC)', 'sat'), col('fee_sat', 'Fee (BTC)', 'sat'),
                  col('data_source', 'Data source'), col('fetched_utc', 'Fetched (UTC)', 'time')];
  var MOVEMENTS = [col('txid', 'Transaction', 'id'), col('time_utc', 'Time (UTC)', 'time'), col('direction', 'Direction'), col('index', 'No.', 'int'), col('address', 'Wallet', 'id'), col('amount_sat', 'Amount (BTC)', 'sat'),
                   col('coin', 'Coin (the output it spends)', 'id'), col('spend_status', 'Spent?'), col('spent_by_txid', 'Spent by', 'id'), col('spent_utc', 'Spent at (UTC)', 'time'), col('status_read_utc', 'Status read (UTC)', 'time')];
  var WALLETS = [col('address', 'Wallet', 'id'), col('your_label', 'Your label'), col('your_tag', 'Your tag'), col('names_from_lists', 'Names from lists'), col('name_basis', 'What the names rest on'),
                 col('received_sat', 'Received (BTC)', 'sat'), col('sent_sat', 'Sent (BTC)', 'sat'), col('transactions', 'Transactions here', 'int'), col('first_utc', 'First (UTC)', 'time'), col('last_utc', 'Last (UTC)', 'time'),
                 col('balance_sat', 'Balance read (BTC)', 'sat'), col('unconfirmed_sat', 'Unconfirmed (BTC)', 'sat'), col('balance_read_utc', 'Balance read at (UTC)', 'time'), col('history_complete', 'History complete')];
  var RECON = [col('check', 'Check'), col('subject', 'What'), col('expected_sat', 'Expected (BTC)', 'sat'), col('found_sat', 'Found (BTC)', 'sat'), col('difference_sat', 'Difference (BTC)', 'sat'), col('result', 'Result'), col('note', 'Note')];

  function ledgerKnown(model, address) { return model.known && address ? model.known(address) : null; }
  function listNames(model, n) {
    var k = ledgerKnown(model, n.address), parts = [];
    if (!k) return '';
    if (k.label) parts.push(k.label + (k.pack ? ' (' + k.pack + ')' : ''));
    (k.alt || []).forEach(function (a) { parts.push('also listed as ' + a); });
    var dn = model.disagree && n.address ? model.disagree(n.address) : '';
    if (dn) parts.push('the lists disagree: ' + dn);
    if (k.sanctions) parts.push('on a sanctions list, as the pack says');
    return parts.join(' | ');
  }
  function addressOf(node) {
    if (!node) return '';
    if (node.address) return node.address;
    if (node.type === 'coinbase') return 'coinbase';
    if (node.type === 'data') return 'OP_RETURN';
    if (node.type === 'nonstd') return 'non-standard output' + (node.scriptType ? ' (' + node.scriptType + ')' : '');
    return '';
  }

  /**
   * The facts of `model` (as HoplineReport.build takes it; only nodes and edges are required). Returns
   * { meta, tables: { timeline, movements, wallets, reconciliations }, checks: { total, adds, doesNot, notChecked }, cases }, where a table is { key, columns, rows: [object by column id] }.
   */
  function build(model) {
    var nodes = model.nodes || [], edges = model.edges || [], byId = new Map(), loaded = [], stubs = 0, wallets = [];
    nodes.forEach(function (n) { byId.set(n.id, n); });
    nodes.forEach(function (n) { if (n.type === 'tx') { if (n.loaded) loaded.push(n); else stubs++; } else if (n.type === 'addr') wallets.push(n); });
    loaded.sort(byTime);
    var ins = new Map(), outs = new Map(), loadedIds = new Set(loaded.map(function (n) { return n.id; }));
    edges.forEach(function (e) {
      if (e.kind === 'in' && loadedIds.has(e.target)) { if (!ins.has(e.target)) ins.set(e.target, []); ins.get(e.target).push(e); }
      else if (e.kind === 'out' && loadedIds.has(e.source)) { if (!outs.has(e.source)) outs.set(e.source, []); outs.get(e.source).push(e); }
    });
    ins.forEach(function (l) { l.sort(function (a, b) { return (a.vin || 0) - (b.vin || 0); }); });
    outs.forEach(function (l) { l.sort(function (a, b) { return (a.vout || 0) - (b.vout || 0); }); });
    var seen = new Map();
    (model.timeEvidence || []).forEach(function (r) {
      if (!r || !r.txid || !r.seen || typeof r.received !== 'number') return;
      if (!seen.has(r.txid)) seen.set(r.txid, []);
      seen.get(r.txid).push({ time: Math.floor(r.received), source: r.sourceName || r.source || '' });
    });
    seen.forEach(function (l) { l.sort(function (a, b) { return a.time - b.time || (a.source < b.source ? -1 : 1); }); });

    var timeline = [], movements = [], partial = 0, unconfirmed = 0, sources = {}, fetched = [];
    loaded.forEach(function (n) {
      var i = ins.get(n.id) || [], o = outs.get(n.id) || [];
      if ((typeof n.nIn === 'number' && i.length < n.nIn) || (typeof n.nOut === 'number' && o.length < n.nOut)) partial++;
      if (n.confirmed === false) unconfirmed++;
      if (n.source) sources[host(n.source)] = (sources[host(n.source)] || 0) + 1;
      if (typeof n.fetchedAt === 'number') fetched.push(n.fetchedAt);
      timeline.push({ time_utc: n.time, txid: n.txid, status: n.confirmed === true ? 'confirmed' : n.confirmed === false ? 'unconfirmed' : 'not known', block_height: n.height, first_seen: seen.get(n.txid) || null,
                      inputs: n.nIn, outputs: n.nOut, total_in_sat: n.valueIn, total_out_sat: n.valueOut, fee_sat: n.fee, data_source: n.source ? host(n.source) : '', fetched_utc: n.fetchedAt });
      i.forEach(function (e) {
        var s = byId.get(e.source);
        movements.push({ txid: n.txid, time_utc: n.time, direction: 'input', index: e.vin, address: addressOf(s), amount_sat: e.amount, coin: e.prev ? e.prev.txid + ':' + e.prev.vout : '', spend_status: '', spent_by_txid: '', spent_utc: null, status_read_utc: null });
      });
      o.forEach(function (e) {
        var t = byId.get(e.target), by = e.spentBy;
        movements.push({ txid: n.txid, time_utc: n.time, direction: 'output', index: e.vout, address: addressOf(t), amount_sat: e.amount, coin: '', spend_status: e.spent === true ? 'spent' : e.spent === false ? 'unspent' : 'not known',
                         spent_by_txid: e.spent === true && by ? by.txid : '', spent_utc: e.spent === true && by ? by.time : null, status_read_utc: typeof n.spendsCheckedAt === 'number' ? n.spendsCheckedAt : null });
      });
    });

    // what each wallet received and sent, and when, is added up here from the movements above (the loaded transactions of this file) and from nothing the page keeps, so that every figure can be found again from the tables
    var touches = new Map(), flow = new Map();
    edges.forEach(function (e) {
      var tx = e.kind === 'in' ? e.target : e.source, w = e.kind === 'in' ? e.source : e.target;
      if (!loadedIds.has(tx)) return;
      var wn = byId.get(w); if (!wn || wn.type !== 'addr') return;
      if (!touches.has(w)) touches.set(w, new Set()); touches.get(w).add(tx);
      var f = flow.get(w); if (!f) flow.set(w, f = { recv: 0, sent: 0, first: null, last: null });
      if (typeof e.amount === 'number') { if (e.kind === 'in') f.sent += e.amount; else f.recv += e.amount; }
      var at = byId.get(tx).time;
      if (typeof at === 'number') { if (f.first == null || at < f.first) f.first = at; if (f.last == null || at > f.last) f.last = at; }
    });
    var fl = function (n) { return flow.get(n.id) || { recv: 0, sent: 0, first: null, last: null }; };
    var walletRows = wallets.slice().sort(function (a, b) { return fl(b).recv - fl(a).recv || (a.address < b.address ? -1 : a.address > b.address ? 1 : 0); }).map(function (n) {
      var read = typeof n.fundedSum === 'number' && typeof n.spentSum === 'number', nb = typeof model.nameBasis === 'function' ? model.nameBasis(n) : null;
      return { address: n.address, your_label: n.label || '', your_tag: n.tag || '', names_from_lists: listNames(model, n), name_basis: nb && nb.text ? nb.text : '', received_sat: fl(n).recv, sent_sat: fl(n).sent,
               transactions: touches.has(n.id) ? touches.get(n.id).size : 0, first_utc: fl(n).first, last_utc: fl(n).last, balance_sat: read ? n.fundedSum - n.spentSum : null,
               unconfirmed_sat: read ? (n.mempoolFundedSum || 0) - (n.mempoolSpentSum || 0) : null, balance_read_utc: read && typeof n.statsAt === 'number' ? n.statsAt : null, history_complete: n.histDone === true ? 'yes' : 'no' };
    });

    // ---- the sums ----
    var rec = [];
    function row(check, subject, expected, found, note, forced) {
      var diff = expected != null && found != null ? found - expected : null;
      rec.push({ check: check, subject: subject, expected_sat: expected, found_sat: found, difference_sat: diff, result: forced || (diff === 0 ? 'adds up' : 'does not add up'), note: note || '' });
    }
    loaded.forEach(function (n) {
      var i = ins.get(n.id) || [], o = outs.get(n.id) || [], part = (typeof n.nIn === 'number' && i.length < n.nIn) || (typeof n.nOut === 'number' && o.length < n.nOut);
      if (n.coinbase) { row('transaction', n.txid, null, null, 'a coinbase has no inputs to add up', 'not checked'); return; }
      if (typeof n.fee !== 'number' || typeof n.valueIn !== 'number' || typeof n.valueOut !== 'number') { row('transaction', n.txid, null, null, 'the data source gave no fee or no totals', 'not checked'); return; }
      // with every input and output in the file the sum is made over the movements listed; with only some of them it is over the totals the data source gave
      var found = part ? n.valueIn - n.valueOut : sum(i, function (e) { return e.amount; }) - sum(o, function (e) { return e.amount; });
      row('transaction', n.txid, n.fee, found, part ? 'only ' + i.length + ' of ' + n.nIn + ' inputs and ' + o.length + ' of ' + n.nOut + ' outputs are in this file: the sum is over the totals the data source gave' : 'the inputs listed minus the outputs listed, against the fee the data source gave');
    });
    wallets.forEach(function (n) {
      if (typeof n.fundedSum !== 'number' || typeof n.spentSum !== 'number') return;
      var bal = n.fundedSum - n.spentSum + (n.mempoolFundedSum || 0) - (n.mempoolSpentSum || 0);
      var f = fl(n), here = touches.has(n.id) ? touches.get(n.id).size : 0;
      if (n.histDone !== true) { row('wallet', n.address, bal, f.recv - f.sent, 'its history is not fully loaded, so what these transactions give is not comparable with the balance', 'not checked'); return; }
      if (typeof n.txCount === 'number' && here < n.txCount) { row('wallet', n.address, bal, f.recv - f.sent, 'only ' + here + ' of its ' + n.txCount + ' transactions are in this file, so what these give is not comparable with the balance', 'not checked'); return; }
      row('wallet', n.address, bal, f.recv - f.sent, 'balance read' + (n.statsAt != null ? ' at ' + utc(n.statsAt) : '') + ' (confirmed and unconfirmed) against received minus sent in these transactions; a transaction made after the balance was read shows as a difference');
    });
    var mo = model.money;
    if (mo && (mo.received > 0 || mo.coins > 0)) {
      row('money now', starts(model, mo) || 'the reference', mo.received, mo.sum, (mo.truncated ? 'the trail was cut short at its limit; ' : '') + 'what reached the reference against what is accounted for: resting, not checked, moved on, named, mixed with others and outside this report', mo.closes === false ? 'does not add up' : 'adds up');
      if (mo.closes === false && mo.off != null) rec[rec.length - 1].difference_sat = -mo.off;
    }
    var ls = model.losses, lsShown = null;
    if (ls && (ls.paid || []).length + (ls.returned || []).length) {
      var paid = sum(ls.paid, function (p) { return p.amount; }), back = sum(ls.returned, function (p) { return p.amount; }), cut = ls.paidCount != null && ls.paid.length < ls.paidCount;
      row('victim payments', 'paid minus returned', paid - back, ls.net, cut ? 'only ' + ls.paid.length + ' of ' + ls.paidCount + ' payments were given, so they cannot be added up' : '', cut ? 'not checked' : undefined);
      lsShown = Object.assign({}, ls, { paid: ls.paid.slice(0, LOSS_PAID), returned: ls.returned.slice(0, LOSS_RETURNED), paidCount: ls.paidCount != null ? ls.paidCount : ls.paid.length });          // the table lists at most this many, and says how many there were
    }
    ((model.sources && model.sources.items) || []).forEach(function (x) {
      var all = x.trail.sats + x.mixed.sats + x.looked.sats + x.open.sats + x.missing.sats;
      row('deposit', x.txid, x.total, all, 'the four groups and the inputs not in this file against what went in', x.closes === false ? 'does not add up' : 'adds up');
      if (x.closes === false) rec[rec.length - 1].difference_sat = all - x.total;
    });
    var checks = { total: rec.length, adds: 0, doesNot: 0, notChecked: 0 };
    rec.forEach(function (r) { if (r.result === 'adds up') checks.adds++; else if (r.result === 'does not add up') checks.doesNot++; else checks.notChecked++; });

    var meta = { title: model.title || '', preparedBy: model.preparedBy || '', generated: model.generated != null ? model.generated : null, madeWith: model.madeWith || '', transactions: loaded.length, stubs: stubs, partial: partial,
                 unconfirmed: unconfirmed, wallets: wallets.length, movements: movements.length, sources: sources, fetchedFrom: fetched.length ? Math.min.apply(null, fetched) : null, fetchedTo: fetched.length ? Math.max.apply(null, fetched) : null,
                 leftOut: model.leftOut && model.leftOut.left ? model.leftOut.left : 0 };
    return { meta: meta, tables: { timeline: { key: 'timeline', columns: TIMELINE, rows: timeline }, movements: { key: 'movements', columns: MOVEMENTS, rows: movements }, wallets: { key: 'wallets', columns: WALLETS, rows: walletRows },
                                  reconciliations: { key: 'reconciliations', columns: RECON, rows: rec } }, checks: checks,
             cases: { starts: Array.isArray(model.starts) ? model.starts.slice() : [], money: mo || null, handoffs: (model.trace && model.trace.handoffs) || [], losses: lsShown, sources: model.sources || null, whatsNew: model.whatsNew || null, fiatNote: model.fiatNote || '' } };
  }

  // ---- csv ----------------------------------------------------------------------------------------------------
  /** One table as csv text: a header row of the column ids, then a row each; amounts in satoshis, times as ISO 8601 in UTC. A cell that would start a formula in a spreadsheet gets a quote in front. */
  function csv(facts, name) {
    var t = facts.tables[name]; if (!t) return '';
    var lines = [t.columns.map(function (c) { return c.id; }).join(',')];
    t.rows.forEach(function (r) { lines.push(t.columns.map(function (c) { return csvCell(csvValue(c, r[c.id]), typeof r[c.id] === 'number'); }).join(',')); });
    return lines.join('\r\n') + '\r\n';
  }

  // ---- markdown -----------------------------------------------------------------------------------------------
  function mdTable(t, rows, cap) {
    var cols = t.columns, shown = rows.slice(0, cap || MD_ROWS), out = ['| ' + cols.map(function (c) { return md(c.label); }).join(' | ') + ' |', '|' + cols.map(function (c) { return c.type === 'sat' || c.type === 'int' ? '---:' : '---'; }).join('|') + '|'];
    shown.forEach(function (r) { out.push('| ' + cols.map(function (c) { return mdValue(c, r[c.id]); }).join(' | ') + ' |'); });
    if (rows.length > shown.length) out.push('', 'The first ' + shown.length + ' of ' + rows.length + ' rows are listed here; the csv table has all of them.');
    return out;
  }
  function simple(head, rows, right) {                                                   // `right`: the columns that hold numbers; by default all but the first
    return ['| ' + head.map(md).join(' | ') + ' |', '|' + head.map(function (h, i) { return (right ? right.indexOf(i) >= 0 : i > 0) ? '---:' : '---'; }).join('|') + '|'].concat(rows.map(function (r) { return '| ' + r.join(' | ') + ' |'; }));
  }

  /**
   * The facts as markdown, without its last section (see seal). `o.csvNames` says what the csv tables are called, for the line that points to them.
   */
  function markdown(facts, o) {
    o = o || {};
    var m = facts.meta, L = [], t = facts.tables, c = facts.cases;
    L.push('# Facts appendix' + (m.title ? ': ' + md(m.title) : ''), '');
    var by = [m.preparedBy ? 'Prepared by ' + md(m.preparedBy) : '', m.generated != null ? 'made ' + utc(Math.floor(m.generated / 1000)) : '', m.madeWith ? md(m.madeWith) : ''].filter(Boolean).join(' · ');
    if (by) L.push(by, '');
    L.push('## What this is', '', 'The facts the report rests on, in tables you can copy into a document. Every figure was read from the data source named below or worked out from it by arithmetic. There is nothing here that a rule guessed ' +
      '(no pattern, likely change, cluster, time of day or similarity), no score and no note. A name is somebody\'s claim and is shown with who says it. Only what was on screen when this was made is in it' +
      (m.leftOut ? ': ' + plural(m.leftOut, 'vertex', 'vertices') + ' of the workspace ' + (m.leftOut === 1 ? 'was not on screen and is not here' : 'were not on screen and are not here') : '') + '.', '');
    L.push('## Coverage', '');
    var srcs = Object.keys(m.sources).sort().map(function (k) { return md(k) + ' (' + plural(m.sources[k], 'transaction') + ')'; });
    L.push.apply(L, simple(['What', 'Figure'], [['Transactions loaded', String(m.transactions)], ['Transactions named by these and not loaded', String(m.stubs)], ['Loaded with only some of their inputs or outputs', String(m.partial)], ['Not confirmed', String(m.unconfirmed)],
      ['Wallets', String(m.wallets)], ['Movements (inputs and outputs)', String(m.movements)], ['Data source', srcs.length ? srcs.join(', ') : 'not recorded'],
      ['Fetched', m.fetchedFrom != null ? utc(m.fetchedFrom) + (m.fetchedTo !== m.fetchedFrom ? ' to ' + utc(m.fetchedTo) : '') : 'not recorded']]));
    L.push('', '"Unspent" means unspent when its status was read, at the time shown beside it, not now. A transaction\'s time is the time of its block, which the miner sets.', '');

    L.push('## Sums that reconcile', '');
    var k = facts.checks;
    L.push(k.total ? plural(k.total, 'sum') + ' checked: ' + k.adds + (k.adds === 1 ? ' adds' : ' add') + ' up, ' + k.doesNot + (k.doesNot === 1 ? ' does' : ' do') + ' not add up, ' + k.notChecked + ' not checked. The rows that do not add up, are not checked, or concern the money as a whole are listed; the csv table has every row.' : 'Nothing to add up.', '');
    var show = t.reconciliations.rows.filter(function (r) { return r.result !== 'adds up' || r.check !== 'transaction' && r.check !== 'wallet'; });
    if (show.length) { L.push.apply(L, mdTable(t.reconciliations, show, 200)); L.push(''); }

    L.push('## Timeline', '');
    L.push.apply(L, t.timeline.rows.length ? mdTable(t.timeline, t.timeline.rows) : ['No loaded transaction.']); L.push('');

    L.push('## Wallets', '', 'Received and sent are the sums of the outputs and the inputs in the Movements table for that wallet, so a coin that a transaction not loaded paid to it is not counted. The balance is the one a data source gave, at the time shown.', '');
    L.push.apply(L, t.wallets.rows.length ? mdTable(t.wallets, t.wallets.rows) : ['No wallet.']); L.push('');
    var tags = {};
    t.wallets.rows.forEach(function (r) { if (!r.your_tag) return; var x = tags[r.your_tag] || (tags[r.your_tag] = { n: 0, recv: 0, sent: 0, read: 0, bal: 0 }); x.n++; x.recv += r.received_sat; x.sent += r.sent_sat; if (r.balance_sat != null) { x.read++; x.bal += r.balance_sat; } });
    var tagNames = Object.keys(tags).sort();
    if (tagNames.length) {
      L.push('### Wallets by your tag', '', 'Each wallet\'s own figures added up. Money that moved between two wallets of the same tag is counted in both.', '');
      L.push.apply(L, simple(['Tag', 'Wallets', 'Received (BTC)', 'Sent (BTC)', 'Balance read (BTC)', 'Wallets whose balance was read'], tagNames.map(function (g) { var x = tags[g]; return [md(g), String(x.n), btc(x.recv), btc(x.sent), x.read ? btc(x.bal) : '', String(x.read)]; }))); L.push('');
    }

    L.push('## Movements', '');
    L.push.apply(L, t.movements.rows.length ? mdTable(t.movements, t.movements.rows) : ['No movement.']); L.push('');

    var mo = c.money;
    if (mo && (mo.received > 0 || mo.coins > 0)) {
      L.push('## Where the money is now', '', 'The money that reached ' + md(starts(c, mo) || 'the reference') + ', followed coin by coin through the transactions here to where each coin is now.', '');
      var place = function (label, p) { return p && p.count ? [label, String(p.count), btc(p.sats)] : null; };
      L.push.apply(L, simple(['Where', 'Coins', 'BTC'], [['Reached the reference', String(mo.coins), btc(mo.received)], place('Resting (unspent when read)', mo.resting), place('Not checked (nobody asked whether spent)', mo.unchecked), place('Moved on (spent by a transaction not here)', mo.movedOn),
        place('At a named wallet', mo.named), mo.mixed && mo.mixed.count ? ['Mixed with other money (not followed)', String(mo.mixed.count), btc(mo.mixed.sats)] : null, mo.gap && mo.gap.count ? ['Outside this file', String(mo.gap.count), btc(mo.gap.sats)] : null]
        .filter(Boolean).map(function (r) { return r.map(function (x, i) { return i ? x : md(x); }); })));
      L.push('', mo.closes === false ? 'Does not add up: ' + btc(mo.sum) + ' BTC accounted for' + (mo.truncated ? '; the trail was cut short' : '') + '.' : 'Everything received is accounted for.', '');
    }
    if (c.handoffs && c.handoffs.length) {
      L.push('## Hand-offs', '', 'Where the trail meets a wallet that a list names. The name is the list\'s claim.', '');
      L.push.apply(L, simple(['Direction', 'Name', 'Wallet', 'Transaction', 'Time (UTC)', 'BTC', 'Steps', 'What the name rests on'], c.handoffs.slice(0, 200).map(function (r) {
        return [md(r.dir === 'deposit' ? 'deposit' : 'withdrawal'), md(r.service), code(r.address), code(r.txid), r.time != null ? utc(r.time) : '', r.amount ? btc(r.amount) : '', String(r.depth == null ? '' : r.depth), md(r.nameBasis || '')]; }), [5, 6]));
      if (c.handoffs.length > 200) L.push('', 'The first 200 of ' + c.handoffs.length + ' are listed.'); L.push('');
    }
    var ls = c.losses;
    if (ls && ((ls.paid || []).length || (ls.returned || []).length)) {
      L.push('## Payments from victim wallets', '', 'What wallets tagged VICTIM paid to wallets tagged THREAT or chosen as the reference. The tags are the analyst\'s. Each amount is what the transaction paid to that wallet, not what the victim\'s wallet spent.' + (ls.mixed ? ' ' + plural(ls.mixed, 'transaction') + ' that spent coins of both sides ' + (ls.mixed === 1 ? 'is' : 'are') + ' left out.' : ''), '');
      var pr = function (p, sign) { return [p.time != null ? utc(p.time) : 'not in a block', code(p.txid), code(p.to), sign + btc(p.amount), md((p.roles || []).map(function (x) { return x === 'test' ? 'test payment' : 'main payment'; }).join(' and ') || (sign ? 'returned to the victim' : ''))]; };
      L.push.apply(L, simple(['When (UTC)', 'Transaction', 'Paid to', 'BTC', 'What'], ls.paid.map(function (p) { return pr(p, ''); }).concat(ls.returned.map(function (p) { var r = pr(p, '-'); r[4] = 'returned to the victim'; return r; }), [['**Net**', '', '', '**' + btc(ls.net) + '**', plural((ls.paidCount || ls.paid.length), 'payment') + ' paid' + (ls.returned.length ? ', ' + plural(ls.returned.length, 'return') : '')]]), [3]));
      L.push('');
    }
    var sr = c.sources;
    if (sr && sr.items && sr.items.length) {
      L.push('## Where the money of the deposits came from', '', 'The inputs of each deposit sorted by what the transactions here say about the coin each one spends, measured from ' + md(starts(c, sr) || 'the starting point') + '. Not looked at yet is not the same as not from the case.', '');
      sr.items.forEach(function (x) {
        L.push('### ' + (x.service ? 'Deposit into ' + md(x.service) : 'Transaction') + ' ' + code(x.txid), '', plural(x.nIn, 'input') + ' put ' + btc(x.total) + ' BTC into it' + (x.time != null ? ' (' + utc(x.time) + ')' : '') + '.', '');
        L.push.apply(L, simple(['Inputs', 'Count', 'BTC'], [['From the starting point', x.trail], ['May include it (' + btc(x.mixed.lo) + ' to ' + btc(x.mixed.hi) + ' BTC can be the starting point\'s)', x.mixed], ['Looked at, none found', x.looked], ['Not looked at yet', x.open]].filter(function (r) { return r[1].count; })
          .map(function (r) { return [md(r[0]), String(r[1].count), btc(r[1].sats)]; }).concat(x.missing.count || x.missing.sats ? [['Not in this file', String(x.missing.count), btc(x.missing.sats)]] : [])));
        if (x.looked && x.looked.deeper) L.push(plural(x.looked.deeper, 'input') + ' of those looked at ' + (x.looked.deeper === 1 ? 'has' : 'have') + ' loaded transactions further back than the ' + plural(x.depth, 'step') + ' searched: the search stopped there, not at the end of what is loaded.', '');
        L.push('');
      });
      if (sr.more) L.push('The first ' + sr.items.length + ' of ' + (sr.items.length + sr.more) + ' deposits are listed.', '');
    }
    var wn = c.whatsNew;
    if (wn && wn.counts) {
      L.push('## What is new since an earlier state', '', 'What the transactions and wallets here hold that ' + md(wn.label || 'the earlier state') + ' did not. It says what changed in what is loaded, not what is true of the chain.', '');
      if (wn.empty) L.push('Nothing is new.', '');
      else {
        L.push(plural(wn.counts.tx, 'transaction') + ' and ' + plural(wn.counts.wallets, 'wallet') + ' are new.', '');
        (wn.groups || []).forEach(function (g) {
          L.push('### ' + md(g.title) + ' (' + g.total + ')', '');
          L.push.apply(L, simple(['When (UTC)', 'Transaction', 'What'], g.rows.map(function (r) { return [r.time ? md(r.time) : '', r.txid ? code(r.txid) : '', md(r.text)]; }), []));
          if (g.more) L.push('', 'The first ' + g.rows.length + ' of ' + g.total + ' are listed.'); L.push('');
        });
      }
    }
    L.push('## The csv tables', '', 'The same four tables, every row, for a spreadsheet: ' + (o.csvNames || TABLES).map(code).join(', ') + '. Amounts in the csv are satoshis, times are ISO 8601 in UTC.', '');
    return L.join('\n');
  }

  // ---- the hash -----------------------------------------------------------------------------------------------
  /** Put the integrity section at the end: the SHA-256 (hex, from `sha256Hex(text) -> Promise`) of everything above its heading, with the line ends written as \n. Resolves to the whole text. */
  function seal(body, sha256Hex) {
    body = String(body).replace(/\r\n/g, '\n').replace(/\n*$/, '\n\n');
    return sha256Hex(body).then(function (hash) {
      return body + HEADING + '\n\nSHA-256 of everything above this heading: `' + hash + '`\n\nTo check it, run `node tools/hopline-cli.js facts --check this-file.md` from the Hopline repository, or hash the text above the heading yourself (line ends written as \\n). Do not edit the file and keep the line.\n';
    });
  }
  /** Check a sealed file: resolves to { ok, stated, found } (stated is '' when there is no integrity section). */
  function check(text, sha256Hex) {
    var s = String(text).replace(/\r\n/g, '\n'), at = s.lastIndexOf('\n' + HEADING + '\n');
    if (at < 0) return Promise.resolve({ ok: false, stated: '', found: '' });
    var body = s.slice(0, at + 1), m = /SHA-256 of everything above this heading: `([0-9a-f]{64})`/.exec(s.slice(at));
    return sha256Hex(body).then(function (found) { return { ok: !!m && m[1] === found, stated: m ? m[1] : '', found: found }; });
  }

  return { build: build, csv: csv, markdown: markdown, seal: seal, check: check, TABLES: TABLES, MD_ROWS: MD_ROWS, HEADING: HEADING, btc: btc, utc: utc, iso: iso };
}));
