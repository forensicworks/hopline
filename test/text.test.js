'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Graph, ID } = require('../public/js/hopline-model.js');
const T = require('../public/js/hopline-text.js');

const BECH = 'bc1qm34lsc65zpw79lxes69zkqmk6ee3ewf0j77s3h';          // a native SegWit address (valid)
const TAPROOT = 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297';   // the BIP 350 example (valid, bech32m)
const LEGACY = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';                // the first address ever (valid)
const P2SH = '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy';                  // valid
const tid = (n) => ('0' + n.toString(16)).slice(-2).repeat(32);

test('scan: addresses and transaction ids in prose, a URL, a bitcoin: link and a quoted line, each once, in order, with the line they first appear on', () => {
  const text = [
    'Send 0.5 BTC to ' + LEGACY + ', then confirm.',
    'Backup wallet: (' + BECH.toUpperCase() + ')',
    'Paid in https://mempool.space/tx/' + tid(0xab) + ' and again ' + tid(0xab).toUpperCase() + '!',
    'bitcoin:' + TAPROOT + '?amount=0.1&label=x',
    'Again: ' + LEGACY + ' and ' + P2SH
  ].join('\r\n');
  const r = T.scan(text), by = (v) => r.items.find((i) => i.value === v);
  assert.deepEqual(r.items.map((i) => [i.kind, i.value]), [['addr', LEGACY], ['addr', BECH], ['tx', tid(0xab)], ['addr', TAPROOT], ['addr', P2SH]], 'in the order of first appearance, upper case folded to the form the workspace uses');
  assert.deepEqual([by(LEGACY).count, by(LEGACY).line, by(BECH).line, by(tid(0xab)).count, by(tid(0xab)).line, by(TAPROOT).line, by(P2SH).line], [2, 1, 2, 2, 3, 4, 5]);
  assert.equal(by(BECH).as, BECH.toUpperCase(), 'what the text had is kept as it was');
  assert.ok(r.items.every((i) => i.valid), 'all of these check out');
  assert.deepEqual(T.counts(r.items), { addresses: 4, invalid: 0, transactions: 1 });
  assert.deepEqual([r.cutText, r.cutItems], [false, 0]);
});

test('scan: an address that does not check out is listed apart and says why; a word, a hash or a longer string is not mistaken for one', () => {
  const typo = BECH.slice(0, -1) + (BECH.endsWith('h') ? 'g' : 'h'), badLegacy = LEGACY.slice(0, -1) + 'b';
  const md5 = '3' + 'a1b2c3d4e5f6a7b8c9d1e2f3a4b5c6d'.slice(0, 31);       // 32 hexadecimal characters that begin with 3 (and has no 0, so it could be base58)
  const text = ['copied wrongly: ' + typo, 'and ' + badLegacy, 'a hash ' + md5, 'long ' + BECH + 'x' + BECH, 'embedded x' + LEGACY, 'words: 3rdPartyIntegrations and bc1 and 1abc'].join('\n');
  const r = T.scan(text);
  assert.deepEqual(r.items.map((i) => [i.kind, i.valid, i.value]), [['addr', false, typo], ['addr', false, badLegacy], ['addr', false, BECH + 'x' + BECH]],
    'what looks like an address and fails, a run of two glued together included (it is one string, so it is one that does not check out); a hash, a word, and a legacy address with a letter in front are nothing');
  assert.equal(r.items[0].reason, 'checksum'); assert.match(r.items[0].message, /SegWit\/Taproot address \(bc1…\) but its checksum does not match/);
  assert.match(r.items[1].message, /legacy address/);
  assert.deepEqual(T.counts(r.items), { addresses: 0, invalid: 3, transactions: 0 });
});

test('scan: 64 hexadecimal characters are a transaction id and nothing else, even when they begin like an address; 63 or 65 are nothing', () => {
  const hexish = 'bc1' + 'a'.repeat(61);                               // 64 characters of hexadecimal, shaped like an address too
  const r = T.scan([hexish, tid(1) + '0', tid(2).slice(1), tid(3)].join(' '));
  assert.deepEqual(r.items.map((i) => [i.kind, i.value]), [['tx', hexish], ['tx', tid(3)]]);
});

test('scan: empty, not text, and what is too long is cut and says so', () => {
  assert.deepEqual(T.scan('').items, []); assert.deepEqual(T.scan(null).items, []); assert.deepEqual(T.scan(42).items, []);
  const big = T.scan(('x '.repeat(10)) + LEGACY + ' ' + ' '.repeat(T.MAX_CHARS) + BECH);
  assert.equal(big.cutText, true); assert.equal(big.chars, T.MAX_CHARS); assert.deepEqual(big.items.map((i) => i.value), [LEGACY], 'what is past the limit is not read');
  const many = [];
  for (let i = 0; i < T.MAX_ITEMS + 25; i++) many.push(i.toString(16).padStart(64, '0'));
  const m = T.scan(many.join('\n'));
  assert.deepEqual([m.items.length, m.cutItems], [T.MAX_ITEMS, 25]);
});

