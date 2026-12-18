'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('../public/js/hopline-periods.js');

const T = (s) => Date.parse(s + 'Z') / 1000;

test('parseTime: a date, a date and a time, with or without seconds and a UTC mark; a date alone is the start of the day, or the end of it', () => {
  assert.equal(P.parseTime('2026-11-02'), T('2026-11-02T00:00:00'));
  assert.equal(P.parseTime('2026-11-02', true), T('2026-11-02T23:59:59'));
  assert.equal(P.parseTime('2026-11-02 14:30'), T('2026-11-02T14:30:00'));
  assert.equal(P.parseTime('2026-11-02 14:30', true), T('2026-11-02T14:30:00'), 'a time is the time, whichever end it is for');
  assert.equal(P.parseTime('2026-11-02T14:30:05Z'), T('2026-11-02T14:30:05'));
  assert.equal(P.parseTime('  2026-11-02 14:30 UTC '), T('2026-11-02T14:30:00'));
  for (const bad of ['', 'yesterday', '2026-13-01', '2026-02-30', '2026-11-02 24:00', '2026-11-02 14:60', '2026-11-02 14:30:61', '02/11/2026', '2026-11-02 14', '2005-01-01', '2101-01-01', null, undefined, 20261102, '2026-11-02; drop table'])
    assert.equal(P.parseTime(bad), null, String(bad));
  assert.equal(P.parseTime('2028-02-29'), T('2028-02-29T00:00:00'), 'a leap day is a day');
  assert.equal(P.parseTime('2027-02-29'), null);
});

test('formatTime and duration: UTC to the minute, and a length of time in words', () => {
  assert.equal(P.formatTime(T('2026-11-02T14:30:59')), '2026-11-02 14:30');
  for (const v of [null, 0, 'x', 1e12]) assert.equal(P.formatTime(v), '');
  assert.deepEqual([0, 59, 60, 2400, 3600, 12000, 90000, 172800, 187200, 3600 * 24 * 40].map(P.duration),
    ['under a minute', 'under a minute', '1 min', '40 min', '1 h', '3 h 20 min', '25 h', '2 d', '2 d 4 h', '40 d']);
});

test('add: a name, a start and an end are all needed, the end after the start, and at most eight; what is wrong is said in words', () => {
  let r = P.add([], 'Incident window', '2026-11-02', '2026-11-04');
  assert.deepEqual([r.ok, r.list.length, r.list[0].label, r.list[0].id, r.list[0].from, r.list[0].to], [true, 1, 'Incident window', 'p1', T('2026-11-02T00:00:00'), T('2026-11-04T23:59:59')]);
  assert.match(P.add([], '  ', '2026-11-02', '2026-11-04').error, /name/);
  assert.match(P.add([], 'x', 'soon', '2026-11-04').error, /start is not a date/);
  assert.match(P.add([], 'x', '2026-11-02', '').error, /end is not a date/);
  assert.match(P.add([], 'x', '2026-11-04', '2026-11-04 00:00').error, /after the start/);
  let list = [];
  for (let i = 0; i < 8; i++) list = P.add(list, 'p' + i, '2026-11-0' + (i + 1), '2026-11-0' + (i + 1) + ' 12:00').list;
  assert.equal(list.length, 8);
  assert.match(P.add(list, 'one more', '2026-12-01', '2026-12-02').error, /At most 8/);
  const second = P.add(P.add([], 'later', '2026-12-01', '2026-12-02').list, 'earlier', '2026-11-01', '2026-11-02').list;
  assert.deepEqual(second.map((p) => p.label), ['earlier', 'later'], 'in order of start');
  assert.deepEqual(second.map((p) => p.id).sort(), ['p1', 'p2'], 'and each has its own id');
});

