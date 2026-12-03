'use strict';
// What an OP_RETURN says: text in UTF-8, the protocols Hopline recognises by a marker (Runes, Counterparty, Open Assets, a block's witness commitment) and the readable parts of a payload that is not text.
// test/fixtures/opreturn_real.json holds real outputs of the public chain (sampled from mempool.space); the payloads built in the tests are for the edges: lengths, case, other contexts, hostile values.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
const M = require('../public/js/hopline-model.js');
const { Graph, ID } = M;
const IO = require('../public/js/hopline-io.js');
const Style = require('../public/js/hopline-style.js');
const Wallet = require('../public/js/hopline-wallet.js');
const FX = require('./fixtures/opreturn_real.json').outputs;

const ctxOf = (e) => (e.coinbase ? { coinbase: true } : { firstInput: e.firstInput });
const real = (name, ctx) => M.decodeOpReturn(FX[name].script, ctx === undefined ? ctxOf(FX[name]) : ctx);
const push = (hex) => {
  const n = hex.length / 2, le = (v, w) => Buffer.from(Array.from({ length: w }, (_, i) => (v >> (8 * i)) & 255)).toString('hex');
  return '6a' + (n <= 75 ? le(n, 1) : n <= 255 ? '4c' + le(n, 1) : '4d' + le(n, 2)) + hex;
};
const dec = (hex, ctx) => M.decodeOpReturn(push(hex), ctx);
const utf = (s) => Buffer.from(s, 'utf8').toString('hex');
const ff = (n) => 'ff'.repeat(n);
const hexOf = (s) => Buffer.from(s, 'latin1').toString('hex');
const tid = (n) => ('0' + n.toString(16)).slice(-2).repeat(32);

// ---- what the real chain holds ---------------------------------------------------------------------------------------------------------
test('real payloads: the text that was read before is read the same, and a payload that is not text stays hex', () => {
  const th = real('text_thorchain');
  assert.equal(th.text, Buffer.from(th.hex, 'hex').toString('latin1'));
  assert.ok(th.text.startsWith('OUT:') && th.text.length === 68, 'a THORChain memo, all of it');
  assert.equal(real('text_short').text, 'MTLD_91892');
  assert.equal(real('text_heart').text, String.fromCharCode(0x2764, 0xfe0f), 'a real UTF-8 message: a heart and its variation selector, which the old reading showed as hex');
  assert.equal(real('text_heart').hex, 'e29da4efb88f');
  ['hex_stacks', 'hex_hash'].forEach((k) => { const d = real(k); assert.deepEqual([d.text, d.protocol, d.parts], ['', undefined, undefined], k + ': nothing to say but its hex'); });
  assert.equal(real('hex_hash').hex.length, 64);
});

test('real payloads: a Runes runestone is named from its script (OP_RETURN, then OP_13), not from what it pushes', () => {
  const d = real('runes');
  assert.equal(d.protocol, 'runes');
  assert.ok(FX.runes.script.startsWith('6a5d') && d.hex.length > 0 && d.parts === undefined && d.text === '');
  assert.deepEqual(M.decodeOpReturn('6a5d'), { hex: '', text: '', protocol: 'runes' }, 'a runestone with nothing pushed is still one');
  assert.equal(M.decodeOpReturn('6a5d' + '0314' + 'b9a5e0').protocol, 'runes');
  assert.equal(M.decodeOpReturn('6a5c0314b9a5e0').protocol, undefined, 'OP_12 is not OP_13');
  assert.equal(M.decodeOpReturn('6a015d').protocol, undefined, 'a push of the byte 0x5d is data, not the opcode');
  assert.equal(M.decodeOpReturn('5d0314b9a5e0').protocol, undefined, 'the opcode must follow OP_RETURN');
  assert.equal(M.decodeOpReturn('6b5d0314b9a5e0').protocol, undefined, 'and OP_RETURN must be the first opcode');
});

