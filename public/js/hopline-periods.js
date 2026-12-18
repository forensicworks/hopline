/*
 * Hopline marked periods: a stretch of time the analyst names (a reported incident window, a ransom demand, any dated event), and what a wallet's deposits do against it. Pure functions, no DOM.
 *
 *   clean(list)               a list of periods from a file or a session, made safe: { id, label, from, to } with from and to in unix seconds (UTC), at most 8, in time order
 *   parseTime(text, atEnd)    "2026-11-02", "2026-11-02 14:30" or "2026-11-02T14:30:05Z" (UTC) as unix seconds; a date alone is the start of that day, or the end of it when atEnd
 *   add(list, label, from, to)  one more period, or the sentence that says what is wrong with what was typed
 *   stats(deposits, period)   how many deposits came before, inside and after, and the longest stretch inside with none
 *   sentence(stats, period, o)  that in words
 *
 * A period is the analyst's own mark. It says when something is reported to have happened, not that anything on the chain is connected to it: a deposit inside a period is a deposit inside a
 * period. A deposit is a transaction that brought the wallet more than it took out (change coming back is netted off), and one with no time (not in a block yet, or not loaded) is counted apart.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HoplinePeriods = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_PERIODS = 8, MAX_LABEL = 60, MIN_T = 1230768000, MAX_T = 4102444800;

  function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }
  function isTime(v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= MIN_T && v <= MAX_T; }
  /** A name as one short line of plain text. */
  function cleanLabel(v) {
    if (typeof v !== 'string') return '';
    var s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s.length > MAX_LABEL ? s.slice(0, MAX_LABEL) : s;
  }

  /** The periods that can be kept: valid times with the start before the end, a name each, at most MAX_PERIODS, in order of start. Ids are made again when they are missing, repeated or odd. */
  function clean(list) {
    var out = [], ids = new Set();
    (Array.isArray(list) ? list : []).forEach(function (p) {
      if (!isObj(p) || !isTime(p.from) || !isTime(p.to) || p.from >= p.to || out.length >= MAX_PERIODS) return;
      out.push({ id: typeof p.id === 'string' && /^p\d{1,4}$/.test(p.id) && !ids.has(p.id) ? p.id : '', label: cleanLabel(p.label), from: p.from, to: p.to });
      if (out[out.length - 1].id) ids.add(out[out.length - 1].id);
    });
    var n = 0;
    out.forEach(function (p) { if (!p.id) { do { n++; } while (ids.has('p' + n)); p.id = 'p' + n; ids.add(p.id); } });
    return out.sort(function (a, b) { return a.from - b.from || a.to - b.to; });
  }

  /** Unix seconds (UTC) from what a person typed, or null. A date alone means the start of that day (the end of it with atEnd). */
  function parseTime(text, atEnd) {
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?\s*(?:Z|UTC)?$/i.exec(String(text == null ? '' : text).trim());
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3], dated = m[4] !== undefined;
    var h = dated ? +m[4] : atEnd ? 23 : 0, mi = dated ? +m[5] : atEnd ? 59 : 0, s = m[6] !== undefined ? +m[6] : dated ? 0 : atEnd ? 59 : 0;
    if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return null;
    var ms = Date.UTC(y, mo - 1, d, h, mi, s);
    if (new Date(ms).getUTCDate() !== d) return null;                               // 30 February is not a day
    var t = Math.floor(ms / 1000);
    return isTime(t) ? t : null;
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  /** "2026-11-02 14:30" (UTC), or '' when there is no time. */
  function formatTime(sec) {
    if (!isTime(sec)) return '';
    var d = new Date(sec * 1000);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
  }
  /** A length of time in words: "40 min", "3 h 20 min", "2 d 4 h". */
  function duration(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return 'under a minute';
    var min = Math.floor(sec / 60), h = Math.floor(min / 60), d = Math.floor(h / 24);
    if (d >= 2) return d + ' d' + (h % 24 ? ' ' + (h % 24) + ' h' : '');
    if (h >= 1) return h + ' h' + (min % 60 ? ' ' + (min % 60) + ' min' : '');
    return min + ' min';
  }

  /**
   * One more period added to a list, or the words for what is wrong: { ok: true, list } | { ok: false, error }. The times are what was typed (UTC), the end of a date alone being the end of that day.
   */
  function add(list, label, fromText, toText) {
    var name = cleanLabel(label), from = parseTime(fromText, false), to = parseTime(toText, true);
    if (!name) return { ok: false, error: 'Give the period a name, for example "Incident window".' };
    if (from == null) return { ok: false, error: 'The start is not a date. Write it like 2026-11-02 or 2026-11-02 14:30 (UTC).' };
    if (to == null) return { ok: false, error: 'The end is not a date. Write it like 2026-11-04 (the whole day) or 2026-11-04 18:00 (UTC).' };
    if (to <= from) return { ok: false, error: 'The end has to be after the start.' };
    if ((list || []).length >= MAX_PERIODS) return { ok: false, error: 'At most ' + MAX_PERIODS + ' periods can be marked: remove one first.' };
    return { ok: true, list: clean((list || []).concat([{ id: '', label: name, from: from, to: to }])) };
  }

  /**
   * Set the deposits of a wallet ([{ time, sats }], a time of null for one that is not in a block yet) against a period. Returns
   *   before, inside, after   { count, sats } each: deposits before the start, from the start to the end (both included), and after the end
   *   undated                 how many had no time and are in none of the three
   *   quiet                   the longest stretch inside the period with no deposit: { from, to, seconds } (the whole period when none came inside)
   *   quietAll                the longest gap between two deposits in all the history that was given: { from, to, seconds }, or null with fewer than two
   */
  function stats(deposits, period) {
    var r = { before: { count: 0, sats: 0 }, inside: { count: 0, sats: 0 }, after: { count: 0, sats: 0 }, undated: 0, quiet: null, quietAll: null }, times = [], inside = [];
    (deposits || []).forEach(function (d) {
      if (!d || !isTime(d.time)) { r.undated++; return; }
      var sats = typeof d.sats === 'number' && isFinite(d.sats) ? d.sats : 0, where = d.time < period.from ? r.before : d.time > period.to ? r.after : r.inside;
      where.count++; where.sats += sats; times.push(d.time);
      if (where === r.inside) inside.push(d.time);
    });
    inside.sort(function (a, b) { return a - b; });
    var edges = [period.from].concat(inside, [period.to]), best = null;
    for (var i = 0; i + 1 < edges.length; i++) { var len = edges[i + 1] - edges[i]; if (!best || len > best.seconds) best = { from: edges[i], to: edges[i + 1], seconds: len }; }
    r.quiet = best;
    times.sort(function (a, b) { return a - b; });
    for (var j = 0; j + 1 < times.length; j++) { var g = times[j + 1] - times[j]; if (!r.quietAll || g > r.quietAll.seconds) r.quietAll = { from: times[j], to: times[j + 1], seconds: g }; }
    return r;
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  /**
   * The statistics of one period in a sentence. o.btc(sats) writes an amount ("0.012 BTC"); without it amounts are left out.
   */
  function sentence(s, period, o) {
    o = o || {};
    var amt = function (x) { return o.btc && x.sats ? ' (' + o.btc(x.sats) + ')' : ''; };
    var text = plural(s.inside.count, 'deposit', 'deposits') + ' inside' + amt(s.inside) + ', ' + s.before.count + ' before, ' + s.after.count + ' after.';
    if (s.undated) text += ' ' + plural(s.undated, 'deposit', 'deposits') + ' with no time known (not in a block yet, or its transaction is not loaded) ' + (s.undated === 1 ? 'is' : 'are') + ' in none of these.';
    if (s.quiet) text += s.inside.count ? ' Longest stretch inside with no deposit: ' + duration(s.quiet.seconds) + ' (' + formatTime(s.quiet.from) + ' to ' + formatTime(s.quiet.to) + ').'
                                        : ' No deposit inside: the whole period, ' + duration(s.quiet.seconds) + ', is quiet.';
    return text;
  }

  return { clean: clean, parseTime: parseTime, formatTime: formatTime, duration: duration, add: add, stats: stats, sentence: sentence, cleanLabel: cleanLabel, MAX_PERIODS: MAX_PERIODS, MAX_LABEL: MAX_LABEL };
}));