test('scan: the text is only matched: markup and long runs are inert, and a pattern-heavy line is not slow', () => {
  const t0 = Date.now();
  const r = T.scan('<img src=x onerror=alert(1)> ' + LEGACY + ' ' + '1'.repeat(200000) + ' ' + 'bc1'.repeat(50000) + ' ' + 'a'.repeat(300000));
  assert.deepEqual(r.items.map((i) => i.value), [LEGACY]);
  assert.ok(Date.now() - t0 < 3000, 'read in well under three seconds');
});

function graphWith() {
  const g = new Graph();
  const out = (addr, value) => ({ scriptpubkey_address: addr, scriptpubkey_type: 'v0_p2wpkh', value });
  g.addTx({ txid: tid(1), fee: 100, weight: 800, version: 2, locktime: 0, status: { confirmed: true, block_height: 700001, block_time: 1650000000 },
            vin: [{ txid: tid(90), vout: 0, sequence: 1, is_coinbase: false, prevout: { scriptpubkey_address: LEGACY, scriptpubkey_type: 'p2pkh', value: 100000 } }],
            vout: [out(BECH, 60000), out('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 39900), out(BECH, 0)] });
  g.addTx({ txid: tid(2), fee: 100, weight: 800, version: 2, locktime: 0, status: { confirmed: true, block_height: 700002, block_time: 1650000600 },
            vin: [{ txid: tid(91), vout: 0, sequence: 1, is_coinbase: false, prevout: { scriptpubkey_address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', scriptpubkey_type: 'v0_p2wpkh', value: 50000 } }],
            vout: [out('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', 49900)] });
  g.refreshDerived();
  return g;
}

test('against: what is on the canvas, and which addresses in the text a transaction pays or spends from', () => {
  const g = graphWith(), found = T.scan([LEGACY, BECH, P2SH, tid(1), tid(2), tid(3)].join(' ')), r = T.against(g, found.items);
  assert.deepEqual(Object.keys(r.here).sort(), [ID.addr(LEGACY), ID.addr(BECH), ID.tx(tid(1)), ID.tx(tid(2))].sort(), 'the address that is not on the canvas and the transaction that is not are not listed');
  assert.deepEqual([r.here[ID.tx(tid(1))].loaded, r.here[ID.tx(tid(2))].loaded], [true, true]);
  const one = r.relations.find((x) => x.txid === tid(1)), two = r.relations.find((x) => x.txid === tid(2));
  assert.deepEqual(one.pays, [{ address: BECH, sats: 60000, outputs: [0, 2] }], 'two outputs to the same address, added up, with their numbers');
  assert.deepEqual(one.spends, [{ address: LEGACY, sats: 100000, inputs: [0] }]);
  assert.deepEqual([one.loaded, one.partial, one.inText], [true, false, true]);
  assert.deepEqual([two.pays, two.spends], [[], []], 'a transaction that touches none of them says so with empty lists, not by being left out');
  assert.equal(r.relations.length, 2, 'the transaction that is not on the canvas has no relation');
});

test('against: a transaction you name is checked too, an address that does not check out is never compared, and with no address in the text there is nothing to compare', () => {
  const g = graphWith(), typo = BECH.slice(0, -1) + 'g';
  const r = T.against(g, T.scan(BECH + ' ' + typo).items, [tid(1), tid(2), tid(9), 7, null]);
  assert.deepEqual(r.relations.map((x) => [x.txid, x.inText, x.pays.length]), [[tid(1), false, 1], [tid(2), false, 0]], 'the selected ones, in the order given; one that is not on the canvas is left out');
  assert.deepEqual(Object.keys(r.here), [ID.addr(BECH)], 'the one with the typo is not on the canvas, whatever it resembles');
  assert.deepEqual(T.against(g, T.scan(tid(1)).items).relations, [], 'a text with only a transaction id has nothing to compare it with');
  assert.deepEqual(T.against(g, [], []), { here: {}, relations: [] });
});

test('against: a transaction that is only a stub, or has some outputs missing, says that it is partial', () => {
  const g = graphWith(); g.nodes.get(ID.tx(tid(1))).nOut = 5;
  const r = T.against(g, T.scan(BECH + ' ' + tid(1) + ' ' + tid(90)).items);
  assert.equal(r.relations.find((x) => x.txid === tid(1)).partial, true, 'five outputs in the transaction and three on the canvas');
  const stub = r.relations.find((x) => x.txid === tid(90));
  assert.deepEqual([stub.loaded, stub.partial], [false, true], 'the funding transaction is known only from what it paid');
});