test('real payloads: Counterparty encrypts its data with the txid of the first input, and Hopline reads the marker back', () => {
  ['counterparty_a', 'counterparty_b', 'counterparty_old'].forEach((k) => {
    const e = FX[k], d = M.decodeOpReturn(e.script, { firstInput: e.firstInput });
    assert.equal(d.protocol, 'counterparty', k);
    assert.equal(d.text, '', k + ': what is encrypted is not text');
    assert.equal(d.parts, undefined, k);
    assert.equal(M.decodeOpReturn(e.script).protocol, undefined, k + ': without the first input nothing can be read');
    assert.equal(M.decodeOpReturn(e.script, { firstInput: tid(7) }).protocol, undefined, k + ': another key reads nothing');
    assert.equal(M.decodeOpReturn(e.script, { firstInput: e.firstInput.match(/../g).reverse().join('') }).protocol, undefined, k + ': the txid as written, not byte-reversed, is the key');
    assert.equal(M.decodeOpReturn(e.script, { firstInput: e.firstInput.toUpperCase() }).protocol, 'counterparty', k + ': capital letters are the same hex');
    assert.equal(M.decodeOpReturn(e.script, { firstInput: e.firstInput.slice(2) }).protocol, undefined, k + ': a txid is 64 hex digits');
    assert.equal(M.decodeOpReturn(e.script, { firstInput: 'zz' + e.firstInput.slice(2) }).protocol, undefined, k + ': and only hex digits');
    assert.equal(M.decodeOpReturn(e.script, { coinbase: true }).protocol, undefined, k + ': a coinbase has no first input');
  });
});

test('Counterparty data that is not encrypted carries the marker as it is', () => {
  assert.equal(dec(hexOf('CNTRPRTY') + '6162').protocol, 'counterparty');
  assert.equal(dec(hexOf('CNTRPRTY')).protocol, undefined, 'the marker alone is not a message');
  assert.equal(dec(hexOf('cntrprty') + '6162').protocol, undefined, 'capital letters');
  assert.equal(dec('00' + hexOf('CNTRPRTY') + '6162').protocol, undefined, 'at the start');
});

test('real payloads: the Open Assets marker is OA and version 1.0, and needs a count and a metadata length behind it', () => {
  ['openassets_a', 'openassets_b'].forEach((k) => { const d = real(k); assert.equal(d.protocol, 'openassets', k); assert.equal(d.parts, undefined, k); assert.ok(d.hex.startsWith('4f410100'), k); });
  assert.equal(dec('4f4101000100').protocol, 'openassets', 'six bytes are the least');
  assert.equal(dec('4f41010001').protocol, undefined, 'five bytes');
  assert.equal(dec('4f410100').protocol, undefined, 'the marker alone');
  assert.equal(dec('4f4101010100').protocol, undefined, 'version 1.1 is not 1.0');
  assert.equal(dec('4f4001000100').protocol, undefined);
  assert.equal(dec('004f4101000100').protocol, undefined, 'at the start');
});

test('real payloads: the witness commitment is named in a coinbase transaction only, and only when it is 36 bytes', () => {
  const e = FX.witness;
  assert.equal(e.coinbase, true);
  assert.equal(real('witness').protocol, 'witness');
  assert.equal(M.decodeOpReturn(e.script).protocol, undefined, 'without being told it is a coinbase');
  assert.equal(M.decodeOpReturn(e.script, { firstInput: tid(1) }).protocol, undefined, 'a transaction that spends something is not the block\'s coinbase');
  const body = 'aa21a9ed' + '11'.repeat(32);
  assert.equal(dec(body, { coinbase: true }).protocol, 'witness');
  assert.equal(dec(body + '00', { coinbase: true }).protocol, undefined, '37 bytes');
  assert.equal(dec(body.slice(0, -2), { coinbase: true }).protocol, undefined, '35 bytes');
  assert.equal(dec('aa21a9ee' + '11'.repeat(32), { coinbase: true }).protocol, undefined, 'another marker');
  const cb = real('parts_core');
  assert.deepEqual([cb.protocol, cb.parts], [undefined, ['CORE']], 'the same coinbase carries another output with a tag');
});

test('real payloads: an Omni instruction has its own decoder and no part is offered for its "omni"', () => {
  const d = real('omni');
  assert.ok(M.decodeOmni(d.hex), 'it is an Omni instruction');
  assert.deepEqual([d.text, d.protocol, d.parts], ['', undefined, undefined]);
  assert.deepEqual(dec('6f6d6e69' + '00000000' + ff(8)).parts, undefined, 'omni, then binary');
});

