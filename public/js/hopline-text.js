/*
 * Hopline text reader: every Bitcoin address and transaction ID in a piece of text (a ransom note, an e-mail, a chat log, a dump), and what the canvas says about them. Pure functions, no DOM.
 *
 *   scan(text)           the addresses and transaction IDs in it, each once, in the order they first appear: how often, on which line, and for an address whether its checksum holds. Nothing is looked up.
 *   against(graph, ...)  which of them are on a canvas, and for each transaction among them (and any transaction you name) which of the addresses in the text it pays or spends from.
 *
 * What it reads is untrusted text. It is only matched, never run, and only the matches (canonical forms of an address or an ID, or a short piece of what an invalid address looked like) go further.
 * A 64-character hexadecimal string is listed as a transaction ID, because that is what it is shaped like: a SHA-256 hash of anything else looks the same, and only loading it says which.
 * An address that fails its checksum is listed apart and said so, never looked up: in a note it is often a typo or a copy that lost a character, which matters in itself.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./hopline-address.js'), require('./hopline-model.js'));
  else root.HoplineText = factory(root.HoplineAddress, root.HoplineModel);
}(typeof self !== 'undefined' ? self : this, function (Addr, Model) {
  'use strict';

  var MAX_CHARS = 2000000, MAX_ITEMS = 500, MAX_SHOWN = 100;
  // A candidate is a whole run of letters and digits: nothing alphanumeric on either side, so a long word or a longer string never yields a piece that happens to look right.
  var TXID = /(?<![0-9A-Za-z])[0-9a-fA-F]{64}(?![0-9A-Za-z])/g;
  var BECH = /(?<![0-9A-Za-z])(?:bc1|tb1|bcrt1)[0-9A-Za-z]{11,87}(?![0-9A-Za-z])/gi;
  var LEGACY = /(?<![0-9A-Za-z])[13][1-9A-HJ-NP-Za-km-z]{25,34}(?![0-9A-Za-z])/g;

  function matchesOf(re, text, type, taken, into) {
    re.lastIndex = 0;
    var m;
    while ((m = re.exec(text)) !== null) {
      if (taken && taken.has(m.index)) continue;
      into.push({ index: m.index, text: m[0], type: type });
      if (into.length > MAX_ITEMS * 20) break;                                      // a text of nothing but addresses: stop reading, the list is cut at MAX_ITEMS anyway
    }
  }

  /** The 1-based line of each position, from the starts of the lines (binary search). */
  function lineOf(starts, index) {
    var lo = 0, hi = starts.length - 1;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (starts[mid] <= index) lo = mid; else hi = mid - 1; }
    return lo + 1;
  }

  /**
   * Read a text. Returns
   *   items   [{ kind: 'tx' | 'addr', value, as, count, line, valid, reason, message }] in order of first appearance: `value` is the canonical form (an ID in lower case, an address as the
   *           workspace writes it), `as` what the text had, `line` where it first appears, and for an address `valid` says whether its checksum holds (`reason` and `message` say why not)
   *   chars   how many characters were read; cutText: true when the text was longer than that and the rest was left unread
   *   cutItems  how many more there were than the list holds (0 when it holds all)
   */
  function scan(text) {
    var s = typeof text === 'string' ? text : '', cutText = false;
    if (s.length > MAX_CHARS) { s = s.slice(0, MAX_CHARS); cutText = true; }
    var found = [], taken = new Set();
    matchesOf(TXID, s, 'tx', null, found);
    found.forEach(function (f) { taken.add(f.index); });                            // a run of 64 hexadecimal characters is an ID and nothing else, whatever else it could spell
    matchesOf(BECH, s, 'bech', taken, found);
    matchesOf(LEGACY, s, 'legacy', taken, found);
    found.sort(function (a, b) { return a.index - b.index; });

    var starts = [0];
    for (var i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) starts.push(i + 1);
    var byKey = new Map(), items = [], cut = 0;
    found.forEach(function (f) {
      var kind = f.type === 'tx' ? 'tx' : 'addr', value, valid = true, reason = '', message = '';
      if (kind === 'tx') value = f.text.toLowerCase();
      else {
        value = Addr.normalise(f.text);
        var r = Addr.validate(value);
        if (!r.ok) {
          if (f.type === 'legacy' && /^[0-9a-fA-F]+$/.test(f.text)) return;      // a hash of 32 hexadecimal characters that begins with 1 or 3 is not an address that did not check out
          valid = false; reason = r.reason; message = Addr.explain(r);
        }
      }
      var key = kind + ':' + value, hit = byKey.get(key);
      if (hit) { hit.count++; return; }
      if (items.length >= MAX_ITEMS) { cut++; return; }
      hit = { kind: kind, value: value, as: f.text, count: 1, line: lineOf(starts, f.index), valid: valid, reason: reason, message: message };
      byKey.set(key, hit); items.push(hit);
    });
    return { items: items, chars: s.length, cutText: cutText, cutItems: cut };
  }

  /** The counts of a scan: { addresses, invalid, transactions }. */
  function counts(items) {
    var c = { addresses: 0, invalid: 0, transactions: 0 };
    (items || []).forEach(function (i) { if (i.kind === 'tx') c.transactions++; else if (i.valid) c.addresses++; else c.invalid++; });
    return c;
  }

  /**
   * Set the items against a canvas (a HoplineModel Graph). Returns
   *   here       { 'tx:<id>' | 'addr:<address>': { loaded } } for each item that is on the canvas (`loaded` for a transaction: its inputs and outputs are known, not only some of them)
   *   relations  one for each transaction among the items, and each of `also` (the ids of transactions you are looking at, such as the selected one), that is on the canvas:
   *              { txid, loaded, partial, inText, pays: [{ address, sats, outputs: [n] }], spends: [{ address, sats, inputs: [n] }] }
   *              `pays` are the outputs that go to an address in the text, `spends` the inputs that came from one. `partial`: the canvas holds only some of its inputs or outputs, so a
   *              missing one proves nothing. Only valid addresses are compared, and only when the text holds one.
   */
  function against(graph, items, also) {
    var ID = Model.ID, here = {}, addrIds = new Map(), txs = [], seen = new Set();
    (items || []).forEach(function (i) {
      var id = i.kind === 'tx' ? ID.tx(i.value) : ID.addr(i.value), n = graph.nodes.get(id);
      if (n) here[id] = { loaded: i.kind === 'tx' ? n.loaded === true : undefined };
      if (i.kind === 'addr' && i.valid) addrIds.set(id, i.value);
      if (i.kind === 'tx' && n && !seen.has(i.value)) { seen.add(i.value); txs.push({ txid: i.value, inText: true }); }
    });
    (also || []).forEach(function (txid) { if (typeof txid === 'string' && !seen.has(txid) && graph.nodes.has(ID.tx(txid))) { seen.add(txid); txs.push({ txid: txid, inText: false }); } });
    var relations = [];
    if (addrIds.size) txs.forEach(function (t) {
      var id = ID.tx(t.txid), n = graph.nodes.get(id), pays = new Map(), spends = new Map(), outs = 0, ins = 0;
      graph.edgesOf(id).forEach(function (e) {
        if (e.kind === 'out' && e.source === id) {
          outs++;
          if (addrIds.has(e.target)) { var p = pays.get(e.target) || { address: addrIds.get(e.target), sats: 0, outputs: [] }; p.sats += e.amount || 0; p.outputs.push(e.vout); pays.set(e.target, p); }
        } else if (e.kind === 'in' && e.target === id) {
          ins++;
          if (addrIds.has(e.source)) { var q = spends.get(e.source) || { address: addrIds.get(e.source), sats: 0, inputs: [] }; q.sats += e.amount || 0; q.inputs.push(e.vin); spends.set(e.source, q); }
        }
      });
      var loaded = n.loaded === true;
      relations.push({ txid: t.txid, loaded: loaded, partial: !loaded || (typeof n.nOut === 'number' && outs < n.nOut) || (typeof n.nIn === 'number' && ins < n.nIn), inText: t.inText,
                       pays: Array.from(pays.values()).sort(function (a, b) { return a.outputs[0] - b.outputs[0]; }), spends: Array.from(spends.values()).sort(function (a, b) { return a.inputs[0] - b.inputs[0]; }) });
    });
    return { here: here, relations: relations };
  }

  return { scan: scan, counts: counts, against: against, MAX_CHARS: MAX_CHARS, MAX_ITEMS: MAX_ITEMS, MAX_SHOWN: MAX_SHOWN };
}));
