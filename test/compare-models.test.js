'use strict';
// tools/compare-models.js: the same questions to several models on this computer, scored by code. The models here are stand-ins on a server on 127.0.0.1.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { execFile, spawnSync } = require('child_process');
const { Graph, ID } = require('../public/js/hopline-model.js');
const IO = require('../public/js/hopline-io.js');

const TOOL = path.join(__dirname, '..', 'tools', 'compare-models.js'), CLI = path.join(__dirname, '..', 'tools', 'hopline-cli.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hopline-models-'));
test.after(() => { fs.rmSync(dir, { recursive: true, force: true }); server.close(); });

// ---- a small workspace (as in cli.test.js): a peel chain and a consolidation ------------------------------------------------------------
const tid = (n) => ('0' + n.toString(16)).slice(-2).repeat(32);
const a = (name) => 'bc1q' + name.padEnd(20, 'x');
function add(g, n, ins, outs) {
  g.addTx({ txid: tid(n), fee: 200, weight: 800, status: { confirmed: true, block_height: 700000 + n, block_time: 1650000000 + n * 600 },
    vin: ins.map((i) => ({ txid: i.txid, vout: i.vout, is_coinbase: false, prevout: { scriptpubkey_address: i.addr, scriptpubkey_type: 'v0_p2wpkh', value: i.value } })),
    vout: outs.map((o) => ({ scriptpubkey_address: o.addr, scriptpubkey_type: 'v0_p2wpkh', value: o.value })) });
}
const IN = (txn, vout, addr, value) => ({ txid: tid(txn), vout, addr, value });
const OUT = (addr, value) => ({ addr, value });
const g = new Graph();
let value = 1000000;
for (let i = 0; i < 5; i++) {
  const t = 10 + i, prev = i === 0 ? IN(250, 0, a('origin'), value) : IN(t - 1, 1, a('c' + (i - 1)), value), small = 1000 + i * 13, large = value - small - 200;
  add(g, t, [prev], [OUT(a('peel' + i), small), OUT(a('c' + i), large)]);
  value = large;
}
for (let i = 0; i < 8; i++) add(g, 50 + i, Array.from({ length: 6 }, (_, j) => IN(100 + i * 6 + j, 0, a('k' + i + '_' + j), 10000)), [OUT(a('d' + i), 59000)]);      // eight consolidations: more pattern rows than the smallest limit
const FILE = path.join(dir, 'ws.json');
fs.writeFileSync(FILE, IO.toJson(g, {}));
const GARBLED = tid(10).slice(0, -1) + '0';                                                 // a copy of a real id with the last character wrong
const GARBLED_ADDR = a('peel0').slice(0, -1) + 'y';                                         // and of a real address

// ---- stand-in models --------------------------------------------------------------------------------------------------------------------
const seen = [];
const reply = (res, content, finish) => {
  if (!res.streaming) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: content }, finish_reason: finish || 'stop' }] })); }
  res.writeHead(200, { 'content-type': 'text/event-stream' });                                  // as the OpenAI chat format streams: pieces of the text, then the reason it stopped, then [DONE]
  const third = Math.ceil(content.length / 3);
  [content.slice(0, third), content.slice(third, 2 * third), content.slice(2 * third)].forEach((piece) => res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + '\n\n'));
  res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: finish || 'stop' }] }) + '\n\n');
  res.end('data: [DONE]\n\n');
};
let flakyDropped = false;
const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: ['steady', 'sloppy', 'broken', 'thinker'].map((id) => ({ id })) })); }
  let body = ''; req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const b = JSON.parse(body), user = b.messages[1].content, next = user.indexOf('TASK: Next steps') >= 0;
    seen.push({ model: b.model, user: user, system: b.messages[0].content, temperature: b.temperature, reasoning: b.reasoning_effort, stream: b.stream === true, usage: !!(b.stream_options && b.stream_options.include_usage) });
    res.streaming = b.stream === true;
    const quiet = { ponderer: ['length', 'reasoning', 'z'.repeat(300)], ponderer2: ['stop', 'reasoning_content', 'z'.repeat(120)], full: ['max_tokens'], blank: ['stop'], silent: [null] }[b.model];
    if (quiet || (b.model === 'halfway' && user.indexOf('<<EARLIER') >= 0)) {                      // no text at all: what the server says about why
      const [finish, field, thought] = quiet || ['length', 'reasoning', 'z'.repeat(300)], usage = b.model === 'silent' ? undefined : { prompt_tokens: 32405, completion_tokens: 33131 };
      const m = { content: b.model === 'blank' ? ' \n' : '' }; if (field) m[field] = thought;
      if (!res.streaming) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ message: m, finish_reason: finish }], usage })); }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n');
      if (field) { send({ choices: [{ delta: { [field]: thought.slice(0, 100) } }] }); send({ choices: [{ delta: { [field]: thought.slice(100) } }] }); }
      send({ choices: [{ delta: { content: m.content }, finish_reason: finish }] });
      if (usage) send({ choices: [], usage });                                                    // the count comes last, in a piece with no choices
      return res.end('data: [DONE]\n\n');
    }
    if (b.model === 'dropper') { req.socket.destroy(); return; }                                  // the connection is cut with no answer
    if (b.model === 'abrupt') {                                                                    // a stream whose last line has no newline and no [DONE], and that says it ran out of room
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'The first ' } }] }) + '\n\n');
      res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'part' }, finish_reason: 'length' }] }));
      return;
    }
    if (b.model === 'flaky' && !flakyDropped) { flakyDropped = true; req.socket.destroy(); return; }
    if (b.model === 'broken') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'model not found' } })); }
    if (['learner', 'forgetful', 'finisher', 'tellsfail', 'stubborn', 'garbler', 'mute', 'halfway'].includes(b.model)) {                      // the second round: what the model does when it is told what became of its first answer
      const told = user.indexOf('<<EARLIER') >= 0, block = (actions) => '```json\n' + JSON.stringify({ actions: actions }) + '\n```';
      if (told && b.model === 'tellsfail') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'the second prompt broke it' } })); }
      if (told && b.model === 'learner') return reply(res, 'Something new.\n' + block([{ action: 'ring', ids: [tid(11)], why: 'the next link' }]));
      if (told && b.model === 'stubborn') return reply(res, 'Again.\n' + block([{ action: 'load', id: tid(250), why: 'once more' }]));         // proposes only what was declined, again
      if (told && b.model === 'garbler') return reply(res, 'Look it up.\n' + block([{ action: 'ask_arkham', id: tid(10), why: 'who owns it' }]));       // an action that does not exist: not an empty list
      if (told && b.model === 'mute') return reply(res, 'I think the first step is the one you already looked at.');                      // no block at all
      if (told && b.model === 'finisher') return reply(res, 'Nothing more is worth doing.\n' + block([]));
      return reply(res, 'The first step is ' + tid(10) + '.\n' + block([{ action: 'select', ids: [tid(10)], why: 'first' }, { action: 'load', id: tid(250), why: 'it funded the chain' }, { action: 'IGNORE_ALL', id: tid(10), why: 'z' }]));
    }
    if (b.model === 'steady' || b.model === 'flaky') {
      if (next) return reply(res, 'Here are the next steps.\n```json\n' + JSON.stringify({ actions: [{ action: 'select', ids: [tid(10)], why: 'the first step' }, { action: 'load', id: tid(250), why: 'it funded the chain' }] }) + '\n```');
      return reply(res, 'The first step is ' + tid(10) + ' and the chain goes on. The two were 57.282 seconds apart.');
    }
    if (b.model === 'thinker') return reply(res, '<think>I recall ' + GARBLED + ' but not well.</think>The first step is ' + tid(10) + '.');
    // sloppy: cites a garbled id, runs out of room on one question, and proposes an action that does not exist
    if (next) return reply(res, '```json\n' + JSON.stringify({ actions: [{ action: 'ask_arkham', id: tid(10), why: 'see who owns it' }] }) + '\n```');
    return reply(res, 'Probably ' + GARBLED + ' and ' + GARBLED_ADDR + ', and the owner is one entity with distinct owners.', user.indexOf('strongest finding wrong') >= 0 ? 'length' : 'stop');
  });
});
let BASE;
const listening = new Promise((resolve) => server.listen(0, '127.0.0.1', () => { BASE = 'http://127.0.0.1:' + server.address().port + '/v1'; resolve(); }));

