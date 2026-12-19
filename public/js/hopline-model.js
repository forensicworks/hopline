/*
 * Hopline graph model.
 *
 * A Bitcoin investigation graph with TWO kinds of vertex that matter and a few special ones:
 *   tx        a transaction                       id "tx:<txid>"
 *   addr      an address                          id "addr:<address>"
 *   coinbase  newly minted coins (coinbase input) id "cb:<txid>"
 *   data      an OP_RETURN output                 id "data:<txid>:<vout>"
 *   nonstd    an output with no address           id "ns:<txid>:<vout>"
 *
 * Edges always run in the direction money moves, and every edge belongs to ONE transaction:
 *   in   addr|coinbase|nonstd -> tx    id "in:<txid>:<vin>"    (amount = value of the spent output)
 *   out  tx -> addr|data|nonstd        id "out:<txid>:<vout>"  (amount = value of the output)
 *
 * Unlike the original Orion pages this keeps what the API returns: confirmation time, amounts in
 * satoshis and script types. Plain data (no DOM), so it runs in a browser and under `node --test`.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HoplineModel = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ID = {
    tx: function (txid) { return 'tx:' + txid; },
    addr: function (a) { return 'addr:' + a; },
    coinbase: function (txid) { return 'cb:' + txid; },
    data: function (txid, n) { return 'data:' + txid + ':' + n; },
    nonstd: function (txid, n) { return 'ns:' + txid + ':' + n; },
    edgeIn: function (txid, i) { return 'in:' + txid + ':' + i; },
    edgeOut: function (txid, n) { return 'out:' + txid + ':' + n; }
  };

  // ---- OP_RETURN payload ---------------------------------------------------------------------
  function hexToBytes(hex) {
    var out = [];
    for (var i = 0; i + 1 < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16));
    return out;
  }

  // What an OP_RETURN payload says. It is TEXT when most of it can be read: printable ASCII, or valid UTF-8 (letters of any script, numbers, punctuation, symbols; a control or invisible character is shown as a
  // dot, so that text cannot hide or reorder what is read). A payload that is not text may still be recognised as a protocol's own (a MARKER Hopline knows: Runes, Counterparty, Open Assets, a block's witness
  // commitment) or hold readable PARTS (a tag, a name, a URL among binary fields). Whatever it is, it is what the sender WROTE: Hopline does not decode these protocols and cannot check that their ledgers carried it out.
  var OP_RETURN_PROTOCOLS = {
    runes: { name: 'Runes runestone', label: 'Runes runestone (not decoded)',
             what: 'The script is OP_RETURN followed by OP_13, which is how the Runes protocol marks a runestone: an instruction to etch, mint or move runes on the Runes ledger, not in the bitcoin amounts of this transaction. Hopline does not decode it and cannot check that it is valid.' },
    counterparty: { name: 'Counterparty message', label: 'Counterparty message (not decoded)',
                    what: 'The data carries the marker CNTRPRTY of Counterparty (it encrypts its data with the transaction ID of the first input as the key, and Hopline decrypts the first eight bytes to look for the marker): a message for the Counterparty ledger, such as a transfer of an asset or an order on its exchange. The assets move on that ledger, not in the bitcoin amounts. Hopline does not decode the message and cannot check that it is valid.' },
    openassets: { name: 'Open Assets marker', label: 'Open Assets marker (not decoded)',
                  what: 'The data starts with the marker of the Open Assets protocol (OA, version 1.0): an instruction for coloured coins, saying how many units of an asset go to which outputs, with optional metadata. The assets move by that rule, not by the bitcoin amounts. Hopline does not decode it and cannot check that it is valid.' },
    witness: { name: 'Witness commitment', label: 'Witness commitment of the block (a hash, not a message)',
               what: 'The commitment to the block\'s witness data (BIP 141): the marker aa21a9ed and a 32-byte hash, which a miner writes in the coinbase transaction. It is not a message and moves no coins.' }
  };
  var UTF8 = (function () { try { return typeof TextDecoder === 'function' ? new TextDecoder('utf-8', { fatal: true }) : null; } catch (e) { return null; } }());
  var PRINTABLE = (function () { try { return new RegExp('^[\\p{L}\\p{M}\\p{N}\\p{P}\\p{S}\\p{Zs}]$', 'u'); } catch (e) { return null; } }());
  var MAX_TEXT = 120, MAX_PARTS = 4, MAX_PART = 60;

  function arc4(key, data, n) {                                                                    // the first n bytes of data decrypted with RC4, which is what Counterparty encrypts its data with
    var S = [], i, j = 0, a = 0, b = 0, t, out = [];
    for (i = 0; i < 256; i++) S[i] = i;
    for (i = 0; i < 256; i++) { j = (j + S[i] + key[i % key.length]) & 255; t = S[i]; S[i] = S[j]; S[j] = t; }
    for (i = 0; i < n && i < data.length; i++) { a = (a + 1) & 255; b = (b + S[a]) & 255; t = S[a]; S[a] = S[b]; S[b] = t; out.push(data[i] ^ S[(S[a] + S[b]) & 255]); }
    return out;
  }
  function asciiOf(bytes) { return bytes.map(function (x) { return String.fromCharCode(x); }).join(''); }

  /** The text of a payload (an array of bytes), or ''. Valid UTF-8 with a non-ASCII character is read as UTF-8 (from six bytes: shorter ones are valid UTF-8 by chance too often); anything else needs four bytes and four in five printable ASCII. */
  function textOf(payload) {
    if (payload.length < 4) return '';
    if (UTF8 && PRINTABLE && payload.length >= 6 && payload.some(function (x) { return x >= 128; })) {
      var s = null;
      try { s = UTF8.decode(new Uint8Array(payload)); } catch (e) { s = null; }
      if (s !== null) {
        var chars = Array.from(s), shown = 0;
        var read = chars.map(function (c) { if (PRINTABLE.test(c)) { shown++; return c; } return '.'; });
        if (shown / chars.length >= 0.8) return read.slice(0, MAX_TEXT).join('');
      }
    }
    var printable = payload.filter(function (x) { return x >= 32 && x < 127; }).length;
    if (printable / payload.length >= 0.8) return payload.slice(0, MAX_TEXT).map(function (x) { return (x >= 32 && x < 127) ? String.fromCharCode(x) : '.'; }).join('');
    return '';
  }

  /** The protocol a payload belongs to by a marker Hopline knows (a key of OP_RETURN_PROTOCOLS), or ''. b is the script, payload what it pushes; ctx may say { firstInput: the txid of the first input, coinbase: true }. */
  function protocolOf(b, payload, ctx) {
    ctx = ctx || {};
    if (b[0] === 0x6a && b[1] === 0x5d) return 'runes';                                              // OP_RETURN OP_13: the Runes protocol's runestone
    if (payload.length >= 6 && payload[0] === 0x4f && payload[1] === 0x41 && payload[2] === 0x01 && payload[3] === 0x00) return 'openassets';
    if (ctx.coinbase === true && payload.length === 36 && payload[0] === 0xaa && payload[1] === 0x21 && payload[2] === 0xa9 && payload[3] === 0xed) return 'witness';
    if (payload.length >= 9) {
      if (asciiOf(payload.slice(0, 8)) === 'CNTRPRTY') return 'counterparty';
      if (/^[0-9a-fA-F]{64}$/.test(ctx.firstInput || '') && asciiOf(arc4(hexToBytes(ctx.firstInput), payload, 8)) === 'CNTRPRTY') return 'counterparty';
    }
    return '';
  }

  function wordByte(x) { return (x >= 48 && x <= 57) || (x >= 65 && x <= 90) || (x >= 97 && x <= 122) || ' _.:;/=|+@-'.indexOf(String.fromCharCode(x)) >= 0; }
  function letterByte(x) { return (x >= 65 && x <= 90) || (x >= 97 && x <= 122); }
  /**
   * The readable parts of a payload that is not text: a tag it STARTS with (four characters or more, three of them letters: HEMI, RSKBLOCK:, id:name.id) and runs of eight or more characters anywhere (five of
   * them letters). Shorter runs turn up by chance in any hash, so they are not offered. At most four, each cut at sixty characters.
   */
  function readableParts(payload) {
    var parts = [], i = 0;
    while (i < payload.length && parts.length < MAX_PARTS) {
      if (!wordByte(payload[i])) { i++; continue; }
      var j = i, letters = 0;
      while (j < payload.length && wordByte(payload[j])) { if (letterByte(payload[j])) letters++; j++; }
      if ((i === 0 && j - i >= 4 && letters >= 3) || (j - i >= 8 && letters >= 5)) {
        parts.push(asciiOf(payload.slice(i, j)).replace(/^ +| +$/g, '').slice(0, MAX_PART));
      }
      i = j;
    }
    return parts;
  }

  /**
   * Decode an OP_RETURN script (hex) into { hex, text } and, when there is something to say, protocol (a key of OP_RETURN_PROTOCOLS) or parts (readable parts of a payload that is not text, see readableParts).
   * ctx is optional and only the Counterparty and witness-commitment checks use it: { firstInput: txid of the transaction's first input, coinbase: true for a coinbase transaction }.
   */
  function decodeOpReturn(scriptHex, ctx) {
    var b = hexToBytes(scriptHex || '');
    var payload = [];
    var i = (b[0] === 0x6a) ? 1 : 0;
    while (i < b.length) {
      var op = b[i++];
      var len;
      if (op >= 1 && op <= 75) len = op;
      else if (op === 0x4c) { len = b[i]; i += 1; }
      else if (op === 0x4d) { len = b[i] | (b[i + 1] << 8); i += 2; }
      else if (op === 0x4e) { len = (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) >>> 0; i += 4; }   // 4-byte length; payloads this size don't occur on-chain
      else continue;                                                                                // OP_0 / other opcodes carry no data
      if (!(len >= 0)) break;
      for (var k = 0; k < len && i < b.length; k++) payload.push(b[i++]);
    }
    var hex = payload.map(function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
    var out = { hex: hex, text: textOf(payload) };
    var protocol = protocolOf(b, payload, ctx);
    if (protocol) out.protocol = protocol;
    else if (!out.text && !decodeOmni(hex)) { var parts = readableParts(payload); if (parts.length) out.parts = parts; }       // an Omni instruction has its own decoder; its "omni" is no part to offer
    return out;
  }

  /** The entry of OP_RETURN_PROTOCOLS for a protocol id, or null (an id that came out of a file is not trusted to be one of ours). */
  function protocolInfo(id) { return typeof id === 'string' && Object.prototype.hasOwnProperty.call(OP_RETURN_PROTOCOLS, id) ? OP_RETURN_PROTOCOLS[id] : null; }
  /** What a payload that is not text can be summed up as in one line (a known protocol, or its readable parts), or ''. d is what decodeOpReturn returns. */
  function dataLabel(d) {
    if (!d) return '';
    var p = protocolInfo(d.protocol);
    if (p) return p.label;
    if (Array.isArray(d.parts) && d.parts.length) return 'readable parts: ' + d.parts.map(function (x) { return '“' + x + '”'; }).join(', ');
    return '';
  }
  /** The decoding of a data vertex of the graph, in the shape decodeOpReturn returns. A workspace file can say anything in these fields: only a protocol of ours and up to four short strings get through. */
  function dataOf(n) {
    var parts = Array.isArray(n.dataParts) ? n.dataParts.filter(function (x) { return typeof x === 'string' && x; }).slice(0, MAX_PARTS).map(function (x) { return x.slice(0, MAX_PART); }) : [];
    return { hex: n.dataHex || '', text: n.dataText || '', protocol: protocolInfo(n.dataProtocol) ? n.dataProtocol : undefined, parts: parts.length ? parts : undefined };
  }

  // ---- Omni Layer ------------------------------------------------------------------------------------------------------
  // The Omni Layer (the Mastercoin protocol; Tether's USDT began there) keeps its own ledger of tokens and reads its instructions from a Bitcoin transaction's OP_RETURN: the four bytes "omni", a
  // version and a type (two bytes each), then what the type needs. The bitcoin amounts of such a transaction are NOT the value moved (the output to the receiver is only a marker, the rest is
  // change); the tokens move on the Omni ledger, which this decodes the payload of and cannot check: Omni nodes decide whether an instruction is valid (enough tokens, the right owner).
  var OMNI_MAGIC = '6f6d6e69';
  var OMNI_PROPERTIES = { 1: { name: 'Omni', symbol: 'OMNI', divisible: true }, 2: { name: 'Test Omni', symbol: 'TOMNI', divisible: true },
                          3: { name: 'MaidSafeCoin', symbol: 'MAID', divisible: false }, 31: { name: 'TetherUS', symbol: 'USDT', divisible: true } };
  var OMNI_TYPES = { 0: 'simple send', 3: 'send to owners', 4: 'send all', 20: 'DEx sell offer', 21: 'MetaDEx trade', 22: 'MetaDEx cancel at price', 23: 'MetaDEx cancel by pair', 24: 'MetaDEx cancel all',
                     50: 'create a token (fixed supply)', 51: 'create a token (crowdsale)', 53: 'close a crowdsale', 54: 'create a token (managed)', 55: 'grant tokens', 56: 'revoke tokens',
                     70: 'change issuer', 71: 'enable freezing', 72: 'disable freezing', 185: 'freeze tokens', 186: 'unfreeze tokens' };
  function omniUint(b, at, n) {                                                                // n bytes from `at` as a decimal string (eight bytes are more than a JavaScript number holds)
    var h = ''; for (var i = 0; i < n; i++) h += (b[at + i] < 16 ? '0' : '') + b[at + i].toString(16);
    return BigInt('0x' + h).toString();
  }
  function omniText(b, at) {                                                                    // a zero-ended string of printable ASCII, and where the next starts
    var s = '', i = at;
    while (i < b.length && b[i] !== 0) { s += (b[i] >= 32 && b[i] < 127) ? String.fromCharCode(b[i]) : '.'; i++; }
    return { text: s.slice(0, 60), next: i + 1 };
  }
  /** An Omni amount as the owner of a token would read it: a divisible token has eight decimals, an indivisible one none; a token Hopline does not know is given in its own units. */
  function omniAmount(property, units) {
    var p = OMNI_PROPERTIES[property], u = String(units), whole, frac = '';
    if (p && p.divisible) {
      var pad = ('00000000' + u).slice(-Math.max(8, u.length)); whole = pad.slice(0, pad.length - 8); frac = pad.slice(-8).replace(/0+$/, '');
      if (!whole) whole = '0';
    } else whole = u;
    var num = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac ? '.' + frac : '');
    return p ? num + ' ' + p.name + ' (' + p.symbol + ')' : num + (num === '1' ? ' unit' : ' units') + ' of property ' + property + ' (Hopline does not know its name or its decimals)';
  }
  /**
   * The Omni Layer instruction in an OP_RETURN payload (hex), or null when it is not one. { version, type, typeName (null when Hopline does not know the type), property, amount (units, a decimal
   * string), ... as the type has them, text: what it asks in words }. It is what the sender WROTE: whether the Omni ledger carried it out is not known here.
   */
  function decodeOmni(payloadHex) {
    var h = String(payloadHex == null ? '' : payloadHex).toLowerCase();
    if (h.length < 16 || h.length % 2 || !/^[0-9a-f]+$/.test(h) || h.slice(0, 8) !== OMNI_MAGIC) return null;
    var b = hexToBytes(h), len = b.length, r = { version: b[4] * 256 + b[5], type: b[6] * 256 + b[7] };
    r.typeName = OMNI_TYPES[r.type] || null;
    var tName = r.typeName || 'type ' + r.type;
    function prop(at) { return b[at] * 16777216 + (b[at + 1] << 16) + (b[at + 2] << 8) + b[at + 3]; }
    function has(n) { return len >= n; }
    function who(p) { return OMNI_PROPERTIES[p] ? OMNI_PROPERTIES[p].name + ' (' + OMNI_PROPERTIES[p].symbol + ')' : 'property ' + p; }
    var text = null;
    if ((r.type === 0 || r.type === 3 || r.type === 55 || r.type === 56) && has(20)) {
      r.property = prop(8); r.amount = omniUint(b, 12, 8);
      text = r.type === 0 ? 'simple send of ' + omniAmount(r.property, r.amount)
           : r.type === 3 ? 'send to the owners of ' + who(r.property) + ': ' + omniAmount(r.property, r.amount) + ' shared out to them'
           : r.type === 55 ? 'the issuer grants ' + omniAmount(r.property, r.amount) : 'the issuer revokes ' + omniAmount(r.property, r.amount);
    } else if (r.type === 4 && has(9)) { r.ecosystem = b[8]; text = 'send all tokens of the ' + (b[8] === 1 ? 'main' : b[8] === 2 ? 'test' : 'unknown') + ' ecosystem'; }
    else if (r.type === 20 && has(20)) { r.property = prop(8); r.amount = omniUint(b, 12, 8); text = 'DEx sell offer of ' + omniAmount(r.property, r.amount) + ' for bitcoin'; }
    else if ((r.type === 21 || r.type === 22) && has(32)) {
      r.property = prop(8); r.amount = omniUint(b, 12, 8); r.desiredProperty = prop(20); r.desiredAmount = omniUint(b, 24, 8);
      text = (r.type === 21 ? 'MetaDEx trade: sells ' : 'MetaDEx cancel at price: the offer of ') + omniAmount(r.property, r.amount) + ' for ' + omniAmount(r.desiredProperty, r.desiredAmount);
    } else if (r.type === 23 && has(16)) { r.property = prop(8); r.desiredProperty = prop(12); text = 'MetaDEx cancel by pair: every offer of ' + who(r.property) + ' for ' + who(r.desiredProperty); }
    else if (r.type === 24 && has(9)) { r.ecosystem = b[8]; text = 'MetaDEx cancel all offers of the ' + (b[8] === 1 ? 'main' : b[8] === 2 ? 'test' : 'unknown') + ' ecosystem'; }
    else if ((r.type === 53 || r.type === 70 || r.type === 71 || r.type === 72 || r.type === 185 || r.type === 186) && has(12)) { r.property = prop(8); text = tName + ' for ' + who(r.property); }
    else if ((r.type === 50 || r.type === 51 || r.type === 54) && has(16)) {
      var s = omniText(b, 15), cat = s, sub = omniText(b, cat.next), nm = omniText(b, sub.next);
      r.ecosystem = b[8]; r.name = nm.text; text = tName + (nm.text ? ' named "' + nm.text + '"' : '');
    }
    r.text = text || (r.typeName ? tName + ' (Hopline does not read its fields)' : 'an Omni Layer instruction of type ' + r.type + ' (Hopline does not know this type)');
    if (r.version !== 0 && r.version !== 1) r.text += ' (version ' + r.version + ')';
    return r;
  }

  // ---- Graph ----------------------------------------------------------------------------------
  function Graph() {
    this.nodes = new Map();
    this.edges = new Map();
    this.adj = new Map();            // node id -> Set of incident edge ids
  }

  // Merge rule used everywhere: null/undefined never overwrite a value we already know.
  function mergeInto(target, incoming) {
    Object.keys(incoming).forEach(function (k) {
      var v = incoming[k];
      if (v !== undefined && v !== null) target[k] = v;
    });
    return target;
  }

  Graph.prototype.node = function (id) { return this.nodes.get(id); };

  Graph.prototype.upsertNode = function (n) {
    var cur = this.nodes.get(n.id);
    if (!cur) { cur = { id: n.id, type: n.type }; this.nodes.set(n.id, cur); this.adj.set(n.id, new Set()); }
    if (cur.loaded === true && n.loaded === false) { n = Object.assign({}, n); delete n.loaded; }   // a stub never demotes a loaded tx
    mergeInto(cur, n);
    return cur;
  };

  Graph.prototype.upsertEdge = function (e) {
    var cur = this.edges.get(e.id);
    if (!cur) {
      cur = { id: e.id };
      this.edges.set(e.id, cur);
    }
    mergeInto(cur, e);
    if (!this.adj.has(cur.source)) this.adj.set(cur.source, new Set());
    if (!this.adj.has(cur.target)) this.adj.set(cur.target, new Set());
    this.adj.get(cur.source).add(cur.id);
    this.adj.get(cur.target).add(cur.id);
    return cur;
  };

  Graph.prototype.edgesOf = function (id) {
    var s = this.adj.get(id), out = [];
    if (s) s.forEach(function (eid) { out.push(this.edges.get(eid)); }, this);
    return out;
  };

  function outputNode(g, txid, o, n, ctx) {
    // returns the vertex id that receives output n of txid
    if (o.scriptpubkey_address) {
      g.upsertNode({ id: ID.addr(o.scriptpubkey_address), type: 'addr', address: o.scriptpubkey_address, scriptType: o.scriptpubkey_type });
      return ID.addr(o.scriptpubkey_address);
    }
    if (o.scriptpubkey_type === 'op_return') {
      var d = decodeOpReturn(o.scriptpubkey, ctx);
      g.upsertNode({ id: ID.data(txid, n), type: 'data', txid: txid, vout: n, scriptType: 'op_return', dataHex: d.hex, dataText: d.text, dataProtocol: d.protocol || null, dataParts: d.parts || null });
      return ID.data(txid, n);
    }
    g.upsertNode({ id: ID.nonstd(txid, n), type: 'nonstd', txid: txid, vout: n, scriptType: o.scriptpubkey_type || 'nonstandard' });
    return ID.nonstd(txid, n);
  }

  /**
   * Your own label and note for a vertex, and (when given) the basis of the name: where it comes from, as a source, a link or a date (at most 300 characters). Empty text clears each.
   * Leaving `basis` out leaves the basis as it was. Returns false when the vertex is unknown.
   */
  Graph.prototype.annotate = function (id, label, note, basis) {
    var n = this.nodes.get(id);
    if (!n) return false;
    label = (label || '').trim(); note = (note || '').trim();
    if (label) n.label = label; else delete n.label;
    if (note) n.note = note; else { delete n.note; delete n.noteBy; }                 // a note that is gone has no writer to name
    if (basis !== undefined) { basis = (basis || '').trim().slice(0, 300); if (basis) n.basis = basis; else delete n.basis; }
    return true;
  };

  // ---- a note written by a model ------------------------------------------------------------------------------------------------------------
  // A model may propose a note for a vertex. It is kept in its own field (`suggestion`), apart from your label, tag and note, until you keep it. Keeping it puts its words
  // in your note, and the note then carries a mark (`noteBy`, for example "LLM gpt-oss:20b") that stays when you edit the text, until you say the note is yours.
  var SUGGESTION_MAX = 300, BY_MAX = 80, NOTE_MAX = 4000;
  function oneLine(s, max) { return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }
  /** The mark of a model: "LLM" and its name, or "LLM" alone when the name is not known. */
  function llmMark(model) { var m = oneLine(model, BY_MAX - 4); return m ? 'LLM ' + m : 'LLM'; }

  /**
   * Put a note a model wrote on a vertex as a suggestion (at most 300 characters, on one line), marked with the model that wrote it. It does not touch your label, tag or note.
   * A vertex holds one suggestion: a newer one replaces the older. `by` is the mark (see llmMark). Returns false when the vertex is unknown or the text is empty.
   */
  Graph.prototype.suggestNote = function (id, text, by, at) {
    var n = this.nodes.get(id), t = oneLine(text, SUGGESTION_MAX);
    if (!n || !t) return false;
    n.suggestion = { text: t, by: oneLine(by, BY_MAX) || 'LLM', at: typeof at === 'number' && isFinite(at) ? Math.floor(at) : null };
    return true;
  };
  /** Throw a suggestion away. Returns false when there was none. */
  Graph.prototype.dropSuggestion = function (id) {
    var n = this.nodes.get(id);
    if (!n || !n.suggestion) return false;
    delete n.suggestion;
    return true;
  };
  /**
   * Keep the suggestion as your note: its words go at the end of the note (after a blank line when there is one already) and the note carries the mark of the model that wrote them.
   * A note several models wrote names each once. Returns false when there is no suggestion, or the note would be longer than 4000 characters (nothing is changed then).
   */
  Graph.prototype.keepSuggestion = function (id) {
    var n = this.nodes.get(id), s = n && n.suggestion;
    if (!s) return false;
    var note = n.note ? n.note + '\n\n' + s.text : s.text;
    if (note.length > NOTE_MAX) return false;
    var names = (n.noteBy ? String(n.noteBy).split(', ') : []).concat(s.by);
    n.note = note;
    n.noteBy = oneLine(names.filter(function (x, i) { return names.indexOf(x) === i; }).join(', '), BY_MAX);
    delete n.suggestion;
    return true;
  };
  /** Say the note is yours: the mark of a model is taken off. Returns false when the note had none. */
  Graph.prototype.markNoteMine = function (id) {
    var n = this.nodes.get(id);
    if (!n || !n.noteBy) return false;
    delete n.noteBy;
    return true;
  };

  /**
   * BIP 69 (lexicographic ordering of inputs and outputs) is a habit of some wallets. true / false once there are enough
   * inputs and outputs for an ordering to mean anything (a random order would be sorted by chance at most 1 time in 6:
   * inputs! x outputs! >= 6), otherwise null (not known).
   */
  function factorial(n) { var f = 1; for (var i = 2; i <= n && i < 10; i++) f *= i; return f; }
  function sortedBip69(t) {
    if (!t.vin || !t.vout || factorial(t.vin.length) * factorial(t.vout.length) < 6) return null;
    if (t.vin.some(function (v) { return v.is_coinbase; })) return null;
    var inOk = true, outOk = true, i;
    for (i = 1; i < t.vin.length; i++) {
      var a = t.vin[i - 1], b = t.vin[i];
      if (a.txid > b.txid || (a.txid === b.txid && a.vout > b.vout)) inOk = false;
    }
    for (i = 1; i < t.vout.length; i++) {
      var p = t.vout[i - 1], q = t.vout[i];
      if (typeof p.scriptpubkey !== 'string' || typeof q.scriptpubkey !== 'string') return null;
      if (p.value > q.value || (p.value === q.value && p.scriptpubkey > q.scriptpubkey)) outOk = false;
    }
    return inOk && outOk;
  }

  /** The habits of the wallet that made a transaction, from one Esplora transaction object: its version, its locktime and the sequence numbers its inputs use (distinct, sorted, at most four). */
  function habitsOf(t) {
    return { version: typeof t.version === 'number' ? t.version : null, locktime: typeof t.locktime === 'number' ? t.locktime : null,
             seqs: (t.vin || []).map(function (v) { return v.sequence; }).filter(function (s, i, a) { return typeof s === 'number' && a.indexOf(s) === i; }).sort(function (x, y) { return x - y; }).slice(0, 4) };
  }

  /** Ingest one Esplora transaction object. Safe to call repeatedly (idempotent). */
  Graph.prototype.addTx = function (t) {
    var txid = t.txid;
    var confirmed = !!(t.status && t.status.confirmed);
    var time = confirmed && t.status.block_time != null ? t.status.block_time : null;
    var isCoinbase = !!(t.vin && t.vin[0] && t.vin[0].is_coinbase);
    var valueOut = t.vout.reduce(function (s, o) { return s + (o.value || 0); }, 0), habits = habitsOf(t);
    var valueIn = isCoinbase ? null : t.vin.reduce(function (s, v) { return s + ((v.prevout && v.prevout.value) || 0); }, 0);
    var txId = ID.tx(txid);
    this.upsertNode({
      id: txId, type: 'tx', txid: txid, loaded: true, confirmed: confirmed, time: time,
      height: confirmed ? t.status.block_height : null,
      fee: t.fee != null ? t.fee : null,
      vsize: t.weight ? Math.ceil(t.weight / 4) : (t.size || null),
      nIn: t.vin.length, nOut: t.vout.length, valueIn: valueIn, valueOut: valueOut, coinbase: isCoinbase,
      // the habits of the wallet that made it (see HoplineAnalysis.fingerprint): version, locktime, the sequence numbers used, BIP 69 ordering
      version: habits.version, locktime: habits.locktime, seqs: habits.seqs,
      bip69: sortedBip69(t)
    });

    var g = this, ctx = isCoinbase ? { coinbase: true } : { firstInput: t.vin && t.vin[0] ? t.vin[0].txid : null };
    t.vout.forEach(function (o, n) {
      var target = outputNode(g, txid, o, n, ctx);
      g.upsertEdge({ id: ID.edgeOut(txid, n), source: txId, target: target, kind: 'out', txid: txid, vout: n,
                     amount: o.value || 0, time: time, confirmed: confirmed });
    });

    t.vin.forEach(function (v, i) {
      var source, prev = null;
      if (v.is_coinbase || !v.prevout) {
        source = ID.coinbase(txid);
        g.upsertNode({ id: source, type: 'coinbase', txid: txid });
      } else {
        source = outputNode(g, v.txid, v.prevout, v.vout);
        prev = { txid: v.txid, vout: v.vout };
        // the funding transaction: a stub until it is loaded (its own addTx fills in the rest)
        var stubId = ID.tx(v.txid);
        if (!g.nodes.has(stubId)) g.upsertNode({ id: stubId, type: 'tx', txid: v.txid, loaded: false, confirmed: null, time: null });
        var fundId = ID.edgeOut(v.txid, v.vout);
        if (!g.edges.has(fundId)) {
          g.upsertEdge({ id: fundId, source: stubId, target: source, kind: 'out', txid: v.txid, vout: v.vout, amount: v.prevout.value || 0, time: null });
        }
        g.edges.get(fundId).spent = true; delete g.edges.get(fundId).spentInferred;
        g.edges.get(fundId).spentBy = { txid: txid, vin: i, time: time };
      }
      g.upsertEdge({ id: ID.edgeIn(txid, i), source: source, target: txId, kind: 'in', txid: txid, vin: i,
                     amount: v.is_coinbase || !v.prevout ? valueOut : (v.prevout.value || 0), time: time, confirmed: confirmed, prev: prev });
    });
    delete g.nodes.get(txId).carried;                                                   // the marks a link carried (hopline-analysis.js) were for a transaction that was only partly there
    return txId;
  };

  /**
   * Ingest GET /address/<addr> (the totals the server keeps for an address): what it ever received and spent on chain, and the
   * same for unconfirmed transactions. meta = { at: unix seconds it was read, source: the API, history: true when the wallet's
   * transactions are read with it }. Without that the wallet is marked balanceOnly: the totals say how many transactions it has
   * and what it holds, but none of its history is loaded (see historyRead). See balanceOf.
   */
  Graph.prototype.addAddressStats = function (addr, a, meta) {
    var cs = (a && a.chain_stats) || {}, ms = (a && a.mempool_stats) || {}, cur = this.nodes.get(ID.addr(addr));
    function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
    var only = !(meta && meta.history) && !(cur && cur.txCount != null && !cur.balanceOnly);          // a wallet whose history was asked for stays so
    var node = this.upsertNode({ id: ID.addr(addr), type: 'addr', address: addr, balanceOnly: only ? true : null, txCount: (num(cs.tx_count) || 0) + (num(ms.tx_count) || 0),
                                 fundedSum: num(cs.funded_txo_sum), spentSum: num(cs.spent_txo_sum), mempoolFundedSum: num(ms.funded_txo_sum), mempoolSpentSum: num(ms.spent_txo_sum),
                                 statsAt: meta && meta.at != null ? meta.at : null, statsSource: meta && meta.source ? meta.source : null });
    if (!only) delete node.balanceOnly;
    return node;
  };

  /**
   * What an address holds, from its stats: { confirmed, pending, total, received, sent } in satoshis (pending = unconfirmed
   * received minus unconfirmed spent, which can be negative), or null when its stats were never loaded.
   */
  function balanceOf(n) {
    if (!n || n.type !== 'addr' || n.fundedSum == null || n.spentSum == null) return null;
    var confirmed = n.fundedSum - n.spentSum, pending = (n.mempoolFundedSum || 0) - (n.mempoolSpentSum || 0);
    return { confirmed: confirmed, pending: pending, total: confirmed + pending, received: n.fundedSum, sent: n.spentSum };
  }

  /**
   * What a wallet's confirmed balance says, as one word: 'unknown' (its totals were never read: NOT the same as empty), 'empty' (nothing confirmed), 'small' (something, but under
   * minSats: leftover dust; 0 or none switches this off) or 'holds' (minSats or more).
   */
  function balanceState(n, minSats) {
    var b = balanceOf(n);
    if (!b) return 'unknown';
    if (!(b.confirmed > 0)) return 'empty';
    return minSats > 0 && b.confirmed < minSats ? 'small' : 'holds';
  }

  /**
   * Has the transaction history of this wallet been asked for? Its transaction count alone does not say so: the totals the server
   * keeps (what a balance read brings) include it, and then the transactions themselves are still to load.
   */
  function historyRead(n) { return !!n && n.type === 'addr' && n.txCount != null && !n.balanceOnly; }

  /**
   * Does the graph hold everything this wallet ever spent? True when its whole history was read (no further page, nothing cut off), or when its totals say that what it spent is what the graph
   * holds of it (a wallet that never spent: both are 0). Then a coin that came to it and that no loaded transaction spends is unspent, whether or not the outspends of the transaction that paid it
   * were ever read. False when it is not known (no history, no totals) or when more of its spending exists than the graph holds.
   */
  function spendingComplete(n) {
    if (!n || n.type !== 'addr' || n.histNext) return false;
    if (historyRead(n) && n.histDone === true) return true;
    if (n.fundedSum == null || n.spentSum == null) return false;
    return (n.sent || 0) >= n.spentSum + (n.mempoolSpentSum || 0);
  }

  /**
   * Could more of this wallet's transactions exist than the graph holds, going `dir` ('next': what it spent, 'prev': what it received, none: either)?
   * Yes while a further page of its history is waiting, or its history was never asked for. Then its totals decide when they were read: what the
   * graph holds of what it received (spent) adding up to what the server counts means nothing is left that way, and a wallet that never spent
   * has nothing going forward.
   */
  function historyOpen(n, dir) {
    if (!n || n.type !== 'addr') return false;
    if (n.histNext) return true;
    if (historyRead(n)) return false;
    if (n.fundedSum == null || n.spentSum == null) return true;
    var spends = (n.sent || 0) < n.spentSum + (n.mempoolSpentSum || 0), funds = (n.received || 0) < n.fundedSum + (n.mempoolFundedSum || 0);
    return dir === 'next' ? spends : dir === 'prev' ? funds : spends || funds;
  }

  /**
   * Does the graph hold fewer of this loaded transaction's inputs (dir 'prev'), outputs (dir 'next') or either (no dir) than the transaction has? A canvas link leaves it so:
   * the transaction is there with its totals (nIn, nOut) but only the edges between the vertices that were kept. Nothing can be concluded from such a transaction (the analysis
   * skips it), and loading it again fills it in. null when nothing is missing, or when the transaction is not loaded at all (that has its own mark: loaded === false).
   * Otherwise { inHave, nIn, outHave, nOut }, both sides counted.
   */
  function txPartial(graph, n, dir) {
    if (!n || n.type !== 'tx' || n.loaded !== true || typeof n.nIn !== 'number' || typeof n.nOut !== 'number') return null;
    var inHave = 0, outHave = 0;
    graph.edgesOf(n.id).forEach(function (e) { if (e.kind === 'in' && e.target === n.id) inHave++; else if (e.kind === 'out' && e.source === n.id) outHave++; });
    var lackIn = inHave < n.nIn, lackOut = outHave < n.nOut;
    if (dir === 'prev' ? !lackIn : dir === 'next' ? !lackOut : !(lackIn || lackOut)) return null;
    return { inHave: inHave, nIn: n.nIn, outHave: outHave, nOut: n.nOut };
  }

  /** Ingest GET /tx/<id>/outspends: marks which outputs are spent, and by whom (with the spender's time). */
  Graph.prototype.addOutspends = function (txid, outspends) {
    var g = this;
    if (g.nodes.has(ID.tx(txid))) g.nodes.get(ID.tx(txid)).outspendsLoaded = true;
    outspends.forEach(function (o, n) {
      var edge = g.edges.get(ID.edgeOut(txid, n));
      if (!edge) return;
      delete edge.spentInferred;
      if (!o || !o.spent) { edge.spent = false; return; }
      var confirmed = !!(o.status && o.status.confirmed);
      var time = confirmed && o.status.block_time != null ? o.status.block_time : null;
      edge.spent = true;
      edge.spentBy = { txid: o.txid, vin: o.vin, time: time };
      var spenderId = ID.tx(o.txid);
      if (!g.nodes.has(spenderId)) {
        g.upsertNode({ id: spenderId, type: 'tx', txid: o.txid, loaded: false, confirmed: confirmed, time: time });
      } else if (!g.nodes.get(spenderId).loaded) {
        mergeInto(g.nodes.get(spenderId), { confirmed: confirmed, time: time });
      }
      g.upsertEdge({ id: ID.edgeIn(o.txid, o.vin), source: edge.target, target: spenderId, kind: 'in', txid: o.txid, vin: o.vin,
                     amount: edge.amount, time: time, confirmed: confirmed, prev: { txid: txid, vout: n } });
    });
  };

  Graph.prototype.removeEdge = function (id) {
    var e = this.edges.get(id);
    if (!e) return;
    var a = this.adj.get(e.source), b = this.adj.get(e.target);
    if (a) a.delete(id);
    if (b) b.delete(id);
    this.edges.delete(id);
  };

  Graph.prototype.dropNode = function (id) {
    this.nodes.delete(id); this.adj.delete(id);
  };

  /**
   * Remove a vertex and its edges, then whatever it leaves dangling: vertices with no edges, and
   * unloaded transaction stubs that only hang off vertices nothing else touches. Returns removed ids.
   */
  Graph.prototype.removeNode = function (id) {
    if (!this.nodes.has(id)) return [];
    var removed = [id], g = this, touched = new Set();
    this.edgesOf(id).forEach(function (e) { touched.add(e.source); touched.add(e.target); g.removeEdge(e.id); });
    this.dropNode(id);
    touched.delete(id);
    // candidates: the old neighbours and their neighbours (a funding stub sits one step beyond an input address)
    var queue = [];
    touched.forEach(function (nid) {
      queue.push(nid);
      g.edgesOf(nid).forEach(function (e) { queue.push(e.source === nid ? e.target : e.source); });
    });
    while (queue.length) {
      var nid = queue.pop(), n = this.nodes.get(nid);
      if (!n) continue;
      var edges = this.edgesOf(nid);
      var dangling = edges.length === 0;
      if (!dangling && n.type === 'tx' && n.loaded === false) {
        // a stub whose every neighbour has no other connection: it only existed because of what was removed
        dangling = edges.every(function (e) {
          var other = e.source === nid ? e.target : e.source;
          return g.adj.get(other).size === 1;
        });
      }
      if (!dangling) continue;
      edges.forEach(function (e) {
        var other = e.source === nid ? e.target : e.source;
        g.removeEdge(e.id);
        queue.push(other);
      });
      this.dropNode(nid);
      removed.push(nid);
    }
    return removed;
  };

  /** Compute per-vertex first/last seen, received/sent and degree from the edges. */
  Graph.prototype.refreshDerived = function () {
    this.nodes.forEach(function (n) { n.firstSeen = null; n.lastSeen = null; n.received = 0; n.sent = 0; n.degree = 0; });
    var g = this;
    this.edges.forEach(function (e) { if (e.spentInferred) { delete e.spent; delete e.spentInferred; } });       // what was worked out is worked out again below, from what the graph holds now
    function touch(n, t) {
      if (t == null) return;
      if (n.firstSeen == null || t < n.firstSeen) n.firstSeen = t;
      if (n.lastSeen == null || t > n.lastSeen) n.lastSeen = t;
    }
    this.edges.forEach(function (e) {
      var s = g.nodes.get(e.source), t = g.nodes.get(e.target);
      if (!s || !t) return;
      s.degree++; t.degree++;
      if (e.kind === 'out') t.received += e.amount; else s.sent += e.amount;
      touch(s, e.time); touch(t, e.time);
    });
    this.nodes.forEach(function (n) { if (n.type === 'tx' && n.time != null) { n.firstSeen = n.time; n.lastSeen = n.time; } });
    this.edges.forEach(function (e) {                                       // a coin into a wallet whose spending the graph holds in full, and that nothing in the graph spends: unspent
      if (e.kind !== 'out' || e.spent != null) return;
      var t = g.nodes.get(e.target);
      if (t && spendingComplete(t)) { e.spent = false; e.spentInferred = true; }
    });
  };

  /**
   * What an address received and sent in the graph, told into money from and to others and its own change: in a transaction that spent from the address and paid some of it
   * back to it, the part that came back (the smaller of what it received and what it sent there) is its own, and counts both ways. So `received` and `sent` are the totals
   * (what refreshDerived puts on the vertex), `fromOthers` and `toOthers` leave the own change out, and received minus sent equals fromOthers minus toOthers.
   * Returns { received, sent, own, ownTxs (in how many transactions), fromOthers, toOthers, txs: [{ id, time, recv, sent }] } in satoshis.
   */
  Graph.prototype.flowOf = function (id) {
    var per = new Map(), g = this, received = 0, sent = 0;
    this.edgesOf(id).forEach(function (e) {
      var tx, side;
      if (e.kind === 'out' && e.target === id) { tx = e.source; side = 'recv'; received += e.amount; }
      else if (e.kind === 'in' && e.source === id) { tx = e.target; side = 'sent'; sent += e.amount; }
      else return;
      var r = per.get(tx);
      if (!r) { var t = g.nodes.get(tx); r = { id: tx, time: t ? t.time : null, recv: 0, sent: 0 }; per.set(tx, r); }
      r[side] += e.amount;
    });
    var own = 0, ownTxs = 0, txs = [];
    per.forEach(function (r) { var m = Math.min(r.recv, r.sent); if (m > 0) { own += m; ownTxs++; } txs.push(r); });
    return { received: received, sent: sent, own: own, ownTxs: ownTxs, fromOthers: received - own, toOthers: sent - own, txs: txs };
  };

  /** {min, max, pending, unknown} over confirmed transaction times in the graph (or only the vertices in `only`). */
  Graph.prototype.timeBounds = function (only) {
    var min = null, max = null, pending = 0, unknown = 0;
    this.nodes.forEach(function (n) {
      if (n.type !== 'tx' || (only && !only.has(n.id))) return;
      if (n.time != null) { if (min == null || n.time < min) min = n.time; if (max == null || n.time > max) max = n.time; }
      else if (n.confirmed === false) pending++;
      else unknown++;
    });
    return { min: min, max: max, pending: pending, unknown: unknown };
  };

  Graph.prototype.stats = function () {
    var c = { nodes: this.nodes.size, edges: this.edges.size, tx: 0, txLoaded: 0, addr: 0, data: 0, nonstd: 0, coinbase: 0 };
    this.nodes.forEach(function (n) {
      c[n.type] = (c[n.type] || 0) + 1;
      if (n.type === 'tx' && n.loaded) c.txLoaded++;
    });
    return c;
  };

  Graph.prototype.toData = function () {
    return { nodes: Array.from(this.nodes.values()).map(function (n) { return Object.assign({}, n); }),
             edges: Array.from(this.edges.values()).map(function (e) { return Object.assign({}, e); }) };
  };

  Graph.fromData = function (data) {
    var g = new Graph();
    (data.nodes || []).forEach(function (n) { g.upsertNode(n); });
    (data.edges || []).forEach(function (e) { g.upsertEdge(e); });
    return g;
  };

  return { Graph: Graph, ID: ID, llmMark: llmMark, oneLine: oneLine, SUGGESTION_MAX: SUGGESTION_MAX, BY_MAX: BY_MAX, habitsOf: habitsOf, decodeOpReturn: decodeOpReturn, OP_RETURN_PROTOCOLS: OP_RETURN_PROTOCOLS, protocolInfo: protocolInfo, dataLabel: dataLabel, dataOf: dataOf, decodeOmni: decodeOmni, omniAmount: omniAmount, OMNI_PROPERTIES: OMNI_PROPERTIES, mergeInto: mergeInto, balanceOf: balanceOf, balanceState: balanceState, historyRead: historyRead, historyOpen: historyOpen, txPartial: txPartial, spendingComplete: spendingComplete };
}));