test('real payloads: the readable parts of what is not text', () => {
  assert.deepEqual(real('parts_hemi').parts, ['HEMI']);
  assert.deepEqual(real('parts_lifi').parts, ['=|lifi']);
  assert.deepEqual(real('parts_id').parts, ['id:yandex.id']);
  assert.deepEqual(real('parts_rsk').parts, ['RSKBLOCK:']);
  assert.deepEqual(real('parts_core').parts, ['CORE']);
  assert.deepEqual(real('parts_spk').parts, ['SPKm.vh']);
  ['parts_hemi', 'parts_lifi', 'parts_id', 'parts_rsk', 'parts_core', 'parts_spk'].forEach((k) => assert.equal(real(k).text, '', k + ' is not text'));
});

// ---- text ---------------------------------------------------------------------------------------------------------------------------------
test('text: ASCII is read as it was: four bytes, four in five printable, anything else shown as a dot', () => {
  assert.equal(dec(hexOf('hello world')).text, 'hello world');
  assert.equal(dec(hexOf('abcd')).text, 'abcd');
  assert.equal(dec(hexOf('abc')).text, '', 'three bytes');
  assert.equal(dec(hexOf('abcd') + '00').text, 'abcd.', 'a control byte is a dot');
  assert.equal(dec(hexOf('abcd') + '00'.repeat(2)).text, '', 'four in six');
  assert.equal(dec(hexOf('abcdefgh') + 'ffff').text, 'abcdefgh..', 'eight in ten');
  assert.equal(dec(hexOf('x'.repeat(130))).text.length, 120, 'cut at 120');
  assert.equal(dec(hexOf('line one\nline two')).text, 'line one.line two', 'a line break is a dot');
});

test('text: valid UTF-8 is read as text, whatever the script', () => {
  ['Привет, мир', '你好，比特币', 'café au lait', 'Ελληνικά κείμενο', 'こんにちは世界', 'שלום עולם', 'Zażółć gęślą jaźń', '🚀🚀🚀🚀', 'naïve façade — “quoted”'].forEach((s) => assert.equal(dec(utf(s)).text, s, s));
  assert.equal(dec(utf('你好')).text, '你好', 'six bytes: two characters');
  assert.equal(dec(utf('日本')).hex, utf('日本'), 'the hex is the payload, as ever');
});

test('text: UTF-8 from six bytes, a character count and four in five printable', () => {
  assert.equal(dec(utf('да')).text, '', 'four bytes of valid UTF-8 are too often chance');
  assert.equal(dec(utf('да') + '00').text, '', 'five bytes');
  assert.equal(dec(utf('абвгд') + '00').text, 'абвгд.', 'a control character among letters is a dot');
  assert.equal(dec(utf('абв') + '00').text, '', 'three in four characters are printable: not enough');
  assert.equal(dec(utf('абвгд') + '0000').text, '', 'five in seven');
});

test('text: invisible and control characters of UTF-8 never reach the screen as themselves', () => {
  assert.equal(dec(utf('abc\u202edef gh')).text, 'abc.def gh', 'a right-to-left override would reorder what is read');
  assert.equal(dec(utf('ab\u200bcd ef')).text, 'ab.cd ef', 'a zero-width space');
  assert.equal(dec(utf('до\u2066свидания')).text, 'до.свидания', 'an isolate');
  assert.equal(dec(utf('привет\nмир')).text, 'привет.мир', 'a line break');
  assert.equal(dec(utf('привет\u0085мир')).text, 'привет.мир', 'a C1 control');
  assert.equal(dec(utf('привет\ue000мир')).text, 'привет.мир', 'a private-use character');
  assert.equal(dec(utf('привет\u2028мир')).text, 'привет.мир', 'a line separator');
  assert.equal(dec(utf('привет мир')).text, 'привет мир', 'a space');
  assert.equal(dec(utf('привет\u3000мир')).text, 'привет\u3000мир', 'an ideographic space is a space');
  ['\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069', '\u200b', '\u200c', '\u200d', '\u200e', '\u200f', '\ufeff', '\u00ad', '\u2060'].forEach((c) => {
    assert.equal(dec(utf('abcdefghij' + c + 'klmnopqrst')).text, 'abcdefghij.klmnopqrst', 'U+' + c.charCodeAt(0).toString(16));
  });
});

