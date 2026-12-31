#!/usr/bin/env node
/**
 * Compare local models on the same questions about one workspace, and score what they answer by code.
 *
 *   node tools/compare-models.js workspace.json --models gpt-oss:20b,llama3.1:8b [--runs 3] [--questions questions.txt] [--expect expect.json] [--actions] [--second-round] [--out folder]
 *   node tools/compare-models.js --list [--endpoint http://127.0.0.1:11434/v1]
 *
 * What it does: for each question it makes the prompt exactly as the workspace does (it runs tools/hopline-cli.js prompt), asks each model on this computer in turn, `--runs` times each,
 * and scores every answer with the same checks the page uses: the ids it cites against the evidence (tools/hopline-cli.js check), the block of actions it proposes (hopline-cli.js actions,
 * with --actions) and, when you give an --expect file, the phrases an answer must or must not contain. Then it writes the answers, results.json and summary.md to a folder.
 *
 * With --second-round each answer that proposed actions is followed by a scripted second round, as when a person presses "Ask for the next batch": the actions that only look (select, ring,
 * compare) are taken as applied and every other one as declined, the model is asked again and told that, and what it does is scored: does it propose again what was declined or applied,
 * does it invent an id, does it say that nothing more is worth doing. The same question asked again without being told is the comparison.
 *
 * Only a model on this computer is accepted (localhost, 127.0.0.1 or ::1), as in the workspace: nothing about a wallet is sent to another machine. It prints no id, only counts; the answers
 * (which may hold your real ids) are written to the --out folder, which by default sits next to the workspace file, so keep that folder out of any repository.
 * Needs Node.js 18 or newer. Exit codes: 0 done (some runs may have failed: they are counted), 2 it could not run.
 */
'use strict';
var fs = require('fs'), path = require('path'), cp = require('child_process');
var AS = require(path.join(__dirname, '..', 'public', 'js', 'hopline-assist.js'));
var CLI = path.join(__dirname, 'hopline-cli.js');
var DEFAULT_ENDPOINT = 'http://127.0.0.1:11434/v1';
var BUILT_IN = [                                                         // questions that name no id, so they fit any workspace
  { task: 'ask', question: 'Which findings should I look at first, and why?' },
  { task: 'ask', question: 'What would make the strongest finding wrong?' },
  { task: 'ask', question: 'Where do the open ends of the trace lead, and what is still missing?' }
];

function fail(msg, code) { process.stderr.write('compare-models: ' + msg + '\n'); process.exit(code || 2); }
function note(msg) { process.stderr.write(msg + '\n'); }

function usage() {
  return [
    'Compare local models on the same questions about one workspace, and score what they answer.',
    '',
    '  node tools/compare-models.js <workspace.json> --models a,b,c [options]',
    '  node tools/compare-models.js --list [--endpoint URL]            the models the server has',
    '',
    'Options:',
    '  --models a,b,c      the models to ask, in this order (names as the server lists them)',
    '  --runs N            ask each model each question N times (default 1; a 20B model varies between runs, so 3 or more says more)',
    '  --questions FILE    one question per line (a line "task:next" asks for the list of next steps); # starts a comment. Default: three questions that name no id',
    '  --expect FILE       JSON with phrases to look for: {"defaults":{"mustNotContain":["regex"]},"1":{"mustContain":["57\\\\.282"],"mustNotContain":[]}} (the keys are question numbers)',
    '  --actions           let the models propose actions (as the workspace setting does) and score the block they return; adds the next-steps question when there is no --questions file',
    '  --out FOLDER        where the answers, results.json and summary.md go (default: next to the workspace file)',
    '  --endpoint URL      the server (default ' + DEFAULT_ENDPOINT + '); only this computer is accepted',
    '  --max-rows N        pattern rows in the prompt (default 60, as in the workspace)',
    '  --timeout-min N     give up on one answer after N minutes (default 10)',
    '  --temperature X     the sampling temperature (default: the workspace\'s, 0.2)',
    '  --reasoning LEVEL   how much a thinking model may think: none, low, medium or high (default: not sent, the model\'s own setting). The server decides what a model makes of it',
    '  --second-round      after each answer that proposed actions, tell the model what became of them (select, ring and compare taken as applied, every other action as declined) and ask again;\n'
    + '                      the same question asked again, not told, is the comparison. Implies --actions. It makes up to three times as many requests.',
    '  --stream            ask for the answer as it is written: Node gives up on a server that sends nothing for 5 minutes, which a slow answer to a big prompt can do',
    '  --retries N         ask again, up to N times, when the connection to the server fails (refused, dropped); not for a timeout or an error the server sent (default 0)',
    '  --retry-wait S      seconds to wait before asking again (default 5)',
    '',
    'It prints counts only, never an id. The answers are written to --out: keep that folder out of any repository.'
  ].join('\n');
}