test('clean: only what can be kept comes through a file or a session, and a hostile label is one short line of text', () => {
  const ok = { id: 'p3', label: 'A', from: T('2026-11-02T00:00:00'), to: T('2026-11-03T00:00:00') };
  const out = P.clean([ok, { id: 'p3', label: 'dup id', from: T('2026-11-05T00:00:00'), to: T('2026-11-06T00:00:00') }, { id: '<x>', label: 'bad id', from: T('2026-11-07T00:00:00'), to: T('2026-11-08T00:00:00') },
    { label: 'reversed', from: T('2026-11-09T00:00:00'), to: T('2026-11-08T00:00:00') }, { label: 'empty', from: T('2026-11-09T00:00:00'), to: T('2026-11-09T00:00:00') }, { label: 'no end', from: T('2026-11-09T00:00:00') }, { label: 'text times', from: '2026-11-02', to: '2026-11-03' },
    { label: 'far', from: 5, to: 6 }, null, 'x', 7, [], { label: 'x'.repeat(500) + '\n<img src=x onerror=alert(1)>', from: T('2026-11-10T00:00:00'), to: T('2026-11-11T00:00:00') }]);
  assert.equal(out.length, 4, 'the four that are periods');
  assert.ok(out.some((p) => p.id === 'p3' && p.label === 'A'), 'an id that was fine is kept');
  assert.equal(new Set(out.map((p) => p.id)).size, 4, 'no two alike');
  assert.ok(out.every((p) => /^p\d+$/.test(p.id) && p.label.length <= 60 && !/[\n\r]/.test(p.label)));
  assert.deepEqual(P.clean('x'), []); assert.deepEqual(P.clean(undefined), []);
  const nine = []; for (let i = 0; i < 12; i++) nine.push({ label: 'n' + i, from: T('2026-01-01T00:00:00') + i * 100000, to: T('2026-01-01T00:00:00') + i * 100000 + 50 });
  assert.equal(P.clean(nine).length, 8, 'at most eight');
});

const period = { from: T('2026-11-02T00:00:00'), to: T('2026-11-04T23:59:59') };
const dep = (s, sats) => ({ time: T(s), sats });

test('stats: deposits before, inside (both ends included) and after, those with no time counted apart, and the longest quiet stretch inside', () => {
  const r = P.stats([dep('2026-10-30T12:00:00', 500), dep('2026-11-02T00:00:00', 1000), dep('2026-11-02T06:00:00', 2000), dep('2026-11-03T18:00:00', 4000), dep('2026-11-04T23:59:59', 8000), dep('2026-11-05T01:00:00', 16000),
                     { time: null, sats: 99 }, { sats: 5 }], period);
  assert.deepEqual([r.before, r.inside, r.after, r.undated], [{ count: 1, sats: 500 }, { count: 4, sats: 15000 }, { count: 1, sats: 16000 }, 2]);
  assert.deepEqual(r.quiet, { from: T('2026-11-02T06:00:00'), to: T('2026-11-03T18:00:00'), seconds: 36 * 3600 }, 'between two deposits inside');
  assert.deepEqual(r.quietAll, { from: T('2026-10-30T12:00:00'), to: T('2026-11-02T00:00:00'), seconds: 60 * 3600 }, 'the longest gap in the whole history that was given');
});

test('stats: the stretch before the first deposit inside and after the last count, and a period with no deposit is quiet all through', () => {
  const lead = P.stats([dep('2026-11-04T20:00:00', 1)], period);
  assert.deepEqual([lead.quiet.from, lead.quiet.to], [period.from, T('2026-11-04T20:00:00')], 'from the start of the period to the only deposit');
  const tail = P.stats([dep('2026-11-02T01:00:00', 1)], period);
  assert.deepEqual([tail.quiet.from, tail.quiet.to], [T('2026-11-02T01:00:00'), period.to], 'from the only deposit to the end');
  const none = P.stats([dep('2026-10-01T00:00:00', 1), dep('2026-12-01T00:00:00', 1)], period);
  assert.deepEqual([none.inside.count, none.before.count, none.after.count, none.quiet.seconds], [0, 1, 1, period.to - period.from]);
  const nothing = P.stats([], period);
  assert.deepEqual([nothing.inside.count, nothing.quiet.seconds, nothing.quietAll], [0, period.to - period.from, null]);
  assert.equal(P.stats(undefined, period).undated, 0);
});

test('sentence: the counts, the amount when it is asked for, what has no time, and the quiet stretch in words', () => {
  const s = P.stats([dep('2026-10-30T12:00:00', 500), dep('2026-11-02T06:00:00', 2000), dep('2026-11-03T18:00:00', 4000), { time: null, sats: 1 }], period);
  const btc = (n) => (n / 1e8).toFixed(8) + ' BTC';
  assert.equal(P.sentence(s, period, { btc }),
    '2 deposits inside (0.00006000 BTC), 1 before, 0 after. 1 deposit with no time known (not in a block yet, or its transaction is not loaded) is in none of these. Longest stretch inside with no deposit: 36 h (2026-11-02 06:00 to 2026-11-03 18:00).');
  assert.match(P.sentence(P.stats([dep('2026-11-02T06:00:00', 1)], period)), /^1 deposit inside, 0 before, 0 after\./, 'without amounts when none is asked for');
  assert.match(P.sentence(P.stats([], period), {}), /^0 deposits inside, 0 before, 0 after\. No deposit inside: the whole period, 2 d 23 h, is quiet\.$/);
});
