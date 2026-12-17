/*
 * Hopline analysis: patterns in the transactions that are loaded. Pure functions over the graph, no DOM, no network.
 *
 * EVERYTHING HERE IS A HEURISTIC. Each result carries the reasons it was reached so a person can judge it; none of it
 * is proof of who controls what. In particular:
 *   - change guess       which output of a transaction most likely returns to the sender (never "certain")
 *   - patterns           consolidation (and, as a kind of it, a service sweeping its deposit addresses), batch payment, CoinJoin-like, peel chain (a chain of single-coin payments), round amount,
 *                        and a swap or bridge memo (an OP_RETURN that asks THORChain to swap the payment into another chain's asset, that THORChain writes on a payout or a
 *                        refund it makes, that carries the request ID of a cross-chain service such as Relay, or that is a Rootstock peg-in)
 *   - clusters           addresses spent together in one transaction (the "common-input" rule), leaving out
 *                        transactions that look like CoinJoins and any you excluded by hand
 *   - successors         which way an automatic expansion should go from a transaction, and why it stops
 * Only loaded transactions can be analysed (a transaction not loaded has no inputs or outputs to look at).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./hopline-model.js'));
  else root.HoplineAnalysis = factory(root.HoplineModel);
}(typeof self !== 'undefined' ? self : this, function (Model) {
  'use strict';

  var ID = Model.ID;
  var EVEN_SPLIT = 0.01;                                // two outputs this close (as a share of the bigger) are an even split

  var DEFAULTS = {
    consolidation: { minIn: 5, maxOut: 2 },             // many inputs gathered into one or two outputs
    batch: { minOut: 6, maxIn: 3 },                     // a few inputs paying many outputs
    coinjoin: { minIn: 3, minEqual: 3 },                // several owners' inputs, several outputs of exactly the same value to different addresses
    round: { minZeros: 4, minSats: 1000000 },           // an output that is a multiple of 10,000 satoshis (0.0001 BTC) and at least 0.01 BTC: an amount somebody chose
    peel: { maxRatio: 0.5, minLength: 4, minSmall: 1000 }, // one input, two outputs, the small one at most half the large and not dust (satoshis); this many in a row
    sweep: { minIn: 10, minDistinct: 0.9, hubTx: 500 }    // a service sweeping deposit addresses: this many inputs, nearly all from different addresses, into one wallet that is a service or has this many transactions
  };

  var COLORS = { consolidation: '#b58cff', batch: '#6be675', coinjoin: '#ff7aa2', peel: '#ffb347', change: '#ff9f43', round: '#2ec4b6', swap: '#d98a3d', omni: '#f0d264' };                // swap is the colour of the SWAP tag too
  var CONFIDENCE = { low: 1, medium: 2, high: 3 };
  // one colour per peel chain, picked from the chain's own start so it stays the same whatever else is loaded
  var CHAIN_COLORS = ['#ffb347', '#4dd0e1', '#f48fb1', '#c5e1a5', '#ce93d8', '#fff176', '#90caf9', '#ff8a65'];
  function hash(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }

  function byKey(k) { return function (a, b) { return a[k] - b[k]; }; }
  function fmtSat(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function btc(sats) { return (sats / 1e8).toFixed(8).replace(/\.?0+$/, '') + ' BTC'; }

  // ---- reading a transaction out of the graph ----------------------------------------------------
  /**
   * A loaded transaction as plain lists: inputs (with the wallet and amount each spent) and outputs (with where each
   * went and whether it was spent). null when the transaction is not loaded. `complete` is false when edges are missing
   * (a partial import), in which case nothing should be concluded from it.
   */
  function txView(graph, txId) {
    var n = graph.nodes.get(txId);
    if (!n || n.type !== 'tx' || n.loaded !== true) return null;
    var ins = [], outs = [];
    graph.edgesOf(txId).forEach(function (e) {
      var other;
      if (e.kind === 'in' && e.target === txId) {
        other = graph.nodes.get(e.source);
        ins.push({ vin: e.vin, edgeId: e.id, id: e.source, type: other ? other.type : 'unknown', address: other && other.type === 'addr' ? other.address : null,
                   scriptType: other && other.scriptType ? other.scriptType : null, amount: e.amount, prev: e.prev || null });
      } else if (e.kind === 'out' && e.source === txId) {
        other = graph.nodes.get(e.target);
        outs.push({ vout: e.vout, edgeId: e.id, id: e.target, type: other ? other.type : 'unknown', address: other && other.type === 'addr' ? other.address : null,
                    scriptType: other && other.scriptType ? other.scriptType : null, amount: e.amount,
                    spent: e.spent === true ? true : e.spent === false ? false : null, spender: e.spentBy ? e.spentBy.txid : null });
      }
    });
    ins.sort(byKey('vin')); outs.sort(byKey('vout'));
    return { id: txId, txid: n.txid, node: n, graph: graph, coinbase: !!n.coinbase, time: n.time, inputs: ins, outputs: outs,
             complete: ins.length === n.nIn && outs.length === n.nOut };
  }

  /** The outputs that carry value to somewhere (OP_RETURN data outputs are not payments). */
  function payOuts(v) { return v.outputs.filter(function (o) { return o.type !== 'data'; }); }
  function inputAddresses(v) {
    var seen = new Set(), out = [];
    v.inputs.forEach(function (i) { if (i.address && !seen.has(i.address)) { seen.add(i.address); out.push(i); } });
    return out;
  }
  function trailingZeros(v) { var k = 0; while (v > 0 && v % 10 === 0) { v /= 10; k++; } return k; }
  /**
   * The most different recipients sharing one exact value, and that value. Outputs that pay the same address again count once: the equal
   * outputs of a CoinJoin go to different people, while a wallet paying one address in many small outputs is one recipient.
   */
  function mostEqual(outs) {
    var by = new Map(), best = 0, val = null;
    outs.forEach(function (o) {
      var set = by.get(o.amount);
      if (!set) { set = new Set(); by.set(o.amount, set); }
      set.add(o.address || ('output ' + o.vout));
      if (set.size > best) { best = set.size; val = o.amount; }
    });
    return { count: best, amount: val };
  }

  // ---- the habits of the wallet that made a transaction -----------------------------------------------
  var COMMON_FP = /^v2\|(none|height-near)\|seq:(fffffffd|fffffffe)\|/;                 // what Bitcoin Core and many other wallets do by default

  /**
   * What a transaction gives away about the software that built it: its version, whether its locktime is the recent block
   * height ("anti-fee-sniping"), the sequence numbers it uses (RBF or not) and whether it sorts its inputs and outputs (BIP 69).
   * Returns { key, version, lock, seqs, bip69, common, text } or null when the transaction was loaded without those fields.
   * Two transactions with the same key were probably made by the same kind of wallet; `common` says the key is a default
   * shared by many wallets, so a match then means little.
   */
  function fingerprint(n) {
    if (!n || n.type !== 'tx' || n.loaded !== true || n.version == null || n.locktime == null) return null;
    var lock = n.locktime === 0 ? 'none' : n.locktime >= 500000000 ? 'time'
             : (n.height != null && n.height - n.locktime >= 0 && n.height - n.locktime <= 100 ? 'height-near' : 'height-far');
    var seqs = (n.seqs || []).map(function (s) { return s.toString(16); }).join(',');
    var key = 'v' + n.version + '|' + lock + '|seq:' + seqs;
    var seqText = (n.seqs || []).map(function (s) { return s === 0xffffffff ? 'final (ffffffff)' : s === 0xfffffffe ? 'locktime, no RBF (fffffffe)' : 'RBF signalled (' + s.toString(16) + ')'; }).join(', ');
    var text = 'version ' + n.version + ' · locktime ' + (lock === 'none' ? 'none' : lock === 'height-near' ? 'a recent block height (anti-fee-sniping)' : lock === 'time' ? 'a date' : 'an old block height')
             + (seqText ? ' · sequence ' + seqText : '') + (n.bip69 === true ? ' · inputs and outputs BIP 69 sorted' : n.bip69 === false ? ' · not BIP 69 sorted' : '');
    return { key: key, version: n.version, lock: lock, seqs: seqs, bip69: n.bip69, common: COMMON_FP.test(key + '|'), text: text };
  }
  /** Same kind of wallet? The key must match, and the ordering habit too wherever both transactions are big enough to show one. */
  function sameWallet(a, b) {
    return !!a && !!b && a.key === b.key && (a.bip69 == null || b.bip69 == null || a.bip69 === b.bip69);
  }

  // ---- patterns ------------------------------------------------------------------------------------
  /** A transaction that looks like several people's coins mixed together: the common-input rule does not hold for it. */
  function coinjoinLike(v, opts) {
    var c = Object.assign({}, DEFAULTS.coinjoin, opts && opts.coinjoin);
    if (!v || v.coinbase || !v.complete) return null;
    var outs = payOuts(v), owners = inputAddresses(v).length;
    if (owners < c.minIn) return null;
    var eq = mostEqual(outs);
    if (eq.count < c.minEqual) return null;
    if (!(eq.count >= 5 || eq.count * 2 >= outs.length)) return null;
    return { equal: eq.count, amount: eq.amount, inputs: owners, outputs: outs.length };
  }

  /**
   * A service sweeping its deposit addresses: many inputs, nearly all from different addresses (a deposit address is used once), into ONE output, to a wallet that a list or tag names as a
   * service (opts.service(address)) or that has a great many transactions (it must be known, from a look-up of the wallet: a wallet whose count is not known is not called a busy one).
   * An owner tidying up their own coins has the same shape, so the wallet it goes to is what tells the two apart, and it is still a guess: that is why the flag says "looks like".
   * What it matters for: the input addresses are the service's own, so the people who paid into them are different people. Two payers whose coins were swept together are not linked by it,
   * and the coins that went in come out mixed with everyone else's.
   * Returns { inputs, addresses, to (the address paid), why: 'service' | 'busy', txCount } or null. One output rules out a CoinJoin-like transaction, which needs several of the same value.
   */
  function sweepLike(v, opts) {
    if (!v || v.coinbase || !v.complete) return null;
    var c = Object.assign({}, DEFAULTS.sweep, opts && opts.sweep), outs = payOuts(v), nIn = v.inputs.length;
    if (nIn < c.minIn || outs.length !== 1 || !outs[0].address) return null;
    var addrs = inputAddresses(v).length;
    if (addrs < nIn * c.minDistinct) return null;
    var to = outs[0].address, node = v.graph.nodes.get(outs[0].id);
    var svc = !!(opts && typeof opts.service === 'function' && opts.service(to));
    var count = node && node.type === 'addr' && node.txCount != null ? node.txCount : null;       // the count of a wallet whose balance was looked up is the whole chain's, though its history was not read
    if (!svc && !(count != null && count >= c.hubTx)) return null;
    return { inputs: nIn, addresses: addrs, to: to, why: svc ? 'service' : 'busy', txCount: count };
  }

  /**
   * An amount somebody chose rather than a wallet computed: an output that is a round number (at least `minZeros` zeros at the end, in satoshis, and at least `minSats`).
   * Often the payment, with the other output the change; it can as well be a service paying a fixed amount, a policy or a test, so it says nothing about who or what chose it.
   * Left out, because a machine made them: a transaction that is already a CoinJoin-like, consolidation or batch, one with the same amount to three or more different
   * recipients, and one that spends from a service wallet (opts.service(address): an exchange paying out or sweeping). A round payment INTO a service wallet is kept.
   * Returns { kind: 'round', ... } or null.
   */
  function roundFlag(v, opts) {
    var cfg = Object.assign({}, DEFAULTS.round, opts && opts.round), outs = payOuts(v);
    var round = outs.filter(function (o) { return o.amount >= cfg.minSats && trailingZeros(o.amount) >= cfg.minZeros; });
    if (!round.length || mostEqual(outs).count >= 3) return null;
    if (opts && typeof opts.service === 'function' && v.inputs.some(function (i) { return i.address && opts.service(i.address); })) return null;
    round.sort(function (a, b) { return b.amount - a.amount; });
    var amounts = []; round.forEach(function (o) { if (amounts.indexOf(o.amount) < 0) amounts.push(o.amount); });
    return { kind: 'round', short: 'ROUND ' + btc(round[0].amount), color: COLORS.round, amount: round[0].amount,
             title: 'Round amount: ' + amounts.map(btc).join(', ') + '. A number somebody chose, where a wallet computes an amount such as change to the last satoshi. Often the payment, with the other output the change; '
                    + 'it can also be a service paying a fixed amount, a policy or a test, so it does not say who or what chose it.' };
  }

  // ---- swaps -------------------------------------------------------------------------------------------
  var SWAP_FN = { '=': 1, 's': 1, 'swap': 1 };
  /**
   * A swap memo in THORChain's format in the text of an OP_RETURN: FUNCTION:ASSET:DESTINATION[:LIMIT[/INTERVAL/QUANTITY][:AFFILIATE[:FEE]]], where FUNCTION is "=", "s" or "swap".
   * Returns { asset, chain (the part of the asset before the dot), dest, limit, interval, quantity, affiliate, fee } (every field a string, empty when the memo has none), or null
   * when the text is not one. It is what the sender WROTE: it shows the sender asked for a swap, not that one was carried out (a swap that cannot be done is refunded), and nothing in
   * it is checked against the chain it names. An asset written out (ETH.WBTC) is enough; the one-letter forms (e) are taken only with a destination long enough to be an address.
   */
  function swapMemo(text) {
    if (typeof text !== 'string') return null;
    var p = text.trim().split(':');
    if (p.length < 3 || p.length > 8 || !SWAP_FN[p[0].toLowerCase()]) return null;
    var asset = p[1], dest = p[2], written = /[.\/~]/.test(asset);
    if (!/^[A-Za-z0-9]{1,12}(?:[.\/~][A-Za-z0-9_-]{1,80})?$/.test(asset)) return null;
    if (dest !== '' && !/^[A-Za-z0-9._-]{1,100}$/.test(dest)) return null;
    if (!written && dest.length < 20) return null;
    var m = { asset: asset, chain: asset.split(/[.\/~]/)[0], dest: dest, limit: '', interval: '', quantity: '', affiliate: '', fee: '' };
    var lim = /^([0-9]+(?:\.[0-9]+)?(?:e[0-9]{1,2})?)?(?:\/([0-9]+)\/([0-9]+))?$/i.exec(p[3] || '');
    if (lim) { m.limit = lim[1] || ''; m.interval = lim[2] || ''; m.quantity = lim[3] || ''; }
    if (/^[A-Za-z0-9._\/-]{0,100}$/.test(p[4] || '')) m.affiliate = p[4] || '';
    if (/^[0-9\/]{0,20}$/.test(p[5] || '')) m.fee = p[5] || '';
    return m;
  }
  /**
   * A request ID written as text in an OP_RETURN: "0x" and 64 hex digits, nothing else. This is what a cross-chain service (Relay is one) writes on a Bitcoin payment so that its
   * request can be found on its side; it says nothing about where the money went. Anyone can write the same text, so it is a lead about the wallet that was paid, not a finding.
   * Returns { requestId (lower case) } or null.
   */
  function requestIdMemo(text) {
    if (typeof text !== 'string') return null;
    var s = text.trim();
    return /^0x[0-9a-fA-F]{64}$/.test(s) ? { requestId: s.toLowerCase() } : null;
  }
  /**
   * The memo THORChain writes on a payment it MAKES: "OUT:" and the hash of the inbound transaction that started the swap, or "REFUND:" and the hash of the payment it gives back
   * (THORChain's memo documentation lists both as the memos of outbound transactions; an outbound can also be sent without one, so this is found only where it is written).
   * Returns { fn: 'OUT' | 'REFUND', hash (64 hex digits, lower case) } or null. It is what the sender wrote: anyone can write the same text.
   */
  function outMemo(text) {
    if (typeof text !== 'string') return null;
    var m = /^(OUT|REFUND):([0-9a-fA-F]{64})$/i.exec(text.trim());
    return m ? { fn: m[1].toUpperCase(), hash: m[2].toLowerCase() } : null;
  }
  /**
   * A Rootstock peg-in, as RSKIP-170 lays out its OP_RETURN payload (the data, as hex): "RSKT" (52534b54), the protocol version 01, the 20 bytes of the destination address on Rootstock,
   * and optionally a Bitcoin refund address (a type byte, 01 for P2PKH or 02 for P2SH, then its 20-byte hash). Nothing else is taken for one: another length, another version or another
   * type byte is not. Returns { version, dest ('0x' and 40 hex digits), refund: { type, hash } | null } or null. The payment to the bridge is another output of the transaction.
   */
  function rootstockMemo(hex) {
    if (typeof hex !== 'string') return null;
    var h = hex.toLowerCase();
    if ((h.length !== 50 && h.length !== 92) || h.indexOf('52534b5401') !== 0 || !/^[0-9a-f]+$/.test(h)) return null;
    var m = { version: 1, dest: '0x' + h.substr(10, 40), refund: null };
    if (h.length === 92) {
      var t = h.substr(50, 2);
      if (t !== '01' && t !== '02') return null;
      m.refund = { type: t === '01' ? 'P2PKH' : 'P2SH', hash: h.substr(52, 40) };
    }
    return m;
  }
  /** A swap that is asked for or a payment sent into a bridge (the money goes in) as opposed to a payout or a refund (it comes out): only these are hand-offs of a trail that goes forward. */
  function swapGoesIn(m) { return !!m && (m.form === 'thorchain' || m.form === 'request' || m.form === 'rootstock'); }
  /**
   * The swap or bridge memo in one of a transaction's OP_RETURN outputs, with the output it is in, or null. form: 'thorchain' (a swap asked for: ...swapMemo), 'request' (a cross-chain request ID),
   * 'payout' or 'refund' (what THORChain writes on a payment it makes: { hash }) or 'rootstock' (a peg-in: ...rootstockMemo); and { vout, id } (the output and its vertex).
   */
  function swapOf(v) {
    var hit = null;
    if (!v || v.coinbase) return null;
    v.outputs.forEach(function (o) {
      if (hit || o.type !== 'data') return;
      var n = v.graph.nodes.get(o.id), m = n ? swapMemo(n.dataText) : null, out;
      if (m) m.form = 'thorchain';
      else if (n && (m = requestIdMemo(n.dataText))) m.form = 'request';
      else if (n && (out = outMemo(n.dataText))) { m = { hash: out.hash, fn: out.fn }; m.form = out.fn === 'OUT' ? 'payout' : 'refund'; }
      else if (n && (m = rootstockMemo(n.dataHex))) m.form = 'rootstock';
      if (m) { m.vout = o.vout; m.id = o.id; hit = m; }
    });
    return hit;
  }
  // ---- Omni Layer -----------------------------------------------------------------------------------
  /** The Omni Layer instruction in one of a transaction's OP_RETURN outputs, with the output it is in: { vout, id, omni (see decodeOmni in hopline-model.js) }, or null. */
  function omniOf(v) {
    var hit = null;
    if (!v || v.coinbase) return null;
    v.outputs.forEach(function (o) {
      if (hit || o.type !== 'data') return;
      var n = v.graph.nodes.get(o.id), d = n && n.dataHex ? Model.decodeOmni(n.dataHex) : null;
      if (d) hit = { vout: o.vout, id: o.id, omni: d };
    });
    return hit;
  }
  /**
   * Who sends and who receives a simple send: the sender is the one wallet the inputs come from, the receiver the one other wallet the transaction pays (Omni has its own rule for choosing the
   * reference output when there are several, which is not applied here). Either is null when it is not one wallet. Only for a simple send.
   */
  function omniParties(v, m) {
    if (!m || m.omni.type !== 0) return { sender: null, receiver: null };
    var from = new Set(), to = new Set();
    v.inputs.forEach(function (i) { if (i.address) from.add(i.address); });
    var sender = from.size === 1 ? Array.from(from)[0] : null;
    v.outputs.forEach(function (o) { if (o.type === 'addr' && o.address && o.address !== sender) to.add(o.address); });
    return { sender: sender, receiver: to.size === 1 ? Array.from(to)[0] : null };
  }
  /** A transaction whose OP_RETURN holds an Omni Layer instruction: { kind: 'omni', ... } or null. What the sender wrote, as the title says: the Omni ledger decides whether it is carried out. */
  function omniFlag(v) {
    var m = omniOf(v);
    if (!m) return null;
    var p = omniParties(v, m), who = p.sender && p.receiver ? ' From ' + p.sender + ' to ' + p.receiver + '.' : p.sender ? ' From ' + p.sender + '.' : '';
    return { kind: 'omni', short: 'OMNI', color: COLORS.omni, memo: m,
             title: 'Omni Layer instruction in an OP_RETURN: ' + m.omni.text + '.' + who + ' The tokens move on the Omni ledger, not on Bitcoin: the bitcoin amounts of this transaction are not the value moved (the small output to the receiver is only a marker, the rest is '
                    + 'change), so do not follow them as money. It is what the sender wrote: the Omni ledger decides whether it is carried out (enough tokens, the right owner), and Hopline cannot check that.' };
  }

  function shortId(x) { return x.slice(0, 10) + '…' + x.slice(-6); }
  /** What a memo says, in words: for a swap, where the payment is to be swapped to, how, and the fee asked for; for a request ID, the ID; for a payout or a refund, the hash it names; for a peg-in, where it goes. */
  function swapText(m) {
    if (m.form === 'request') return 'request ID ' + m.requestId;
    if (m.form === 'payout') return 'payout of the swap that began with transaction ' + m.hash;
    if (m.form === 'refund') return 'refund of the payment in transaction ' + m.hash;
    if (m.form === 'rootstock') return 'peg-in to Rootstock, to ' + m.dest + (m.refund ? ', refund to a Bitcoin ' + m.refund.type + ' address with hash ' + m.refund.hash : ', refund to the sender');
    var bits = ['into ' + m.asset];
    if (m.dest) bits.push('paid out to ' + m.dest);
    if (m.limit) bits.push('limit ' + m.limit);
    if (m.interval) bits.push(m.quantity === '0' ? 'streamed in parts the network chooses, every ' + m.interval + ' blocks' : 'streamed in ' + m.quantity + ' parts, every ' + m.interval + ' blocks');
    if (m.affiliate) bits.push('affiliate ' + m.affiliate + (m.fee ? ' (' + m.fee + ' basis points)' : ''));
    return bits.join(', ');
  }
  /** The memo as a line of a list: "Swap memo: into ETH.WBTC, paid out to ..." or "Cross-chain request: ID 0xabababab...ababab". */
  function swapLabel(m) {
    if (m.form === 'request') return 'Cross-chain request: ID ' + shortId(m.requestId);
    if (m.form === 'payout') return 'Swap payout: inbound ' + shortId(m.hash);
    if (m.form === 'refund') return 'Swap refund: payment ' + shortId(m.hash);
    if (m.form === 'rootstock') return 'Rootstock peg-in: to ' + shortId(m.dest);
    return 'Swap memo: ' + swapText(m);
  }
  /** A transaction whose OP_RETURN asks for a swap or carries a cross-chain request ID: { kind: 'swap', ... } or null. A claim by the sender, as the title says. */
  function swapFlag(v) {
    var m = swapOf(v);
    if (!m) return null;
    if (m.form === 'payout') {
      return { kind: 'swap', short: 'SWAP OUT', color: COLORS.swap, memo: m,
               title: 'THORChain\'s memo on a payment it makes: OUT: and the hash of the inbound transaction, ' + m.hash + '. If THORChain wrote it, this pays out a swap that began with that transaction, usually on another chain (the memo does not say which). '
                      + 'Anyone can write the same text, so check who owns the wallet that sent this. The hash is a lead to follow on the other side, not a finding here; an outbound can also be sent with no memo at all.' };
    }
    if (m.form === 'refund') {
      return { kind: 'swap', short: 'SWAP REFUND', color: COLORS.swap, memo: m,
               title: 'THORChain\'s memo on a payment it makes: REFUND: and the hash of the payment it gives back, ' + m.hash + '. If THORChain wrote it, the swap that payment asked for was not carried out and this returns the money, usually to the wallet that sent it. '
                      + 'Anyone can write the same text, so check who owns the wallet that sent this: a lead, not a finding.' };
    }
    if (m.form === 'rootstock') {
      return { kind: 'swap', short: 'PEG-IN RSK', color: COLORS.swap, memo: m,
               title: 'A Rootstock peg-in in an OP_RETURN (RSKIP-170): ' + swapText(m) + '. It is what the sender wrote: it asks the bridge to credit that Rootstock address, it does not show that anything was credited, and the payment to the bridge is one of the other outputs of the transaction. '
                      + 'Whoever controls the destination on Rootstock is a lead to follow there, not a finding here.' };
    }
    if (m.form === 'request') {
      return { kind: 'swap', short: 'SWAP ID', color: COLORS.swap, memo: m,
               title: 'A request ID in an OP_RETURN: ' + m.requestId + '. A cross-chain service (Relay is one) writes this on a Bitcoin payment so that its request can be found on its side. It does not say where the money went, '
                      + 'and anyone can write the same text, so check who owns the wallet that was paid. Look the ID up on the service\'s own page (Look up in Relay, in the details of the transaction) to see the other chain and the address it was paid out to: a lead to follow there, not a finding here.' };
    }
    return { kind: 'swap', short: 'SWAP → ' + m.chain.toUpperCase(), color: COLORS.swap, memo: m,
             title: 'Swap memo in THORChain\'s format: ' + swapText(m) + '. It is what the sender wrote: it does not show that the swap was carried out (a swap that cannot be done is refunded), '
                    + 'and the payment to the service is one of the other outputs of the transaction. Whoever is paid out on the other chain is a lead to follow there, not a finding here.' };
  }

  /** The patterns a single transaction shows by itself. Peel chains need several transactions: see peelChains. */
  function classify(v, opts) {
    var flags = [];
    if (!v || v.coinbase || !v.complete) return flags;
    var cfg = { consolidation: Object.assign({}, DEFAULTS.consolidation, opts && opts.consolidation), batch: Object.assign({}, DEFAULTS.batch, opts && opts.batch) };
    var outs = payOuts(v), nIn = v.inputs.length;
    var mix = coinjoinLike(v, opts), sw = null;
    if (mix) flags.push({ kind: 'coinjoin', short: 'COINJOIN?', color: COLORS.coinjoin,
                          title: 'Looks like a CoinJoin: ' + mix.inputs + ' input wallets and ' + mix.equal + ' outputs of exactly ' + btc(mix.amount) + '. Addresses spent together here are probably not one owner, so they are not clustered.' });
    else if ((sw = sweepLike(v, opts))) {
      // still a consolidation as far as the settings and the counts go (the same checkbox, the same colour); the text and the badge say which sort
      flags.push({ kind: 'consolidation', sweep: true, short: 'SWEEP ' + nIn + '→1', color: COLORS.consolidation,
                   title: 'Looks like a service sweeping its deposit addresses: ' + nIn + ' inputs from ' + sw.addresses + ' different addresses into one wallet that '
                          + (sw.why === 'service' ? 'a list or a tag names as a service' : 'has ' + fmtSat(sw.txCount) + ' transactions') + '. The input addresses are probably the service\'s own, so they are treated as one owner, '
                          + 'but the people who paid into them are different people: two payers whose coins were swept together are not linked by it, and the coins that went in come out mixed with everyone else\'s. '
                          + 'A guess from the shape and the busy wallet, not a name: an owner tidying up their own coins into a busy wallet looks the same.' });
    }
    else if (nIn >= cfg.consolidation.minIn && outs.length <= cfg.consolidation.maxOut) {
      flags.push({ kind: 'consolidation', short: 'CONSOL ' + nIn + '→' + outs.length, color: COLORS.consolidation,
                   title: 'Consolidation: ' + nIn + ' inputs gathered into ' + outs.length + ' output' + (outs.length === 1 ? '' : 's') + '. Usually one owner tidying up their coins.' });
    } else if (outs.length >= cfg.batch.minOut && nIn <= cfg.batch.maxIn) {
      flags.push({ kind: 'batch', short: 'BATCH ' + nIn + '→' + outs.length, color: COLORS.batch,
                   title: 'Batch payment: ' + nIn + ' input' + (nIn === 1 ? '' : 's') + ' paying ' + outs.length + ' outputs. Typical of an exchange or service paying many people at once.' });
    }
    if (!flags.length) { var rnd = roundFlag(v, opts); if (rnd) flags.push(rnd); }
    var omn = omniFlag(v); if (omn) flags.unshift(omn);                                     // an Omni instruction is said outright too, and the sort of transaction it is does not matter
    var swp = swapFlag(v); if (swp) flags.unshift(swp);                                     // a memo is said outright, so it goes with whatever shape the transaction has, and first: it gets the badge text where two would not fit
    return flags;
  }

  // ---- change ---------------------------------------------------------------------------------------
  /**
   * Which output most likely returns to the sender. Returns null when nothing can be said, otherwise
   * { vout, id, address, amount, confidence: 'high'|'medium'|'low', score, reasons: [text] }.
   * Signals, each adding to the score of the output it points at:
   *   100  the output's address is also an input address (the wallet paid itself)
   *    40  it is the only output of the same address type as every input
   *    35  the other output pays a wallet you tagged or that is on the known list
   *    30  the other output is a round amount and this one is not
   *    20  it is smaller than every input (a wallet would not have added the extra inputs to pay it)
   *    15/30  its spender has this transaction's wallet fingerprint and the other output's spender does not (15 when it is a common default)
   * The best output needs to lead the next by enough to be named, so close calls give null.
   * A transaction with two outputs within 1% of each other looks like two payments, not a payment and its change: only the first signal
   * (the wallet paid itself back) can name one then, because the others cannot tell an even split from a payment to a wallet of another kind.
   * opts.known(address) -> true for a wallet that is labelled or tagged.
   */
  /** The signals of guessChange, by the start of the reason each gives: so a benchmark can switch one off (opts.changeOff) and a reader can group the reasons. */
  var CHANGE_SIGNALS = [['reuse', 'its address is also one of the inputs'], ['type', 'the only output of the same address type'], ['known', 'the other output pays a known'],
                        ['fingerprint', 'it was spent by a transaction that looks like it came from the same wallet software'], ['round', 'the other output is a round amount'], ['smaller', 'smaller than every input']];
  function signalOf(reason) {
    for (var i = 0; i < CHANGE_SIGNALS.length; i++) if (String(reason).indexOf(CHANGE_SIGNALS[i][1]) === 0) return CHANGE_SIGNALS[i][0];
    return '';
  }
  function guessChange(v, opts) {
    if (!v || v.coinbase || !v.complete) return null;
    var outs = payOuts(v);
    if (outs.length < 2) return null;
    var votes = outs.map(function () { return { score: 0, reasons: [], reuse: false }; });
    var off = opts && Array.isArray(opts.changeOff) ? opts.changeOff : [];                // signals switched off, for measuring what each one is worth (see test/benchmark)
    function vote(i, pts, why, reuse) { if (off.length && off.indexOf(signalOf(why)) >= 0) return; votes[i].score += pts; votes[i].reasons.push(why); if (reuse) votes[i].reuse = true; }

    var inAddr = new Set(inputAddresses(v).map(function (i) { return i.address; }));
    var reused = []; outs.forEach(function (o, i) { if (o.address && inAddr.has(o.address)) reused.push(i); });
    if (reused.length === 1) vote(reused[0], 100, 'its address is also one of the inputs: the wallet paid itself back', true);

    var bigger = outs.length === 2 ? Math.max(outs[0].amount, outs[1].amount) : 0;
    var evenSplit = bigger > 0 && Math.abs(outs[0].amount - outs[1].amount) <= bigger * EVEN_SPLIT;
    var types = new Set(); if (!evenSplit) v.inputs.forEach(function (i) { if (i.scriptType) types.add(i.scriptType); });
    if (types.size === 1) {
      var t = Array.from(types)[0], same = [], other = 0;
      outs.forEach(function (o, i) { if (o.scriptType === t) same.push(i); else if (o.scriptType) other++; });
      if (same.length === 1 && other >= 1) vote(same[0], 40, 'the only output of the same address type as the inputs (' + t + ')');
    }

    if (!evenSplit && opts && typeof opts.known === 'function') {
      var knownIdx = []; outs.forEach(function (o, i) { if (o.address && opts.known(o.address)) knownIdx.push(i); });
      if (knownIdx.length === 1) outs.forEach(function (o, i) { if (i !== knownIdx[0]) vote(i, 35, 'the other output pays a known or tagged wallet'); });
    }

    if (v.graph && !evenSplit) {                                                        // the next spender of an output looks like it came from the same wallet software, the other does not
      var fp = fingerprint(v.node), same = [], differ = [];
      if (fp) outs.forEach(function (o, i) {
        if (!o.spender) return;
        var sp = v.graph.nodes.get(ID.tx(o.spender)), f2 = sp ? fingerprint(sp) : null;
        if (f2) (sameWallet(fp, f2) ? same : differ).push(i);
      });
      if (same.length === 1 && differ.length >= 1) vote(same[0], fp.common ? 15 : 30, 'it was spent by a transaction that looks like it came from the same wallet software as this one (same version, locktime and sequence habits)' + (fp.common ? ', a weak sign because those are the defaults of many wallets' : '') + ', while the other output went to a different kind');
    }

    var zeros = outs.map(function (o) { return trailingZeros(o.amount); }), roundIdx = [];
    zeros.forEach(function (z, i) { if (z >= 4) roundIdx.push(i); });
    if (roundIdx.length === 1 && !evenSplit) outs.forEach(function (o, i) { if (i !== roundIdx[0] && zeros[i] <= 2) vote(i, 30, 'the other output is a round amount (' + fmtSat(outs[roundIdx[0]].amount) + ' sat) and this one is not'); });

    if (v.inputs.length >= 2 && !evenSplit) {
      var minIn = Math.min.apply(null, v.inputs.map(function (i) { return i.amount; })), small = [];
      outs.forEach(function (o, i) { if (o.amount < minIn) small.push(i); });
      if (small.length === 1 && small.length < outs.length) vote(small[0], 20, 'smaller than every input: a wallet would not have added the extra inputs just to pay it');
    }

    var order = votes.map(function (x, i) { return i; }).sort(function (a, b) { return votes[b].score - votes[a].score || a - b; });
    var top = votes[order[0]], second = votes[order[1]], margin = top.score - second.score;
    var confidence = margin >= 60 ? 'high' : margin >= 35 ? 'medium' : margin >= 20 ? 'low' : null;
    if (!confidence) return null;
    var o = outs[order[0]];
    return { vout: o.vout, id: o.id, edgeId: o.edgeId, address: o.address, amount: o.amount, confidence: confidence, score: top.score, reasons: top.reasons.slice() };
  }

  /** What a guess is called: only a strong one is "likely"; the rest are "possible". */
  function changeTitle(confidence) { return confidence === 'high' ? 'Likely change' : 'Possible change'; }
  /** The sentence that goes with a guess, so a reader does not take it for a finding: a lead needs both outputs followed, and one sign alone is said to be one. */
  function changeCaution(change) {
    if (!change || change.confidence === 'high') return 'A guess from the evidence above, not a certainty.';
    return (change.reasons && change.reasons.length === 1 ? 'Only one sign points to this output. ' : '') + 'Treat this as a lead to check, not as the change: follow both outputs before relying on it.';
  }

  // ---- peel chains ----------------------------------------------------------------------------------
  /** One input, two outputs, the small one at most `maxRatio` of the large one and at least `minSmall` satoshis (a dust-sized "peel" is a protocol marker, not a payment). */
  function peelStep(v, opts) {
    var c = Object.assign({}, DEFAULTS.peel, opts && opts.peel);
    if (!v || v.coinbase || !v.complete || v.inputs.length !== 1) return null;
    var outs = payOuts(v);
    if (outs.length !== 2 || outs[0].amount <= 0 || outs[1].amount <= 0) return null;
    var large = outs[0].amount >= outs[1].amount ? outs[0] : outs[1], small = large === outs[0] ? outs[1] : outs[0];
    if (small.amount / large.amount > c.maxRatio || small.amount < c.minSmall) return null;
    return { large: large, small: small, ratio: small.amount / large.amount };
  }

  /**
   * Runs of transactions that each peel a smaller output off one coin and pass the rest on to the next, in what is loaded.
   * [{ txids, peeled: [{txid, vout, id, amount}], passed: [amount each step passed on], path: [edge ids the money travelled], pay: [edge ids of the peeled payments], start, end, totalPeeled, continues: 'spent'|'unspent'|'unknown' }]
   * The same shape is what ordinary wallets produce when they pay out of a single coin, so a chain is a pattern to look at, not a finding.
   */
  function peelChains(graph, opts) {
    var c = Object.assign({}, DEFAULTS.peel, opts && opts.peel), steps = new Map(), next = new Map(), hasPrev = new Set();
    graph.nodes.forEach(function (n) {
      if (n.type !== 'tx' || n.loaded !== true) return;
      var v = txView(graph, n.id), s = v && peelStep(v, opts); if (s) steps.set(n.id, { v: v, s: s });
    });
    steps.forEach(function (st, id) {
      var sp = st.s.large.spender; if (!sp) return;
      var nid = ID.tx(sp), nx = steps.get(nid);
      if (nx && nx.v.inputs[0].prev && nx.v.inputs[0].prev.txid === st.v.txid && nx.v.inputs[0].prev.vout === st.s.large.vout) { next.set(id, nid); hasPrev.add(nid); }
    });
    var chains = [];
    steps.forEach(function (st, id) {
      if (hasPrev.has(id)) return;
      var ids = [id], cur = id;
      while (next.has(cur)) { cur = next.get(cur); ids.push(cur); }
      if (ids.length < c.minLength) return;
      var last = steps.get(ids[ids.length - 1]).s.large;
      chains.push({
        txids: ids.map(function (x) { return x.slice(3); }), ids: ids,
        peeled: ids.map(function (x) { var s = steps.get(x), o = s.s.small; return { txid: s.v.txid, vout: o.vout, id: o.id, amount: o.amount }; }),
        passed: ids.map(function (x) { return steps.get(x).s.large.amount; }),
        // the edges the money travelled along (into the first step, out by the large output, into the next step ...) and the edges of the payments peeled off
        path: ids.reduce(function (acc, x, i) {
          var st = steps.get(x); if (i === 0) acc.push(st.v.inputs[0].edgeId);
          acc.push(st.s.large.edgeId); if (i + 1 < ids.length) acc.push(steps.get(ids[i + 1]).v.inputs[0].edgeId);
          return acc;
        }, []).filter(Boolean),
        pay: ids.map(function (x) { return steps.get(x).s.small.edgeId; }).filter(Boolean),
        start: steps.get(id).v.inputs[0].amount, end: last.amount,
        totalPeeled: ids.reduce(function (sum, x) { return sum + steps.get(x).s.small.amount; }, 0),
        continues: last.spent === true ? 'spent' : last.spent === false ? 'unspent' : 'unknown'
      });
    });
    chains.sort(function (a, b) { return b.ids.length - a.ids.length || (a.ids[0] < b.ids[0] ? -1 : 1); });
    // A chain is named after the transaction it starts at (P-65a1), not by its rank, so the name does not change when other chains
    // are loaded or left out of a report. The shortest start that tells every chain here apart is used, four characters at least.
    var len = 4;
    while (len < 12 && new Set(chains.map(function (c) { return c.txids[0].slice(0, len); })).size < chains.length) len++;
    chains.forEach(function (ch) { ch.label = 'P-' + ch.txids[0].slice(0, len); ch.color = CHAIN_COLORS[hash(ch.txids[0]) % CHAIN_COLORS.length]; });
    return chains;
  }

  // ---- clusters -------------------------------------------------------------------------------------
  /**
   * Addresses spent together as inputs of one transaction are assumed to share an owner (the common-input rule).
   * Not applied to CoinJoin-like transactions, nor to any whose node has noCluster = true (excluded by hand).
   * A sweep of deposit addresses (sweepLike) IS applied, because its input addresses really are one owner: the service. The cluster says so (`service`, and which transactions: `sweeps`), so that
   * nobody reads it as "the people who paid into these addresses are linked". (Name suggestions rest on it: an exchange sweeping its deposit addresses into its own named wallet.)
   * Returns { list: [{label, id, addrs: [vertexId], txs: [txid], sweeps: [txid of the sweeps among txs], service: some of its links are sweeps, size}], byAddr: Map(vertexId -> cluster), skipped: {coinjoin, excluded} }.
   */
  function clusters(graph, opts) {
    var parent = new Map(), links = [], skipped = { coinjoin: 0, excluded: 0 };
    function find(x) { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; }
    function add(x) { if (!parent.has(x)) parent.set(x, x); }
    function union(a, b) { add(a); add(b); var ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb); }
    graph.nodes.forEach(function (n) {
      if (n.type !== 'tx' || n.loaded !== true) return;
      var v = txView(graph, n.id);
      if (!v || v.coinbase || !v.complete) return;
      var addrs = inputAddresses(v);
      if (addrs.length < 2) return;
      if (n.noCluster === true) { skipped.excluded++; return; }
      if (coinjoinLike(v, opts)) { skipped.coinjoin++; return; }
      for (var i = 1; i < addrs.length; i++) union(addrs[0].id, addrs[i].id);
      links.push({ txid: v.txid, first: addrs[0].id, sweep: !!sweepLike(v, opts) });
    });
    var groups = new Map();
    parent.forEach(function (p, id) { var r = find(id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(id); });
    var list = [];
    groups.forEach(function (members, root) {
      if (members.length < 2) return;
      members.sort();
      list.push({ id: root, addrs: members, size: members.length, txs: [], sweeps: [], service: false });
    });
    var byRoot = new Map(); list.forEach(function (cl) { byRoot.set(cl.id, cl); });
    links.forEach(function (l) { var cl = byRoot.get(find(l.first)); if (cl) { cl.txs.push(l.txid); if (l.sweep) { cl.sweeps.push(l.txid); cl.service = true; } } });
    list.sort(function (a, b) { return b.size - a.size || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
    var byAddr = new Map();
    list.forEach(function (cl, i) { cl.label = 'C' + (i + 1); cl.addrs.forEach(function (a) { byAddr.set(a, cl); }); });
    return { list: list, byAddr: byAddr, skipped: skipped };
  }

  // ---- names from co-spending -------------------------------------------------------------------------
  /**
   * Names the common-input rule suggests. An address spent in the same transaction as a named wallet probably has the same owner (an exchange sweeping its
   * deposit addresses into its own wallet, for instance), so the name is offered for the addresses of that cluster that have none. It is a guess and is
   * never applied by itself: a PayJoin or a wallet shared by several people breaks the rule (CoinJoin-like transactions and ones you excluded were not
   * used to make the clusters, so they are not used here either). `cl` is analyse().clusters; names(vertexId) -> a name or null says which wallets are named
   * (the caller decides which names count). A name is a string (a list's name) or { name, by } where `by` says whose claim it is ('you' for a label you gave).
   * A label you gave counts as a name only in a cluster that has no list name: next to a list's name it is left out (it is not a name to spread, and not a
   * conflict either, since a label may describe a wallet rather than say who owns it). A cluster with two different names is not suggested from but reported as a conflict.
   * Returns { suggestions: [{ name, by: [whose claim, sorted: 'list', 'you'], cluster, from: [named vertex ids], addrs: [vertex ids without a name],
   *            direct: [those spent in the same transaction as a named wallet], txids: [up to 3 of those transactions] }], conflicts: [{ cluster, names }] }, the biggest first.
   */
  function suggestNames(graph, cl, names) {
    var suggestions = [], conflicts = [];
    cl.list.forEach(function (c) {
      var named = [], unnamed = [], seen = {}, nameList = [], by = [];
      var found = c.addrs.map(function (id) {
        var r = names(id);
        return { id: id, nm: r && typeof r === 'object' ? r.name : r, who: r && typeof r === 'object' && r.by ? r.by : 'list' };
      });
      var fromList = found.some(function (f) { return f.nm && f.who !== 'you'; });
      found.forEach(function (f) {
        if (f.nm && !(fromList && f.who === 'you')) { named.push(f.id); if (!seen[f.nm]) { seen[f.nm] = true; nameList.push(f.nm); } if (by.indexOf(f.who) < 0) by.push(f.who); } else unnamed.push(f.id);
      });
      if (!named.length || !unnamed.length) return;
      if (nameList.length > 1) { conflicts.push({ cluster: c.label, names: nameList }); return; }
      var namedSet = new Set(named), unnamedSet = new Set(unnamed), direct = new Set(), txids = [];
      c.txs.forEach(function (txid) {
        var v = txView(graph, ID.tx(txid));
        if (!v) return;
        var ins = inputAddresses(v);
        if (!ins.some(function (i) { return namedSet.has(i.id); })) return;
        var hit = false;
        ins.forEach(function (i) { if (unnamedSet.has(i.id)) { direct.add(i.id); hit = true; } });
        if (hit && txids.length < 3) txids.push(txid);
      });
      suggestions.push({ name: nameList[0], by: by.sort(), cluster: c.label, from: named, addrs: unnamed, direct: unnamed.filter(function (id) { return direct.has(id); }), txids: txids });
    });
    suggestions.sort(function (a, b) { return b.addrs.length - a.addrs.length || (a.cluster < b.cluster ? -1 : 1); });
    return { suggestions: suggestions, conflicts: conflicts };
  }

  // ---- marks a link carries --------------------------------------------------------------------------
  // A canvas link keeps only the lines between the vertices that were on screen, so a big transaction arrives without most of its inputs and outputs and nothing can be concluded from
  // it. The sender's Hopline adds, for such a transaction, the short names of the patterns its own analysis showed on it (node.carried: ['COINJOIN?']). That is the sender's claim, not a
  // finding: it is drawn apart (dashed, "(sender)"), stays out of the counts, the Findings, the report and the evidence given to an assistant, and loading the transaction in full
  // replaces it. Whatever arrives is cut to the few names this analysis writes, so a link cannot put text of its own on a canvas.
  var CARRY = [
    ['coinjoin', /^COINJOIN\?$/],
    ['consolidation', /^CONSOL \d{1,5}→\d{1,5}$/],
    ['consolidation', /^SWEEP \d{1,5}→1$/, 'a service sweep (many inputs from different addresses into one busy wallet)'],
    ['batch', /^BATCH \d{1,5}→\d{1,5}$/],
    ['round', /^ROUND \d[\d.]{0,14} BTC$/],
    ['swap', /^(?:SWAP OUT|SWAP REFUND|PEG-IN RSK|SWAP ID|SWAP → [A-Z0-9]{1,12})$/],
    ['omni', /^OMNI$/],
    ['peel', /^PEEL \d{1,4}\/\d{1,4}$/]
  ];
  var CARRY_MAX = 6;
  var CARRY_SAYS = { coinjoin: 'a CoinJoin', consolidation: 'a consolidation (many inputs gathered into one or two outputs)', batch: 'a batch payment (a few inputs paying many outputs)',
                     round: 'a round amount', swap: 'a swap memo', omni: 'an Omni Layer instruction', peel: 'a step of a peel chain' };
  /** The marks in `list` that this analysis could have written, as flags { kind, short, color, title, carried: true }; anything else is dropped. */
  function carriedFlags(list) {
    var out = [];
    (Array.isArray(list) ? list : []).slice(0, CARRY_MAX).forEach(function (x) {
      if (typeof x !== 'string' || x.length > 40) return;
      for (var i = 0; i < CARRY.length; i++) {
        if (!CARRY[i][1].test(x)) continue;
        var kind = CARRY[i][0];
        out.push({ kind: kind, short: x, color: COLORS[kind], carried: true,
                   title: 'The sender\'s Hopline marked this transaction as ' + (CARRY[i][2] || CARRY_SAYS[kind]) + ' (' + x + '). Only part of the transaction is on this canvas, so this has not been checked here: '
                          + 'load it in full (Show backward or Show forward) to see what the data says.' });
        return;
      }
    });
    return out;
  }

  // ---- everything at once ----------------------------------------------------------------------------
  /**
   * Analyse the whole graph. opts: { known(address), minConfidence ('medium'), consolidation, batch, coinjoin, peel }.
   * Returns { tx: Map(txId -> {flags, change, chain}), changeEdges: Map(edgeId -> guess), chains, clusters, counts,
   *            carried: Map(txId -> flags a link carried for a transaction that is only partly in the graph: the sender's marks, not findings) }.
   */
  function analyse(graph, opts) {
    opts = opts || {};
    var minRank = CONFIDENCE[opts.minConfidence || 'medium'] || 2;
    var res = { tx: new Map(), changeEdges: new Map(), chains: [], clusters: null, counts: { flagged: 0, chains: 0, change: 0 }, carried: new Map() };
    graph.nodes.forEach(function (n) {
      if (n.type !== 'tx' || n.loaded !== true) return;
      var v = txView(graph, n.id); if (!v) return;
      var flags = classify(v, opts), change = guessChange(v, opts);
      res.tx.set(n.id, { flags: flags, change: change, chain: null });
      if (!v.complete && n.carried) { var cf = carriedFlags(n.carried); if (cf.length) res.carried.set(n.id, cf); }
      if (change && CONFIDENCE[change.confidence] >= minRank) { res.changeEdges.set(change.edgeId, change); res.counts.change++; }
    });
    res.chains = peelChains(graph, opts);
    res.chains.forEach(function (ch) {
      ch.ids.forEach(function (id, i) {
        var rec = res.tx.get(id); if (!rec) return;
        rec.chain = { label: ch.label, step: i + 1, of: ch.ids.length };
        rec.flags.push({ kind: 'peel', short: 'PEEL ' + (i + 1) + '/' + ch.ids.length, color: ch.color || COLORS.peel, chain: ch.label,
                         title: 'Step ' + (i + 1) + ' of ' + ch.ids.length + ' in a possible peel chain (' + ch.label + '): each transaction pays a smaller amount out of a single coin and passes the rest on. Ordinary wallets paying from one coin look the same.' });
      });
    });
    res.tx.forEach(function (r) { if (r.flags.length) res.counts.flagged++; });
    res.counts.chains = res.chains.length;
    res.clusters = clusters(graph, opts);
    return res;
  }

  // ---- automatic expansion ----------------------------------------------------------------------------
  /**
   * Where to go from a loaded transaction when expanding automatically. dir: 'next' (what spent its outputs) or 'prev'
   * (what funded it). Returns { next: [txid], items: [...], stop: null | reason }.
   *   next    transactions to continue with, largest amount first
   *   items   the wallets on that side of the transaction, with what happens to each:
   *           { index, id, address, amount, followed: bool, why: reason it is not followed | null, spender }
   * opts: { follow: 'all' | 'largest' | 'change' | 'peel', perTx (default 10), minSats, stopAtMix, mark(address) -> text|null, known(address) }
   *   'change' and 'peel' look forward only; backward they behave like 'largest'. A rule that cannot decide stops rather than guessing.
   */
  function successors(graph, txId, dir, opts) {
    opts = opts || {};
    var res = { next: [], items: [], stop: null }, v = txView(graph, txId);
    if (!v) { res.stop = 'not loaded'; return res; }
    if (!v.complete) { res.stop = 'incomplete data'; return res; }
    if (v.coinbase && dir === 'prev') { res.stop = 'coinbase: newly created coins'; return res; }
    if (opts.stopAtMix && coinjoinLike(v, opts)) { res.stop = 'looks like a CoinJoin'; return res; }
    var forward = dir === 'next', rule = opts.follow || 'all', perTx = Math.max(1, opts.perTx || 10), minSats = opts.minSats || 0;
    var list = forward ? payOuts(v) : v.inputs.filter(function (i) { return i.type !== 'coinbase'; });
    var items = list.map(function (x, k) {
      return { index: forward ? x.vout : x.vin, id: x.id, address: x.address, amount: x.amount, followed: false, why: null, spender: forward ? x.spender : (x.prev ? x.prev.txid : null),
               spent: forward ? x.spent : null, ord: k };
    });
    var ranked = items.slice().sort(function (a, b) { return b.amount - a.amount || a.ord - b.ord; });
    var chosen = [];
    if (forward && rule === 'peel') {
      var st = peelStep(v, opts);
      if (!st) { res.stop = 'not a peel step (needs one input and two outputs, the small one at most ' + Math.round((Object.assign({}, DEFAULTS.peel, opts.peel).maxRatio) * 100) + '% of the large one)'; res.items = ranked.slice(0, perTx); return res; }
      chosen = ranked.filter(function (it) { return it.index === st.large.vout; });
    } else if (forward && rule === 'change') {
      if (items.length === 1) chosen = items.slice();
      else {
        var g = guessChange(v, opts);
        if (!g) { res.stop = 'no clear change output (not enough evidence to tell which output returns to the sender)'; res.items = ranked.slice(0, perTx); return res; }
        chosen = ranked.filter(function (it) { return it.index === g.vout; });
      }
    } else if (rule === 'largest' || rule === 'change' || rule === 'peel') chosen = ranked.slice(0, 1);
    else chosen = ranked.slice(0, perTx);
    var pick = new Set(chosen.filter(function (it) { return it.amount >= minSats; }).map(function (it) { return it.index; }));
    var seen = new Set();
    ranked.forEach(function (it) {
      if (!pick.has(it.index)) { if (chosen.indexOf(it) >= 0) it.why = 'below the minimum amount'; return; }
      var m = opts.mark && it.address ? opts.mark(it.address) : null;
      if (m) it.why = 'labelled: ' + m;
      else if (forward && it.spent === false) it.why = 'unspent';
      else if (!it.spender) it.why = forward ? 'spender not known' : 'funding transaction not known';
      else { it.followed = true; if (!seen.has(it.spender)) { seen.add(it.spender); res.next.push(it.spender); } }
    });
    // what is shown for context: everything followed, then the largest of the rest, up to perTx
    var shown = ranked.filter(function (it) { return it.followed || it.why; });
    ranked.forEach(function (it) { if (shown.length < perTx && shown.indexOf(it) < 0) shown.push(it); });
    res.items = shown;
    return res;
  }

  return {
    DEFAULTS: DEFAULTS, COLORS: COLORS, CHAIN_COLORS: CHAIN_COLORS, txView: txView, fingerprint: fingerprint, sameWallet: sameWallet, payOuts: payOuts, classify: classify, sweepLike: sweepLike, roundFlag: roundFlag, omniOf: omniOf, omniParties: omniParties, omniFlag: omniFlag, swapMemo: swapMemo, outMemo: outMemo, rootstockMemo: rootstockMemo, swapGoesIn: swapGoesIn, requestIdMemo: requestIdMemo, swapOf: swapOf, swapText: swapText, swapLabel: swapLabel, swapFlag: swapFlag, coinjoinLike: coinjoinLike, guessChange: guessChange, changeTitle: changeTitle, changeCaution: changeCaution,
    CHANGE_SIGNALS: CHANGE_SIGNALS, signalOf: signalOf, peelStep: peelStep, peelChains: peelChains, clusters: clusters, suggestNames: suggestNames, analyse: analyse, carriedFlags: carriedFlags, successors: successors, rank: function (c) { return CONFIDENCE[c] || 0; }
  };
}));