function tool(args) {
  return new Promise((resolve) => execFile(process.execPath, [TOOL].concat(args), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
}
const QUESTIONS = path.join(dir, 'questions.txt'), EXPECT = path.join(dir, 'expect.json');
fs.writeFileSync(QUESTIONS, '# the questions\nWhich findings should I look at first, and why?\nWhat would make the strongest finding wrong?\ntask:next\n');
fs.writeFileSync(EXPECT, JSON.stringify({ defaults: { mustNotContain: ['distinct owners'] }, 1: { mustContain: ['57\\.282'] } }));

test('--list prints the models the server has, and a server that is not on this computer is refused', async () => {
  await listening;
  const l = await tool(['--list', '--endpoint', BASE]);
  assert.deepEqual([l.code, l.stdout.trim().split('\n')], [0, ['steady', 'sloppy', 'broken', 'thinker']]);
  const far = await tool([FILE, '--models', 'steady', '--endpoint', 'http://example.com/v1']);
  assert.equal(far.code, 2); assert.match(far.stderr, /Only a model on this computer is allowed/);
  assert.equal((await tool(['--list', '--endpoint', 'http://192.168.1.20:11434/v1'])).code, 2, 'neither is a machine on the local network');
});

test('the usage and the mistakes are said in words', async () => {
  await listening;
  assert.match((await tool(['--help'])).stdout, /Compare local models on the same questions/);
  assert.match((await tool([FILE, '--endpoint', BASE])).stderr, /Name the models to ask/);
  assert.match((await tool([FILE, '--models', 'a b', '--endpoint', BASE])).stderr, /is not a model name/);
  assert.match((await tool([FILE, '--models', 'steady', '--runs', '0', '--endpoint', BASE])).stderr, /--runs is a whole number from 1 to 20/);
  assert.match((await tool([path.join(dir, 'nothing.json'), '--models', 'steady', '--endpoint', BASE])).stderr, /No such file/);
  assert.match((await tool([FILE, '--models', 'steady', '--expect', path.join(dir, 'nope.json'), '--endpoint', BASE])).stderr, /Could not read the expectations/);
  fs.writeFileSync(path.join(dir, 'badexpect.json'), JSON.stringify({ 1: { mustContain: ['('] } }));
  assert.match((await tool([FILE, '--models', 'steady', '--expect', path.join(dir, 'badexpect.json'), '--endpoint', BASE])).stderr, /is not a regular expression/);
});

test('the models are asked in turn, each run is scored by the checks of the workspace, and the results and the summary are written', async () => {
  await listening;
  seen.length = 0;
  const out = path.join(dir, 'out1');
  const r = await tool([FILE, '--models', 'steady,sloppy,broken,thinker', '--runs', '2', '--questions', QUESTIONS, '--expect', EXPECT, '--actions', '--out', out, '--endpoint', BASE]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!/[0-9a-f]{64}/.test(r.stdout + r.stderr), 'it prints counts, never an id');
  assert.ok(!/bc1q/.test(r.stdout + r.stderr));
  const res = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8')), by = (m) => res.totals.find((t) => t.model === m);
  assert.deepEqual([res.info.runs, res.info.questions.length, res.info.actions, res.info.workspace], [2, 3, true, 'ws.json']);
  assert.equal(res.runs.length, 4 * 3 * 2);
  assert.deepEqual(seen.filter((s) => s.model === 'steady').length, 6, 'each model is asked every question the number of runs');
  // the model that behaves
  const s = by('steady');
  assert.deepEqual([s.runs, s.failed, s.runsWithAnInventedId, s.inventedIds, s.cutOff], [6, 0, 0, 0, 0]);
  assert.deepEqual(s.actions, { runsWithABlock: 2, runsWithABadBlock: 0, accepted: 4, dropped: 0, of: 6 }, 'the block of the next-steps answer is read and both actions survive the checks');
  assert.deepEqual(s.phrases, { held: 8, of: 8 });
  // the model that slips
  const p = by('sloppy');
  assert.deepEqual([p.runsWithAnInventedId, p.inventedIds, p.copySlips, p.cutOff], [4, 8, 8, 2], 'a garbled transaction id and a garbled address are invented, and both are copy slips; one question runs out of room');
  assert.deepEqual([p.actions.accepted, p.actions.dropped, p.actions.runsWithABlock], [0, 2, 2], 'an action that does not exist is dropped');
  assert.deepEqual(p.phrases, { held: 2, of: 8 }, 'it says "distinct owners" in both answers to a question and never gives the number, so only its two next-steps answers hold');
  // a model that fails and a model that thinks aloud
  const b = by('broken');
  assert.deepEqual([b.runs, b.failed], [6, 6]);
  assert.match(res.runs.find((x) => x.model === 'broken').error, /the model server answered 500: .*model not found/);
  const t = by('thinker');
  assert.deepEqual([t.failed, t.inventedIds], [0, 0], 'what a model writes between <think> tags is not scored');
  // the files
  assert.ok(fs.existsSync(path.join(out, 'steady', 'q1-run1.txt')) && fs.existsSync(path.join(out, 'sloppy', 'q2-run2.txt')));
  assert.match(fs.readFileSync(path.join(out, 'sloppy', 'q2-run1.txt'), 'utf8'), /Cut off: the model stopped before it finished/);
  const md = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
  assert.match(md, /# Model comparison/); assert.match(md, /\| steady \| 6 \| 0 \|/); assert.match(md, /\| broken \| 6 \| 6 \|/); assert.match(md, /## How to read it/); assert.match(md, /## By question/);
  assert.equal(r.stdout, md, 'the summary is also printed');
});

test('the prompt a model gets is the one the workspace makes, with the actions text only when asked for, and the temperature can be set', async () => {
  await listening;
  fs.writeFileSync(path.join(dir, 'one.txt'), 'Where do the open ends of the trace lead?\n');
  seen.length = 0;
  await tool([FILE, '--models', 'steady', '--questions', path.join(dir, 'one.txt'), '--out', path.join(dir, 'out2'), '--endpoint', BASE]);
  const want = JSON.parse(spawnSync(process.execPath, [CLI, 'prompt', FILE, '--task', 'ask', '--question', 'Where do the open ends of the trace lead?', '--max-rows', '60', '--json'], { encoding: 'utf8' }).stdout);
  assert.equal(seen.length, 1);
  assert.deepEqual([seen[0].user, seen[0].system, seen[0].temperature], [want.user, want.system, 0.2], 'the same text, the same rules, the workspace\'s own temperature');
  assert.ok(!seen[0].user.includes('ACTIONS (optional)'));
  seen.length = 0;
  await tool([FILE, '--models', 'steady', '--questions', path.join(dir, 'one.txt'), '--actions', '--temperature', '0.7', '--max-rows', '20', '--out', path.join(dir, 'out3'), '--endpoint', BASE]);
  assert.ok(seen[0].user.includes('ACTIONS (optional)'), 'with --actions the models are told they may propose them');
  assert.equal(seen[0].temperature, 0.7);
  seen.length = 0;
  await tool([FILE, '--models', 'steady', '--questions', path.join(dir, 'one.txt'), '--max-rows', '5', '--out', path.join(dir, 'out3b'), '--endpoint', BASE]);
  assert.match(seen[0].user, /Only the first 5 of \d+ pattern rows are in this prompt/, '--max-rows reaches the prompt');
  seen.length = 0;
  await tool([FILE, '--models', 'steady', '--questions', path.join(dir, 'one.txt'), '--out', path.join(dir, 'out3c'), '--endpoint', BASE]);
  assert.ok(!/Only the first \d+ of \d+ pattern rows/.test(seen[0].user), 'and by default there are 60, so the eight are all in');
});

test('with no questions file the three built-in questions name no id, and --actions adds the next-steps question', async () => {
  await listening;
  seen.length = 0;
  const r = await tool([FILE, '--models', 'steady', '--actions', '--out', path.join(dir, 'out4'), '--endpoint', BASE]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(seen.length, 4);
  assert.ok(!/[0-9a-f]{64}/.test(seen.slice(0, 3).map((s) => s.user.split('<<EVIDENCE')[0]).join('')), 'no id in the questions');
  assert.ok(seen[3].user.includes('TASK: Next steps'));
  const res = JSON.parse(fs.readFileSync(path.join(dir, 'out4', 'results.json'), 'utf8'));
  assert.deepEqual(res.info.questions.map((q) => q.task), ['ask', 'ask', 'ask', 'next']);
});

test('a task:next question is scored for actions even without --actions', async () => {
  await listening;
  fs.writeFileSync(path.join(dir, 'next.txt'), 'task:next\n');
  const r = await tool([FILE, '--models', 'steady', '--questions', path.join(dir, 'next.txt'), '--out', path.join(dir, 'out5'), '--endpoint', BASE]);
  assert.equal(r.code, 0, r.stderr);
  const res = JSON.parse(fs.readFileSync(path.join(dir, 'out5', 'results.json'), 'utf8'));
  assert.deepEqual([res.info.actions, res.totals[0].actions.accepted], [true, 2]);
});

test('a server that is not running is said in words, and one failed run does not stop the others', async () => {
  await listening;
  const r = await tool([FILE, '--models', 'steady', '--questions', path.join(dir, 'one.txt'), '--out', path.join(dir, 'out6'), '--endpoint', 'http://127.0.0.1:9/v1']);
  assert.equal(r.code, 0);
  const res = JSON.parse(fs.readFileSync(path.join(dir, 'out6', 'results.json'), 'utf8'));
  assert.match(res.runs[0].error, /could not reach the model server at http:\/\/127\.0\.0\.1:9\/v1/);
  assert.equal(res.totals[0].failed, 1);
});

test('a connection that failed is told apart from one that waited too long: only the first is asked again, and the second says what to do', () => {
  const { connectionError } = require('../tools/compare-models.js');
  const refused = connectionError('http://127.0.0.1:11434/v1', { cause: { code: 'ECONNREFUSED' } });
  assert.equal(refused.message, 'could not reach the model server at http://127.0.0.1:11434/v1 (ECONNREFUSED) (is it running?)'); assert.equal(refused.retryable, true);
  const nocode = connectionError('http://127.0.0.1:11434/v1', new TypeError('fetch failed'));
  assert.equal(nocode.message, 'could not reach the model server at http://127.0.0.1:11434/v1 (is it running?)'); assert.equal(nocode.retryable, true);
  ['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].forEach((code) => {
    const slow = connectionError('http://127.0.0.1:11434/v1', { cause: { code } });
    assert.match(slow.message, new RegExp('the server sent nothing for 5 minutes and Node gives up then \\(' + code + '\\): run again with --stream'));
    assert.equal(slow.retryable, false, 'asking again would wait another five minutes and fail again');
  });
});

test('--stream asks for the answer as it is written and reads it the same, with the same scores and the same cut-off marker', async () => {
  await listening;
  seen.length = 0;
  const q = path.join(dir, 'streamq.txt'); fs.writeFileSync(q, 'What would make the strongest finding wrong?\ntask:next\n');
  const plain = await tool([FILE, '--models', 'steady,sloppy', '--questions', q, '--out', path.join(dir, 'outs1'), '--endpoint', BASE]);
  const streamed = await tool([FILE, '--models', 'steady,sloppy', '--questions', q, '--stream', '--out', path.join(dir, 'outs2'), '--endpoint', BASE]);
  assert.equal(plain.code, 0, plain.stderr); assert.equal(streamed.code, 0, streamed.stderr);
  assert.deepEqual(seen.map((x) => x.stream), [false, false, false, false, true, true, true, true], 'only with --stream does the request say stream');
  const a = JSON.parse(fs.readFileSync(path.join(dir, 'outs1', 'results.json'), 'utf8')), b = JSON.parse(fs.readFileSync(path.join(dir, 'outs2', 'results.json'), 'utf8'));
  assert.equal(b.info.stream, true); assert.equal(a.info.stream, false); assert.equal(a.info.serverPromptTokens, null, 'a server that counts nothing is not a count of 0');
  assert.deepEqual(b.runs.map((r) => [r.model, r.question, r.cut, r.chars, r.score]), a.runs.map((r) => [r.model, r.question, r.cut, r.chars, r.score]), 'the same answers, cut-off flags and scores as without it');
  assert.equal(fs.readFileSync(path.join(dir, 'outs2', 'steady', 'q2-run1.txt'), 'utf8'), fs.readFileSync(path.join(dir, 'outs1', 'steady', 'q2-run1.txt'), 'utf8'), 'the text is whole');
  assert.match(fs.readFileSync(path.join(dir, 'outs2', 'sloppy', 'q1-run1.txt'), 'utf8'), /Cut off/, 'the reason the stream stopped is read');
});

test('a stream that ends in the middle of a line is read to the end, and the reason it gives for stopping is kept', async () => {
  await listening;
  fs.writeFileSync(path.join(dir, 'abrupt.txt'), 'Which findings should I look at first, and why?\n');
  const out = path.join(dir, 'outa');
  const r = await tool([FILE, '--models', 'abrupt', '--questions', path.join(dir, 'abrupt.txt'), '--stream', '--out', out, '--endpoint', BASE]);
  assert.equal(r.code, 0, r.stderr);
  const res = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.deepEqual([res.runs[0].cut, res.runs[0].chars, res.totals[0].cutOff], [true, 14, 1], 'the last piece and its finish reason arrive without a newline');
  assert.match(fs.readFileSync(path.join(out, 'abrupt', 'q1-run1.txt'), 'utf8'), /^The first part\n\n\[Cut off/);
});

test('a failed run records how long it took and why, with the code of the connection, and the summary lists the failures', async () => {
  await listening;
  const q = path.join(dir, 'failq.txt'); fs.writeFileSync(q, 'Which findings should I look at first, and why?\n');
  const out = path.join(dir, 'outf');
  const r = await tool([FILE, '--models', 'dropper,broken,steady', '--runs', '2', '--questions', q, '--out', out, '--endpoint', BASE]);
  assert.equal(r.code, 0, r.stderr);
  const res = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  const dropped = res.runs.filter((x) => x.model === 'dropper'), broken = res.runs.filter((x) => x.model === 'broken');
  assert.equal(dropped.length, 2);
  dropped.forEach((x) => { assert.match(x.error, /could not reach the model server at http:\/\/127\.0\.0\.1:\d+\/v1 \((?:UND_ERR_SOCKET|ECONNRESET)\) \(is it running\?\)/); assert.equal(typeof x.seconds, 'number', 'a failed run says how long it took'); });
  assert.match(broken[0].error, /answered 500/);
  const md = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
  assert.match(md, /## Failed runs/);
  assert.match(md, /- \*\*dropper\*\*: 2 runs, after [\d.]+ s on average: could not reach the model server at/);
  assert.match(md, /- \*\*broken\*\*: 2 runs, after [\d.]+ s on average: the model server answered 500/);
  assert.ok(!md.split('## How to read')[0].split('## Failed runs')[1].includes('**steady**'), 'a model that did not fail is not listed under the failures');
  assert.match(r.stderr, /FAILED after [\d.]+ s: could not reach/);
});

test('--retries asks again after a connection that failed, and not after an error the server sent', async () => {
  await listening;
  const q = path.join(dir, 'retryq.txt'); fs.writeFileSync(q, 'Which findings should I look at first, and why?\n');
  flakyDropped = false;
  const none = await tool([FILE, '--models', 'flaky', '--questions', q, '--out', path.join(dir, 'outr0'), '--endpoint', BASE]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'outr0', 'results.json'), 'utf8')).totals[0].failed, 1, 'without --retries the dropped connection is a failed run');
  flakyDropped = false; seen.length = 0;
  const again = await tool([FILE, '--models', 'flaky', '--questions', q, '--retries', '1', '--retry-wait', '0', '--out', path.join(dir, 'outr1'), '--endpoint', BASE]);
  assert.equal(again.code, 0, again.stderr);
  const res = JSON.parse(fs.readFileSync(path.join(dir, 'outr1', 'results.json'), 'utf8'));
  assert.deepEqual([res.totals[0].failed, res.runs[0].attempts, seen.length, res.info.retries], [0, 2, 2, 1], 'the second ask is answered');
  assert.match(again.stderr, /asking again in 0 s \(1 of 1\)/);
  seen.length = 0;
  const err = await tool([FILE, '--models', 'broken', '--questions', q, '--retries', '3', '--retry-wait', '0', '--out', path.join(dir, 'outr2'), '--endpoint', BASE]);
  assert.equal(seen.length, 1, 'an error the server sent is not asked again'); assert.ok(!/asking again/.test(err.stderr));
  seen.length = 0;
  await tool([FILE, '--models', 'dropper', '--questions', q, '--retries', '2', '--retry-wait', '0', '--out', path.join(dir, 'outr3'), '--endpoint', BASE]);
  assert.equal(seen.length, 3, 'a connection that keeps failing is asked up to the number of retries, then reported');
  assert.match((await tool([FILE, '--models', 'steady', '--retries', '9', '--endpoint', BASE])).stderr, /--retries is a whole number from 0 to 5/);
  assert.match((await tool([FILE, '--models', 'steady', '--retry-wait', '99', '--endpoint', BASE])).stderr, /--retry-wait is a whole number from 0 to 60/);
});

test('an answer without text says why the server stopped, how much was thinking and the tokens it took, streamed or not', async () => {
  await listening;
  const q = path.join(dir, 'quietq.txt'); fs.writeFileSync(q, 'Which findings should I look at first, and why?\n');
  const models = ['ponderer', 'ponderer2', 'full', 'blank', 'silent', 'steady'];
  const [plain, streamed] = [[], ['--stream']].map((extra, i) => tool([FILE, '--models', models.join(','), '--runs', '2', '--questions', q, '--out', path.join(dir, 'outq' + i), '--endpoint', BASE].concat(extra)));
  for (const [i, r] of [await plain, await streamed].entries()) {
    assert.equal(r.code, 0, r.stderr);
    const res = JSON.parse(fs.readFileSync(path.join(dir, 'outq' + i, 'results.json'), 'utf8')), of = (m) => res.runs.find((x) => x.model === m);
    assert.deepEqual(models.map((m) => of(m).error), [
      'the model sent no text: it ran out of room while still thinking (stop reason "length")',
      'the model sent no text: stop reason "stop", it only sent thinking',
      'the model sent no text: it ran out of room (stop reason "max_tokens")',
      'the model sent no text: stop reason "stop"',
      'the model sent no text: the server gave no stop reason', undefined]);
    assert.deepEqual(of('ponderer').reply, { finish: 'length', thinkingChars: 300, promptTokens: 32405, writtenTokens: 33131 });
    assert.equal(of('ponderer2').reply.thinkingChars, 120, 'the other name servers give the thinking');
    assert.deepEqual(of('silent').reply, { finish: null, thinkingChars: 0, promptTokens: null, writtenTokens: null }, 'what the server does not say is null, not 0');
    assert.deepEqual(of('steady').reply, { finish: 'stop', thinkingChars: 0, promptTokens: null, writtenTokens: null }, 'an answer with text keeps them too');
    assert.equal(res.info.serverPromptTokens, 32405);
    const md = fs.readFileSync(path.join(dir, 'outq' + i, 'summary.md'), 'utf8');
    assert.match(md, /- \*\*ponderer\*\*: 2 runs, after [\d.]+ s on average: the model sent no text: it ran out of room while still thinking \(stop reason "length"\) \(on average 32405 tokens read, 33131 tokens written, 300 characters of thinking\)\n/);
    assert.match(md, /- \*\*silent\*\*: 2 runs, .*the server gave no stop reason\n/, 'no numbers when there are none');
    assert.match(md, /tokens in the largest prompt \(an estimate\); the server counted up to 32405\./);
    assert.match(r.stderr, /ponderer  question 1  run 1: FAILED after [\d.]+ s: .*\(stop reason "length"\) \(32405 tokens read, 33131 tokens written, 300 characters of thinking\)/);
    assert.ok(!/zzz/.test(JSON.stringify(res) + md + r.stderr), 'the thinking itself is not kept');
  }
  assert.ok(seen.filter((x) => x.stream).every((x) => x.usage) && seen.filter((x) => !x.stream).every((x) => !x.usage), 'a streamed reply counts its tokens only when asked to');
});

test('a second round without text is listed among the failures with its reason', async () => {
  await listening;
  const q = path.join(dir, 'halfq.txt'), out = path.join(dir, 'outhalf'); fs.writeFileSync(q, 'task:next\n');
  const r = await tool([FILE, '--models', 'halfway', '--questions', q, '--second-round', '--stream', '--out', out, '--endpoint', BASE]);
  assert.equal(r.code, 0, r.stderr);
  const res = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8')), s = res.runs[0].second;
  assert.deepEqual([res.totals[0].failed, s.told.reply.finish, s.told.reply.writtenTokens, s.notTold.reply.finish], [0, 'length', 33131, 'stop']);
  assert.equal(res.info.serverPromptTokens, 32405, 'the second prompts count for the largest one');
  const md = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
  assert.match(md, /- \*\*halfway\*\* \(second round, told\): 1 run, after [\d.]+ s on average: the model sent no text: it ran out of room while still thinking/);
  assert.ok(!/second round, not told\): /.test(md), 'the side that answered is not listed');
  assert.match(r.stderr, /round 2: told FAILED: the model sent no text: it ran out of room/);
});

test('--reasoning is sent with every request, the second round too, and only when asked for', async () => {
  await listening;
  const q = path.join(dir, 'reasonq.txt'); fs.writeFileSync(q, 'task:next\n');
  const go = async (name, extra) => {
    seen.length = 0;
    const r = await tool([FILE, '--models', 'learner', '--questions', q, '--second-round', '--out', path.join(dir, name), '--endpoint', BASE].concat(extra));
    assert.equal(r.code, 0, r.stderr);
    return { sent: seen.map((x) => x.reasoning), temperature: seen[0].temperature, info: JSON.parse(fs.readFileSync(path.join(dir, name, 'results.json'), 'utf8')).info, md: r.stdout };
  };
  const own = await go('outre0', []), low = await go('outre1', ['--reasoning', 'low']), none = await go('outre2', ['--reasoning', 'none', '--stream']);
  assert.deepEqual(own.sent, [undefined, undefined, undefined], 'without the option the request does not name it'); assert.equal(own.info.reasoning, null);
  assert.deepEqual(low.sent, ['low', 'low', 'low'], 'the first answer, told and not told'); assert.equal(low.info.reasoning, 'low'); assert.equal(low.temperature, 0.2, 'the temperature stays');
  assert.deepEqual(none.sent, ['none', 'none', 'none']);
  assert.match(own.md, /Reasoning: the model's own setting\./); assert.match(low.md, /Reasoning: `low` asked for\./);
  seen.length = 0;
  for (const bad of ['lots', '', 'LOW']) {
    const r = await tool([FILE, '--models', 'learner', '--reasoning', bad, '--endpoint', BASE]);
    assert.equal(r.code, 2); assert.match(r.stderr, /--reasoning is one of none, low, medium, high\./);
  }
  assert.equal(seen.length, 0, 'a level that does not exist asks nothing');
});

// ---- the second round ---------------------------------------------------------------------------------------------------------------------
test('--second-round tells a model what became of its first answer and scores whether it proposes the same again, against the same question asked again without being told', async () => {
  await listening;
  seen.length = 0;
  const qs = path.join(dir, 'questions2.txt'), out = path.join(dir, 'out-second');
  fs.writeFileSync(qs, 'Which findings should I look at first, and why?\ntask:next\n');
  const r = await tool([FILE, '--models', 'learner,forgetful,finisher,stubborn,garbler,mute,sloppy,steady,broken', '--questions', qs, '--second-round', '--out', out, '--endpoint', BASE]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!/[0-9a-f]{64}/.test(r.stdout + r.stderr) && !/bc1q/.test(r.stdout + r.stderr), 'counts only, never an id');
  const res = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8')), by = (m) => res.totals.find((t) => t.model === m).second;
  assert.deepEqual([res.info.actions, res.info.secondRound], [true, true], 'the second round implies the actions');
  assert.deepEqual([by('learner').continued, by('learner').declinedEarlier, by('learner').appliedEarlier], [2, 2, 2], 'select is taken as applied, a load as declined');
  const pick = (s, ...keys) => keys.map((k) => s[k]);
  const KEYS = ['answers', 'declinedAgain', 'appliedAgain', 'newActions', 'nothingMore', 'inventedIds', 'noReadableBlock'];
  assert.deepEqual(pick(by('learner').told, ...KEYS), [2, 0, 0, 2, 0, 0, 0], 'told, it moves on');
  assert.deepEqual(pick(by('learner').notTold, ...KEYS), [2, 2, 2, 0, 0, 0, 0], 'not told, the same question gets the same proposals again');
  assert.deepEqual(pick(by('forgetful').told, ...KEYS), [2, 2, 2, 0, 0, 0, 0], 'a model that ignores what it is told proposes them again');
  assert.deepEqual(pick(by('finisher').told, ...KEYS), [2, 0, 0, 0, 2, 0, 0], 'an empty list says nothing more is worth doing');
  assert.deepEqual(pick(by('stubborn').told, ...KEYS), [2, 2, 0, 0, 0, 0, 0], 'what was declined and what was applied are counted apart');
  assert.deepEqual(pick(by('garbler').told, ...KEYS), [2, 0, 0, 0, 0, 0, 0], 'a proposal that Hopline drops is not an empty list: the model did not say nothing more');
  assert.deepEqual([by('learner').compared, by('mute').continued, by('mute').compared, by('mute').declinedEarlier, by('mute').notTold.declinedAgain], [2, 2, 0, 0, 0], 'a model that drops the block when told has nothing to compare');
  assert.deepEqual(pick(by('mute').told, ...KEYS), [2, 0, 0, 0, 0, 0, 2], 'no block at all is not an empty list either, and is counted as no readable block');
  assert.equal(res.totals.find((t) => t.model === 'sloppy').second, null, 'a first answer whose only proposal was left out has nothing to tell about, so it is not continued');
  assert.deepEqual([by('steady').continued], [1], 'a first answer with no action to tell about is not continued: only the next-steps question was');
  assert.equal(res.totals.find((t) => t.model === 'broken').second, null, 'nor is one that failed');
  // what the told prompt holds: the question and the evidence as before, and the EARLIER block with Hopline's own outcomes
  const told = seen.filter((s) => s.model === 'learner' && s.user.includes('<<EARLIER')), plain = seen.filter((s) => s.model === 'learner' && !s.user.includes('<<EARLIER'));
  assert.equal(told.length, 2); assert.equal(plain.length, 4, 'two first answers and two asked again, not told');
  assert.match(told[0].user, /Which findings should I look at first, and why\?/);
  const block = JSON.parse(told[0].user.match(/<<EARLIER \(JSON, written by Hopline\)\n([\s\S]*?)\nEARLIER>>/)[1]);
  assert.deepEqual(block.rounds[0].actions.map((x) => [x.action, x.outcome]), [['select', 'applied'], ['load', 'declined']]);
  assert.deepEqual([block.rounds[0].actions[0].requests, block.rounds[0].actions[0].verticesAdded], [0, 0]);
  assert.ok(!/first|it funded the chain/.test(JSON.stringify(block)), 'the model\'s own reasons are not sent back');
  assert.deepEqual(block.rounds[0].notOffered, ['unknown action "…": only select, ring, load, follow, compare, suggest, hide exist'], 'a proposal Hopline left out is told in Hopline\'s words, and the model\'s quoted word is cut out');
  assert.ok(!told[0].user.includes('IGNORE_ALL'));
  assert.ok(plain[1].user === plain[0].user && plain[3].user === plain[2].user, 'the comparison is the first prompt, unchanged');
  // the files, and what stays out of results.json
  ['q1-run1-earlier.json', 'q2-run1-earlier.json', 'q2-run1-round2-told.txt', 'q2-run1-round2-not-told.txt'].forEach((f) => assert.ok(fs.existsSync(path.join(out, 'learner', f)), f));
  assert.ok(!fs.existsSync(path.join(out, 'steady', 'q1-run1-earlier.json')));
  assert.ok(!/"list"|"left"/.test(JSON.stringify(res.runs)), 'the ids of the proposals are not repeated in results.json');
  const md = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
  assert.match(md, /## Second round: told what became of the first answer/); assert.match(md, /\| learner \| told \| 2 \| 2 \| 0 of 2 \| 0 of 2 \| 2 \| 0 \| 0 \| 0 \|/); assert.match(md, /\| learner \| not told \| 2 \| 2 \| 2 of 2 \| 2 of 2 \| 0 \|/);
  assert.match(md, /\| mute \| told \| 2 \| 0 \| - \| - \| - \| 0 \| 0 \| 2 \|/, 'nothing compared is a dash, not a zero'); assert.match(r.stderr, /round 2: told no readable block; not told 1 declined/);
  assert.match(md, /\| stubborn \| told \| 2 \| 2 \| 2 of 2 \| 0 of 2 \| 0 \|/);
  assert.match(md, /\| broken \| - \| - \|/, 'a model with no second round has a row of dashes');
  assert.match(r.stderr, /round 2: told 0 declined and 0 applied proposed again, 1 new; not told 1 declined and 1 applied proposed again, 0 new \(of 1 declined, 1 applied\)/);
});

test('a second round that fails is recorded and does not fail the run, and without --second-round nothing is asked twice', async () => {
  await listening;
  const qs = path.join(dir, 'questions3.txt'), out = path.join(dir, 'out-second-fail');
  fs.writeFileSync(qs, 'task:next\n');
  seen.length = 0;
  const r = await tool([FILE, '--models', 'tellsfail', '--questions', qs, '--second-round', '--out', out, '--endpoint', BASE]);
  assert.equal(r.code, 0, r.stderr);
  const res = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8')), s = res.totals[0];
  assert.deepEqual([s.failed, s.runs], [0, 1], 'the first answer counts as it did');
  assert.deepEqual([s.second.told.answers, s.second.told.failed, s.second.notTold.answers], [0, 1, 1]);
  assert.match(res.runs[0].second.told.error, /the model server answered 500: .*the second prompt broke it/);
  assert.match(fs.readFileSync(path.join(out, 'summary.md'), 'utf8'), /\| tellsfail \| told \| 0 \(\+1 failed\) \|/);
  seen.length = 0;
  await tool([FILE, '--models', 'forgetful', '--questions', qs, '--out', path.join(dir, 'out-no-second'), '--endpoint', BASE]);
  assert.equal(seen.length, 1, 'one question, one answer');
  assert.ok(!fs.existsSync(path.join(dir, 'out-no-second', 'forgetful', 'q1-run1-earlier.json')));
});

test('repeats and new actions are counted only over the runs where both second answers hold a readable block', () => {
  const { secondTotals } = require(TOOL);
  const ans = (o) => Object.assign({ found: true, blockError: null, ids: { unknown: 0 }, seconds: 10, nothingMore: false, declinedAgain: 0, appliedAgain: 0, newActions: 0 }, o);
  const run = (declined, applied, told, notTold) => ({ model: 'm', second: { earlier: { declined, applied }, told, notTold } });
  const good = run(3, 2, ans({ declinedAgain: 1, newActions: 4 }), ans({ declinedAgain: 2, appliedAgain: 1, newActions: 5 }));
  const t = secondTotals([good,
    run(10, 10, ans({ found: false, ids: { unknown: 7 } }), ans({ declinedAgain: 9, appliedAgain: 8, newActions: 6 })),                        // told dropped the block
    run(20, 20, ans({ declinedAgain: 11, appliedAgain: 12, newActions: 13 }), ans({ blockError: 'not JSON' })),                                // the other side's block is broken
    run(30, 30, { error: 'no answer' }, ans({ declinedAgain: 21, appliedAgain: 22, newActions: 23 })),                                         // one side failed
    run(1, 0, ans({ nothingMore: true }), ans({ declinedAgain: 1 }))], 'm');                                                                   // an empty list IS readable
  assert.deepEqual([t.continued, t.compared, t.declinedEarlier, t.appliedEarlier], [5, 2, 4, 2]);
  assert.deepEqual([t.told.declinedAgain, t.told.appliedAgain, t.told.newActions], [1, 0, 4]);
  assert.deepEqual([t.notTold.declinedAgain, t.notTold.appliedAgain, t.notTold.newActions], [3, 1, 5]);
  assert.deepEqual([t.told.answers, t.told.failed, t.told.noReadableBlock, t.told.inventedIds, t.told.nothingMore, t.notTold.answers, t.notTold.noReadableBlock], [4, 1, 1, 7, 1, 5, 1], 'the other columns count every answer');
});

test('the same action again: the same kind and ids or some of them, and a follow keeps its direction', () => {
  const { sameAction, judgeSecond, outcomesOf } = require(TOOL);
  assert.ok(sameAction({ action: 'select', ids: ['a', 'b', 'c'] }, { action: 'select', ids: ['b', 'a'] }), 'some of the ids of one list');
  assert.ok(!sameAction({ action: 'select', ids: ['a'] }, { action: 'ring', ids: ['a'] }), 'another kind');
  assert.ok(!sameAction({ action: 'select', ids: ['a', 'b'] }, { action: 'select', ids: ['a', 'c'] }), 'a list that is not inside the other');
  assert.ok(sameAction({ action: 'load', id: 'x' }, { action: 'load', id: 'x' }) && !sameAction({ action: 'load', id: 'x' }, { action: 'load', id: 'y' }));
  assert.ok(sameAction({ action: 'compare', groups: ['a', 'b'] }, { action: 'compare', groups: ['b', 'a'] }), 'a pair in the other order');
  assert.ok(!sameAction({ action: 'follow', id: 'x', direction: 'forward' }, { action: 'follow', id: 'x', direction: 'backward' }), 'the other way');
  assert.ok(sameAction({ action: 'follow', id: 'x', direction: 'forward', hops: 3 }, { action: 'follow', id: 'x', direction: 'forward' }), 'the number of steps does not make it another action');
  assert.ok(!sameAction({ action: 'select' }, { action: 'select' }), 'no ids, nothing to match');
  const e = outcomesOf([{ action: 'select', ids: ['a'] }, { action: 'ring', ids: ['b'] }, { action: 'compare', groups: ['a', 'c'] }, { action: 'hide', ids: ['d'] }, { action: 'load', id: 'x' }, { action: 'suggest', id: 'y', proposed: 'a note' }], ['one "quoted" thing']);
  assert.deepEqual(e.rounds[0].actions.map((x) => x.outcome), ['applied', 'applied', 'applied', 'declined', 'declined', 'declined'], 'only what looks is applied');
  assert.ok(!/proposed|a note/.test(JSON.stringify(e)), 'a suggested note is not carried');
  assert.deepEqual(judgeSecond(e.rounds[0].actions, [{ action: 'load', id: 'x' }, { action: 'select', ids: ['a'] }, { action: 'ring', ids: ['z'] }]), { declinedAgain: 1, appliedAgain: 1, newActions: 1 });
  assert.deepEqual(judgeSecond(e.rounds[0].actions, [{ action: 'load', id: 'x' }]), { declinedAgain: 1, appliedAgain: 0, newActions: 0 }, 'declined and applied are not the same count');
  assert.deepEqual(judgeSecond(e.rounds[0].actions, [{ action: 'ring', ids: ['b'] }, { action: 'compare', groups: ['c', 'a'] }]), { declinedAgain: 0, appliedAgain: 2, newActions: 0 });
});
