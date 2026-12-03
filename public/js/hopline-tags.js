/*
 * Hopline tags: your own classification of a wallet or transaction (EXCH, THREAT, ...) with a colour and a shape.
 * Pure functions. A vertex carries three independent optional fields:
 *   tag    a short name: one of the presets below or your own text
 *   color  '#rrggbb' used instead of the usual colour
 *   shape  one of SHAPES, used instead of the usual shape
 * Choosing a preset copies its colour and shape onto the vertex, after which either can be changed on its own.
 * Everything coming from outside (an imported file, a lookup) is validated here before it reaches a canvas or the DOM.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HoplineTags = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SHAPES = ['circle', 'square', 'diamond', 'hexagon', 'triangle', 'triangle-down', 'star', 'cross'];

  var PRESETS = [
    { id: 'EXCH',     name: 'Exchange',                    color: '#2ecc71', shape: 'hexagon' },
    { id: 'THREAT',   name: 'Threat actor',                color: '#ff4d4d', shape: 'triangle' },
    { id: 'VICTIM',   name: 'Victim',                      color: '#4da3ff', shape: 'triangle-down' },    // the threat actor's triangle, turned over
    { id: 'PAYMENT',  name: 'Payment of interest',         color: '#ffd23f', shape: 'star' },
    { id: 'MIXER',    name: 'Mixer / tumbler',             color: '#b36bff', shape: 'diamond' },
    { id: 'MARKET',   name: 'Darknet market',              color: '#ff5fa2', shape: 'cross' },
    { id: 'SERVICE',  name: 'Service / merchant',          color: '#20c9c9', shape: 'square' },
    { id: 'GAMBLING', name: 'Gambling',                    color: '#ff9f43', shape: 'cross' },
    { id: 'SWAP',     name: 'Swap / bridge',               color: '#d98a3d', shape: 'hexagon' },     // a service that moves value to another chain
    { id: 'WATCH',    name: 'To review',                   color: '#ffffff', shape: 'circle' }
  ];

  // quick swatches next to the colour picker
  var COLORS = ['#ff4d4d', '#ff9f43', '#ffd23f', '#2ecc71', '#20c9c9', '#4da3ff', '#b36bff', '#ff5fa2', '#ffffff', '#8d7f8d'];

  var BY_ID = {};
  PRESETS.forEach(function (p) { BY_ID[p.id] = p; });

  function preset(id) { return Object.prototype.hasOwnProperty.call(BY_ID, id) ? BY_ID[id] : null; }

  /** A tag name: trimmed, at most 20 characters of letters, digits, space, - _ . Returns '' when nothing usable is left. */
  function cleanTag(t) {
    if (typeof t !== 'string') return '';
    var s = t.replace(/[^A-Za-z0-9 _\-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    var p = preset(s.toUpperCase());
    return p ? p.id : s;
  }
  /** '#rrggbb' (lower case) or ''. Anything else, including CSS keywords and url(), is refused. */
  function cleanColor(c) { return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : ''; }
  function cleanShape(s) { return typeof s === 'string' && SHAPES.indexOf(s) >= 0 ? s : ''; }

  /**
   * Set, change or clear the tag/colour/shape of a vertex object. `fields` may contain any of tag, color, shape;
   * a field that is missing is left alone, an empty or invalid one clears it. Choosing a preset tag also copies its
   * colour and shape unless `keepStyle` is true.
   */
  function apply(node, fields, keepStyle) {
    if (!node || !fields) return node;
    function put(k, v) { if (v) node[k] = v; else delete node[k]; }
    if ('tag' in fields) {
      var tag = cleanTag(fields.tag);
      put('tag', tag);
      var p = preset(tag);
      if (!tag) { delete node.color; delete node.shape; }
      else if (p && !keepStyle) { node.color = p.color; node.shape = p.shape; }
    }
    if ('color' in fields) put('color', cleanColor(fields.color));
    if ('shape' in fields) put('shape', cleanShape(fields.shape));
    return node;
  }

  /** Validate the style fields of an object read from outside, in place. */
  function sanitize(node) {
    ['tag', 'color', 'shape'].forEach(function (k) {
      var v = node[k];
      if (v === undefined) return;
      var clean = k === 'tag' ? cleanTag(v) : k === 'color' ? cleanColor(v) : cleanShape(v);
      if (clean) node[k] = clean; else delete node[k];
    });
    return node;
  }

  /** What a vertex shows: { tag, name, color, shape } with the preset's name when it is one. */
  function resolve(node) {
    var p = node && node.tag ? preset(node.tag) : null;
    return { tag: node && node.tag || '', name: p ? p.name : (node && node.tag) || '', color: node && node.color || '', shape: node && node.shape || '' };
  }

  /** Counts per tag over some vertices, for the legend: [{tag, name, color, shape, count}] most used first. */
  function summarise(nodes) {
    var m = new Map();
    nodes.forEach(function (n) {
      if (!n.tag) return;
      var e = m.get(n.tag) || { tag: n.tag, name: resolve(n).name, color: n.color || (preset(n.tag) || {}).color || '', shape: n.shape || (preset(n.tag) || {}).shape || '', count: 0 };
      e.count++; m.set(n.tag, e);
    });
    return Array.from(m.values()).sort(function (a, b) { return b.count - a.count || (a.tag < b.tag ? -1 : 1); });
  }

  // ---- tags from the lists ------------------------------------------------------------------------
  // What a list says about a wallet (its category) can name a kind of service, and then the wallet can carry that tag without anyone setting it. Only the kinds of
  // service are mapped (an exchange, a mixer, a market, a gambling site, a swap or bridge, a merchant): THREAT, VICTIM, PAYMENT and WATCH are the analyst's own
  // judgement, and a sanctions or ransomware entry has its own marking, so a list never sets those.
  var CATEGORY_TAG = {
    'EXCHANGE': 'EXCH', 'EXCHANGES': 'EXCH', 'CRYPTO EXCHANGE': 'EXCH', 'CEX': 'EXCH', 'EXCH': 'EXCH',
    'MIXER': 'MIXER', 'MIXING': 'MIXER', 'MIXING SERVICE': 'MIXER', 'MIXERS': 'MIXER', 'TUMBLER': 'MIXER',
    'MARKET': 'MARKET', 'MARKETPLACE': 'MARKET', 'DARKNET MARKET': 'MARKET', 'DARKNET MARKETS': 'MARKET', 'DARKNET': 'MARKET',
    'GAMBLING': 'GAMBLING', 'CASINO': 'GAMBLING', 'BETTING': 'GAMBLING',
    'SWAP': 'SWAP', 'BRIDGE': 'SWAP', 'SWAP SERVICE': 'SWAP',
    'SERVICE': 'SERVICE', 'MERCHANT': 'SERVICE', 'PAYMENT PROCESSOR': 'SERVICE', 'PAYMENT SERVICE': 'SERVICE'
  };
  /** The preset tag a list's category names ('Exchange' -> 'EXCH'), or ''. Case, punctuation and spacing do not matter. */
  function fromCategory(category) {
    if (typeof category !== 'string') return '';
    var key = category.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
    return Object.prototype.hasOwnProperty.call(CATEGORY_TAG, key) ? CATEGORY_TAG[key] : '';
  }
  /** The tag a wallet's claims point at: that of the first claim (the order the lists name it in) whose category names a kind of service, else ''. claims: [{ category }]. */
  function fromClaims(claims) {
    for (var i = 0; i < (claims || []).length; i++) { var t = claims[i] ? fromCategory(claims[i].category) : ''; if (t) return t; }
    return '';
  }

  // ---- where the lists disagree --------------------------------------------------------------------------------
  // Several lists can name one wallet. Hopline shows every claim and does not choose between them; this says when the claims do not agree, so that nobody reads the
  // name that happens to be shown first as the answer. It is a note to open the sources, not a score of how far any list can be trusted.
  var MAX_SHOWN = 4, MAX_LABEL_SHOWN = 40;
  function cut(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function listOf(c) { return typeof c.pack === 'string' && c.pack ? c.pack : 'built-in list'; }
  function addOnce(arr, v) { if (arr.indexOf(v) < 0) arr.push(v); }
  var SEPARATORS = /[\s\u0000-/:-@[-`{-¿]+/;                  // spaces and ASCII (and Latin-1) punctuation: letters and digits of any script stay
  // words that say what a wallet is for, not whose it is: 'Binance hot wallet' and 'binance reserve wallets BTC' are one name
  var GENERIC = { hot: 1, cold: 1, wallet: 1, wallets: 1, reserve: 1, reserves: 1, btc: 1, bitcoin: 1, address: 1, addresses: 1, exchange: 1, pool: 1, mining: 1, miner: 1, miners: 1,
                  service: 1, group: 1, deposit: 1, withdrawal: 1, main: 1, user: 1, users: 1, ltd: 1, inc: 1, llc: 1, the: 1, and: 1 };
  /** A label as it can be compared: without the list's own prefix ('OFAC SDN: GARANTEX' -> 'GARANTEX'), as one run of lower-case letters and digits (sq) and as its words that name somebody (words: no generic word, no number, nothing shorter than 3). */
  function nameOf(label) {
    var text = String(label), rest = text.replace(/^[^:]{1,40}:\s*/, ''), core = rest || text, words = [];
    core.toLowerCase().split(SEPARATORS).forEach(function (w) { if (w.length >= 3 && !/^[0-9]+$/.test(w) && !Object.prototype.hasOwnProperty.call(GENERIC, w)) words.push(w); });
    return { sq: core.toLowerCase().replace(SEPARATORS, ''), words: words };
  }
  /** Do two labels (as nameOf gives them) name the same thing? One holds the other ('Binance' and 'Binance US'; a very short one has to be the same), or they share a word that names somebody. */
  function sameName(a, b) {
    if (a.sq === b.sq) return true;
    var s = a.sq.length <= b.sq.length ? a.sq : b.sq, l = s === a.sq ? b.sq : a.sq;
    if (s.length >= 3 && l.indexOf(s) >= 0) return true;
    return a.words.some(function (w) { return b.words.indexOf(w) >= 0; });
  }
  function listNames(lists) { return lists.slice(0, MAX_SHOWN).map(function (l) { return cut(l, MAX_LABEL_SHOWN); }).join(', ') + (lists.length > MAX_SHOWN ? ' and ' + (lists.length - MAX_SHOWN) + ' more' : ''); }
  function groupText(groups, name) { return groups.slice(0, MAX_SHOWN).map(function (g) { return cut(name(g), MAX_LABEL_SHOWN) + ' (' + listNames(g.lists) + ')'; }).join(', ') + (groups.length > MAX_SHOWN ? ' and ' + (groups.length - MAX_SHOWN) + ' more' : ''); }
  /**
   * Where the lists that name a wallet disagree: null when fewer than two lists name it or they agree, else { kinds, names, tag, text }.
   * `claims` is what the lists say about the wallet, [{ label, pack, category, own }]; a claim with `own` is yours, not a list's, and is left out.
   * kinds: the kinds of service the categories name when they are not all the same (an exchange and a mixer), [{ tag, name, lists }]. names: the labels when they are not
   * all the same thing, [{ label, lists }]; labels that hold one another or share a word that names somebody ('Binance' and 'Binance hot wallet') are one name, labels that do not
   * ('Huobi' and 'HTX') are two, which can be a rename or a parent company as well as a mistake. tag: the tag a tag set from the lists follows when the kinds differ (the first claim that
   * names one, by the order the lists were loaded, not by trust) or ''. text: the note, in words, with the lists named.
   */
  function disagreement(claims) {
    var list = (claims || []).filter(function (c) { return c && !c.own && typeof c.label === 'string' && c.label; });
    var kinds = [], byTag = {}, names = [];
    list.forEach(function (c) {
      var t = fromCategory(c.category);
      if (t) { var k = byTag[t]; if (!k) { k = byTag[t] = { tag: t, name: preset(t).name, lists: [] }; kinds.push(k); } addOnce(k.lists, listOf(c)); }
      var me = nameOf(c.label), g = null;
      names.forEach(function (n) { if (!g && n.keys.some(function (k) { return sameName(k, me); })) g = n; });
      if (!g) { g = { label: c.label, lists: [], keys: [] }; names.push(g); }
      addOnce(g.lists, listOf(c)); g.keys.push(me);
    });
    var kindsDiffer = kinds.length > 1, namesDiffer = names.length > 1;
    if (!kindsDiffer && !namesDiffer) return null;
    var out = [], tag = kindsDiffer ? fromClaims(list) : '';
    if (kindsDiffer) out.push('The lists disagree on what kind of service this is: ' + groupText(kinds, function (k) { return k.name; }) + '.');
    if (namesDiffer) out.push((kindsDiffer ? 'They also name it differently: ' : 'The lists name it differently: ') + groupText(names, function (n) { return n.label; }) + '.' + (kindsDiffer ? '' : ' That can be one owner under two names (a rename, a parent company) or a mistake in one list.'));
    if (tag) out.push('A tag set from the lists follows the first of them (' + preset(tag).name + '), by the order the lists were loaded, not by how far each can be trusted.');
    out.push('Hopline shows every claim and does not choose between them: open each source.');
    return { kinds: kinds.map(function (k) { return { tag: k.tag, name: k.name, lists: k.lists.slice() }; }), names: names.map(function (n) { return { label: n.label, lists: n.lists.slice() }; }), tag: tag, text: out.join(' ') };
  }

  /**
   * Is the tag on this vertex the one the lists give it and nothing more: the tag a known entry's claims name, with the preset's own colour and shape? Then it says nothing
   * the lists did not say, so it is not something you wrote (it is left out of your own labels, and the list's name, not the tag, stays the wallet's name).
   * node: a vertex; known: its entry in the lists (with `claims` when several lists name it) or null.
   */
  function isFromLists(node, known) {
    if (!node || !node.tag || !known) return false;
    var t = fromClaims(known.claims && known.claims.length ? known.claims : [known]), p = t ? preset(t) : null;
    return !!p && node.tag === t && (!node.color || node.color === p.color) && (!node.shape || node.shape === p.shape);
  }

  return { SHAPES: SHAPES, PRESETS: PRESETS, COLORS: COLORS, preset: preset, cleanTag: cleanTag, cleanColor: cleanColor, cleanShape: cleanShape, apply: apply, sanitize: sanitize, resolve: resolve, summarise: summarise, fromCategory: fromCategory, fromClaims: fromClaims, isFromLists: isFromLists, disagreement: disagreement };
}));