test('text: what is not valid UTF-8 falls back to the ASCII rule, and the cut never splits a character', () => {
  assert.equal(dec(hexOf('hello') + 'ff' + hexOf(' world')).text, 'hello. world', 'a stray byte is a dot');
  assert.equal(dec(ff(8)).text, '', 'binary');
  assert.equal(dec('c3' + hexOf('abcdef')).text, '.abcdef', 'a lead byte with nothing behind it');
  assert.equal(dec(utf('你') + 'e5a5' + utf('你')).text, '', 'a cut character in the middle: not text');
  const long = dec(utf('🚀'.repeat(130))).text;
  assert.equal(Array.from(long).length, 120, 'cut at 120 characters');
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(long), 'no half of a surrogate pair');
  assert.equal(Array.from(dec(utf('я'.repeat(130))).text).length, 120);
});

test('text: without a TextDecoder only ASCII is read, and nothing throws', () => {
  const src = fs.readFileSync(path.join(__dirname, '../public/js/hopline-model.js'), 'utf8');
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(src, sandbox);
  const Old = sandbox.module.exports;
  assert.equal(vm.runInNewContext('typeof TextDecoder', {}), 'undefined', 'the sandbox has none');
  assert.equal(Old.decodeOpReturn(push(hexOf('hello world'))).text, 'hello world');
  assert.equal(Old.decodeOpReturn(push(utf('Привет, мир'))).text, '', 'UTF-8 needs the decoder');
  assert.equal(Old.decodeOpReturn('6a5d').protocol, 'runes');
});

// ---- readable parts ------------------------------------------------------------------------------------------------------------------
test('parts: a tag at the start needs four characters and three letters', () => {
  assert.deepEqual(dec(utf('HEMI') + '0101' + ff(10)).parts, ['HEMI']);
  assert.deepEqual(dec(utf('id:name.id') + ff(12)).parts, ['id:name.id']);
  assert.equal(dec(utf('HEM') + ff(12)).parts, undefined, 'three characters');
  assert.equal(dec(utf('ab12') + ff(12)).parts, undefined, 'two letters');
  assert.deepEqual(dec(utf('ab12c') + ff(12)).parts, ['ab12c'], 'three letters');
  assert.equal(dec('00' + utf('HEMI') + ff(12)).parts, undefined, 'not at the start, and under eight');
  assert.deepEqual(dec(utf('  HEMI  ') + ff(12)).parts, ['HEMI'], 'spaces at the ends are not part of it');
  assert.equal(dec(utf('    ') + ff(12)).parts, undefined, 'spaces are no tag');
  assert.deepEqual(dec(utf('A_b-c.d:e;f/g=h|i+j@k') + ff(20)).parts, ['A_b-c.d:e;f/g=h|i+j@k'], 'the characters of a tag');
  assert.deepEqual(dec(utf('HEMI[tail') + ff(12)).parts, ['HEMI'], 'a bracket ends it');
});

test('parts: a run inside needs eight characters and five letters', () => {
  assert.deepEqual(dec(ff(4) + utf('abcdefgh') + ff(4)).parts, ['abcdefgh']);
  assert.equal(dec(ff(4) + utf('abcdefg') + ff(4)).parts, undefined, 'seven characters');
  assert.equal(dec(ff(4) + utf('abcd1234') + ff(4)).parts, undefined, 'four letters');
  assert.deepEqual(dec(ff(4) + utf('abcde123') + ff(4)).parts, ['abcde123'], 'five letters');
  assert.deepEqual(dec(ff(4) + utf('u=https://cpr.sm/xyz') + ff(4)).parts, ['u=https://cpr.sm/xyz'], 'a URL among binary fields');
  assert.equal(dec(ff(4) + utf('1234567890') + ff(4)).parts, undefined, 'digits are not words');
  assert.deepEqual(dec(ff(4) + utf('abcdefgh') + ff(4) + utf('ijklmnop') + ff(4)).parts, ['abcdefgh', 'ijklmnop'], 'in the order they are in');
});

