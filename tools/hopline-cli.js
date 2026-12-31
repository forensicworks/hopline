#!/usr/bin/env node
/*
 * Hopline on the command line: the analysis of a saved workspace as JSON, with no browser and no network.
 *
 *   node tools/hopline-cli.js summary    workspace.json                    the evidence summary
 *   node tools/hopline-cli.js detections workspace.json [--kind peel] [--chain P-65a1]
 *   node tools/hopline-cli.js chains     workspace.json                    every possible peel chain, with its steps and payments
 *   node tools/hopline-cli.js focus      workspace.json <ref>              the facts about one transaction, wallet, peel chain (P-65a1) or cluster (C3)
 *   node tools/hopline-cli.js trace      workspace.json [--ref R]          how far the trail from the reference got: hand-offs and open ends
 *   node tools/hopline-cli.js handoffs   workspace.json [--ref R] [--csv]  where the trails meet a service wallet, as JSON or CSV (from every starting point, or from R)
 *   node tools/hopline-cli.js route      workspace.json --from A --to B    the route the money took from one wallet or transaction to another (exit code 1 if none)
 *   node tools/hopline-cli.js whatsnew   earlier.json later.json [--text|--csv]  what the later workspace holds that the earlier one did not: money moved from wallets that were already there, coins now spent, new payments, new wallets that hold coins
 *   node tools/hopline-cli.js sources    workspace.json <txid> [--ref R] [--depth N] [--text|--csv]   where the money that went into one transaction came from: from the starting point, may include it, looked at, not looked at yet
 *   node tools/hopline-cli.js facts      workspace.json [--md | --csv TABLE] [--since earlier.json] [--title T] [--by NAME] [--depth N]   the facts appendix: only what the data says, as JSON, as Markdown ending with its SHA-256, or one table as csv (timeline, movements, wallets, reconciliations)
 *   node tools/hopline-cli.js facts      --check appendix.md               whether the text of a facts appendix still has the hash it states (exit code 1 if not)
 *   node tools/hopline-cli.js prompt     workspace.json --task triage|narrative|explain|challenge|ask|next [--focus <ref>] [--question "..."] [--max-rows 60] [--actions] [--after earlier.json] [--json]
 *   node tools/hopline-cli.js check      workspace.json answer.txt         which ids an answer cites that are not in the evidence (exit code 1 if any)
 *   node tools/hopline-cli.js actions    workspace.json answer.txt         the actions in the answer's block, checked against the workspace and worded as the page words them (exit code 1 if there is no readable block)
 *
 * workspace.json is a file made by Export > JSON in the workspace (use - to read it from standard input; for check, answer.txt can be - too).
 * The reference (--ref, a wallet address or a transaction id) is the first starting point of the trace the file was saved from, or a wallet tagged THREAT.
 * Options: --known <file> (the wallet list to use; default is public/data/known-addresses.js), --packs <folder> (the packs the site ships that are on as shipped, the OFAC list;
 * default is public/packs), --with <id,id> (also use these shipped packs, e.g. ransomwhere), --no-packs, --no-known (no names from either), --generated <ISO time>, --compact, --with-peers (put the relay peers the first-seen look-ups recorded in the timing block; left out by default).
 * It reads files and prints; it never opens a connection. Exit codes: 0 done, 1 check found ids that are not in the evidence, 2 could not run.
 * The shape of the JSON is described in docs/interface.md.
 */
'use strict';
var fs = require('fs'), path = require('path');
var JS = path.join(__dirname, '..', 'public', 'js');
var IO = require(path.join(JS, 'hopline-io.js')), AN = require(path.join(JS, 'hopline-analysis.js')), DT = require(path.join(JS, 'hopline-detections.js')), AS = require(path.join(JS, 'hopline-assist.js'));
var LB = require(path.join(JS, 'hopline-labels.js')), PK = require(path.join(JS, 'hopline-packs.js')), RT = require(path.join(JS, 'hopline-route.js')), TM = require(path.join(JS, 'hopline-timing.js'));
var FC = require(path.join(JS, 'hopline-facts.js')), RM = require(path.join(JS, 'hopline-report-model.js')), nodeCrypto = require('crypto');
var MD = require(path.join(JS, 'hopline-model.js')), TG = require(path.join(JS, 'hopline-tags.js')), WN = require(path.join(JS, 'hopline-whatsnew.js')), XT = require(path.join(JS, 'hopline-external.js')), MN = require(path.join(JS, 'hopline-money.js')), SR = require(path.join(JS, 'hopline-sources.js'));