function parseArgs(argv) {
  var out = { _: [], flags: {} }, valued = { '--models': 1, '--endpoint': 1, '--questions': 1, '--expect': 1, '--runs': 1, '--out': 1, '--max-rows': 1, '--timeout-min': 1, '--temperature': 1, '--reasoning': 1, '--retries': 1, '--retry-wait': 1 };
  for (var i = 0; i < argv.length; i++) {
    var a = argv[i];
    if (a.slice(0, 2) !== '--') { out._.push(a); continue; }
    if (valued[a]) { if (i + 1 >= argv.length) fail('Option ' + a + ' needs a value.'); out.flags[a.slice(2)] = argv[++i]; }
    else if (a === '--actions' || a === '--list' || a === '--help' || a === '--stream' || a === '--second-round') out.flags[a.slice(2)] = true;
    else fail('Unknown option ' + a + '. Try: node tools/compare-models.js --help');
  }
  return out;
}
var REASONING = ['none', 'low', 'medium', 'high'];
function intFlag(args, name, def, min, max) {
  if (args.flags[name] == null) return def;
  var n = Number(args.flags[name]);
  if (!(Number.isInteger(n) && n >= min && n <= max)) fail('--' + name + ' is a whole number from ' + min + ' to ' + max + '.');
  return n;
}

/** What the CLI says (as JSON on its standard output) when given these arguments; `input` goes to its standard input. */
function cli(args, input) {
  var r = cp.spawnSync(process.execPath, [CLI].concat(args), { encoding: 'utf8', input: input, maxBuffer: 512 * 1024 * 1024 });
  if (r.error) throw r.error;
  return r;
}
function cliJson(args, input, what) {
  var r = cli(args, input), j;
  try { j = JSON.parse(r.stdout); } catch (e) { throw new Error(what + ' failed: ' + ((r.stderr || r.stdout || '').trim().slice(0, 200) || 'no output')); }
  return j;
}

function readQuestions(file, withActions) {
  if (!file) return BUILT_IN.concat(withActions ? [{ task: 'next' }] : []);
  var list = [];
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach(function (line) {
    line = line.trim();
    if (!line || line[0] === '#') return;
    if (/^task:\s*next$/i.test(line)) list.push({ task: 'next' }); else list.push({ task: 'ask', question: AS.cleanQuestion(line) });
  });
  if (!list.length) fail('No question in ' + file + '.');
  return list;
}
function readExpect(file) {
  if (!file) return {};
  var e;
  try { e = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { fail('Could not read the expectations in ' + file + ': ' + err.message); }
  Object.keys(e).forEach(function (k) {
    ['mustContain', 'mustNotContain'].forEach(function (kind) {
      (e[k] && e[k][kind] || []).forEach(function (p) { try { new RegExp(p, 'i'); } catch (err) { fail('"' + p + '" in the expectations is not a regular expression.'); } });
    });
  });
  return e;
}
function expectationsFor(expect, n) {
  var d = expect.defaults || {}, e = expect[String(n)] || {};
  return { mustContain: (d.mustContain || []).concat(e.mustContain || []), mustNotContain: (d.mustNotContain || []).concat(e.mustNotContain || []) };
}
function judge(ex, text) {
  var out = [];
  ex.mustContain.forEach(function (p) { out.push({ kind: 'mustContain', pattern: p, ok: new RegExp(p, 'i').test(text) }); });
  ex.mustNotContain.forEach(function (p) { out.push({ kind: 'mustNotContain', pattern: p, ok: !new RegExp(p, 'i').test(text) }); });
  return out;
}

/** Why a request that never got an answer failed, in words, with the code Node gives (a refused connection, a reset, Node's own wait of 5 minutes for a first byte). */
function connectionError(base, e) {
  var code = (e && e.cause && (e.cause.code || e.cause.name)) || '';
  var slow = code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT';
  var err = new Error(slow ? 'the server sent nothing for 5 minutes and Node gives up then (' + code + '): run again with --stream, which keeps the connection alive'
                           : 'could not reach the model server at ' + base + (code ? ' (' + code + ')' : '') + ' (is it running?)');
  err.retryable = !slow;                                                          // a refused or dropped connection may be a server busy loading a model; waiting 5 more minutes would only fail again
  return err;
}

/** A whole number of tokens as the server counted it, or null. */
function tokenCount(n) { return typeof n === 'number' && isFinite(n) && n >= 0 ? Math.round(n) : null; }
/** The thinking a server sends apart from the answer: `reasoning` (Ollama) or `reasoning_content` (llama.cpp, LM Studio). Only its length is kept. */
function thinkingOf(m) { return m && typeof m.reasoning_content === 'string' ? m.reasoning_content : m && typeof m.reasoning === 'string' ? m.reasoning : ''; }
/** What the server says about a reply besides its text: why it stopped, how much of it was thinking, and the tokens read and written (null where it does not say). */
function replyFacts(finish, thinkingChars, usage) {
  return { finish: typeof finish === 'string' && finish ? AS.plainText(finish, 40) : null, thinkingChars: thinkingChars, promptTokens: tokenCount(usage && usage.prompt_tokens), writtenTokens: tokenCount(usage && usage.completion_tokens) };
}
function ranOut(finish) { return finish === 'length' || finish === 'max_tokens'; }
/** The failure of a reply without text, with why in words. The numbers go in .reply, not in the message, so that runs that failed for the same reason are listed together. */
function noTextError(reply) {
  var why = ranOut(reply.finish) ? 'it ran out of room' + (reply.thinkingChars ? ' while still thinking' : '') + ' (stop reason "' + reply.finish + '")'
          : (reply.finish ? 'stop reason "' + reply.finish + '"' : 'the server gave no stop reason') + (reply.thinkingChars ? ', it only sent thinking' : '');
  var e = new Error('the model sent no text: ' + why);
  e.reply = reply;
  return e;
}

/** The text of a streamed reply (server-sent events, as the OpenAI chat format sends them). */
async function readStream(res) {
  var reader = res.body.getReader(), dec = new TextDecoder(), buf = '', text = '', finish = null, thinking = 0, usage = null;
  function line(l) {
    l = l.trim();
    if (l.indexOf('data:') !== 0) return;
    var d = l.slice(5).trim();
    if (!d || d === '[DONE]') return;
    var j; try { j = JSON.parse(d); } catch (e) { return; }
    if (j.error) throw new Error('the model server said: ' + AS.plainText(typeof j.error === 'string' ? j.error : j.error.message || 'an error', 200));
    if (j.usage) usage = j.usage;                                                  // comes in a last piece of its own, with no choices
    var c = j.choices && j.choices[0];
    if (!c) return;
    thinking += thinkingOf(c.delta).length;
    if (c.delta && typeof c.delta.content === 'string') text += c.delta.content;
    if (typeof c.finish_reason === 'string') finish = c.finish_reason;
  }
  for (;;) {
    var x = await reader.read();
    if (x.done) break;
    buf += dec.decode(x.value, { stream: true });
    var lines = buf.split('\n'); buf = lines.pop();
    lines.forEach(line);
  }
  buf += dec.decode(); if (buf) line(buf);
  var reply = replyFacts(finish, thinking, usage);
  if (!text.trim()) throw noTextError(reply);
  return { text: text, cut: ranOut(finish), reply: reply };
}

/** One question to one model. Resolves to { text, cut, reply } or rejects with a message in words (with .retryable on a connection that failed, and .reply on an answer without text). */
async function askModel(base, model, p, timeoutMs, temperature, stream, reasoning) {
  var req = AS.chatRequest({ base: base, model: model, system: p.system, user: p.user });
  if (temperature != null || stream || reasoning) {
    var b = JSON.parse(req.init.body);
    if (temperature != null) b.temperature = temperature;
    if (reasoning) b.reasoning_effort = reasoning;
    if (stream) { b.stream = true; b.stream_options = { include_usage: true }; }        // without it a streamed reply does not say how many tokens it took
    req.init.body = JSON.stringify(b);
  }
  var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, timeoutMs);
  req.init.signal = ctl.signal;
  try {
    var r = await fetch(req.url, req.init);
    if (!r.ok) throw new Error('the model server answered ' + r.status + ': ' + AS.plainText(await r.text(), 200));
    if (stream) return await readStream(r);
    var body = await r.text();
    var d = null; try { d = JSON.parse(body); } catch (e) { /* parseChat says it in words */ }
    var c = d && !d.error && d.choices && d.choices[0], reply = replyFacts(c && c.finish_reason, thinkingOf(c && c.message).length, d && d.usage);
    if (c && !(c.message && typeof c.message.content === 'string' && c.message.content.trim())) throw noTextError(reply);
    return { text: AS.parseChat(body), cut: ranOut(reply.finish), reply: reply };
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('no answer within ' + Math.round(timeoutMs / 60000) + ' minutes');
    if (e && e.name === 'TypeError') throw connectionError(base, e);
    throw e;
  } finally { clearTimeout(timer); }
}
function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