test('parts: at most four, each cut at sixty characters, and none for text or a known protocol', () => {
  const runs = ['abcdefgh', 'ijklmnop', 'qrstuvwx', 'yzabcdef', 'ghijklmn'].map(utf);
  assert.deepEqual(dec(ff(3) + runs.join(ff(3)) + ff(3)).parts, ['abcdefgh', 'ijklmnop', 'qrstuvwx', 'yzabcdef'], 'the fifth is left out');
  const cut = dec(utf('a'.repeat(70)) + ff(60)).parts;
  assert.deepEqual(cut, ['a'.repeat(60)]);
  assert.equal(dec(utf('hello world and more words')).parts, undefined, 'text');
  assert.equal(dec(hexOf('CNTRPRTY') + utf('abcdefghij') + ff(20)).parts, undefined, 'a protocol');
  assert.equal(M.decodeOpReturn('6a5d' + '0a' + utf('abcdefghij')).parts, undefined, 'a runestone');
  assert.equal(dec(ff(20)).parts, undefined, 'binary');
  assert.equal(dec('').parts, undefined, 'nothing');
});

test('parts: a payload that cannot be read never throws', () => {
  [undefined, null, '', '6a', '6a4c', '6a4d', '6a4e', '6a4c05ab', '6azz', 'zz', '6a02', 'ff'.repeat(300)].forEach((s) => assert.doesNotThrow(() => M.decodeOpReturn(s, { firstInput: tid(1) })));
  assert.doesNotThrow(() => M.decodeOpReturn('6a09' + 'ff'.repeat(9), { firstInput: 12345 }));
  assert.doesNotThrow(() => M.decodeOpReturn('6a09' + 'ff'.repeat(9), null));
  assert.deepEqual(M.decodeOpReturn('6a'), { hex: '', text: '' });
});

// ---- one line for what is not text -------------------------------------------------------------------------------------------------------
test('dataLabel: a known protocol, else the readable parts, else nothing', () => {
  assert.equal(M.dataLabel(real('runes')), 'Runes runestone (not decoded)');
  assert.equal(M.dataLabel(real('counterparty_a')), 'Counterparty message (not decoded)');
  assert.equal(M.dataLabel(real('openassets_a')), 'Open Assets marker (not decoded)');
  assert.equal(M.dataLabel(real('witness')), 'Witness commitment of the block (a hash, not a message)');
  assert.equal(M.dataLabel(real('parts_hemi')), 'readable parts: “HEMI”');
  assert.equal(M.dataLabel({ parts: ['one', 'two'] }), 'readable parts: “one”, “two”');
  assert.equal(M.dataLabel(real('hex_hash')), '');
  assert.equal(M.dataLabel(real('text_short')), '');
  assert.equal(M.dataLabel(null), '');
  assert.equal(M.dataLabel({ protocol: 'runes', parts: ['x'] }), 'Runes runestone (not decoded)', 'the protocol first');
  Object.keys(M.OP_RETURN_PROTOCOLS).forEach((k) => {
    const p = M.OP_RETURN_PROTOCOLS[k];
    assert.ok(p.name && p.label && p.what, k + ' says what it is');
    assert.ok(p.what.length > 60 && /\.$/.test(p.what), k + ' says it in a sentence');
  });
  assert.deepEqual(Object.keys(M.OP_RETURN_PROTOCOLS).sort(), ['counterparty', 'openassets', 'runes', 'witness']);
});