function fail(msg, code) { process.stderr.write('hopline: ' + msg + '\n'); process.exit(code || 2); }

function usage() {
  return [
    'Hopline on the command line (no browser, no network).',
    '',
    '  summary    <workspace.json>                       the evidence summary',
    '  detections <workspace.json> [--kind K] [--chain L]  every pattern found, oldest first (K: peel, consolidation, batch, coinjoin, round, swap, omni)',
    '  chains     <workspace.json>                       every possible peel chain with its steps and payments',
    '  focus      <workspace.json> <ref>                 one transaction id, address, peel chain name (P-65a1) or cluster name (C3)',
    '  facts      <workspace.json> [--md | --csv TABLE] [--since earlier.json] [--title T] [--by NAME] [--depth N]  the facts appendix: only what the data says, as JSON, Markdown with its SHA-256 or one table as csv (timeline, movements, wallets, reconciliations)',
    '  facts      --check <appendix.md>                  whether the text of a facts appendix still has the hash it states (exit code 1 if not)',
    '  prompt     <workspace.json> --task T [--focus ref] [--question Q] [--max-rows N] [--actions] [--after earlier.json] [--json]',
    '                                                     the text to give an assistant (T: triage, narrative, explain, challenge, ask, next; ask needs --question; --actions lets the model propose actions;',
    '                                                     --after: a file {"rounds":[{"actions":[{"action","id","outcome",...}],"notOffered":[...]}]} of what became of the actions proposed before, for the next round)',
    '  actions    <workspace.json> <answer.txt>          the actions in the answer\'s block, checked against the workspace and worded as the page words them (exit code 1 if there is no readable block)',
    '  check      <workspace.json> <answer.txt>          the ids an answer cites, and which are not in the evidence (exit code 1 if any)',
    '  trace      <workspace.json> [--ref R]             how far the trail from the reference got: service hand-offs and where it is still open',
    '  handoffs   <workspace.json> [--ref R] [--csv]     where the trail meets a service wallet or a wallet a sanctions or ransomware list names, as JSON or CSV',
    '  route      <workspace.json> --from A --to B       the route the money took from one wallet or transaction to another (exit code 1 if there is none)',
    '  whatsnew   <earlier.json> <later.json> [--text|--csv]  what the later workspace holds that the earlier one did not: money moved from wallets that were already there, coins now spent, new payments, new wallets that hold coins (JSON, readable text or CSV)',
    '  sources    <workspace.json> <txid> [--ref R] [--depth N] [--text|--csv]  where the money that went into one transaction came from: from the starting point, may include it, looked at, not looked at yet',
    '',
    'A file name of - reads standard input. Options: --known <file>, --packs <folder>, --with <id,id>, --no-packs, --no-known, --generated <ISO time>, --compact, --with-peers (relay peers in the timing block).',
    'For trace, handoffs and route a wallet is an address and a transaction a 64-character id; --ref defaults to the first starting point saved in the file (the hand-offs of trace and handoffs run from every starting point saved in the file unless --ref names one, and each row says which one: from).',
    'The workspace file is Export > JSON from the workspace. The JSON shapes are in docs/interface.md.'
  ].join('\n');
}

function parseArgs(argv) {
  var out = { _: [], flags: {} }, valued = { '--kind': 1, '--chain': 1, '--task': 1, '--focus': 1, '--question': 1, '--max-rows': 1, '--known': 1, '--packs': 1, '--with': 1, '--generated': 1, '--ref': 1, '--from': 1, '--to': 1, '--since': 1, '--title': 1, '--by': 1, '--depth': 1, '--after': 1 };
  for (var i = 0; i < argv.length; i++) {
    var a = argv[i];
    if (a === '-' || a.slice(0, 2) !== '--') { out._.push(a); continue; }
    if (valued[a]) { if (i + 1 >= argv.length) fail('Option ' + a + ' needs a value.'); out.flags[a.slice(2)] = argv[++i]; }
    else if (a === '--no-known' || a === '--no-packs' || a === '--compact' || a === '--json' || a === '--help' || a === '--csv' || a === '--text' || a === '--with-peers' || a === '--actions' || a === '--md' || a === '--check') out.flags[a.slice(2)] = true;
    else fail('Unknown option ' + a + '. Try: node tools/hopline-cli.js help');
  }
  return out;
}