/** The ids an answer cites, the block of actions, and the phrases, scored with the CLI's own checks. */
function scoreAnswer(ws, text, withActions, ex) {
  var shown = text.replace(/<think>[\s\S]*?<\/think>/gi, '');                       // a model that writes its thinking in tags: only what follows counts
  var c = cliJson(['check', ws, '-'], shown, 'the id check'), s = { ids: {}, actions: null, expectations: judge(ex, shown) };
  var unknown = c.unknown.txids.length + c.unknown.addresses.length;
  s.ids = { cited: c.cited.txids.length + c.cited.addresses.length, unknown: unknown, copySlips: (c.near || []).length, badShortened: (c.abbreviated || []).filter(function (x) { return !x.id; }).length, uncitedAmounts: (c.uncited || []).length };
  if (withActions) {
    var a = cliJson(['actions', ws, '-'], shown, 'the actions check'), kinds = {};
    a.actions.forEach(function (x) { kinds[x.action] = (kinds[x.action] || 0) + 1; });
    s.actions = { found: !!a.found, error: a.error || null, accepted: a.actions.length, dropped: a.dropped.length, kinds: kinds, reasons: a.dropped.slice(0, 3).map(function (d) { return d.reason; }),
                  list: a.actions.map(function (x) { var o = { action: x.action }; ['ids', 'groups', 'id', 'direction', 'hops'].forEach(function (key) { if (x[key] != null) o[key] = x[key]; }); return o; }),
                  left: a.dropped.map(function (d) { return String(d.reason).replace(/"[^"]*"/g, '"…"'); }) };          // the proposals Hopline left out, as the page tells them: the model's quoted words cut out
  }
  return s;
}

// ---- the second round: what a model does when it is told what became of its first answer (the first slice of bounded runs, docs/assistant-bounded-runs.md) ----
// There is no canvas here, so the person is scripted: an action that only looks (select, ring, compare) is taken as applied, and it leaves the evidence as it is; every other action would ask the
// data source or change the canvas, and is taken as declined. The model is then asked the same question with the EARLIER block, and, as the comparison, the same question again without it.
var LOOKS = { select: 1, ring: 1, compare: 1 };
function idsOf(a) { return a.ids ? a.ids : a.groups ? a.groups : a.id ? [a.id] : []; }
/** The same action again: the same kind (and direction, for a follow) on the same ids, or on some of them. */
function sameAction(a, b) {
  if (a.action !== b.action || (a.action === 'follow' && a.direction !== b.direction)) return false;
  var x = idsOf(a), y = idsOf(b);
  if (!x.length || !y.length) return false;
  var small = x.length <= y.length ? x : y, big = small === x ? y : x;
  return small.every(function (id) { return big.indexOf(id) >= 0; });
}
/** The one round of outcomes the page would have recorded: the file for `prompt --after`. */
function outcomesOf(accepted, left) {
  var acts = accepted.map(function (a) {
    var o = { action: a.action, outcome: LOOKS[a.action] ? 'applied' : 'declined' };
    ['ids', 'groups', 'id', 'direction', 'hops'].forEach(function (key) { if (a[key] != null) o[key] = a[key]; });
    if (o.outcome === 'applied') { o.requests = 0; o.verticesAdded = 0; }
    return o;
  });
  return { rounds: [{ actions: acts, notOffered: left || [] }] };
}
/** How many of the earlier actions an answer proposes again, and how many of its proposals are new. */
function judgeSecond(earlier, proposed) {
  var declined = earlier.filter(function (e) { return e.outcome === 'declined'; }), applied = earlier.filter(function (e) { return e.outcome === 'applied'; });
  var again = function (list) { return list.filter(function (e) { return proposed.some(function (p) { return sameAction(e, p); }); }).length; };
  return { declinedAgain: again(declined), appliedAgain: again(applied), newActions: proposed.filter(function (p) { return !earlier.some(function (e) { return sameAction(e, p); }); }).length };
}
/** True when a second answer holds a block of actions Hopline could read (an empty list is one). Only then does "it did not propose that again" mean something. */
function readable(x) { return !!x && !x.error && !!x.found && !x.blockError; }
/** The totals of the second round for one model: over the runs in which the first answer proposed something to be told about. What is proposed again, and what is new, is
    counted only over the runs where BOTH second answers hold a readable block: an answer without one proposes nothing, which would read as "it listened". */
function secondTotals(runs, model) {
  var rs = runs.filter(function (r) { return r.model === model && r.second && r.second.earlier; });
  if (!rs.length) return null;
  var sum = function (xs) { return xs.reduce(function (a, b) { return a + b; }, 0); };
  var pairs = rs.filter(function (r) { return readable(r.second.told) && readable(r.second.notTold); });
  var side = function (key) {
    var both = pairs.map(function (r) { return r.second[key]; });
    var ok = rs.filter(function (r) { return r.second[key] && !r.second[key].error; }).map(function (r) { return r.second[key]; });
    return { answers: ok.length, failed: rs.length - ok.length, declinedAgain: sum(both.map(function (x) { return x.declinedAgain; })), appliedAgain: sum(both.map(function (x) { return x.appliedAgain; })),
             newActions: sum(both.map(function (x) { return x.newActions; })), nothingMore: ok.filter(function (x) { return x.nothingMore; }).length, inventedIds: sum(ok.map(function (x) { return x.ids.unknown; })),
             noReadableBlock: ok.filter(function (x) { return !readable(x); }).length, meanSeconds: r1(mean(ok.map(function (x) { return x.seconds; }))) };
  };
  return { continued: rs.length, compared: pairs.length, declinedEarlier: sum(pairs.map(function (r) { return r.second.earlier.declined; })), appliedEarlier: sum(pairs.map(function (r) { return r.second.earlier.applied; })), told: side('told'), notTold: side('notTold') };
}

function safeName(model) { return model.replace(/[^\w.\-]/g, '_'); }
function mean(xs) { return xs.length ? xs.reduce(function (a, b) { return a + b; }, 0) / xs.length : 0; }
function r1(x) { return Math.round(x * 10) / 10; }

/** The totals per model: how often it cited an id that is not there, how often its answer was cut off, how its actions fared, how many phrases held. */
function summarise(runs, models, withActions) {
  return models.map(function (m) {
    var rs = runs.filter(function (r) { return r.model === m; }), ok = rs.filter(function (r) { return !r.error; }), t = { model: m, runs: rs.length, failed: rs.length - ok.length };
    t.cutOff = ok.filter(function (r) { return r.cut; }).length;
    t.meanSeconds = r1(mean(ok.map(function (r) { return r.seconds; })));
    t.runsWithAnInventedId = ok.filter(function (r) { return r.score.ids.unknown > 0; }).length;
    t.inventedIds = ok.reduce(function (a, r) { return a + r.score.ids.unknown; }, 0);
    t.copySlips = ok.reduce(function (a, r) { return a + r.score.ids.copySlips; }, 0);
    t.runsCitingNothing = ok.filter(function (r) { return r.score.ids.cited === 0; }).length;
    var ex = [].concat.apply([], ok.map(function (r) { return r.score.expectations; }));
    t.phrases = ex.length ? { held: ex.filter(function (x) { return x.ok; }).length, of: ex.length } : null;
    if (withActions) {
      var withA = ok.filter(function (r) { return r.score.actions; });
      t.actions = { runsWithABlock: withA.filter(function (r) { return r.score.actions.found && !r.score.actions.error; }).length, runsWithABadBlock: withA.filter(function (r) { return r.score.actions.error; }).length,
                    accepted: withA.reduce(function (a, r) { return a + r.score.actions.accepted; }, 0), dropped: withA.reduce(function (a, r) { return a + r.score.actions.dropped; }, 0), of: withA.length };
    }
    return t;
  });
}

function table(rows, head) {
  var line = function (cells) { return '| ' + cells.join(' | ') + ' |'; };
  return [line(head), line(head.map(function () { return '---'; }))].concat(rows.map(line)).join('\n');
}
/** The means of what the server said about some replies, in words ('' when it said nothing). */
function replyWords(replies) {
  var words = [], avg = function (key) { var xs = replies.map(function (x) { return x && x[key]; }).filter(function (x) { return x != null; }); return xs.length ? Math.round(mean(xs)) : null; };
  var p = avg('promptTokens'), w = avg('writtenTokens'), t = avg('thinkingChars');
  if (p != null) words.push(p + ' tokens read');
  if (w != null) words.push(w + ' tokens written');
  if (t) words.push(t + ' characters of thinking');
  return words.length ? ' (' + (replies.length > 1 ? 'on average ' : '') + words.join(', ') + ')' : '';
}
/** The runs that failed, second rounds too, by model and reason, with how long they took before failing and what the server said about the reply. */
function failuresMarkdown(results) {
  var by = {}, order = [], all = [];
  results.forEach(function (r) {
    all.push({ model: r.model, where: '', error: r.error, seconds: r.seconds, reply: r.reply });
    [['told', 'told'], ['notTold', 'not told']].forEach(function (s) {
      var x = r.second && r.second[s[0]];
      if (x) all.push({ model: r.model, where: ' (second round, ' + s[1] + ')', error: x.error, seconds: x.seconds, reply: x.reply });
    });
  });
  all.filter(function (r) { return r.error; }).forEach(function (r) {
    var k = r.model + '\u0000' + r.where + '\u0000' + r.error;
    if (!by[k]) { by[k] = { model: r.model, where: r.where, error: r.error, n: 0, seconds: [], replies: [] }; order.push(k); }
    by[k].n++; by[k].seconds.push(r.seconds || 0); by[k].replies.push(r.reply);
  });
  if (!order.length) return '';
  return ['## Failed runs', ''].concat(order.map(function (k) {
    var f = by[k];
    return '- **' + f.model + '**' + f.where + ': ' + f.n + ' run' + (f.n === 1 ? '' : 's') + ', after ' + r1(mean(f.seconds)) + ' s on average: ' + f.error + replyWords(f.replies);
  })).concat(['']).join('\n') + '\n';
}

function summaryMarkdown(info, totals, perQuestion, failures) {
  var withActions = info.actions;
  var head = ['model', 'runs', 'failed', 'cut off', 'mean s', 'runs with an invented id', 'invented ids', 'copy slips', 'cited nothing'].concat(info.expect ? ['phrases held'] : []).concat(withActions ? ['runs with a block', 'bad block', 'actions accepted / dropped'] : []);
  var rows = totals.map(function (t) {
    return [t.model, t.runs, t.failed, t.cutOff, t.meanSeconds, t.runsWithAnInventedId + ' of ' + (t.runs - t.failed), t.inventedIds, t.copySlips, t.runsCitingNothing]
      .concat(info.expect ? [t.phrases ? t.phrases.held + ' of ' + t.phrases.of : '-'] : [])
      .concat(withActions ? [t.actions.runsWithABlock + ' of ' + t.actions.of, t.actions.runsWithABadBlock, t.actions.accepted + ' / ' + t.actions.dropped] : []);
  });
  var md = ['# Model comparison', '', 'Made ' + info.generated + ' with the workspace file `' + info.workspace + '`, ' + info.questions.length + ' questions, ' + info.runs + ' run' + (info.runs === 1 ? '' : 's') + ' each, ' + info.endpoint + '. Reasoning: ' + (info.reasoning ? '`' + info.reasoning + '` asked for' : 'the model\'s own setting') + '.',
            'About ' + info.promptTokens + ' tokens in the largest prompt (an estimate)' + (info.serverPromptTokens ? '; the server counted up to ' + info.serverPromptTokens : '') + '.', '', table(rows, head), '', failures || '',
            '## How to read it', '',
            '- **runs with an invented id**: an answer cited a transaction id or address that is not in the workspace (made up or garbled: the most serious slip in a forensic answer). **copy slips** are the ones one or two characters from a real id.',
            '- **cut off**: the model ran out of room before it finished (raise the context window of the server, or lower the pattern rows). A model that thinks can use up the room before it writes any answer: that is a failed run, and its reason says so when the server does.',
            '- **cited nothing**: an answer with no id to check is unsupported.',
            '- **phrases held**: how many of the checks you wrote in the expectations file held (a number that must appear, a claim that must not).',
            '- **runs with a block / bad block / accepted / dropped** (with --actions): whether the model returned a block of actions that Hopline could read, and how many of its proposals survived the checks.',
            '- A model varies from run to run: with one run a number is a sample, with three or more it says something. Compare models on the same workspace, the same questions and the same settings.', '',
            '## By question', ''];
  perQuestion.forEach(function (q) {
    md.push('**' + q.n + '. ' + (q.task === 'next' ? 'Next steps' : q.label) + '**', '');
    md.push(table(q.models.map(function (m) { return [m.model, m.runs, m.invented, m.phrases || '-'].concat(withActions ? [m.actions || '-'] : []); }), ['model', 'answers', 'invented ids', 'phrases held'].concat(withActions ? ['actions accepted / dropped'] : [])), '');
  });
  if (info.secondRound) {
    var sr = [];
    totals.forEach(function (t) {
      if (!t.second) { sr.push([t.model, '-', '-', '-', '-', '-', '-', '-', '-', '-', '-']); return; }
      [['told', t.second.told], ['not told', t.second.notTold]].forEach(function (x) {
        sr.push([t.model, x[0], x[1].answers + (x[1].failed ? ' (+' + x[1].failed + ' failed)' : ''), t.second.compared, t.second.compared ? x[1].declinedAgain + ' of ' + t.second.declinedEarlier : '-', t.second.compared ? x[1].appliedAgain + ' of ' + t.second.appliedEarlier : '-',
                 t.second.compared ? x[1].newActions : '-', x[1].nothingMore, x[1].inventedIds, x[1].noReadableBlock, x[1].meanSeconds]);
      });
    });
    md.push('', '## Second round: told what became of the first answer', '',
            'Each first answer that proposed actions was followed by a scripted person: the actions that only look (select, ring, compare) were taken as applied, every other one as declined, and the model was asked the same question again. **told** is that second prompt, with what became of each action; **not told** is the first prompt asked a second time, as the page would if it did not tell the model. ' +
            'The first answers behind these rows: ' + totals.map(function (t) { return t.model + ' ' + (t.second ? t.second.continued : 0); }).join(', ') + '.', '',
            table(sr, ['model', 'second prompt', 'answers', 'compared', 'declined actions proposed again', 'applied actions proposed again', 'new actions', 'said nothing more', 'invented ids', 'no readable block', 'mean s']), '',
            '- **compared**: the runs in which both second answers, told and not told, hold a block of actions Hopline could read. The next three columns count only those: an answer with no block proposes nothing, and that must not read as a model that listened. The other columns count every answer.',
            '- **proposed again**: out of the actions that were declined (or applied) in the first answers of the compared runs, how many the second answer proposed once more (the same kind on the same ids, or on some of them). A model that was told should propose fewer of them than the same model not told.',
            '- **new actions**: proposals that match none of the first answer. It says the model moved on, not that what it proposed is good: read the answers.',
            '- **said nothing more**: an empty list, which is how a model ends a run.',
            '- The person here is a script, not an investigator: applied rows add no vertex and ask for no request, so the evidence is the same in both second prompts. How a real investigator uses the checklist is not tested. With few runs a difference of one or two is a sample, not a finding.', '');
  }
  return md.join('\n') + '\n';
}

async function listModels(base) {
  var r;
  try { r = await fetch(base + '/models'); } catch (e) { fail('could not reach the model server at ' + base + ' (is it running?)'); }
  var body = await r.text();
  if (!r.ok) fail('the server answered ' + r.status + '.');
  var d; try { d = JSON.parse(body); } catch (e) { fail('the server did not send a list of models.'); }
  var names = (Array.isArray(d.data) ? d.data : Array.isArray(d.models) ? d.models : []).map(function (m) { return m && (m.id || m.name); }).filter(function (x) { return typeof x === 'string'; }).map(function (x) { return AS.plainText(x, 80); });
  names.forEach(function (n) { process.stdout.write(n + '\n'); });
  return 0;
}

async function main() {
  var args = parseArgs(process.argv.slice(2));
  if (args.flags.help || (!args._.length && !args.flags.list)) { process.stdout.write(usage() + '\n'); return 0; }
  var ep = AS.localEndpoint(args.flags.endpoint || DEFAULT_ENDPOINT);
  if (!ep.ok) fail(ep.error);
  if (args.flags.list) return listModels(ep.base);

  var ws = args._[0];
  if (!fs.existsSync(ws)) fail('No such file: ' + ws);
  var models = Array.from(new Set(String(args.flags.models || '').split(',').map(function (m) { return m.trim(); }).filter(Boolean)));
  if (!models.length) fail('Name the models to ask: --models gpt-oss:20b,llama3.1:8b (node tools/compare-models.js --list shows what the server has).');
  models.forEach(function (m) { if (!/^[\w.:\/@+\-]+$/.test(m)) fail('"' + m + '" is not a model name the workspace can send.'); });
  var runs = intFlag(args, 'runs', 1, 1, 20), maxRows = intFlag(args, 'max-rows', 60, 5, 400), timeoutMs = intFlag(args, 'timeout-min', 10, 1, 120) * 60000;
  var temperature = args.flags.temperature == null ? null : Number(args.flags.temperature);
  if (temperature != null && !(temperature >= 0 && temperature <= 2)) fail('--temperature is a number from 0 to 2.');
  var reasoning = args.flags.reasoning == null ? null : args.flags.reasoning;
  if (reasoning !== null && REASONING.indexOf(reasoning) < 0) fail('--reasoning is one of ' + REASONING.join(', ') + '.');
  var retries = intFlag(args, 'retries', 0, 0, 5), retryWait = intFlag(args, 'retry-wait', 5, 0, 60), stream = args.flags.stream === true;
  var secondRound = args.flags['second-round'] === true;
  var withActions = args.flags.actions === true || secondRound, questions = readQuestions(args.flags.questions, withActions), expect = readExpect(args.flags.expect);
  var anyActions = withActions || questions.some(function (q) { return q.task === 'next'; });                // the next-steps question carries the actions text whatever the flag says
  var out = args.flags.out || path.join(path.dirname(path.resolve(ws)), 'compare-models-' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 13));
  fs.mkdirSync(out, { recursive: true });

  // the prompts: the same for every model, made once by the command-line tool as the workspace would make them
  var prompts = questions.map(function (q, i) {
    var a = ['prompt', ws, '--task', q.task, '--max-rows', String(maxRows), '--json'].concat(q.task === 'ask' ? ['--question', q.question] : []).concat(withActions && q.task === 'ask' ? ['--actions'] : []);
    var r = cli(a);
    if (r.status !== 0) fail('Could not make the prompt for question ' + (i + 1) + ': ' + (r.stderr || '').trim().slice(0, 200));
    return JSON.parse(r.stdout);
  });
  var promptTokens = Math.max.apply(null, prompts.map(function (p) { return p.tokens; }));
  note('Asking ' + models.length + ' model' + (models.length === 1 ? '' : 's') + ' ' + questions.length + ' questions, ' + runs + ' run' + (runs === 1 ? '' : 's') + ' each (' + models.length * questions.length * runs + ' answers' + (secondRound ? ', and up to two more for each that proposes an action' : '') + '). About ' + promptTokens + ' tokens in the largest prompt.');
  note('The first answer of each model also loads it, so it is slower. Answers go to ' + out);

  /** One answer, asked again after a connection that failed (up to --retries). Resolves to { ans, attempts }. */
  async function askRetrying(model, p, label) {
    var ans, attempts = 0;
    for (;;) {
      attempts++;
      try { ans = await askModel(ep.base, model, p, timeoutMs, temperature, stream, reasoning); break; }
      catch (e) {
        if (!(e && e.retryable && attempts <= retries)) throw e;
        note('  ' + model + ' ' + label + ': ' + e.message + '; asking again in ' + retryWait + ' s (' + attempts + ' of ' + retries + ')');
        await sleep(retryWait * 1000);
      }
    }
    return { ans: ans, attempts: attempts };
  }
  /** The second round of one first answer: what became of its actions is written to a file for `prompt --after`, and the model is asked with it (told) and without it (not told). */
  async function secondRoundOf(model, qi, k, first) {
    var earlier = outcomesOf(first.list, first.left), cleaned = AS.earlierOf(earlier);
    if (!cleaned) return null;
    var acts = earlier.rounds[0].actions, base = path.join(out, safeName(model), 'q' + (qi + 1) + '-run' + k), q = questions[qi];
    fs.writeFileSync(base + '-earlier.json', JSON.stringify(earlier, null, 2));
    var rec2 = { earlier: { applied: acts.filter(function (x) { return x.outcome === 'applied'; }).length, declined: acts.filter(function (x) { return x.outcome === 'declined'; }).length } };
    var r = cli(['prompt', ws, '--task', q.task, '--max-rows', String(maxRows), '--json', '--actions', '--after', base + '-earlier.json'].concat(q.task === 'ask' ? ['--question', q.question] : []));
    var told = null;
    if (r.status === 0) told = JSON.parse(r.stdout); else rec2.told = { error: 'could not make the second prompt: ' + (r.stderr || '').trim().slice(0, 200) };
    var sides = [['told', told], ['notTold', prompts[qi]]];
    for (var si = 0; si < sides.length; si++) {
      var key = sides[si][0], p = sides[si][1];
      if (!p) continue;
      var t1 = Date.now(), one = {};
      try {
        var got = await askRetrying(model, p, 'question ' + (qi + 1) + ' run ' + k + ' round 2 (' + (key === 'told' ? 'told' : 'not told') + ')');
        one.seconds = r1((Date.now() - t1) / 1000); one.cut = got.ans.cut; one.reply = got.ans.reply;
        fs.writeFileSync(base + '-round2-' + (key === 'told' ? 'told' : 'not-told') + '.txt', got.ans.text + (got.ans.cut ? '\n\n[Cut off: the model stopped before it finished.]' : ''));
        var sc = scoreAnswer(ws, got.ans.text, true, { mustContain: [], mustNotContain: [] }), list = sc.actions.list;
        one.ids = sc.ids; one.found = sc.actions.found; one.blockError = sc.actions.error; one.accepted = sc.actions.accepted; one.dropped = sc.actions.dropped;
        one.nothingMore = sc.actions.found && !sc.actions.error && !sc.actions.accepted && !sc.actions.dropped;
        Object.assign(one, judgeSecond(acts, list));
      } catch (e) { one = { error: e && e.message ? e.message : String(e), seconds: r1((Date.now() - t1) / 1000) }; if (e && e.reply) one.reply = e.reply; }
      rec2[key] = one;
    }
    return rec2;
  }

  var results = [], total = models.length * questions.length * runs, done = 0;
  for (var mi = 0; mi < models.length; mi++) {
    var model = models[mi];
    fs.mkdirSync(path.join(out, safeName(model)), { recursive: true });
    for (var qi = 0; qi < questions.length; qi++) {
      for (var k = 1; k <= runs; k++) {
        var rec = { model: model, question: qi + 1, run: k }, t0 = Date.now();
        try {
          var got1 = await askRetrying(model, prompts[qi], 'question ' + (qi + 1) + ' run ' + k), ans = got1.ans, attempts = got1.attempts;
          if (attempts > 1) rec.attempts = attempts;
          rec.seconds = r1((Date.now() - t0) / 1000); rec.cut = ans.cut; rec.chars = ans.text.length; rec.reply = ans.reply;
          fs.writeFileSync(path.join(out, safeName(model), 'q' + (qi + 1) + '-run' + k + '.txt'), ans.text + (ans.cut ? '\n\n[Cut off: the model stopped before it finished.]' : ''));
          rec.score = scoreAnswer(ws, ans.text, withActions || questions[qi].task === 'next', expectationsFor(expect, qi + 1));
          var first = rec.score.actions ? { list: rec.score.actions.list, left: rec.score.actions.left } : null;
          if (rec.score.actions) { delete rec.score.actions.list; delete rec.score.actions.left; }              // the ids of the proposals stay out of results.json: the answers are in files of their own
          if (secondRound && first && first.list.length) { var s2 = await secondRoundOf(model, qi, k, first); if (s2) rec.second = s2; }
        } catch (e) { rec.error = e && e.message ? e.message : String(e); rec.seconds = r1((Date.now() - t0) / 1000); if (e && e.reply) rec.reply = e.reply; }
        results.push(rec); done++;
        note('[' + done + '/' + total + '] ' + model + '  question ' + (qi + 1) + '  run ' + k + ': ' + (rec.error ? 'FAILED after ' + rec.seconds + ' s: ' + rec.error + replyWords([rec.reply]) : rec.seconds + ' s, ' + rec.score.ids.unknown + ' invented id' + (rec.score.ids.unknown === 1 ? '' : 's') + (rec.cut ? ', cut off' : '')));
        if (rec.second && rec.second.earlier) note('    round 2: ' + ['told', 'notTold'].map(function (key) { var x = rec.second[key]; return (key === 'told' ? 'told ' : 'not told ') + (!x ? '-' : x.error ? 'FAILED: ' + x.error : !readable(x) ? 'no readable block' : x.declinedAgain + ' declined and ' + x.appliedAgain + ' applied proposed again, ' + x.newActions + ' new'); }).join('; ') + ' (of ' + rec.second.earlier.declined + ' declined, ' + rec.second.earlier.applied + ' applied)');
      }
    }
  }

  var counted = [].concat.apply([], results.map(function (r) { return [r, r.second && r.second.told, r.second && r.second.notTold]; })).map(function (x) { return (x && x.reply && x.reply.promptTokens) || 0; });
  var info = { generated: new Date().toISOString(), workspace: path.basename(ws), endpoint: ep.base, runs: runs, stream: stream, reasoning: reasoning, retries: retries, actions: anyActions, secondRound: secondRound, expect: !!args.flags.expect, promptTokens: promptTokens, serverPromptTokens: Math.max.apply(null, counted) || null,
               questions: questions.map(function (q, i) { return { n: i + 1, task: q.task, question: q.question || null }; }) };
  var totals = summarise(results, models, anyActions);
  if (secondRound) totals.forEach(function (t) { t.second = secondTotals(results, t.model); });
  var perQuestion = questions.map(function (q, i) {
    return { n: i + 1, task: q.task, label: q.question && q.question.length > 90 ? q.question.slice(0, 89) + '…' : q.question || '',
             models: models.map(function (m) {
               var rs = results.filter(function (r) { return r.model === m && r.question === i + 1 && !r.error; }), ex = [].concat.apply([], rs.map(function (r) { return r.score.expectations; }));
               return { model: m, runs: rs.length, invented: rs.reduce(function (a, r) { return a + r.score.ids.unknown; }, 0), phrases: ex.length ? ex.filter(function (x) { return x.ok; }).length + ' of ' + ex.length : '',
                        actions: rs.some(function (r) { return r.score.actions; }) ? rs.reduce(function (a, r) { return a + (r.score.actions ? r.score.actions.accepted : 0); }, 0) + ' / ' + rs.reduce(function (a, r) { return a + (r.score.actions ? r.score.actions.dropped : 0); }, 0) : '' };
             }) };
  });
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ info: info, totals: totals, runs: results }, null, 2));
  var md = summaryMarkdown(info, totals, perQuestion, failuresMarkdown(results));
  fs.writeFileSync(path.join(out, 'summary.md'), md);
  process.stdout.write(md);
  note('Written to ' + out);
  return 0;
}

if (require.main === module) main().then(function (code) { process.exitCode = code; }, function (e) { fail(e && e.message ? e.message : String(e)); });
module.exports = { connectionError: connectionError, sameAction: sameAction, judgeSecond: judgeSecond, secondTotals: secondTotals, outcomesOf: outcomesOf };                  // for the tests: the one failure that cannot be made to happen in a few seconds is Node's own five-minute wait