test('a protocol or parts that came out of a file are not trusted', () => {
  ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf'].forEach((k) => {
    assert.equal(M.protocolInfo(k), null, k);
    assert.equal(M.dataLabel({ protocol: k }), '', k);
    assert.equal(M.dataOf({ dataProtocol: k }).protocol, undefined, k);
    assert.equal(Style.dataShort(k), '', k);
  });
  [1, {}, [], true, null, undefined].forEach((v) => { assert.equal(M.protocolInfo(v), null); assert.equal(M.dataLabel({ protocol: v }), ''); });
  const o = M.dataOf({ dataHex: 'ab', dataText: 'x', dataProtocol: 'runes', dataParts: [1, {}, null, '', 'a'.repeat(99), 'b', 'c', 'd', 'e'] });
  assert.deepEqual(o, { hex: 'ab', text: 'x', protocol: 'runes', parts: ['a'.repeat(60), 'b', 'c', 'd'] }, 'strings only, four at most, sixty characters each');
  assert.equal(M.dataOf({ dataParts: 'text' }).parts, undefined);
  assert.equal(M.dataOf({ dataParts: [] }).parts, undefined);
  assert.equal(M.dataLabel({ parts: 'text' }), '');
  assert.equal(M.dataLabel({ parts: [] }), '');
  assert.deepEqual(M.dataOf({}), { hex: '', text: '', protocol: undefined, parts: undefined });
});

test('the short name on the canvas exists for every protocol and for no other', () => {
  assert.deepEqual(Object.keys(Style.DATA_SHORT).sort(), Object.keys(M.OP_RETURN_PROTOCOLS).sort());
  Object.keys(M.OP_RETURN_PROTOCOLS).forEach((k) => { assert.ok(Style.dataShort(k).length > 0 && Style.dataShort(k).length <= 14, k); });
  assert.equal(Style.dataShort('runes'), 'Runes');
  assert.equal(Style.dataShort(undefined), '');
  assert.equal(Style.dataShort('nothing'), '');
});

// ---- the graph -------------------------------------------------------------------------------------------------------------------------
function txWith(n, scriptHex, firstInput, over) {
  return Object.assign({
    txid: tid(n), fee: 200, weight: 800, status: { confirmed: true, block_height: 700000 + n, block_time: 1650000000 + n },
    vin: [{ txid: firstInput || tid(90), vout: 0, is_coinbase: false, prevout: { scriptpubkey_address: 'bc1qsender', scriptpubkey_type: 'v0_p2wpkh', value: 10000 } }],
    vout: [{ scriptpubkey_address: 'bc1qreceiver', scriptpubkey_type: 'v0_p2wpkh', value: 546 }, { scriptpubkey: scriptHex, scriptpubkey_type: 'op_return', value: 0 }]
  }, over);
}

test('the graph keeps what a data vertex is: the protocol, the readable parts, or neither', () => {
  const g = new Graph();
  g.addTx(txWith(1, FX.runes.script));
  g.addTx(txWith(2, FX.counterparty_a.script, FX.counterparty_a.firstInput));
  g.addTx(txWith(3, FX.parts_hemi.script));
  g.addTx(txWith(4, FX.hex_hash.script));
  g.addTx(txWith(5, push(hexOf('hello world'))));
  const d = (n) => g.node(ID.data(tid(n), 1));
  assert.deepEqual([d(1).dataProtocol, d(1).dataParts], ['runes', undefined]);
  assert.deepEqual([d(2).dataProtocol, d(2).dataParts], ['counterparty', undefined]);
  assert.deepEqual([d(3).dataProtocol, d(3).dataParts], [undefined, ['HEMI']]);
  assert.deepEqual([d(4).dataProtocol, d(4).dataParts, d(4).dataText], [undefined, undefined, '']);
  assert.deepEqual([d(5).dataProtocol, d(5).dataParts, d(5).dataText], [undefined, undefined, 'hello world']);
  g.addTx(txWith(1, FX.runes.script));
  assert.equal(d(1).dataProtocol, 'runes', 'adding a transaction again changes nothing');
});

