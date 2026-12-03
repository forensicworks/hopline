'use strict';
const test = require('node:test');
const assert = require('node:assert');
const T = require('../public/js/hopline-tags.js');

test('presets cover the classifications an investigator needs, each with a colour and a shape', () => {
  ['EXCH', 'THREAT', 'VICTIM', 'MIXER', 'MARKET', 'SERVICE', 'GAMBLING', 'PAYMENT', 'WATCH'].forEach((id) => {
    const p = T.preset(id);
    assert.ok(p, id);
    assert.match(p.color, /^#[0-9a-f]{6}$/);
    assert.ok(T.SHAPES.includes(p.shape), id + ' shape');
    assert.ok(p.name.length > 2);
  });
  assert.equal(new Set(T.PRESETS.map((p) => p.id)).size, T.PRESETS.length, 'no duplicate ids');
  assert.equal(T.preset('NOPE'), null);
  assert.equal(T.preset('__proto__'), null, 'prototype keys are not presets');
  assert.equal(T.preset('constructor'), null);
});

test('EXCH and THREAT are visibly different from each other and from the default node colours', () => {
  const defaults = ['#5b8def', '#e0a458', '#f2c94c', '#9aa3ad', '#7c8794'];
  assert.notEqual(T.preset('EXCH').color, T.preset('THREAT').color);
  assert.notEqual(T.preset('EXCH').shape, T.preset('THREAT').shape);
  T.PRESETS.forEach((p) => assert.ok(!defaults.includes(p.color), p.id + ' collides with a default colour'));
});

test('VICTIM is the THREAT triangle turned over, in blue, so the two read apart by shape and not only by colour', () => {
  assert.equal(T.preset('THREAT').shape, 'triangle');
  assert.equal(T.preset('VICTIM').shape, 'triangle-down');
  assert.equal(T.preset('VICTIM').color, '#4da3ff');
  assert.ok(T.SHAPES.includes('triangle-down'));
});

test('cleanTag: presets are recognised in any case, custom tags are tidied and capped', () => {
  assert.equal(T.cleanTag('exch'), 'EXCH');
  assert.equal(T.cleanTag('  Threat '), 'THREAT');
  assert.equal(T.cleanTag('Lazarus group'), 'Lazarus group');
  assert.equal(T.cleanTag('a'.repeat(50)).length, 20);
  assert.equal(T.cleanTag('<img src=x onerror=1>'), 'img srcx onerror1');
  assert.equal(T.cleanTag('😀😀'), '');
  assert.equal(T.cleanTag(null), '');
  assert.equal(T.cleanTag(5), '');
  assert.equal(T.cleanTag('a   b'), 'a b');
});

test('cleanColor only accepts #rrggbb', () => {
  assert.equal(T.cleanColor('#FF00aa'), '#ff00aa');
  ['red', '#fff', '#ff00aa00', 'rgb(1,2,3)', 'url(http://x)', '#gg0000', '', null, undefined, 5, 'javascript:1', '#ff00aa; background:url(x)'].forEach((c) => assert.equal(T.cleanColor(c), '', String(c)));
});

test('cleanShape only accepts the known shapes', () => {
  T.SHAPES.forEach((s) => assert.equal(T.cleanShape(s), s));
  ['blob', '', null, 'Circle', 'circle ', '__proto__'].forEach((s) => assert.equal(T.cleanShape(s), ''));
});

test('apply: a preset sets tag, colour and shape; the colour and shape can then change on their own', () => {
  const n = { id: 'addr:x', type: 'addr' };
  T.apply(n, { tag: 'EXCH' });
  assert.deepEqual([n.tag, n.color, n.shape], ['EXCH', T.preset('EXCH').color, T.preset('EXCH').shape]);
  T.apply(n, { color: '#123456' });
  assert.deepEqual([n.tag, n.color, n.shape], ['EXCH', '#123456', T.preset('EXCH').shape]);
  T.apply(n, { shape: 'star' });
  assert.equal(n.shape, 'star'); assert.equal(n.color, '#123456');
  T.apply(n, { color: '' });
  assert.ok(!('color' in n), 'an empty colour clears it');
  T.apply(n, { tag: 'THREAT' });
  assert.deepEqual([n.color, n.shape], [T.preset('THREAT').color, T.preset('THREAT').shape], 'choosing another preset restyles');
  T.apply(n, { tag: '' });
  assert.ok(!('tag' in n) && !('color' in n) && !('shape' in n), 'no tag: back to the usual look');
});

test('apply: a custom tag leaves the colour and shape alone; keepStyle keeps them on a preset too', () => {
  const n = { id: 'a', type: 'addr', color: '#112233', shape: 'cross' };
  T.apply(n, { tag: 'Lazarus group' });
  assert.deepEqual([n.tag, n.color, n.shape], ['Lazarus group', '#112233', 'cross']);
  const m = { id: 'b', type: 'addr', color: '#112233' };
  T.apply(m, { tag: 'EXCH' }, true);
  assert.deepEqual([m.tag, m.color, m.shape], ['EXCH', '#112233', undefined]);
});

test('apply: invalid input never reaches the vertex', () => {
  const n = { id: 'a', type: 'addr' };
  T.apply(n, { tag: '<script>', color: 'url(x)', shape: 'blob' });
  assert.equal(n.tag, 'script'); assert.ok(!('color' in n) && !('shape' in n));
  assert.equal(T.apply(null, { tag: 'EXCH' }), null);
  assert.deepEqual(T.apply({ id: 'z' }, null), { id: 'z' });
});

test('sanitize cleans an object from outside in place and drops what is not valid', () => {
  const n = T.sanitize({ id: 'a', tag: 'exch', color: 'RED', shape: 'blob', label: 'keep me' });
  assert.deepEqual(n, { id: 'a', tag: 'EXCH', label: 'keep me' });
  assert.deepEqual(T.sanitize({ id: 'b', color: '#ABCDEF', shape: 'star' }), { id: 'b', color: '#abcdef', shape: 'star' });
  assert.deepEqual(T.sanitize({ id: 'c', tag: 42 }), { id: 'c' });
});

test('resolve and summarise', () => {
  assert.deepEqual(T.resolve({ tag: 'EXCH', color: '#2ecc71', shape: 'hexagon' }), { tag: 'EXCH', name: 'Exchange', color: '#2ecc71', shape: 'hexagon' });
  assert.equal(T.resolve({ tag: 'Lazarus group' }).name, 'Lazarus group');
  assert.deepEqual(T.resolve(null), { tag: '', name: '', color: '', shape: '' });
  const s = T.summarise([{ tag: 'EXCH' }, { tag: 'EXCH' }, { tag: 'THREAT', color: '#000000' }, { tag: 'Custom' }, {}]);
  assert.deepEqual(s.map((x) => [x.tag, x.count]), [['EXCH', 2], ['Custom', 1], ['THREAT', 1]]);
  assert.equal(s.find((x) => x.tag === 'THREAT').color, '#000000', 'a vertex colour overrides the preset in the legend');
  assert.equal(s.find((x) => x.tag === 'EXCH').shape, 'hexagon');
});

test('SWAP: a preset for a swap or bridge service, with its own colour and shape', () => {
  const p = T.preset('SWAP');
  assert.equal(p.name, 'Swap / bridge'); assert.match(p.color, /^#[0-9a-f]{6}$/); assert.ok(T.SHAPES.indexOf(p.shape) >= 0);
  assert.equal(T.cleanTag('swap'), 'SWAP', 'typed in any case it is the preset');
});

test('a list category that names a kind of service gives the tag for it, and nothing else does', () => {
  assert.equal(T.fromCategory('Exchange'), 'EXCH');
  assert.equal(T.fromCategory('EXCHANGE'), 'EXCH');
  assert.equal(T.fromCategory('  crypto-exchange '), 'EXCH', 'case, punctuation and spacing do not matter');
  assert.equal(T.fromCategory('Mixing service'), 'MIXER');
  assert.equal(T.fromCategory('Darknet market'), 'MARKET');
  assert.equal(T.fromCategory('Gambling'), 'GAMBLING');
  assert.equal(T.fromCategory('Bridge'), 'SWAP');
  assert.equal(T.fromCategory('Payment processor'), 'SERVICE');
  ['TERRORISM', 'RANSOM', 'MINING', 'CYBER2', 'USER', 'ORGANIZATION', '', null, undefined, 42, {}, 'THREAT', 'VICTIM', 'WATCH', 'PAYMENT', '__proto__', 'constructor'].forEach((c) => {
    assert.equal(T.fromCategory(c), '', 'no tag for ' + String(c));
  });
  T.PRESETS.forEach((p) => { const t = T.fromCategory(p.id); if (t) assert.equal(t, p.id, 'a preset id that maps, maps to itself'); });
  ['THREAT', 'VICTIM', 'WATCH', 'PAYMENT'].forEach((id) => assert.equal(T.fromCategory(id), '', id + ' is the analyst\'s own call'));
  ['EXCH', 'MIXER', 'MARKET', 'GAMBLING', 'SWAP', 'SERVICE'].forEach((id) => assert.equal(T.fromCategory(id), id, id));
});

test('a wallet on several lists takes the tag of the first claim that names a kind of service', () => {
  assert.equal(T.fromClaims([{ category: 'Exchange' }]), 'EXCH');
  assert.equal(T.fromClaims([{ category: 'CYBER2' }, { category: 'Mixer' }, { category: 'Exchange' }]), 'MIXER');
  assert.equal(T.fromClaims([{ category: 'Exchange' }, { category: 'Mixer' }]), 'EXCH', 'the order the lists name it in decides');
  assert.equal(T.fromClaims([{ category: 'RANSOM' }, null, {}]), '');
  assert.equal(T.fromClaims([]), '');
  assert.equal(T.fromClaims(undefined), '');
});

test('the built-in wallet list: the exchanges carry the category Exchange, and every category it uses maps to a tag', () => {
  const fs = require('fs'), path = require('path');
  const text = fs.readFileSync(path.join(__dirname, '..', 'public', 'data', 'known-addresses.js'), 'utf8');
  const known = JSON.parse(text.slice(text.indexOf('= {') + 2, text.lastIndexOf('}') + 1));
  const cats = new Set(Object.keys(known).map((a) => known[a].category).filter(Boolean));
  assert.deepEqual([...cats].sort(), ['Exchange', 'Swap']);
  cats.forEach((c) => assert.ok(T.fromCategory(c), c));
  const by = (re) => Object.keys(known).filter((a) => re.test(known[a].label));
  ['Binance', 'Coinbase', 'Kraken'].forEach((n) => { const l = by(new RegExp('^' + n)); assert.ok(l.length, n); l.forEach((a) => assert.equal(T.fromCategory(known[a].category), 'EXCH', known[a].label)); });
  by(/^Fixed Float/).forEach((a) => assert.equal(T.fromCategory(known[a].category), 'SWAP', 'Fixed Float moves value between coins: a swap service'));
  by(/hack|Luna Foundation|Cumberland/i).forEach((a) => assert.ok(!known[a].category, known[a].label + ' is not an exchange'));
});

test('a tag that only repeats what a list said is told apart from one you wrote', () => {
  const exch = { category: 'Exchange', label: 'Binance' };
  const look = T.preset('EXCH');
  assert.equal(T.isFromLists({ tag: 'EXCH', color: look.color, shape: look.shape }, exch), true);
  assert.equal(T.isFromLists({ tag: 'EXCH' }, exch), true, 'no colour or shape of its own');
  assert.equal(T.isFromLists({ tag: 'EXCH', color: '#123456', shape: look.shape }, exch), false, 'you changed the colour: it is yours now');
  assert.equal(T.isFromLists({ tag: 'EXCH', color: look.color, shape: 'star' }, exch), false, 'you changed the shape');
  assert.equal(T.isFromLists({ tag: 'THREAT' }, exch), false, 'a different tag is yours');
  assert.equal(T.isFromLists({ tag: 'EXCH' }, { category: 'RANSOM' }), false, 'a list that names no kind of service gives no tag');
  assert.equal(T.isFromLists({ tag: 'EXCH' }, null), false, 'not on a list: yours');
  assert.equal(T.isFromLists({}, exch), false);
  assert.equal(T.isFromLists(null, exch), false);
  assert.equal(T.isFromLists({ tag: 'MIXER' }, { category: 'CYBER2', claims: [{ category: 'CYBER2' }, { category: 'Mixer' }] }), true, 'the first claim that names a kind of service');
});

// ---- where the lists disagree ---------------------------------------------------------------------------------------------------------------------------------
const claim = (label, pack, category, extra) => Object.assign({ label, pack, category }, extra);

test('fewer than two lists, or lists that agree, give no note', () => {
  assert.equal(T.disagreement(null), null); assert.equal(T.disagreement([]), null);
  assert.equal(T.disagreement([claim('Binance', 'A', 'Exchange')]), null, 'one list');
  assert.equal(T.disagreement([claim('Binance', 'A', 'Exchange'), claim('Binance', 'B', 'Exchange')]), null, 'the same name and kind');
  assert.equal(T.disagreement([claim('Binance', 'A', 'Exchange'), claim('BINANCE.com', 'B', 'exchange')]), null, 'case and punctuation do not matter');
  assert.equal(T.disagreement([claim('Foo', 'A', 'EXCH'), claim('Foo', 'B', 'crypto exchange')]), null, 'two words for one kind of service');
  assert.equal(T.disagreement([claim('Foo', 'A', 'Exchange'), claim('Foo', 'B', 'SDN')]), null, 'a category that names no kind of service is not a kind');
  assert.equal(T.disagreement([claim('Foo', 'A'), claim('Foo', 'B')]), null, 'no kind named by either');
  assert.equal(T.disagreement([claim('', 'A', 'Exchange'), claim('Foo', 'B', 'Mixer')]), null, 'a claim with no name is not a claim');
});

test('one exchange worded two ways is not a disagreement: the list\'s own prefix, generic words and numbers do not count', () => {
  [['Binance Hot Wallet', 'binance reserve wallets BTC'], ['OFAC SDN: GARANTEX EUROPE OU', 'UK Sanctions: GARANTEX EUROPE OU'], ['Binance', 'Binance US'], ['Coinbase Prime', 'Coinbase Custody'],
   ['Binance 3', 'Binance 7'], ['AB', 'ab'], ['Coinbase', 'CoinbasePro'], ['---', '...'], ['\u0413\u0430\u0440\u0430\u043d\u0442\u0435\u043a\u0441', '\u0413\u0410\u0420\u0410\u041d\u0422\u0415\u041a\u0421 \u0415\u0432\u0440\u043e\u043f\u0430'], ['Constructor Ltd', 'The constructor group']].forEach(([x, y]) => {
    assert.equal(T.disagreement([claim(x, 'A', 'Exchange'), claim(y, 'B', 'Exchange')]), null, x + ' / ' + y);
  });
});

test('names that have nothing in common are told apart, and what they share in generic words, numbers, short words or a list\'s prefix does not make them one', () => {
  [['Huobi', 'HTX'], ['Binance Hot Wallet', 'Kraken Hot Wallet'], ['Hot wallet', 'Cold wallet'], ['Binance 3', 'Kraken 3'], ['Binance 123', 'Kraken 123'], ['Foo ab', 'Bar ab'], ['AB', 'ABBA'], ['Sanctions: Alpha Corp', 'Sanctions: Bravo Ltd']].forEach(([x, y]) => {
    const d = T.disagreement([claim(x, 'A', 'Exchange'), claim(y, 'B', 'Exchange')]);
    assert.ok(d && d.names.length === 2 && d.kinds.length === 1, x + ' / ' + y);
  });
  const d = T.disagreement([claim('Huobi', 'List A', 'Exchange'), claim('HTX', 'List B', 'Exchange')]);
  assert.deepEqual(d.names, [{ label: 'Huobi', lists: ['List A'] }, { label: 'HTX', lists: ['List B'] }]);
  assert.equal(d.tag, '', 'the kind is the same: the tag does not depend on which list comes first');
  assert.match(d.text, /^The lists name it differently: Huobi \(List A\), HTX \(List B\)\. That can be one owner under two names \(a rename, a parent company\) or a mistake in one list\. /);
  assert.doesNotMatch(d.text, /kind of service/); assert.doesNotMatch(d.text, /follows the first/);
  assert.match(d.text, /Hopline shows every claim and does not choose between them: open each source\.$/);
});

test('lists that name different kinds of service are told apart, and the tag a list would give follows the first claim that names a kind', () => {
  const d = T.disagreement([claim('Foo', 'List A', 'Exchange'), claim('Foo', 'List B', 'Mixer')]);
  assert.deepEqual(d.kinds, [{ tag: 'EXCH', name: 'Exchange', lists: ['List A'] }, { tag: 'MIXER', name: 'Mixer / tumbler', lists: ['List B'] }]);
  assert.deepEqual(d.names, [{ label: 'Foo', lists: ['List A', 'List B'] }], 'one name');
  assert.equal(d.tag, 'EXCH');
  assert.match(d.text, /^The lists disagree on what kind of service this is: Exchange \(List A\), Mixer \/ tumbler \(List B\)\. /);
  assert.match(d.text, /A tag set from the lists follows the first of them \(Exchange\), by the order the lists were loaded, not by how far each can be trusted\./);
  assert.doesNotMatch(d.text, /name it differently/);
  const both = T.disagreement([claim('Foo', 'A', 'Exchange'), claim('Bar', 'B', 'Mixer')]);
  assert.match(both.text, /kind of service this is: Exchange \(A\), Mixer \/ tumbler \(B\)\. They also name it differently: Foo \(A\), Bar \(B\)\. A tag set/);
  assert.doesNotMatch(both.text, /a rename/, 'the rename remark is for names that differ on their own');
  const skip = T.disagreement([claim('Foo', 'A'), claim('Foo', 'B', 'Mixer'), claim('Foo', 'C', 'Exchange')]);
  assert.equal(skip.tag, 'MIXER', 'a claim that names no kind is passed over'); assert.match(skip.text, /follows the first of them \(Mixer \/ tumbler\)/);
});

test('what you wrote yourself is not one of the lists', () => {
  const mine = claim('Mine', 'Your labels', 'Market', { own: true });
  assert.equal(T.disagreement([mine, claim('Foo', 'A', 'Mixer')]), null, 'one list and you');
  const d = T.disagreement([mine, claim('Foo', 'A', 'Exchange'), claim('Foo', 'B', 'Mixer')]);
  assert.deepEqual(d.kinds.map((k) => k.lists), [['A'], ['B']]); assert.doesNotMatch(d.text, /Your labels/);
  assert.equal(d.names.length, 1, 'your own name is not compared');
  assert.equal(d.tag, 'EXCH', 'and your own tag is not the one a list would give');
  const twice = T.disagreement([claim('Foo', 'A', 'Exchange'), claim('Foo', 'A', 'Exchange'), claim('Foo', 'B', 'Mixer')]);
  assert.deepEqual(twice.kinds.map((k) => k.lists), [['A'], ['B']], 'a list is named once'); assert.deepEqual(twice.names[0].lists, ['A', 'B']);
});

test('the built-in list is named as such, and a long list of lists or a long name is cut', () => {
  const d = T.disagreement([{ label: 'Huobi', category: 'Exchange' }, claim('HTX', 'B')]);
  assert.match(d.text, /Huobi \(built-in list\), HTX \(B\)/);
  const six = T.disagreement(['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'].map((n, i) => claim(n, 'List ' + i)));
  assert.match(six.text, /Alpha \(List 0\), Bravo \(List 1\), Charlie \(List 2\), Delta \(List 3\) and 2 more\./); assert.doesNotMatch(six.text, /Echo/);
  assert.equal(six.names.length, 6, 'the data has all of them');
  const long = T.disagreement([claim('N'.repeat(100), 'L'.repeat(100)), claim('Other', 'B')]);
  assert.match(long.text, new RegExp('N{39}\u2026 \\(L{39}\u2026\\)')); assert.doesNotMatch(long.text, /N{41}/);
  const lists = T.disagreement([0, 1, 2, 3, 4, 5].map((i) => claim('Same', 'Pack ' + i, i % 2 ? 'Mixer' : 'Exchange')));
  assert.match(lists.text, /Exchange \(Pack 0, Pack 2, Pack 4\), Mixer \/ tumbler \(Pack 1, Pack 3, Pack 5\)/);
  const many = T.disagreement([0, 1, 2, 3, 4, 5].map((i) => claim('Same', 'Pack ' + i, i === 5 ? 'Mixer' : 'Exchange')));
  assert.match(many.text, /Exchange \(Pack 0, Pack 1, Pack 2, Pack 3 and 1 more\), Mixer \/ tumbler \(Pack 5\)/);
});

test('a label cannot reach into the way names are compared: words that are properties of an object are words', () => {
  const d = T.disagreement([claim('constructor', 'A', 'Exchange'), claim('toString', 'B', 'Exchange')]);
  assert.ok(d && d.names.length === 2);
  assert.doesNotThrow(() => T.disagreement([claim('__proto__ wallet', 'A'), claim('hasOwnProperty', 'B')]));
});
