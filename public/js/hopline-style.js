/*
 * Hopline visual encoding: size, width and colour from data. Pure functions, no DOM.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HoplineStyle = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SCRIPT_COLORS = {
    p2pkh: '#e0a458', p2sh: '#9b7fe6', v0_p2wpkh: '#4cc3a1', v0_p2wsh: '#2f9e8f',
    v1_p2tr: '#f06292', p2pk: '#c9b458', multisig: '#d98cc0', op_return: '#9aa3ad',
    nonstandard: '#7c8794', unknown: '#7c8794'
  };
  var TYPE_COLORS = { tx: '#5b8def', addr: '#e0a458', coinbase: '#f2c94c', data: '#9aa3ad', nonstd: '#7c8794', group: '#b48ee0' };
  var UNKNOWN = '#6b7280';
  /** Colour by Balance: what a wallet holds. Lightness carries it as well as hue (bright, pale, dark), and a wallet whose balance was not read is drawn hollow, not as empty. */
  var BALANCE_COLORS = { holds: '#3ddc97', small: '#a8c9b6', empty: '#5f6b7a', unknown: '#9aa3ad' };

  /**
   * What an arrow's colour says when the arrows are coloured by direction: an input arrow is a coin that is spent (a wallet into a transaction), an output arrow a coin that is created (a
   * transaction to a wallet). The first pair is the one colour pair of the whole site: the wallet page uses it for what came in (green) and what went out (pink), the workspace's side panel too
   * (public/css/*.css hold the same two colours as variables; test/arrow-direction.test.js checks that all agree). Pink and green, not red and green: red is the sanctions colour on the canvas,
   * orange is the address vertex, the possible change and the SWAP ring, and red-green or orange-green is the pair most colour blind people cannot tell apart. Pink and green stay at least 45 apart
   * for all three kinds of colour blindness (the PiYG pairing of ColorBrewer). A second pair, blue and lime, has a wider gap. All read on the dark canvas.
   */
  var DIRECTION_PALETTES = {
    pg: { name: 'Pink and green', 'in': '#f06bd0', out: '#6be675' },
    bl: { name: 'Blue and lime', 'in': '#3b8bff', out: '#d8f547' }
  };
  var DEFAULT_DIRECTION = 'pg';
  /** The palette of a key, or null for anything that is not one (a key such as "constructor" is not). */
  function directionPalette(key) { return typeof key === 'string' && Object.prototype.hasOwnProperty.call(DIRECTION_PALETTES, key) ? DIRECTION_PALETTES[key] : null; }
  /** The two colours of a pair by what they mean for a wallet: the coins that arrive and the coins that leave (the default pair for a key that is not one). */
  function directionColors(key) { var p = directionPalette(key) || DIRECTION_PALETTES[DEFAULT_DIRECTION]; return { arrives: p.out, leaves: p['in'] }; }
  // old -> new: violet -> blue -> teal -> green -> yellow. Every stop is bright enough to read on the dark canvas.
  var AGE_STOPS = [[0.00, [150, 110, 255]], [0.25, [70, 150, 255]], [0.50, [40, 205, 185]], [0.75, [150, 225, 100]], [1.00, [255, 225, 80]]];

  function hex(c) { return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]; }
  function rgb(a) { return 'rgb(' + Math.round(a[0]) + ',' + Math.round(a[1]) + ',' + Math.round(a[2]) + ')'; }

  /** 0 = oldest, 1 = newest -> CSS colour. */
  function ageColor(t) {
    if (t == null || isNaN(t)) return UNKNOWN;
    t = Math.max(0, Math.min(1, t));
    for (var i = 1; i < AGE_STOPS.length; i++) {
      if (t <= AGE_STOPS[i][0]) {
        var a = AGE_STOPS[i - 1], b = AGE_STOPS[i], k = (t - a[0]) / (b[0] - a[0]);
        return rgb([0, 1, 2].map(function (j) { return a[1][j] + (b[1][j] - a[1][j]) * k; }));
      }
    }
    return rgb(AGE_STOPS[AGE_STOPS.length - 1][1]);
  }

  /**
   * Log scale: returns f(value) in 0..1 over [min,max]. Constant data maps to 0.5.
   * minSpan (in powers of ten, optional): when the values lie closer together than that, the scale is widened to that span around their middle, so that a few values that are
   * almost equal come out almost equal instead of being stretched over the whole range (1000, 1000.5 and 1001 BTC are not small, middle and large). A wider spread is as it was.
   */
  function logScale(min, max, minSpan) {
    var lo = Math.log10(1 + Math.max(0, min)), hi = Math.log10(1 + Math.max(0, max));
    if (hi > lo && minSpan > hi - lo) { var mid = (lo + hi) / 2; lo = mid - minSpan / 2; hi = mid + minSpan / 2; }
    return function (v) {
      if (!(hi > lo)) return 0.5;
      var x = (Math.log10(1 + Math.max(0, v)) - lo) / (hi - lo);
      return Math.max(0, Math.min(1, x));
    };
  }

  function linScale(min, max) {
    return function (v) { return (max > min) ? Math.max(0, Math.min(1, (v - min) / (max - min))) : 0.5; };
  }

  var VALUE_SPAN = 1;               // shapes are only spread over the whole size range when their values differ by at least a factor of ten (a power of ten)

  /**
   * Builds the style functions for the currently visible part of the graph.
   * opts: { colorBy: 'type'|'age'|'script'|'balance' (balanceState(n) -> 'holds'|'small'|'empty'|'unknown' says what each wallet holds), sizeBy: 'log'|'area', direction: a key of DIRECTION_PALETTES or null (colour the arrows by direction: it wins over the age colour of an arrow), minWidth, maxWidth, minRadius, maxRadius }
   *   sizeBy 'log'   (default) a compact log scale between minRadius and maxRadius: sizes differ little, and values within a factor of ten (opts.valueSpan, in powers of ten) get similar sizes
   *   sizeBy 'area'  the AREA of a shape is proportional to its value (radius ~ sqrt), up to areaMaxRadius for the largest,
   *                  never below areaMinRadius so a tiny amount is still a visible dot
   */
  function makeStyle(graph, visible, opts) {
    opts = opts || {};
    var colorBy = opts.colorBy || 'type', dirPal = directionPalette(opts.direction);
    var minW = opts.minWidth || 1, maxW = opts.maxWidth || 12, minR = opts.minRadius || 5, maxR = opts.maxRadius || 16;
    var byArea = opts.sizeBy === 'area', areaMin = opts.areaMinRadius || 4, areaMax = opts.areaMaxRadius || 20;

    var aMin = null, aMax = null, tMin = null, tMax = null, vMin = null, vMax = null;
    visible.edges.forEach(function (id) {
      var e = graph.edges.get(id);
      if (aMin == null || e.amount < aMin) aMin = e.amount;
      if (aMax == null || e.amount > aMax) aMax = e.amount;
    });
    visible.nodes.forEach(function (id) {
      var n = graph.nodes.get(id);
      var t = n.type === 'tx' ? n.time : n.firstSeen;
      if (t != null) { if (tMin == null || t < tMin) tMin = t; if (tMax == null || t > tMax) tMax = t; }
      var v = n.type === 'tx' ? n.valueOut : n.received;
      if (v != null) { if (vMin == null || v < vMin) vMin = v; if (vMax == null || v > vMax) vMax = v; }
    });
    var amountScale = logScale(aMin || 0, aMax || 0), valueScale = logScale(vMin || 0, vMax || 0, opts.valueSpan == null ? VALUE_SPAN : opts.valueSpan), timeScale = linScale(tMin, tMax);

    function nodeTime(n) { return n.type === 'tx' ? n.time : n.firstSeen; }

    var bstate = colorBy === 'balance' && typeof opts.balanceState === 'function' ? opts.balanceState : null;
    function baseColor(n) {
      if (n.color && /^#[0-9a-fA-F]{6}$/.test(n.color)) return n.color;                    // your tag colour, in every colour mode but Balance (see nodeColor)
      if (colorBy === 'age') {
        var t = nodeTime(n);
        return t == null ? UNKNOWN : ageColor(timeScale(t));
      }
      if (colorBy === 'script') {
        if (n.type === 'tx') return TYPE_COLORS.tx;
        if (n.type === 'coinbase') return TYPE_COLORS.coinbase;
        return SCRIPT_COLORS[n.scriptType] || SCRIPT_COLORS.unknown;
      }
      return TYPE_COLORS[n.type] || UNKNOWN;
    }

    return {
      edgeWidth: function (e) { return minW + (maxW - minW) * amountScale(e.amount); },
      nodeRadius: function (n) {
        if (n.type === 'coinbase') return (minR + maxR) / 2;
        var v = n.type === 'tx' ? n.valueOut : n.received;
        if (v == null) return byArea ? areaMin : minR;
        if (byArea) return vMax > 0 ? Math.max(areaMin, areaMax * Math.sqrt(Math.max(0, v) / vMax)) : areaMin;
        return minR + (maxR - minR) * valueScale(v);
      },
      nodeColor: function (n) {
        if (bstate && n.type === 'addr') return BALANCE_COLORS[bstate(n)] || UNKNOWN;           // what it holds: in this mode a wallet's tag colour gives way (the tag's name keeps it: see badgeColor)
        return baseColor(n);
      },
      badgeColor: function (n) { return baseColor(n); },                                       // the colour of a tag's name: the tag's own, whatever the mode
      hollow: function (n) { return !!bstate && n.type === 'addr' && bstate(n) === 'unknown'; },           // a wallet whose balance was not read: drawn hollow, never as empty
      edgeColor: function (e) {
        if (dirPal && (e.kind === 'in' || e.kind === 'out')) return dirPal[e.kind];                 // the renderer lets a selected arrow, a highlighted route and the amber change arrow keep their own colour
        if (colorBy === 'age') {
          var tx = graph.nodes.get(e.kind === 'out' ? e.source : e.target);
          var t = tx && tx.time != null ? tx.time : e.time;
          return t == null ? UNKNOWN : ageColor(timeScale(t));
        }
        return null;                       // renderer uses its neutral/selection colours
      },
      scale: { amountMin: aMin, amountMax: aMax, timeMin: tMin, timeMax: tMax }
    };
  }

  /** Legend entries for the current colour mode: [{label, color}] or, for age, a gradient description. */
  function legend(colorBy, presentScriptTypes, extra) {
    if (colorBy === 'balance') {
      var min = extra && extra.minSats > 0 ? extra.minSats : 0, lim = min ? fmtBtc(min) + ' BTC' : '';
      var items = [{ label: 'holds funds' + (min ? ' (' + lim + ' or more)' : ''), color: BALANCE_COLORS.holds }];
      if (min) items.push({ label: 'small balance (under ' + lim + ')', color: BALANCE_COLORS.small });
      items.push({ label: 'empty (nothing confirmed)', color: BALANCE_COLORS.empty }, { label: 'balance not read (not the same as empty)', color: BALANCE_COLORS.unknown, hollow: true },
                 { label: 'transaction', color: TYPE_COLORS.tx });
      return { items: items };
    }
    if (colorBy === 'age') return { gradient: AGE_STOPS.map(function (s) { return [s[0], rgb(s[1])]; }), unknown: UNKNOWN };
    if (colorBy === 'script') {
      var types = (presentScriptTypes && presentScriptTypes.length) ? presentScriptTypes : Object.keys(SCRIPT_COLORS);
      return { items: types.map(function (t) { return { label: t, color: SCRIPT_COLORS[t] || SCRIPT_COLORS.unknown }; })
                           .concat([{ label: 'transaction', color: TYPE_COLORS.tx }, { label: 'coinbase', color: TYPE_COLORS.coinbase }]) };
    }
    return { items: [{ label: 'transaction', color: TYPE_COLORS.tx }, { label: 'address', color: TYPE_COLORS.addr },
                     { label: 'coinbase', color: TYPE_COLORS.coinbase }, { label: 'OP_RETURN data', color: TYPE_COLORS.data },
                     { label: 'non-standard output', color: TYPE_COLORS.nonstd }] };
  }

  // ---- formatting -----------------------------------------------------------------------------
  function fmtBtc(sats) {
    if (sats == null) return '?';
    var neg = sats < 0; sats = Math.abs(sats);
    var whole = Math.floor(sats / 1e8), frac = String(sats % 1e8); while (frac.length < 8) frac = '0' + frac;
    return (neg ? '-' : '') + whole + '.' + frac;
  }
  /** Compact amount for the canvas: "546 sat" below 10,000 sat, otherwise BTC without trailing zeros. */
  function fmtBtcShort(sats) {
    if (sats == null) return '?';
    if (sats < 10000) return String(sats).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' sat';
    return (sats / 1e8).toFixed(8).replace(/\.?0+$/, '') + ' BTC';
  }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  /** UTC always: investigators compare timestamps across time zones. */
  function fmtTime(unix, withTime) {
    if (unix == null) return '—';
    var d = new Date(unix * 1000);
    var s = d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
    return withTime === false ? s : s + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ' UTC';
  }
  /** UTC with seconds, for exact timestamps (hovering a transaction on the time line). */
  function fmtTimeFull(unix) {
    if (unix == null) return '—';
    var d = new Date(unix * 1000);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()) + ' UTC';
  }
  /** The short name of a recognised OP_RETURN protocol, for the label of its vertex (HoplineModel.OP_RETURN_PROTOCOLS has the full names), or ''. */
  var DATA_SHORT = { runes: 'Runes', counterparty: 'Counterparty', openassets: 'Open Assets', witness: 'Witness' };
  function dataShort(id) { return Object.prototype.hasOwnProperty.call(DATA_SHORT, id) ? DATA_SHORT[id] : ''; }

  function shortId(s, n) { n = n || 6; return s && s.length > 2 * n + 1 ? s.slice(0, n) + '…' + s.slice(-n) : (s || ''); }

  return { SCRIPT_COLORS: SCRIPT_COLORS, TYPE_COLORS: TYPE_COLORS, BALANCE_COLORS: BALANCE_COLORS, DIRECTION_PALETTES: DIRECTION_PALETTES, DEFAULT_DIRECTION: DEFAULT_DIRECTION, directionPalette: directionPalette, directionColors: directionColors, ageColor: ageColor, logScale: logScale, linScale: linScale,
           makeStyle: makeStyle, legend: legend, fmtBtc: fmtBtc, fmtBtcShort: fmtBtcShort, fmtTime: fmtTime, fmtTimeFull: fmtTimeFull, shortId: shortId, DATA_SHORT: DATA_SHORT, dataShort: dataShort };
}));