test('the graph gives Counterparty the first input of the transaction as the key, and a coinbase its own say', () => {
  const g = new Graph();
  g.addTx(txWith(1, FX.counterparty_a.script, tid(7)));
  assert.equal(g.node(ID.data(tid(1), 1)).dataProtocol, undefined, 'another first input: nothing is read');
  const two = txWith(2, FX.counterparty_a.script, tid(7));
  two.vin.push({ txid: FX.counterparty_a.firstInput, vout: 0, is_coinbase: false, prevout: { scriptpubkey_address: 'bc1qother', scriptpubkey_type: 'v0_p2wpkh', value: 1 } });
  g.addTx(two);
  assert.equal(g.node(ID.data(tid(2), 1)).dataProtocol, undefined, 'only the first input is the key');
  const cb = { txid: tid(3), status: { confirmed: true, block_height: 880000, block_time: 1700000000 }, fee: 0, weight: 800,
               vin: [{ txid: '00'.repeat(32), vout: 4294967295, is_coinbase: true, prevout: null }],
               vout: [{ scriptpubkey_address: 'bc1qminer', scriptpubkey_type: 'v0_p2wpkh', value: 312500000 }, { scriptpubkey: FX.witness.script, scriptpubkey_type: 'op_return', value: 0 }] };
  g.addTx(cb);
  assert.equal(g.node(ID.data(tid(3), 1)).dataProtocol, 'witness');
  const notCb = txWith(4, FX.witness.script);
  g.addTx(notCb);
  assert.equal(g.node(ID.data(tid(4), 1)).dataProtocol, undefined, 'the same data in a transaction that spends something is just data');
});

// ---- the wallet page ---------------------------------------------------------------------------------------------------------------------
test('the wallet ledger names the protocol and the readable parts of an OP_RETURN, and decrypts with the first input of its transaction', () => {
  const t = txWith(1, FX.counterparty_a.script, FX.counterparty_a.firstInput);
  t.vout.push({ scriptpubkey: FX.parts_hemi.script, scriptpubkey_type: 'op_return', value: 0 }, { scriptpubkey: FX.hex_hash.script, scriptpubkey_type: 'op_return', value: 0 },
              { scriptpubkey: push(hexOf('hello world')), scriptpubkey_type: 'op_return', value: 0 });
  const out = Wallet.ledger('bc1qreceiver', [t]).rows[0].outputs;
  assert.deepEqual([out[1].data.protocol, out[1].data.label], ['counterparty', 'Counterparty message (not decoded)']);
  assert.deepEqual([out[2].data.parts, out[2].data.label], [['HEMI'], 'readable parts: “HEMI”']);
  assert.equal(out[3].data.label, '');
  assert.deepEqual([out[4].data.text, out[4].data.label], ['hello world', '']);
  const other = txWith(2, FX.counterparty_a.script, tid(7));
  assert.equal(Wallet.ledger('bc1qreceiver', [other]).rows[0].outputs[1].data.label, '', 'not the key');
  const cb = { txid: tid(3), status: { confirmed: true, block_height: 880000, block_time: 1700000000 }, fee: 0, weight: 800,
               vin: [{ txid: '00'.repeat(32), vout: 4294967295, is_coinbase: true, prevout: null }],
               vout: [{ scriptpubkey_address: 'bc1qminer', scriptpubkey_type: 'v0_p2wpkh', value: 1 }, { scriptpubkey: FX.witness.script, scriptpubkey_type: 'op_return', value: 0 }] };
  assert.equal(Wallet.ledger('bc1qminer', [cb]).rows[0].outputs[1].data.protocol, 'witness');
});

// ---- the exports -----------------------------------------------------------------------------------------------------------------------
function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; } else if (c === '\r') { /* skip */ }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; } else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

function exportGraph() {
  const g = new Graph();
  g.addTx(txWith(1, FX.runes.script));
  g.addTx(txWith(2, FX.parts_lifi.script));
  g.addTx(txWith(3, push(utf('Привет, мир'))));
  g.addTx(txWith(4, FX.hex_hash.script));
  g.addTx(txWith(5, FX.counterparty_a.script, FX.counterparty_a.firstInput));
  return g;
}