function readText(file, what) {
  try { return file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8'); }
  catch (e) { fail('Could not read ' + what + ' "' + file + '": ' + (e && e.code === 'ENOENT' ? 'no such file.' : e.message)); }
}

/** The built-in wallet list is a data file ("window.HOPLINE_KNOWN = { ... };"); it is read as JSON, never run. */
function loadKnown(file) {
  var text = readText(file, 'wallet list'), at = text.indexOf('HOPLINE_KNOWN'), from = text.indexOf('{', at), to = text.lastIndexOf('}');
  if (at < 0 || from < 0 || to < from) fail('The wallet list "' + file + '" is not in the expected form (window.HOPLINE_KNOWN = { ... }).');
  try { return JSON.parse(text.slice(from, to + 1)); } catch (e) { fail('The wallet list "' + file + '" is not valid JSON inside: ' + e.message); }
}

/** The packs the site ships that are on as shipped (the OFAC list), and any named in `extra`: packs/index.js and each pack's file are data files, read as JSON and never run. [] when the folder has none. */
function loadPacks(dir, asked, extra) {
  var idx = path.join(dir, 'index.js');
  if (!fs.existsSync(idx)) { if (asked) fail('There is no pack list in "' + dir + '" (expected index.js).'); return []; }
  var text = readText(idx, 'pack list'), at = text.indexOf('HOPLINE_PACK_INDEX'), from = text.indexOf('[', at), to = text.lastIndexOf(']'), list;
  if (at < 0 || from < 0 || to < from) fail('The pack list "' + idx + '" is not in the expected form (window.HOPLINE_PACK_INDEX = [ ... ]).');
  try { list = PK.cleanIndex(JSON.parse(text.slice(from, to + 1))); } catch (e) { fail('The pack list "' + idx + '" is not valid JSON inside: ' + e.message); }
  extra.forEach(function (id) { if (!list.some(function (e) { return e.id === id; })) fail('No pack named "' + id + '" in "' + dir + '". Those there: ' + list.map(function (e) { return e.id; }).join(', ') + '.'); });
  return list.filter(function (e) { return e.defaultOn || extra.indexOf(e.id) >= 0; }).map(function (e) {
    var file = path.join(dir, e.file), t = readText(file, 'pack'), at2 = t.indexOf('"] = '), a = t.indexOf('{', at2), b = t.lastIndexOf('}'), r;
    if (at2 < 0 || a < 0 || b < a) fail('The pack "' + file + '" is not in the expected form.');
    try { r = LB.fromObject(JSON.parse(t.slice(a, b + 1)), e.name); } catch (err) { fail('The pack "' + file + '" cannot be read: ' + err.message); }
    return Object.assign({}, e, { enabled: true, loaded: true, entries: r.entries, sanctions: r.sanctions, asOf: r.asOf || e.asOf });
  });
}

function load(args) {
  var file = args._[1];
  if (!file) fail('Name the workspace file (or - for standard input).');
  var loaded;
  try { loaded = IO.fromJson(readText(file, 'workspace file')); } catch (e) { fail(e.message); }
  loaded.warnings.forEach(function (w) { process.stderr.write('hopline: warning: ' + w + '\n'); });
  var known = null;
  if (!args.flags['no-known']) {
    var kf = args.flags.known || path.join(__dirname, '..', 'public', 'data', 'known-addresses.js');
    if (args.flags.known || fs.existsSync(kf)) known = loadKnown(kf);
    var packs = args.flags['no-packs'] ? [] : loadPacks(args.flags.packs || path.join(__dirname, '..', 'public', 'packs'), !!args.flags.packs, String(args.flags.with || '').split(',').filter(Boolean));
    if (packs.length) known = LB.buildKnown(known || {}, packs);
  }
  var meta = {};
  (packs || []).forEach(function (p) { meta[p.name] = { source: p.source || '', licence: p.licence || '', attribution: p.attribution || '', asOf: p.asOf || '', sourceUrl: p.sourceUrl || '' }; });
  var raw = known ? function (a) { return Object.prototype.hasOwnProperty.call(known, a) ? known[a] : null; } : null;
  // a name from a list says which list, under which licence and from when: what the pack says about itself goes with the entry
  var knownFn = raw ? function (a) {
    var e = raw(a); if (!e) return null;
    var m = meta[e.pack] || {}, c = LB.claimsOf(e)[0] || {};
    var d = TG.disagreement(LB.claimsOf(e));
    return Object.assign({}, e, { licence: m.licence || '', attribution: m.attribution || '', asOf: c.asOf || m.asOf || '', url: e.url || m.sourceUrl || '', listsDisagree: d ? d.text : '' });
  } : null;
  var sources = raw ? { claims: function (a) { return LB.claimsOf(raw(a)); }, packs: meta, meta: { generator: 'Hopline command line' } } : null;
  var an = AN.analyse(loaded.graph, { known: function (a) { var n = loaded.graph.nodes.get('addr:' + a); return !!(n && (n.label || n.tag)) || !!(knownFn && knownFn(a)); } });
  return { graph: loaded.graph, an: an, known: knownFn, view: loaded.view, sources: sources };
}

/** One group of the sources result without its rows (they are listed once, with their status). */
function groupOut(g) { return { count: g.count, sats: g.sats, least: g.lo, most: g.hi, madeOnlyOfStartCoins: g.via }; }

/** --depth N: how many steps back the sources of a deposit are searched (0 to 100); undefined when it is not given, which is the default of HoplineSources. */
function depthFlag(args) {
  if (args.flags.depth == null) return undefined;
  var n = parseInt(args.flags.depth, 10);
  if (!(n >= 0 && n <= 100) || String(n) !== String(args.flags.depth).trim()) fail('--depth is a whole number from 0 to 100.');
  return n;
}

/** A wallet or a transaction named on the command line: an address, a 64-character id, or a vertex id (addr:... / tx:...). null when it is not in the workspace. */
function vertexOf(graph, ref) {
  if (typeof ref !== 'string' || !ref) return null;
  var tries = [ref, 'addr:' + ref, 'tx:' + ref];
  for (var i = 0; i < tries.length; i++) if (graph.nodes.has(tries[i])) return tries[i];
  return null;
}
/** What route, hand-off and open-end commands need: the coin index, the reference and the rules for service wallets and names. */
function trailOf(args, ctx, needRef) {
  var idx = RT.index(ctx.graph), ref = null;
  if (args.flags.ref) { ref = vertexOf(ctx.graph, args.flags.ref); if (!ref) fail('"' + args.flags.ref + '" is not in the workspace.'); }
  else ref = RT.referenceOf(ctx.graph, ctx.view, []);
  if (!ref && needRef) fail('There is no reference: name one with --ref (a wallet address or a transaction id). A workspace saved from a trace has its starting point.');
  var starts = args.flags.ref ? (ref ? [ref] : []) : RT.startsOf(ctx.graph, ctx.view, []);                // the hand-offs run from every starting point saved in the file unless --ref names one
  return { idx: idx, ref: ref, starts: starts, hub: function (id) { return RT.isHub(ctx.graph, ctx.known, id); }, name: function (id) { return RT.nameOf(ctx.graph, ctx.known, id); },
           listed: function (id) { return RT.listedName(ctx.graph, ctx.known, id); } };
}
function traceOf(args, ctx, needRef) {
  var t = trailOf(args, ctx, needRef);
  if (!t.ref) return null;
  var r = RT.trace(t.idx, t.ref, { starts: t.starts, hub: t.hub, name: t.name, listed: t.listed, stop: t.name });
  r.referenceName = t.name(t.ref) || ''; r.starts = t.starts || [];
  return r;
}
/** The trace with a `source` on each hand-off row, for the commands that print rows: what the lists say about the service wallet (a name of your own is not a list's claim). */
function traceWithSources(args, ctx, needRef) {
  var r = traceOf(args, ctx, needRef);
  if (r && r.handoffs) r.handoffs = IO.annotateHandoffs(r.handoffs, ctx.sources, ctx.graph);
  return r;
}

function print(args, value) {
  process.stdout.write(JSON.stringify(value, null, args.flags.compact ? 0 : 2) + '\n');
}

/** For each transaction, the starting points whose coins reached it (the cases of a canvas that holds several), or null with none. */
function timingTrails(args, ctx) {
  var t = trailOf(args, ctx, false), m = new Map();
  if (!t.starts || !t.starts.length) return null;
  t.starts.forEach(function (s) { RT.reach(t.idx, s, t.hub, RT.MAX_TXS).forEach(function (x) { var l = m.get(x); if (!l) m.set(x, l = []); if (l.indexOf(s) < 0) l.push(s); }); });
  return m;
}
/** The tags of a group's wallets: a group of VICTIM only is left out of the timing block. */
function timingRole(graph) {
  return function (key, g) {
    var tags = [];
    (g.cluster ? g.cluster.addrs : [key]).forEach(function (id) { var n = graph.nodes.get(id); if (n && n.tag && tags.indexOf(n.tag) < 0) tags.push(n.tag); });
    return tags.join(' ');
  };
}
/** What to call a signing group in the timing block: the tags and labels of its wallets. */
function timingLabel(graph) {
  return function (key, g) {
    var names = [];
    (g.cluster ? g.cluster.addrs : [key]).forEach(function (id) { var n = graph.nodes.get(id); if (n && (n.label || n.tag)) names.push(((n.tag || '') + ' ' + (n.label || '')).trim()); });
    return names.slice(0, 2).join(' / ');
  };
}

/** The money ledger from the starting points, as the page keeps it (a CoinJoin or a sweep carries no bracket); null without a starting point. */
function ledgerOf(ctx, t) {
  return t.starts && t.starts.length ? MN.where(ctx.graph, t.starts, { stop: t.name, through: true, mix: RM.mixedTx(ctx.an) }) : null;
}
/** Where the money of each deposit into a named service came from, for the evidence; null when there is none. */
function depositsOf(args, ctx, trace) {
  if (!trace || !trace.handoffs || !trace.handoffs.length) return null;
  var t = trailOf(args, ctx, false), ledger = ledgerOf(ctx, t);
  if (!ledger || !(ledger.received > 0 || ledger.coins > 0)) return null;
  return SR.forDeposits(ctx.graph, ledger, t.starts, trace.handoffs, { next: 3, name: function (id) { return t.name(id) || ''; } });
}

function summaryOf(args, ctx) {
  var generated = args.flags.generated || new Date().toISOString();
  var trace = traceOf(args, ctx, false);
  return AS.summary(ctx.graph, ctx.an, { generated: generated, known: ctx.known, trace: trace, deposits: depositsOf(args, ctx, trace), timing: TM.build(ctx.graph, ctx.an, { peers: !!args.flags['with-peers'], label: timingLabel(ctx.graph), role: timingRole(ctx.graph), trails: timingTrails(args, ctx) }) });
}

/** The SHA-256 of a text as hex, the way the facts module wants it (a promise, as in the browser). */
function sha256Hex(text) { return Promise.resolve(nodeCrypto.createHash('sha256').update(text, 'utf8').digest('hex')); }

/**
 * What the facts appendix is made of, from a saved workspace: the same model the page gives it for what is on screen, here for the whole file. The money, the payments of the victim, the
 * deposits and what is new are worked out with the same modules the page uses, from the same starting points.
 */
function factsModel(args, ctx) {
  var g = ctx.graph, json = JSON.parse(IO.toJson(g, {})), t = trailOf(args, ctx, false), starts = t.starts || [];
  var money = null, losses = null, sources = null, whatsNew = null, trace = null;
  var ledger = null;
  if (starts.length) {
    ledger = ledgerOf(ctx, t);
    if (ledger.received > 0 || ledger.coins > 0) {
      var place = function (b) { return { count: b.count, sats: b.sats }; };
      money = { received: ledger.received, coins: ledger.coins, resting: place(ledger.resting), unchecked: place(ledger.unchecked), movedOn: place(ledger.movedOn),
                named: place(ledger.named), mixed: { count: ledger.mixed.count, sats: ledger.mixed.sats, foreign: ledger.mixed.foreign }, gap: place(ledger.gap), sum: ledger.sum, off: ledger.off, closes: ledger.closes, truncated: ledger.truncated };
    }
  }
  var parties = RM.partiesOf(g.nodes, starts), victims = parties.victims, threats = parties.threats;                  // the page's own split into the two sides of a loss
  if (victims.length && threats.length) {
    var lr = require(path.join(JS, 'hopline-losses.js')).find(g, ctx.an, { victims: victims, threats: threats });
    if (lr.paid.length || lr.returned.length) losses = { paid: lr.paid, returned: lr.returned, paidCount: lr.paid.length, totalPaid: lr.totalPaid, totalReturned: lr.totalReturned, net: lr.net, mixed: lr.mixed };
  }
  if (starts.length) { trace = traceWithSources(args, ctx, false); if (trace && !trace.handoffs) trace = null; }
  if (ledger && trace && trace.handoffs && trace.handoffs.length) { try { sources = SR.forDeposits(g, ledger, starts, trace.handoffs, { depth: depthFlag(args), name: function (id) { return t.name(id) || ''; }, startName: function (id) { return t.name(id) || id.replace(/^(addr|tx):/, ''); } }); } catch (e) { sources = null; } }
  if (args.flags.since) {
    var earlier;
    try { earlier = IO.fromJson(readText(args.flags.since, 'earlier workspace file')); } catch (e) { fail(e.message); }
    var seen = function (n) { return XT.firstSeen(n.ext); };
    var label = earlier.exported != null ? 'the file made ' + new Date(earlier.exported).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'the earlier file';
    var snap = WN.snapshot(earlier.graph, { label: label, at: earlier.exported, firstSeen: seen });
    whatsNew = WN.forReport(WN.compare(snap, g, { name: function (id) { return t.name(id) || ''; }, hub: function (id) { return t.hub(id); }, firstSeen: seen, starts: starts }));
  }
  var gen = args.flags.generated ? Date.parse(args.flags.generated) : Date.now();
  return { title: String(args.flags.title || '').slice(0, 120) || 'Hopline investigation', preparedBy: String(args.flags.by || '').slice(0, 80), generated: isNaN(gen) ? Date.now() : gen, madeWith: 'Hopline command line',
           nodes: json.nodes, edges: json.edges, timeEvidence: XT.timeRows(json.nodes), known: ctx.known || function () { return null; },
           disagree: function (a) { var k = ctx.known ? ctx.known(a) : null; return k && k.listsDisagree ? k.listsDisagree : ''; }, nameBasis: function (n) { return IO.nameBasis(n, ctx.sources); },
           starts: starts.map(function (id) { return id.replace(/^(addr|tx):/, ''); }), money: money, losses: losses, trace: trace, sources: sources, whatsNew: whatsNew };
}

function main(argv) {
  var args = parseArgs(argv), cmd = args._[0];
  if (!cmd || cmd === 'help' || args.flags.help) { process.stdout.write(usage() + '\n'); return 0; }
  var ctx;
  if (cmd === 'summary') { ctx = load(args); print(args, summaryOf(args, ctx)); return 0; }
  if (cmd === 'detections') {
    if (args.flags.kind && DT.KINDS.indexOf(args.flags.kind) < 0) fail('--kind is one of ' + DT.KINDS.join(', ') + '.');
    ctx = load(args);
    print(args, DT.pick(summaryOf(args, ctx).detections, { kind: args.flags.kind, chain: args.flags.chain })); return 0;
  }
  if (cmd === 'chains') { ctx = load(args); print(args, summaryOf(args, ctx).chains); return 0; }
  if (cmd === 'focus') {
    ctx = load(args);
    if (!args._[2]) fail('Name what to look at: a transaction id, an address, a peel chain (P-65a1) or a cluster (C3).');
    var f = AS.focus(ctx.graph, ctx.an, args._[2], { known: ctx.known });
    if (!f) fail('"' + args._[2] + '" is not in the workspace.');
    print(args, f); return 0;
  }
  if (cmd === 'facts') {
    if (args.flags.check) {
      if (!args._[1]) fail('Name the appendix to check: facts --check appendix.md.');
      return FC.check(readText(args._[1], 'appendix'), sha256Hex).then(function (r) {
        if (r.ok) { process.stdout.write('OK: the text above the Integrity heading has the SHA-256 the appendix states (' + r.found + ').\n'); return 0; }
        process.stdout.write(r.stated ? 'NOT OK: the appendix states ' + r.stated + ' but the text above its Integrity heading has ' + r.found + '. The text was changed after it was made.\n' : 'NOT OK: there is no hash under an Integrity heading in this file.\n');
        return 1;
      });
    }
    if (args.flags.md && args.flags.csv) fail('Choose --md or --csv, not both.');
    if (args.flags.csv && FC.TABLES.indexOf(args._[2]) < 0) fail('Name the table: facts <workspace.json> --csv ' + FC.TABLES.join(' | ') + '.');
    ctx = load(args);
    var facts = FC.build(factsModel(args, ctx));
    if (args.flags.csv) { process.stdout.write(FC.csv(facts, args._[2])); return 0; }
    if (args.flags.md) return FC.seal(FC.markdown(facts), sha256Hex).then(function (text) { process.stdout.write(text); return 0; });
    print(args, facts);
    return 0;
  }
  if (cmd === 'prompt') {
    ctx = load(args);
    var task = args.flags.task; if (!task) fail('Say what the assistant should do: --task triage, narrative, explain, challenge, ask or next.');
    var focus = null;
    if (args.flags.focus) { focus = AS.focus(ctx.graph, ctx.an, args.flags.focus, { known: ctx.known }); if (!focus) fail('"' + args.flags.focus + '" is not in the workspace.'); }
    if (task === 'ask') {                                                          // the --focus item first, then whatever the question names that the workspace holds
      var asked = typeof args.flags.question === 'string' ? args.flags.question : '';
      if (!asked.trim()) fail('The ask task needs a question: --question "where did the money go?".');
      focus = AS.focusMany(ctx.graph, ctx.an, (args.flags.focus ? [args.flags.focus] : []).concat(AS.questionRefs(asked)), { known: ctx.known });
    }
    var rowsMax = args.flags['max-rows'] == null ? 60 : parseInt(args.flags['max-rows'], 10);
    if (!(rowsMax >= 1 && rowsMax <= 1000)) fail('--max-rows is a number from 1 to 1000.');
    var p;
    var after = null;
    if (args.flags.after) {
      if (!(task === 'next' || args.flags.actions === true)) fail('--after goes with --actions (or --task next): what became of earlier actions only means something when the model may propose actions.');
      try { after = JSON.parse(readText(args.flags.after, 'the earlier rounds')); } catch (e) { fail('The earlier rounds in "' + args.flags.after + '" are not valid JSON.'); }
      if (!AS.earlierOf(after)) fail('"' + args.flags.after + '" holds no round with an action that can be read: it needs {"rounds":[{"actions":[{"action":"load","id":"<id>","outcome":"applied"}]}]}.');
    }
    try { p = AS.prompt(summaryOf(args, ctx), task, { maxRows: rowsMax, focus: focus, question: args.flags.question, actions: args.flags.actions === true, after: after }); } catch (e) { fail(e.message); }
    if (args.flags.json) print(args, { task: p.task, system: p.system, user: p.user, tokens: p.tokens, shown: p.shown });
    else process.stdout.write(p.text + '\n');
    return 0;
  }
  if (cmd === 'actions') {
    ctx = load(args);
    if (!args._[2]) fail('Name the file with the assistant\'s answer (or - for standard input).');
    if (args._[1] === '-' && args._[2] === '-') fail('Only one of the two can be read from standard input.');
    var said = readText(args._[2], 'answer'), ids = AS.idSets(summaryOf(args, ctx), ctx.graph, null);
    var at = function (id) { return vertexOf(ctx.graph, id); };                    // the vertex of a transaction id or an address, or null
    var proposed = AS.validateActions(AS.parseActions(said), {
      evidence: ids.evidence, workspace: ids.workspace, loaded: function (id) { return !!at(id); },
      needsLoad: function (id) { var v = at(id), n = v && ctx.graph.nodes.get(v); return !n || (n.type === 'tx' ? !n.loaded : n.type === 'addr' ? !MD.historyRead(n) : false); },
      groupOf: function (id) { var v = at(id); return v ? TM.groupOf(ctx.graph, ctx.an, v) : null; } });
    print(args, proposed);
    return proposed.found && !proposed.error ? 0 : 1;
  }
  if (cmd === 'check') {
    ctx = load(args);
    if (!args._[2]) fail('Name the file with the assistant\'s answer (or - for standard input).');
    if (args._[1] === '-' && args._[2] === '-') fail('Only one of the two can be read from standard input.');
    var answer = readText(args._[2], 'answer'), sum = summaryOf(args, ctx);
    var focusFacts = args.flags.focus ? AS.focus(ctx.graph, ctx.an, args.flags.focus, { known: ctx.known }) : null;
    var res = AS.checkCitations(answer, AS.idSets(sum, ctx.graph, focusFacts));
    print(args, res);
    return res.ok ? 0 : 1;
  }
  if (cmd === 'trace') { ctx = load(args); print(args, traceWithSources(args, ctx, true)); return 0; }
  if (cmd === 'handoffs') {
    ctx = load(args);
    var rows = traceOf(args, ctx, true).handoffs;
    if (args.flags.csv) process.stdout.write(IO.handoffsCsv(rows, { sources: ctx.sources, graph: ctx.graph })); else print(args, IO.annotateHandoffs(rows, ctx.sources, ctx.graph));
    return 0;
  }
  if (cmd === 'whatsnew') {
    if (!args._[2]) fail('Name the earlier file and then the later one: whatsnew EARLIER.json LATER.json.');
    if (args._[1] === '-' && args._[2] === '-') fail('Only one of the two can be read from standard input.');
    if (args.flags.text && args.flags.csv) fail('Choose --text or --csv, not both.');
    var later = load({ _: [args._[0], args._[2]], flags: args.flags }), earlier;                  // the names, the service wallets and the starting points are those of the later file
    try { earlier = IO.fromJson(readText(args._[1], 'earlier workspace file')); } catch (e) { fail(e.message); }
    earlier.warnings.forEach(function (w) { process.stderr.write('hopline: warning: ' + w + '\n'); });
    var label = earlier.exported != null ? 'the file made ' + new Date(earlier.exported).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'the earlier file';      // never its name: a file name may identify a client
    var seen = function (n) { return XT.firstSeen(n.ext); };
    var snap = WN.snapshot(earlier.graph, { label: label, at: earlier.exported, firstSeen: seen });
    var diff = WN.compare(snap, later.graph, { name: function (id) { return RT.nameOf(later.graph, later.known, id) || ''; }, hub: function (id) { return RT.isHub(later.graph, later.known, id); }, firstSeen: seen,
                                               starts: RT.startsOf(later.graph, later.view, []) });
    if (args.flags.csv) process.stdout.write(WN.csv(diff));
    else if (args.flags.text) process.stdout.write(WN.text(diff).join('\n') + '\n');
    else print(args, Object.assign({}, diff, { lines: WN.text(diff) }));
    return 0;
  }
  if (cmd === 'route') {
    ctx = load(args);
    if (!args.flags.from || !args.flags.to) fail('Name both ends: --from <wallet or transaction> --to <wallet or transaction>.');
    var from = vertexOf(ctx.graph, args.flags.from), to = vertexOf(ctx.graph, args.flags.to), tr = trailOf(args, ctx, false);
    if (!from) fail('"' + args.flags.from + '" is not in the workspace.');
    if (!to) fail('"' + args.flags.to + '" is not in the workspace.');
    var route = RT.find(tr.idx, from, to, { hub: tr.hub });
    if (!route) { print(args, { route: null, from: from, to: to, message: 'No route in the loaded transactions: it only means none was found there, not that the money did not go that way.' }); return 1; }
    print(args, { route: { from: route.from, to: route.to, hops: route.hops, vertices: route.vertices, edges: route.edges, transactions: route.txs, firstTime: route.first, lastTime: route.last,
                           steps: route.steps.map(function (st) { return { txid: st.txid, time: st.time, inputs: st.nIn, outputs: st.nOut, coinSats: st.coinOut, mergesManyInputs: st.merges }; }),
                           acrossServiceWallets: route.viaHub, note: 'Each step is the transaction that spent the coin before it; it does not say who controls the wallets between.' } });
    return 0;
  }
  if (cmd === 'sources') {
    ctx = load(args);
    if (!args._[2]) fail('Name the transaction: sources <workspace.json> <txid>.');
    var sv = vertexOf(ctx.graph, args._[2]), stx = sv && ctx.graph.nodes.get(sv);
    if (!stx || stx.type !== 'tx') fail('"' + args._[2] + '" is not a transaction in the workspace.');
    var st = trailOf(args, ctx, false);
    if (!st.starts || !st.starts.length) fail('There is no starting point: name one with --ref (a wallet address or a transaction id). A workspace saved from a trace has its starting point.');
    var mixed = RM.mixedTx(ctx.an);
    var led = MN.where(ctx.graph, st.starts, { stop: st.name, through: true, mix: mixed });
    var res = SR.of(ctx.graph, stx.txid, { share: led.shareOf, name: function (id) { return st.name(id) || ''; }, depth: depthFlag(args) });
    if (!res) fail('The transaction ' + stx.txid + ' is not loaded in the workspace (or it is a coinbase): there are no inputs to sort.');
    if (args.flags.csv) { process.stdout.write(SR.csv(res)); return 0; }
    if (args.flags.text) { process.stdout.write(SR.text(res) + '\n'); return 0; }
    print(args, { transaction: res.txid, time: res.time, total: res.total, inputs: res.nIn, shown: res.shown, missing: res.missing, depth: res.depth, closes: res.closes,
                  groups: { trail: groupOut(res.trail), mixed: groupOut(res.mixed), looked: Object.assign(groupOut(res.looked), { loadedFurtherBackThanSearched: res.looked.deeper }), open: groupOut(res.open) }, names: res.names,
                  frontier: res.frontier, further: res.further, rows: res.inputs,
                  note: 'Not looked at yet says nothing about where those coins came from. "trail" is money the ledger followed from the starting point (or a coin made only of such coins past a wallet with a name: madeOnlyOfStartCoins); "mixed" may hold some of it (least to most); "looked" means the funding transaction is loaded and no coin of the starting point was found within the stated steps back; loadedFurtherBackThanSearched counts the looked-at inputs where loaded transactions lie further back than that (try a larger --depth).' });
    return 0;
  }
  fail('Unknown command "' + cmd + '". Try: node tools/hopline-cli.js help');
}

var done = main(process.argv.slice(2));
if (done && typeof done.then === 'function') done.then(function (code) { process.exitCode = code; }); else process.exitCode = done;