test('the nodes CSV says which protocol a data vertex is and its readable parts, in columns of their own after the ones that were there', () => {
  const rows = parseCsv(IO.toCsv(exportGraph(), 'nodes')), head = rows[0], col = head.indexOf.bind(head);
  assert.ok(col('op_return_protocol') > col('op_return_hex') && col('op_return_parts') === col('op_return_protocol') + 1);
  const by = (n) => rows.find((r) => r[0] === ID.data(tid(n), 1));
  assert.equal(by(1)[col('op_return_protocol')], 'Runes runestone');
  assert.equal(by(5)[col('op_return_protocol')], 'Counterparty message');
  assert.equal(by(2)[col('op_return_protocol')], '');
  assert.equal(by(2)[col('op_return_parts')], "'=|lifi", 'a part that starts with = cannot run as a formula');
  assert.equal(by(1)[col('op_return_parts')], '');
  assert.equal(by(4)[col('op_return_protocol')] + by(4)[col('op_return_parts')], '');
  assert.equal(by(3)[col('op_return_text')], 'Привет, мир', 'UTF-8 text survives');
  rows.slice(1).forEach((r) => assert.equal(r.length, head.length));
  const g = new Graph();
  g.addTx(txWith(6, FX.parts_hemi.script));
  g.node(ID.data(tid(6), 1)).dataParts = ['one', 'two', 'three'];
  assert.equal(parseCsv(IO.toCsv(g, 'nodes')).find((r) => r[0] === ID.data(tid(6), 1))[col('op_return_parts')], 'one | two | three', 'parts are told apart by a bar');
  g.node(ID.data(tid(6), 1)).dataProtocol = 'constructor'; g.node(ID.data(tid(6), 1)).dataParts = 'text';
  const hostile = parseCsv(IO.toCsv(g, 'nodes')).find((r) => r[0] === ID.data(tid(6), 1));
  assert.equal(hostile[col('op_return_protocol')] + hostile[col('op_return_parts')], '', 'a file cannot put a name or parts of its own in');
});

test('the GraphML file carries the same two attributes', () => {
  const x = IO.toGraphMl(exportGraph());
  assert.match(x, /<key id="n_op_return_protocol"[^>]*attr.name="op_return_protocol"/);
  assert.match(x, /<key id="n_op_return_parts"[^>]*attr.name="op_return_parts"/);
  assert.ok(x.includes('<data key="n_op_return_protocol">Runes runestone</data>'));
  assert.ok(x.includes('<data key="n_op_return_protocol">Counterparty message</data>'));
  assert.ok(x.includes('<data key="n_op_return_parts">=|lifi</data>'), 'GraphML is not run as a formula, so the part is as it is');
  assert.ok(x.includes('<data key="n_op_return_text">Привет, мир</data>'));
  assert.equal((x.match(/n_op_return_protocol">/g) || []).length, 2);
});

test('the JSON file of a workspace brings the protocol and the parts back', () => {
  const g = exportGraph();
  const back = IO.fromJson(IO.toJson(g, {})), n = (id) => back.graph.node(id);
  assert.equal(n(ID.data(tid(1), 1)).dataProtocol, 'runes');
  assert.deepEqual(n(ID.data(tid(2), 1)).dataParts, ['=|lifi']);
});

test('text: scripts and accents that are written with combining marks are read whole', () => {
  const acute = String.fromCharCode(0x301);
  ['नमस्ते दुनिया', 'สวัสดีชาวโลก', 'cafe' + acute + ' au lait ok'].forEach((s) => assert.equal(dec(utf(s)).text, s, s));
});

test('the legends of the exports and the help of the page say what the new fields are', () => {
  const x = IO.toGraphMl(exportGraph());
  assert.ok(/<data key="g_field_groups">[^<]*op_return_protocol and op_return_parts are Hopline[^<]*fixed rules[^<]*not checked against that protocol[^<]*<\/data>/.test(x), 'GraphML');
  const about = JSON.parse(IO.toJson(exportGraph(), { sources: { claims: () => [] } })).provenance.about;
  assert.ok(/dataProtocol and dataParts are Hopline[^.]*fixed rules[^.]*not checked against that protocol/.test(about), 'JSON');
  const help = fs.readFileSync(path.join(__dirname, '../public/workspace.html'), 'utf8');
  assert.ok(help.includes('<b>OP_RETURN data</b>'));
  ['Runes', 'Counterparty', 'Open Assets', 'witness commitment', 'CNTRPRTY', 'OP_13', 'readable parts', 'op_return_protocol', 'op_return_parts', 'anyone can write anything'].forEach((w) => assert.ok(help.includes(w), 'the help says ' + w));
});
