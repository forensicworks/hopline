/*
 * Hopline workspace controller: wires the model, filters, layouts, data source, import/export and the renderer
 * to workspace.html. Everything that comes from the network or from a file reaches the page through
 * textContent / canvas drawing only, never as HTML.
 */
(function () {
  'use strict';

  var M = HoplineModel, S = HoplineStyle, F = HoplineFilter, L = HoplineLayout, A = HoplineApi, IO = HoplineIO, R = HoplineRender, NV = HoplineNav, AD = HoplineAddress, PR = HoplinePrice, ST = HoplineSteps, TG = HoplineTags, XT = HoplineExternal, TR = HoplineTrace, GR = HoplineGroup, AN = HoplineAnalysis, LB = HoplineLabels, OF = HoplineOfac, PK = HoplinePacks, FD = HoplineFind, DT = HoplineDetections, RT = HoplineRoute, AS = HoplineAssist, RP = HoplineReport, FC = HoplineFacts, WN = HoplineWhatsNew, balanceOf = M.balanceOf;
  var ID = M.ID, SH = HoplineShare, MF = HoplineManifest, TXT = HoplineText;
  var HB = HoplineHabitBase;                                                                 // how common a habit is on the chain: a sample of public blocks
  var PD = HoplinePeriods;                                                                   // the periods the analyst marked on the time line
  var KNOWN_BASE = window.HOPLINE_KNOWN || {};
  var KNOWN = Object.assign({}, KNOWN_BASE);              // the built-in list plus the label packs that are switched on, rebuilt in place by rebuildKnown()
  var SAMPLE = '0f58c9a7aee48bd72ffd929fd3ac80bf95db5be13a6493b2f954de9ae659710d';
  var SAVE_KEY = 'hopline.workspace.v1', PREF_KEY = 'hopline.prefs.v1', TOKEN_KEY = 'hopline.ext.token', PACKS_KEY = 'hopline.packs.v1', KEYS_KEY = 'hopline.keys.v1', REMOVED_KEY = 'hopline.claude.key';
  var ARRANGE = { columns: 1, flow: 1, timeline: 1, timeforce: 1, force: 1, timeamount: 1 }, TIME_ARR = { timeline: 1, timeforce: 1, timeamount: 1 }, DEFAULT_ARRANGE = 'columns';
  var HOSTED = !!(window.HOPLINE_CONFIG && window.HOPLINE_CONFIG.hosted);                 // a published copy: see public/config.js
  var LAYOUTS = { flow: 1, timeline: 1, force: 1, trace: 1 }, COLORS = { type: 1, age: 1, script: 1, balance: 1 }, SIZES = { auto: 1, area: 1, log: 1 }, SCALES = { compact: 1, proportional: 1 };

  function $(id) { return document.getElementById(id); }
  function el(tag, props, kids) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (props[k] === null || props[k] === undefined || props[k] === false) return;           // no attribute at all (setAttribute('disabled', null) would still disable)
      if (k === 'text') n.textContent = props[k];
      else if (k === 'class') n.className = props[k];
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), props[k]);
      else n.setAttribute(k, props[k]);
    });
    (kids || []).forEach(function (c) { if (c != null) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  var store = {
    get: function (k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; } },
    del: function (k) { try { window.localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  };
  // The project was called Orion before it was Hopline: move what an older version saved in this browser to the new names (once).
  ['workspace.v1', 'prefs.v1', 'ext.token', 'packs.v1'].forEach(function (k) {
    var old = store.get('orion.' + k);
    if (old == null) return;
    if (store.get('hopline.' + k) == null && !store.set('hopline.' + k, old)) return;
    store.del('orion.' + k);
  });
  function fmtInt(n) { return Number(n).toLocaleString('en-US'); }
  function num(v, lo, hi, dflt) { v = parseInt(v, 10); return isNaN(v) ? dflt : Math.max(lo, Math.min(hi, v)); }

  // ---- state ----------------------------------------------------------------------------------
  var state = {
    wsName: '', graph: new M.Graph(), layout: 'trace', colorBy: 'type', arrowDir: false, dirPalette: S.DEFAULT_DIRECTION, sizeBy: 'auto', timeScale: 'compact', filter: F.defaults(),
    keep: new Set(), pinned: new Map(), selected: new Set(), selectedEdge: null,
    source: 'clearnet', fallback: true, customBase: '', keys: {}, keyRemember: false, pace: { concurrency: 8, delayMs: 20 }, capTx: 25, capReq: 80, capPages: 2, showLabels: true, persist: !HOSTED,
    customPrices: 'server', focus: null, focusOn: true, hops: 2, nav: new NV(), histOk: false, scopeNodes: null,
    fiat: { currency: 'off', basis: 'each', show: 'both', ref: null }, books: {},
    rightTab: 'details', findTotal: 0, findForce: false, sideCollapsed: true, inspCollapsed: false, tbCollapsed: false, tbTxs: [], tbHover: null, tbGeom: null, edgeLabels: true, viaWallets: true, bundleEdges: true, hoverPreview: true,
    trace: emptyTrace(), vgroups: new Map(), vseq: 0, routeRef: null, routeFocus: null, openDir: 'next',
    undoLoads: [], redoLoads: [], redoSig: '', expandRange: null, periods: [], tbSuppress: false, analysis: { flags: true, change: true, clusters: true, kinds: { peel: true, consolidation: true, batch: true, coinjoin: true, round: true, swap: true, omni: true }, round: { minZeros: 4, minSats: 1000000 } }, assist: { endpoint: 'http://127.0.0.1:11434/v1', model: '', rows: 60, actions: false }, an: null, anSig: '', anGraph: null, packs: [], shipped: [], shippedChoices: {}, knownVersion: 0,
    hidden: new Set(), hideUndo: [], hideRedo: [], arrange: DEFAULT_ARRANGE, boxMode: false,
    stepMode: 'ask', stepSize: 5, shareMax: SH.DEFAULT_LIMIT, autoBalance: true, autoHistory: true, autoUpdate: false, autoTag: true, tagSeen: new Set(), arrowsInRange: true, chooseSort: 'big', groupRows: true, groupBy: 'party', dustSats: 10000, walletView: { dir: 'all', sort: 'new', who: 'any', unspent: false, more: 40, open: new Set(), groupMore: {}, ticked: new Set(), tickFor: null },
    auto: { dir: 'next', hops: 3, follow: 'all', maxTx: 40, maxReq: 150, perTx: 6, minSats: 0, stopLabel: true, stopMix: true },
    ext: { proxy: 'http://127.0.0.1:8787', token: '', remember: false, consented: {}, tick: {}, busy: false }, today: null, todayAt: 0, fiatError: '', priceClient: null,
    retired: { data: 0, price: 0, retried: 0, failed: 0 },
    busy: false, playMs: 90, layoutRes: null, client: null, explorer: null, tb: { min: null, max: null }, amountMax: 0, playTimer: null,
    log: []
  };
  var renderer = null, saveTimer = null, toastTimer = null, clearTimer = null;

  // ---- messages -------------------------------------------------------------------------------
  function log(msg, bad) {
    state.log.unshift({ msg: msg, bad: !!bad });
    state.log.length = Math.min(state.log.length, 60);
    var ul = $('logList'); ul.textContent = '';
    state.log.forEach(function (l) { ul.appendChild(el('li', { text: l.msg, 'class': l.bad ? 'bad' : '' })); });
    $('logCount').textContent = '(' + state.log.length + ')';
  }
  function toast(msg, bad, action, ms) {
    var t = $('toast'); t.textContent = msg; t.className = bad ? 'bad' : ''; t.hidden = false;
    if (action) t.appendChild(el('button', { type: 'button', text: action.text, onclick: function () { t.hidden = true; action.fn(); } }));
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, ms || (action ? 15000 : bad ? 9000 : 5000));
    log(msg, bad);
  }

  // ---- data source ----------------------------------------------------------------------------
  function sourceBase() { return A.sourceBase(state); }

  function retire(c, key) {
    if (!c) return;
    state.retired[key] += c.total.network; state.retired.retried += c.total.retried; state.retired.failed += c.total.failed;
  }

  /** Where fiat prices come from: the source itself when it is a mempool, otherwise mempool.space. null = nowhere to ask. */
  function priceBase() {
    var p = A.PRESETS[state.source] || A.PRESETS.custom;
    if (p.prices) return p.prices;
    if (state.customPrices === 'off') return null;
    if (state.customPrices === 'mempool') return A.PRESETS.clearnet.prices;                      // a plain Esplora has no price service: only the currency and the dates go to mempool.space
    return /^https?:\/\//i.test(state.customBase.trim()) ? state.customBase.trim() : null;
  }

  function makePriceClient() {
    retire(state.priceClient, 'price'); state.priceClient = null;
    var base = priceBase();
    if (!base) return;
    state.priceClient = new A.Client({ base: base, concurrency: 2, delayMs: 300, timeoutMs: state.source === 'tor' ? 120000 : 40000, retries: 2, auth: A.authFor(state) });
  }

  function updateReqStats() {
    var c = state.client, p = state.priceClient, r = state.retired;
    var data = r.data + (c ? c.total.network : 0), price = r.price + (p ? p.total.network : 0);
    var retried = r.retried + (c ? c.total.retried : 0) + (p ? p.total.retried : 0), failed = r.failed + (c ? c.total.failed : 0) + (p ? p.total.failed : 0);
    $('reqStats').textContent = 'Requests this session: ' + data + ' data' + (price ? ', ' + price + ' price' : '') + (retried ? ' · ' + retried + ' retried' : '') + (failed ? ' · ' + failed + ' failed' : '') + '.';
  }

  /** The other public server, when the backup option is on and this one has such a partner (never for Tor or your own server: those must not leave). */
  function backupPreset() { return A.backupFor(state); }
  var hostOf = A.hostOf;
  var SWITCH_WHY = { rate: 'is throttling (HTTP 429)', server: 'returned a server error', timeout: 'did not answer in time', network: 'could not be reached' };

  function makeClient() {
    retire(state.client, 'data');
    state.client = A.buildClient(state, {
      onSwitch: function (i) { toast(hostOf(i.from) + ' ' + (SWITCH_WHY[i.reason] || 'failed') + ': using ' + hostOf(i.to) + ' for about ' + i.seconds + ' seconds.'); },
      onRestore: function (i) { log(hostOf(i.base) + ' is answering again.'); },
      onRequest: function (path, c) { if (state.busy) $('progressText').textContent = $('progressText').dataset.title + ' — ' + c.network + ' request' + (c.network === 1 ? '' : 's'); }
    });
    state.explorer = new A.Explorer(state.client, state.graph);
    makePriceClient();
    if ($('reqStats')) updateReqStats();
  }

  function setGraph(g) { state.graph = g; state.explorer = new A.Explorer(state.client, g); state.layoutRes = null; state.tagSeen = new Set(g.nodes.keys()); }

  function explorerOrigin() {
    if (state.source === 'tor') return A.ONION.replace(/\/api$/, '');
    if (state.source === 'custom' && /^https?:\/\//i.test(state.customBase.trim())) return state.customBase.trim().replace(/\/(api\/?)?$/, '');
    return 'https://mempool.space';
  }

  var SOURCE_HINT = {
    clearnet: 'Requests go from your browser straight to mempool.space, which can see your IP address and what you look up. It publishes no rate limit; if it throttles you (HTTP 429) the page waits and retries.',
    blockstream: 'Blockstream\'s public Esplora API, same format as mempool.space, with no published limit either. It has no price API, so fiat prices still come from mempool.space (only the currency and the dates are sent there).',
    tor: 'Needs Tor Browser (it routes .onion addresses). In an ordinary browser this will not connect. Slower on purpose: 2 requests at a time, 0.8 s apart, 60 s timeout.',
    custom: 'Any Esplora-compatible API, for example your own mempool/electrs. The server must allow cross-origin requests (CORS).'
  };
  /** The keys are kept in this browser only when you ask for that, apart from everything else (never in the saved session, an export or a report). */
  function loadKeys() {
    try {
      var d = JSON.parse(store.get(KEYS_KEY) || '{}'), out = {};
      Object.keys(d || {}).forEach(function (id) { if (A.PRESETS[id]) { var k = A.cleanKey(d[id]); if (k) out[id] = k; } });
      state.keys = out;
    } catch (e) { state.keys = {}; }
  }
  function saveKeys() {
    if (state.keyRemember && Object.keys(state.keys).length) store.set(KEYS_KEY, JSON.stringify(state.keys)); else store.del(KEYS_KEY);
  }
  function keyUrlNote() {
    var b = state.customBase.trim();
    if (state.source !== 'custom' || !state.keys.custom) return '';
    if (/^http:\/\//i.test(b) && !/^http:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])([:/]|$)/i.test(b)) return ' This address is http, not https: anyone on the network between you and the server can read the key.';
    return '';
  }
  function applySourceUi() {
    $('source').value = state.source;
    var partner = state.source === 'clearnet' ? A.PRESETS.blockstream : state.source === 'blockstream' ? A.PRESETS.clearnet : null;
    $('fallbackRow').hidden = !partner; $('fallbackOn').checked = state.fallback;
    if (partner) $('fallbackName').textContent = hostOf(partner.base);
    $('customBase').hidden = state.source !== 'custom'; $('customPricesRow').hidden = state.source !== 'custom'; $('customPrices').value = state.customPrices;
    $('customBase').value = state.customBase;
    $('customAuthRow').hidden = state.source !== 'custom'; $('customPaceRow').hidden = state.source !== 'custom';
    var ck = state.keys.custom || { header: '', value: '' };
    $('srcKey').value = ck.value; $('srcKeyHeader').value = ck.header || ''; $('srcKeyRemember').checked = state.keyRemember;
    $('keyHint').textContent = 'Sent only to this server, never put in a web address, an export, a report or the saved session. A browser sends a key as a header, so your server has to allow that header from this page (CORS: Access-Control-Allow-Headers).' + keyUrlNote();
    $('paceConc').value = state.pace.concurrency; $('paceDelay').value = state.pace.delayMs; $('paceConcOut').textContent = state.pace.concurrency;
    $('sourceHint').textContent = SOURCE_HINT[state.source] + (backupPreset() ? ' If it keeps failing, ' + hostOf(backupPreset().base) + ' answers instead for about a minute (it then sees those look-ups too).' : '');
    $('testResult').textContent = ''; $('testResult').className = '';
  }
  function cleanFiat(f) { return PR.cleanFiat(f); }

  var AUTO_FOLLOW = { all: 1, largest: 1, change: 1, peel: 1 };
  function cleanAuto(a) {
    var d = { dir: 'next', hops: 3, follow: 'all', maxTx: 40, maxReq: 150, perTx: 6, minSats: 0, stopLabel: true, stopMix: true };
    if (!a || typeof a !== 'object') return d;
    if (a.dir === 'next' || a.dir === 'prev') d.dir = a.dir;
    if (AUTO_FOLLOW[a.follow] === 1) d.follow = a.follow;
    d.hops = num(a.hops, 1, 12, 3); d.maxTx = num(a.maxTx, 1, 500, 40); d.maxReq = num(a.maxReq, 1, 1000, 150); d.perTx = num(a.perTx, 1, 50, 6); d.minSats = num(a.minSats, 0, 2100000000000000, 0);
    d.stopLabel = a.stopLabel !== false; d.stopMix = a.stopMix !== false;
    return d;
  }
  function cleanAnalysis(a) {
    a = a && typeof a === 'object' ? a : {};
    var k = a.kinds && typeof a.kinds === 'object' ? a.kinds : {};
    var r = a.round && typeof a.round === 'object' ? a.round : {};
    return { flags: a.flags !== false, change: a.change !== false, clusters: a.clusters !== false, kinds: { peel: k.peel !== false, consolidation: k.consolidation !== false, batch: k.batch !== false, coinjoin: k.coinjoin !== false, round: k.round !== false, swap: k.swap !== false, omni: k.omni !== false },
             round: { minZeros: num(r.minZeros, 3, 6, 4), minSats: num(r.minSats, 1, 2100000000000000, 1000000) } };
  }

  function savePrefs() {
    store.set(PREF_KEY, JSON.stringify({ stepMode: state.stepMode, stepSize: state.stepSize, shareMax: state.shareMax, autoBalance: state.autoBalance, autoHistory: state.autoHistory, autoUpdate: state.autoUpdate, autoTag: state.autoTag, arrowsInRange: state.arrowsInRange, chooseSort: state.chooseSort, groupRows: state.groupRows, groupBy: state.groupBy, dustSats: state.dustSats, source: state.source, fallback: state.fallback, customBase: state.customBase, capTx: state.capTx, capReq: state.capReq, capPages: state.capPages, showLabels: state.showLabels, persist: state.persist, focusOn: state.focusOn, hops: state.hops, fiat: state.fiat, sideCollapsed: state.sideCollapsed, inspCollapsed: state.inspCollapsed, tbCollapsed: state.tbCollapsed, edgeLabels: state.edgeLabels, viaWallets: state.viaWallets, bundleEdges: state.bundleEdges, hoverPreview: state.hoverPreview, customPrices: state.customPrices, reportBy: ($('reportBy') && $('reportBy').value) || '', analysis: state.analysis, assist: state.assist, keyRemember: state.keyRemember, pace: state.pace, auto: state.auto, extProxy: state.ext.proxy, extRemember: state.ext.remember, shippedPacks: state.shippedChoices }));
  }
  function loadPrefs() {
    store.del(REMOVED_KEY);                                                              // the Claude option is gone: forget a key an earlier version kept in this browser
    var raw = store.get(PREF_KEY); if (!raw) return;
    try {
      var p = JSON.parse(raw);
      if (A.PRESETS[p.source]) state.source = p.source;
      state.fallback = p.fallback !== false;
      if (p.stepMode === 'ask' || p.stepMode === 'batch' || p.stepMode === 'all') state.stepMode = p.stepMode;
      state.stepSize = num(p.stepSize, 1, 50, 5); state.shareMax = SH.limitOf(p.shareMax); state.autoBalance = p.autoBalance !== false; state.autoHistory = p.autoHistory !== false; state.autoTag = p.autoTag !== false; state.autoUpdate = p.autoUpdate === true; state.arrowsInRange = p.arrowsInRange !== false;
      state.groupRows = p.groupRows !== false; state.groupBy = cleanGroupBy(p.groupBy); state.dustSats = num(p.dustSats, 0, 1000000000, 10000);
      if (p.chooseSort === 'big' || p.chooseSort === 'small' || p.chooseSort === 'new' || p.chooseSort === 'old' || p.chooseSort === 'known') state.chooseSort = p.chooseSort;
      if (typeof p.customBase === 'string') state.customBase = p.customBase.slice(0, 300);
      state.keyRemember = p.keyRemember === true; state.pace = A.cleanPace(p.pace); state.shippedChoices = PK.cleanChoices(p.shippedPacks);
      if (state.keyRemember) loadKeys();
      state.capTx = num(p.capTx, 1, 500, 25); state.capReq = num(p.capReq, 1, 1000, 80); state.capPages = num(p.capPages, 1, 20, 2);
      state.showLabels = p.showLabels !== false;
      state.persist = typeof p.persist === 'boolean' ? p.persist : !HOSTED;                  // on a published copy the session is kept only when the visitor ticks it
      state.focusOn = p.focusOn !== false; state.hops = num(p.hops, 1, 3, 2);
      state.fiat = cleanFiat(p.fiat);
      state.sideCollapsed = p.sideCollapsed !== false; state.inspCollapsed = p.inspCollapsed === true; state.tbCollapsed = p.tbCollapsed === true;
      state.edgeLabels = p.edgeLabels !== false; state.viaWallets = p.viaWallets !== false; state.bundleEdges = p.bundleEdges !== false; state.hoverPreview = p.hoverPreview !== false;
      state.analysis = cleanAnalysis(p.analysis); state.assist = cleanAssist(p.assist); state.auto = cleanAuto(p.auto);
      state.reportBy = typeof p.reportBy === 'string' ? LB.cleanText(p.reportBy, 80) : '';
      if (p.customPrices === 'server' || p.customPrices === 'mempool' || p.customPrices === 'off') state.customPrices = p.customPrices;
      if (typeof p.extProxy === 'string' && proxyUrlOk(p.extProxy)) state.ext.proxy = p.extProxy;
      state.ext.remember = p.extRemember === true;
      if (state.ext.remember) state.ext.token = store.get(TOKEN_KEY) || '';
    } catch (e) { /* ignore corrupt prefs */ }
  }

  // ---- running actions ------------------------------------------------------------------------
  function showProgress(title) {
    $('progressText').dataset.title = title; $('progressText').textContent = title + '…'; $('progress').hidden = false;
  }

  /** Runs fn() (resolving to an Explorer result) with a request cap and a cancel button, then reports. */
  function run(title, fn, o) {
    if (state.busy) { toast('Busy: wait for the current action or cancel it.', true); return Promise.resolve(null); }
    if (state.source === 'custom' && !/^https?:\/\//i.test(state.customBase.trim())) { toast('Enter the URL of your Esplora API first (https://… or http://…).', true); return Promise.resolve(null); }
    state.busy = true;
    var c = state.client; c.resume(); c.resetCount(); c.maxRequests = (o && o.maxRequests) || state.capReq;
    if (!(o && o.quiet)) showProgress(title);
    updateUndoLoad();
    var wasEmpty = state.graph.nodes.size === 0, snap = snapshotGraph(title), g0 = state.graph, n0 = g0.nodes.size, e0 = g0.edges.size, big = null, undo = null;
    if (o && o.before && snap && !snap.tooBig) {                                                         // the caller changed the focus before running: undo goes back to what it was
      if ('focus' in o.before) snap.focus = o.before.focus;
      if (o.before.dropKeep) snap.keep = snap.keep.filter(function (k) { return k !== o.before.dropKeep; });
    }
    return fn().then(function (r) {
      if (!r) return r;
      var grew = state.graph === g0 ? state.graph.nodes.size - n0 : 0;
      var same = state.graph === g0 && state.graph.nodes.size === n0 && state.graph.edges.size === e0, edited = same && o && o.changed ? o.changed(r) : null;          // o.changed: a change that adds nothing (a transaction confirmed) is still one to take back
      if (!(o && o.noUndo) && (!same || edited)) {                       // something was added or changed: remember how it was before
        pushUndoLoad(snap, same ? String(edited) : '+' + plural(Math.max(0, grew), 'vertex', 'vertices'));
        if (grew >= BIG_LOAD) big = { text: 'Undo load', fn: undoLoad };
        undo = big || (snap && !snap.tooBig ? { text: 'Undo load', fn: undoLoad } : null);       // the message offers it, for a few seconds (a big load: longer)
      }
      var capHit = (r.errors || []).some(function (e) { return /request cap/.test(e); });
      var msg = title + ': ' + (r.added ? '+' + r.added + ' vertices' : 'nothing new') + ', ' + r.requests + ' request' + (r.requests === 1 ? '' : 's') + '.';
      if (c.count.backup && c.backup) msg += ' ' + c.count.backup + ' of them went to ' + hostOf(c.backup.base) + '.';
      if (r.truncated) msg += ' Stopped at the per-expand limit; raise it under Expansion limits.';
      if (capHit) msg += ' Stopped at the request limit.';
      var errs = (r.errors || []).filter(function (e) { return !/request cap/.test(e); });
      if (errs.length) msg += ' ' + errs.length + ' request(s) failed: ' + errs[0] + (errs.length > 1 ? ' …' : '');
      if (big) msg += ' That is a lot: Undo load takes it back.';
      var note = o && (typeof o.note === 'function' ? o.note() : o.note);
      if (note) msg += ' ' + note;
      if (!(o && o.quiet) || errs.length || r.failed) toast(msg, !!errs.length || !!r.failed, undo, big ? 0 : 8000);
      return r;
    }).catch(function (e) {
      toast(title + ' failed: ' + (e && e.message ? e.message : e), true); return null;
    }).then(function (r) {
      state.busy = false; $('progress').hidden = true; updateReqStats(); updateUndoLoad();
      state.graph.refreshDerived();
      afterGraphChange({ fit: wasEmpty });
      scheduleSave();
      return r;
    });
  }

  // ---- undo for loads, imports and removals ----------------------------------------------------
  // Before anything that changes what is loaded, the graph is kept as text (compact), with what depends on it. "Undo load" puts it back.
  var UNDO_DEPTH = 10, UNDO_BUDGET = 30000000, BIG_LOAD = 150;
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function snapshotGraph(title) {
    var g = state.graph, text;
    try { text = JSON.stringify(g.toData()); } catch (e) { return { title: title, tooBig: true }; }
    if (text.length > UNDO_BUDGET) return { title: title, tooBig: true };
    return { title: title, graph: text, nodes: g.nodes.size, keep: Array.from(state.keep), focus: state.focus, trace: traceData(), traceUndo: clone(state.trace.undo || []), hidden: Array.from(state.hidden), hideUndo: clone(state.hideUndo) };
  }
  /** Keep a list of snapshots within the depth and the memory budget (the oldest go first). */
  function trimSnapshots(list) {
    while (list.length > UNDO_DEPTH) list.shift();
    var total = 0;
    for (var i = list.length - 1; i >= 0; i--) { total += (list[i].graph || '').length; if (total > UNDO_BUDGET) { list.splice(0, i + 1); break; } }
  }
  function pushUndoLoad(snap, info) {
    if (!snap) return;
    snap.info = info; state.undoLoads.push(snap); state.redoLoads = [];                         // a new change: what was undone can no longer be redone
    trimSnapshots(state.undoLoads);
    updateUndoLoad();
  }
  /** What a Redo would overwrite: the size of the graph and what you wrote on it. If it differs from the moment of the Undo, the Redo is dropped rather than lose that. */
  function graphSig() {
    var g = state.graph, marked = 0, chars = 0, flags = 0;
    g.nodes.forEach(function (n) { if (n.label || n.tag || n.note) { marked++; chars += String(n.label || '').length + String(n.tag || '').length + String(n.note || '').length; } if (n.noCluster) flags++; });
    return g.nodes.size + '/' + g.edges.size + '/' + marked + '/' + chars + '/' + flags;
  }
  function redoStillValid() {
    if (state.redoLoads.length && state.redoSig !== graphSig()) { state.redoLoads = []; updateUndoLoad(); }
  }
  function updateUndoLoad() {
    var b = $('btnUndoLoad'), top = state.undoLoads[state.undoLoads.length - 1];
    b.disabled = !top || state.busy; b.hidden = !top;                                          // nothing to take back: nothing in the bar
    b.textContent = '↶ Undo load' + (state.undoLoads.length > 1 ? ' (' + state.undoLoads.length + ')' : '');
    b.title = !top ? 'Nothing to undo: a load, an import or a removal can be taken back here'
      : top.tooBig ? 'Too large to undo (no copy was kept): ' + top.title
      : 'Undo: ' + top.title + (top.info ? ' (' + top.info + ')' : '') + ' — back to ' + plural(top.nodes, 'vertex', 'vertices');
    var rb = $('btnRedoLoad'), next = state.redoLoads[state.redoLoads.length - 1];
    rb.disabled = !next || state.busy; rb.hidden = !next;
    rb.title = !next ? 'Nothing to redo: Undo load can be taken back here, until you change something else'
      : 'Redo: ' + next.title + (next.info ? ' (' + next.info + ')' : '') + ' — ' + plural(next.nodes, 'vertex', 'vertices') + ' again';
    rb.setAttribute('aria-label', next ? 'Redo load: ' + next.title : 'Redo load');
    syncUpdateBtn();
  }
  /** Put a kept copy back: the graph, and what depends on it (what you kept, hid, focused and traced). Used by Undo and Redo. */
  function restoreSnapshot(s) {
    stopPlay(); $('tooltip').hidden = true;
    setGraph(M.Graph.fromData(JSON.parse(s.graph)));
    state.keep = new Set(s.keep); state.hidden = new Set(s.hidden); state.hideUndo = s.hideUndo; state.hideRedo = [];
    state.focus = s.focus && state.graph.nodes.has(s.focus) ? s.focus : null;
    if (s.trace && loadTraceData(s.trace)) { state.trace.undo = s.traceUndo; traceSanitize(); } else state.trace = emptyTrace();
    if (traceOn() && !state.trace.seed && state.graph.nodes.size) { state.layout = 'flow'; setSeg('layoutSeg', 'data-layout', 'flow'); document.body.classList.remove('trace-on'); updateScaleRow(); }
    state.selected = new Set(); state.selectedEdge = null; state.pinned = new Map();
    if (typeof s.wsName === 'string' && s.wsName && !state.wsName) setWsName(s.wsName);                // Undo clear brings the name back unless another was typed
    state.redoSig = graphSig();
    state.graph.refreshDerived(); afterGraphChange({ fit: true }); syncSelection(); updateNavUi(); updateTraceUi(); scheduleSave(); updateUndoLoad();
  }
  function undoLoad() {
    if (state.busy) { toast('Wait for the current action to finish, or press Cancel first.', true); return; }
    var s = state.undoLoads.pop();
    if (!s) return;
    if (s.tooBig) { toast('That change was too large to keep a copy of, so it cannot be undone. Remove the vertices you do not want instead.', true); updateUndoLoad(); return; }
    var now = snapshotGraph(s.title);                                                          // how it is now: what Redo puts back
    if (now && !now.tooBig) { now.title = s.title; now.info = s.info; state.redoLoads.push(now); trimSnapshots(state.redoLoads); } else state.redoLoads = [];
    restoreSnapshot(s);
    toast('Undid: ' + s.title + '. Back to ' + plural(s.nodes, 'vertex', 'vertices') + '.', false, state.redoLoads.length ? { text: 'Redo', fn: redoLoad } : null);
  }
  /** Put back what Undo load took away (as it was at that moment; Undo load brings the other way again). */
  function redoLoad() {
    if (state.busy) { toast('Wait for the current action to finish, or press Cancel first.', true); return; }
    redoStillValid();
    var r = state.redoLoads.pop();
    if (!r) { toast('Nothing to redo: you changed the workspace after undoing, and Redo would lose that.', true); return; }
    var now = snapshotGraph(r.title);
    if (now && !now.tooBig) { now.title = r.title; now.info = r.info; state.undoLoads.push(now); trimSnapshots(state.undoLoads); }
    restoreSnapshot(r);
    toast('Redid: ' + r.title + '. ' + plural(r.nodes, 'vertex', 'vertices') + ' again.', false, { text: 'Undo', fn: undoLoad });
  }

  function openQuery(raw, o) {
    o = o || {};
    if (!(raw || '').trim()) return;
    var parts = String(raw).trim().split(/[\s,;]+/).filter(Boolean);
    if (parts.length > 1) { addMany(parts, o, raw); return; }
    var q = A.checkQuery(raw);
    if (!q.ok) { toast(q.message, true); return; }
    if ($('q').value.trim() === String(raw).trim()) $('q').value = q.value;                                           // show what was actually looked up
    navigate(q.kind === 'tx' ? ID.tx(q.value) : ID.addr(q.value), { replaceTrace: !!o.replace });
  }

  var ADD_MAX = 10;
  /** Several transaction ids and addresses pasted into the box: each is checked and the good ones are added one after the other. */
  function addMany(parts, o, raw) {
    var seen = new Set(), ids = [], bad = [];
    parts.forEach(function (p) {
      var q = A.checkQuery(p);
      if (!q.ok) { bad.push(p); return; }
      var id = q.kind === 'tx' ? ID.tx(q.value) : ID.addr(q.value);
      if (!seen.has(id)) { seen.add(id); ids.push(id); }
    });
    var cut = Math.max(0, ids.length - ADD_MAX); ids = ids.slice(0, ADD_MAX);
    if (!ids.length) { toast(A.checkQuery(raw).message, true); return; }                  // nothing usable: say what a valid id looks like, as for a single entry
    var chain = Promise.resolve(), done = 0, failed = 0;
    ids.forEach(function (id, k) {
      chain = chain.then(function () { return navigate(id, { replaceTrace: !!o.replace && k === 0 }); }).then(function (ok) { if (ok !== false) done++; else failed++; });
    });
    chain.then(function () {
      $('q').value = '';
      toast('Added ' + plural(done, 'transaction or wallet', 'transactions and wallets') + (bad.length ? ' · not recognised: ' + bad.slice(0, 3).map(function (b) { return S.shortId(b, 8); }).join(', ') + (bad.length > 3 ? ' and ' + (bad.length - 3) + ' more' : '') : '')
        + (failed ? ' · ' + failed + ' could not be loaded' : '') + (cut ? ' · ' + cut + ' more left out (at most ' + ADD_MAX + ' at a time)' : ''), !done);
    });
  }
  /** The top box opens what you type; once something is loaded it adds to it, and says so. */
  function syncOpenBox() {
    var has = state.graph.nodes.size > 0, b = $('btnOpen'), q = $('q');
    if (!b || !q) return;
    b.textContent = has ? 'Add' : 'Open';
    b.title = has ? 'Add this to the workspace: in a trace it becomes another starting point and what is there stays. Up to 10 ids or addresses can be pasted at once. Shift-click (or Shift+Enter) starts over with it instead.' : 'Open a transaction or a wallet (up to 10 can be pasted at once)';
    q.placeholder = has ? 'Add up to 10 IDs or addresses' : 'Open up to 10 IDs or addresses';                    // either way up to 10 can be pasted at once; short enough to show whole at 1400 px, the tooltip has the full sentence
    q.title = has ? 'Add up to 10 transaction IDs or wallet addresses at once: paste them separated by spaces, commas or new lines' : 'A transaction ID or a wallet address; up to 10 can be pasted at once, separated by spaces, commas or new lines';
  }

  // ---- focus and navigation -------------------------------------------------------------------
  /** The vertex whose neighbourhood is shown, or null when the whole graph is. */
  function focusOpt() { return state.focusOn && state.layout !== 'trace' && state.focus && state.graph.nodes.has(state.focus) ? { id: state.focus, hops: state.hops } : null; }

  /** What the graph shows before the time range is applied: every other filter, limited to the focus neighbourhood. */
  function scope(extra) {
    return computeView(Object.assign({}, state.filter, { timeFrom: null, timeTo: null }, extra || {}), state.keep, focusOpt(), traceOnly(), hiddenOpt());
  }

  function needsLoad(id) {
    var n = state.graph.nodes.get(id), kind = id.slice(0, id.indexOf(':'));
    if (kind === 'tx') return !n || !n.loaded || !n.outspendsLoaded;
    if (kind === 'addr') return !n || !M.historyRead(n);
    return false;
  }
  function loaderFor(id) {
    var kind = id.slice(0, id.indexOf(':')), val = id.slice(id.indexOf(':') + 1);
    if (kind === 'tx') return { title: 'Open ' + S.shortId(val, 8), fn: function () { return state.explorer.loadTx(val); }, done: function (n) { return !!(n && n.loaded); } };
    if (kind === 'addr') return { title: 'Open ' + S.shortId(val, 8), fn: function () {
      return state.explorer.expandAddress(val, { pages: state.capPages, cap: state.capPages * 25 }).then(function (r) {          // remember whether there is more history than was loaded
        var node = state.graph.nodes.get(id);
        if (node && r) { node.histNext = r.last || null; node.histDone = !r.last && !r.truncated && !(r.errors && r.errors.length); }
        return r;
      });
    }, done: function (n) { return M.historyRead(n); } };
    return null;
  }

  function focusLabel(id) {
    var n = state.graph.nodes.get(id), kind = id.slice(0, id.indexOf(':')), val = id.slice(id.indexOf(':') + 1);
    var text = n && n.label ? n.label : (n && n.type === 'addr' && KNOWN[n.address]) ? KNOWN[n.address].label : (kind === 'tx' ? S.shortId(val, 5) : kind === 'addr' ? S.shortId(val, 6) : kind === 'cb' ? 'coinbase' : kind === 'data' ? 'OP_RETURN' : 'output');
    return (kind === 'tx' ? 'tx ' : kind === 'addr' ? '' : '') + text;
  }

  /** Record a new place in the trail and in the browser's own history (so its Back/Forward buttons work too). */
  function visitNav(id) {
    var first = state.nav.entries.length === 0;
    if (!state.nav.visit(id)) return;
    var hash = NV.toHash(state.nav.index, id);
    try {
      if (first) window.history.replaceState({ hopline: 1 }, '', hash); else window.history.pushState({ hopline: 1 }, '', hash);
      state.histOk = true;
    } catch (e) { state.histOk = false; }
  }

  function updateNavUi() {
    $('navBack').disabled = !state.nav.canBack(); $('navFwd').disabled = !state.nav.canForward();
    var trail = $('trail'), es = state.nav.entries, cur = state.nav.index;
    trail.textContent = '';
    trail.hidden = es.length === 0;
    if (!es.length) return;
    var from = Math.max(0, cur - 7);
    if (from > 0) trail.appendChild(el('span', { 'class': 'sep', text: '… ›' }));
    for (var i = from; i < es.length && i < from + 14; i++) {
      (function (i) {
        var isCur = i === cur;
        if (i > from) trail.appendChild(el('span', { 'class': 'sep', text: '›' }));
        trail.appendChild(el('button', { type: 'button', 'class': 'crumb' + (isCur ? ' current' : '') + (i > cur ? ' ahead' : ''), title: es[i], 'aria-current': isCur ? 'true' : null,
                                         text: focusLabel(es[i]), onclick: function () { if (!isCur) stepNav(i - cur); } }));
      }(i));
    }
    var c = trail.querySelector('.current'); if (c && c.scrollIntoView) c.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /**
   * Make a vertex the focus. Loads it first when needed (a transaction with its outspends, an address with its
   * history). o.fromHistory = a Back/Forward step, which must not add a new entry to the trail.
   */
  function navigate(id, o) {
    o = o || {};
    id = canonicalId(id);
    var load = loaderFor(id);
    if (!state.graph.nodes.has(id) && !load) { toast('That vertex is no longer in the workspace.', true); return Promise.resolve(false); }
    var prev = state.focus, hadKeep = state.keep.has(id);

    function commit() {
      var addedSeed = false;
      stopPlay(); $('tooltip').hidden = true;
      state.focus = id; state.keep.add(id);
      if (traceOn()) { if (!state.trace.shown.size) traceStart(id); else if (o.replaceTrace) traceRestart(id); else addedSeed = traceAddSeed(id, false); }       // a new vertex is ADDED to the trace; only "Start over" replaces it
      state.filter.timeFrom = null; state.filter.timeTo = null;       // a window chosen for the old neighbourhood may hide the whole new one
      state.pinned.clear();
      if (!o.fromHistory) visitNav(id);
      state.selected = new Set([id]); state.selectedEdge = null;
      syncSelection();                                                  // open the details panel first, so the fit below sees the canvas at its final size
      var pan = !state.focusOn && o.fromHistory;                        // whole-graph view: Back/Forward move the camera, opening something new still fits everything
      afterGraphChange({ fit: !pan });
      if (pan) renderer.centerOn(id);
      updateNavUi(); scheduleSave();
      var note = addedNote(id, addedSeed);                                                              // money ran between it and the reference: offer the route; a very long history: say so
      if (note) toast((addedSeed ? 'Added as another starting point. ' : '') + note.text, false, note.action);
      return true;
    }

    // stepping onto a wallet shows what is already known about it; its whole history is one click away (Load history)
    var must = needsLoad(id) && !(o.light && id.indexOf('addr:') === 0 && state.graph.nodes.has(id));
    if (!must) return Promise.resolve(commit());
    state.focus = id; state.keep.add(id);                              // provisional, so the refresh at the end of the load already looks right
    return run(load.title, load.fn, { before: { focus: prev, dropKeep: hadKeep ? null : id } }).then(function () {
      if (load.done(state.graph.nodes.get(id))) return commit();
      state.focus = prev; if (!hadKeep) state.keep.delete(id);          // failed: stay where we were
      afterGraphChange(); updateNavUi();
      return false;
    });
  }

  // ---- Trace: build the chain by hand ---------------------------------------------------------
  // Nothing here ever removes a vertex on its own: a click only adds. What goes is what you hide, and every hide can be undone.
  function traceOn() { return state.layout === 'trace'; }
  /** What the trace shows: the vertices that were revealed, and the group vertices that stand for several still-hidden ones. */
  function traceOnly() {
    if (!traceOn()) return null;
    var T = state.trace;
    if (!T.groups.size) return T.shown;
    var s = new Set(T.shown); T.groups.forEach(function (g) { s.add(g.id); });
    return s;
  }
  function walletOrTx(id) { return /^(tx|addr):/.test(id) && state.graph.nodes.has(id); }
  function emptyTrace() { return { seed: null, seeds: [], shown: new Set(), pos: new Map(), prov: new Map(), undo: [], redo: [], groups: new Map(), seq: 0 }; }
  function syncSeed() { var T = state.trace; T.seeds = T.seeds.filter(function (s) { return T.shown.has(s); }); T.seed = T.seeds.length ? T.seeds[0] : null; }
  function traceDrop(id) { var T = state.trace; T.shown.delete(id); T.pos.delete(id); T.prov.delete(id); state.selected.delete(id); }

  /** Begin again from one vertex: only it is shown. */
  function traceStart(id) {
    var T = state.trace;
    T.seed = id; T.seeds = [id]; T.shown = new Set([id]); T.pos = new Map([[id, { x: 0, y: 0 }]]); T.prov = new Map(); T.undo = []; T.redo = []; T.groups = new Map(); T.seq = 0;
    state.keep.add(id);
  }

  /**
   * Begin again from one vertex, in a way that can be taken back: the trace as it was (every vertex, place, starting point and its own
   * undo steps) is kept as one step, so Undo / Ctrl+Z puts it all back. Used by "Reset to start" and "Start over from here".
   */
  function traceRestart(id) {
    var T = state.trace, snap = null;
    if (T.seed && !(T.shown.size <= 1 && T.seeds.length <= 1 && !T.undo.length && T.seed === id)) snap = { data: traceData(), undo: clone(T.undo) };      // nothing to put back when it was already just this vertex
    traceStart(id);
    if (snap && snap.data) {
      traceRecord({ type: 'restart', snap: snap });
      toast('Started over from one vertex.', false, { text: 'Undo', fn: traceUndo });
    }
  }

  /** The area the trace covers, to put a new starting point clear of it. */
  function traceBox() {
    var minX = Infinity, maxX = -Infinity, maxY = -Infinity;
    state.trace.shown.forEach(function (id) { var p = state.trace.pos.get(id); if (!p) return; minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); });
    return isFinite(minX) ? { cx: Math.round((minX + maxX) / 20) * 10, bottom: maxY } : { cx: 0, bottom: -150 };
  }

  /**
   * Another starting point, next to what is already there: nothing is removed or moved. A vertex that is already on
   * screen is left where it is (and marked as a starting point only when `mark` is true). Returns true if it was added.
   */
  function traceAddSeed(id, mark) {
    var T = state.trace;
    state.keep.add(id);
    if (T.shown.has(id)) {
      if (mark && T.seeds.indexOf(id) < 0) { T.seeds.push(id); traceRecord({ type: 'seed', id: id, added: false }); syncSeed(); }
      return false;
    }
    var b = traceBox(); unfoldLog = [];
    traceUnfold(id); T.shown.add(id); T.pos.set(id, { x: b.cx, y: b.bottom + 150 }); T.seeds.push(id);
    traceRecord({ type: 'seed', id: id, added: true, unfolded: unfoldLog }); unfoldLog = null; syncSeed();
    return true;
  }

  /**
   * An imported workspace file brings its own trace: put it into the current one, below it, as further starting points. What is already
   * on screen stays where it is, vertices folded into a group of the current trace count as there, and the groups of the file come with
   * new ids. `data` is the file's trace as saved. Returns how many vertices (groups included) were added to the screen.
   */
  function traceMergeImported(data) {
    var T = state.trace, g = state.graph, inc = null, mine = state.trace;
    state.trace = emptyTrace();
    try { inc = loadTraceData(data) ? state.trace : null; } finally { state.trace = mine; }           // the file's trace, checked like any saved one, without touching this one
    if (!inc) return 0;
    var folded = new Set(); T.groups.forEach(function (x) { x.members.forEach(function (m) { folded.add(m); }); });
    var add = Array.from(inc.shown).filter(function (id) { return g.nodes.has(id) && !T.shown.has(id) && !folded.has(id); });
    var incGroups = Array.from(inc.groups.values()).filter(function (x) { return g.nodes.has(x.anchor); });
    var minX = Infinity, maxX = -Infinity, minY = Infinity;
    add.concat(incGroups.map(function (x) { return x.id; })).forEach(function (id) { var p = inc.pos.get(id); if (!p) return; minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); });
    var b = traceBox(), dx = isFinite(minX) ? b.cx - Math.round((minX + maxX) / 2) : 0, dy = b.bottom + 150 - (isFinite(minY) ? minY : 0);
    function moved(id) { var p = inc.pos.get(id) || { x: 0, y: 0 }; return { x: p.x + dx, y: p.y + dy }; }
    add.forEach(function (id) { T.shown.add(id); T.pos.set(id, moved(id)); });
    add.forEach(function (id) { var pv = inc.prov.get(id); if (pv && T.shown.has(pv.via)) T.prov.set(id, pv); });
    inc.seeds.forEach(function (id) { if (add.indexOf(id) >= 0 && T.seeds.indexOf(id) < 0) { T.seeds.push(id); state.keep.add(id); } });
    var groups = 0;
    incGroups.forEach(function (x) {
      var members = x.members.filter(function (m) { return g.nodes.has(m) && !T.shown.has(m) && !folded.has(m); });
      if (!T.shown.has(x.anchor) || members.length < 2) return;
      var id = 'grp:' + (++T.seq), spec = Object.assign({}, x, { id: id, members: members }), ap = T.pos.get(x.anchor);
      T.groups.set(id, spec); members.forEach(function (m) { folded.add(m); });
      T.pos.set(id, add.indexOf(x.anchor) >= 0 ? moved(x.id) : { x: ap.x + (x.dir === 'next' ? 200 : -200), y: ap.y });
      T.prov.set(id, { via: x.anchor, dir: x.dir }); groups++;
    });
    syncSeed();
    return add.length + groups;
  }

  /** What to start from when the layout is switched on: the selected vertex, else the focus, else the first one loaded. */
  function traceCandidate() {
    var g = state.graph, sel = Array.from(state.selected).filter(walletOrTx)[0];
    if (sel) return sel;
    if (state.focus && walletOrTx(state.focus)) return state.focus;
    var first = null;
    g.nodes.forEach(function (n) { if (!first && (n.type === 'tx' || n.type === 'addr')) first = n.id; });
    return first;
  }

  var TRACE_WHAT = { tx: { next: 'wallets this transaction paid', prev: 'wallets that paid into it' }, addr: { next: 'transactions that spent from this wallet', prev: 'transactions that paid this wallet' } };

  /** The time bar's window as { from, to } while the arrows are to stay inside it and it is narrowed; null otherwise. */
  function traceRange() {
    if (state.expandRange) return { from: state.expandRange.from, to: state.expandRange.to };       // a range drawn on purpose beats the preference below
    if (!state.arrowsInRange) return null;
    var f = state.filter;
    return f.timeFrom == null && f.timeTo == null ? null : { from: f.timeFrom, to: f.timeTo };
  }
  /** What counts as already shown when asking about one arrow of one vertex: the shown vertices, and what is folded into a group that hangs from this arrow. */
  function trShown(id, dir) {
    var T = state.trace, s = null;
    T.groups.forEach(function (g) { if (g.anchor === id && g.dir === dir) { s = s || new Set(T.shown); g.members.forEach(function (m) { s.add(m); }); } });
    return s || T.shown;
  }
  function trHidden(id, dir) { return TR.hidden(state.graph, trShown(id, dir), id, dir, traceRange()); }
  function trSummary(id, dir) { return TR.summary(state.graph, trShown(id, dir), id, dir, traceRange()); }
  function trRows(id, dir) { return TR.rows(state.graph, trShown(id, dir), id, dir, traceRange()); }

  /** The two expand handles of a vertex: { left, right } each { label, known, tip } or null. */
  function handlesFor(id) {
    var n = state.graph.nodes.get(id);
    if (!n || (n.type !== 'tx' && n.type !== 'addr')) return null;
    function one(dir) {
      var h = trHidden(id, dir), label = TR.handleLabel(h);
      if (!label && h.outside) label = '0';                                          // something is there, but outside the time bar's range
      if (!label) return null;
      var came = state.trace.prov.get(id);                                       // a bare "?" on the side the trace came from is noise: it stays one key press or menu item away
      if (label === '?' && !h.partial && came && ((came.dir === 'next' && dir === 'prev') || (came.dir === 'prev' && dir === 'next'))) return null;
      var what = TRACE_WHAT[n.type][dir], N = state.stepSize;
      var click = !h.known || h.known <= N || state.stepMode === 'all' ? ' Shift-click to choose which.'
                : state.stepMode === 'ask' ? ' Click to choose which: the top ' + N + ' come ticked.' : ' Click shows the largest ' + N + '; click again for the next.';
      var part = h.partial ? 'only ' + h.partial.have + ' of its ' + h.partial.of + (dir === 'prev' ? ' inputs' : ' outputs') + (h.partial.have === 1 ? ' is' : ' are') + ' on this canvas' : '';
      var tip = h.known ? 'Show ' + h.known + ' ' + what + (h.unknown ? ' (more may exist: ' + (n.type === 'addr' ? 'the wallet\'s history is not fully loaded' : part || 'this transaction is not loaded') + ')' : '') + '.' + click
                        : h.outside && !h.unknown ? 'Nothing inside ' + rangeWhat() + '.' : 'Look for ' + what + ' (loads data' + (part ? ': ' + part : '') + ')';
      if (h.outside) tip += ' ' + h.outside + ' more fall outside ' + rangeWhat() + '.';
      return { label: label, known: h.known, tip: tip };
    }
    return { left: one('prev'), right: one('next') };
  }

  /** "2022-03-02 to 2022-06-10", or just one date when both ends fall on the same day; '' when no time is known. */
  function dateRange(a, b, sep) {
    if (a == null) return '';
    var x = S.fmtTime(a, false), y = S.fmtTime(b == null ? a : b, false);
    return x === y ? x : x + (sep || ' to ') + y;
  }
  /** How well known a wallet is: 2 = you labelled or tagged it, 1 = it is on the built-in list or a label list you loaded, 0 = neither (or not a wallet). */
  function knownLevel(id) {
    var n = state.graph.nodes.get(id);
    if (!n || n.type !== 'addr') return 0;
    if (n.label || ownTag(n)) return 2;
    return KNOWN[n.address] ? 1 : 0;
  }

  /** What is hidden in numbers, for the tip over an arrow: "83 transactions · 12.4 BTC in total · largest 3.2 BTC · 2021-03-02 to 2022-06-10". */
  function summaryText(s) {
    return S.fmtBtc(s.total) + ' BTC in total · largest ' + S.fmtBtc(s.largest) + ' BTC' + (s.first != null ? ' · ' + dateRange(s.first, s.last) : '');
  }
  /** The extra line under an arrow's tip (on hover only: computing it for every vertex on every frame would be wasteful). */
  function handleSummary(id, side) {
    var n = state.graph.nodes.get(id), dir = side === 'left' ? 'prev' : 'next', s = trSummary(id, dir);
    if (!n || !s.count) return '';
    var noun = n.type === 'addr' ? plural(s.count, 'transaction') : dir === 'next' ? plural(s.count, 'output') : plural(s.count, 'input');
    return '\n' + noun + ' · ' + summaryText(s) + (n.type === 'addr' && n.histNext && !n.histDone ? '\nMore of its history is not loaded: Shift-click the arrow for the list, which can load it.' : '');
  }

  function traceNote(n) {
    if (n.type === 'group') return S.fmtBtc(n.received) + ' BTC';
    if (n.type === 'tx') return n.time != null ? S.fmtTime(n.time, false) : (n.confirmed === false ? 'unconfirmed' : (n.loaded === false ? 'not loaded' : ''));
    if (n.type === 'addr') return n.txCount != null ? fmtInt(n.txCount) + ' txs' : '';
    return '';
  }

  function traceSelected() { return Array.from(state.selected).filter(function (id) { return state.trace.shown.has(id) || state.trace.groups.has(id); }); }

  function updateTraceUi() {
    var on = traceOn(), T = state.trace, has = state.graph.nodes.size > 0, hid = hiddenCount();
    var sel = on ? traceSelected().length : Array.from(state.selected).filter(function (id) { return state.graph.nodes.has(id); }).length;
    var vis = renderer && renderer.data ? renderer.data.visible.nodes.size : 0;
    document.body.classList.toggle('trace-on', on);
    $('traceBar').hidden = !has;
    $('barTitle').textContent = on ? 'Trace' : 'Selection';
    $('focusOn').disabled = on; $('depth').disabled = on;
    $('focusOn').title = on ? 'Not used in the Trace layout: the trace shows what you reveal' : 'Show only the neighbourhood of the vertex you are looking at';
    $('traceUndo').disabled = on ? !T.undo.length : !state.hideUndo.length;
    $('traceRedo').disabled = !canRedo();
    var nextUndo = on ? T.undo[T.undo.length - 1] : state.hideUndo[state.hideUndo.length - 1], nextRedo = on ? T.redo[T.redo.length - 1] : state.hideRedo[state.hideRedo.length - 1];
    $('traceUndo').title = nextUndo ? 'Undo: ' + stepName(nextUndo) + ' (Ctrl+Z)' : state.undoLoads.length ? 'Nothing to undo here (Ctrl+Z). A load, an import or a removal is taken back with Undo load in the top bar' : 'Undo the last step, hide or Re-layout (Ctrl+Z)';
    $('traceRedo').title = nextRedo && canRedo() ? 'Redo: ' + (nextRedo.name || stepName(nextRedo)) + ' (Ctrl+Shift+Z or Ctrl+Y)' : 'Put back what Undo took away (Ctrl+Shift+Z or Ctrl+Y)';
    syncOpenBox();
    $('traceHide').disabled = !sel; $('traceKeep').disabled = !sel || sel >= (on ? T.shown.size : vis);
    $('hiddenBtn').hidden = on || !hid; $('hiddenBtn').textContent = 'Hidden (' + hid + ') ▾';
    $('boxSel').setAttribute('aria-pressed', String(state.boxMode));
    $('traceArrange').value = state.arrange;
    $('traceInfo').textContent = !has ? '' : on ? (!T.shown.size ? 'Nothing shown: open a wallet or a transaction.'      // it rides on the count line under the canvas, which already says how many are shown
        : T.shown.size === 1 ? 'Click ◀ or ▶ beside the vertex to show more.'
        : sel ? sel + ' selected' : '')
      : sel ? sel + ' selected' : '';
    $('hud').title = $('hud').textContent;                                       // the full counts, when the time bar has no room for them
    fitBar(); syncBarInset();
  }

  // ---- the toolbar on one row ------------------------------------------------------------------
  /** What moves into the ... menu when the canvas is too narrow for the whole row: the least used first. */
  var BAR_OVER = ['traceReset', 'arrangeBox', 'traceKeep', 'boxSel', 'selMenu'];

  /** The toolbar stays on one row: when the canvas is too narrow for all of it, controls move into the ... menu one at a time, the least used first. */
  function fitBar() {
    var bar = $('traceBar'), more = $('barMore');
    if (bar.hidden) return;
    BAR_OVER.forEach(function (id) { $(id).classList.remove('tb-over'); });
    more.hidden = true;
    function tooWide() { return bar.scrollWidth > bar.clientWidth + 2; }
    if (!tooWide()) return;
    more.hidden = false;
    var moved = 0;
    for (var i = 0; i < BAR_OVER.length && tooWide(); i++) {
      var e = $(BAR_OVER[i]);
      if (!e.getClientRects().length) continue;                                 // not on the row in this layout anyway
      e.classList.add('tb-over'); moved++;
    }
    more.hidden = !moved;
  }

  /** The toolbar floats over the top of the canvas: fit() and the like keep clear of its row, as they do of the step bar below. */
  function syncBarInset() {
    var bar = $('traceBar'), top = bar.hidden ? 0 : bar.offsetTop + bar.offsetHeight + 6;
    if (Math.abs(top - (renderer.insets.top || 0)) < 1) return;
    renderer.insets.top = top;
    if (renderer.autoFit) renderer.fit(); else renderer.dirty = true;
  }

  /** The ... menu of the toolbar: what did not fit on its row, in the order it has there. */
  function openBarMore() {
    var m = $('ctxMenu'), r = $('barMore').getBoundingClientRect();
    function over(id) { return $(id).classList.contains('tb-over'); }
    closeStepMenu(); $('tooltip').hidden = true; m.textContent = '';
    if (over('traceKeep')) ctxItem(m, 'Keep only selected', function () { keepOnly(traceOn() ? traceSelected() : Array.from(state.selected)); }, { disabled: $('traceKeep').disabled, title: $('traceKeep').title });
    if (over('selMenu')) ctxItem(m, 'Select…', function () { openSelectMenuAt(r); }, { title: $('selMenu').title });
    if (over('boxSel')) ctxItem(m, 'Box select', function () { setBoxMode(!state.boxMode); }, { glyph: state.boxMode ? '✓' : '', right: 'B', title: $('boxSel').title });
    if (over('arrangeBox')) {
      m.appendChild(el('div', { 'class': 'ctxhead', text: 'Arrange' }));
      Array.prototype.forEach.call($('traceArrange').options, function (o) { ctxItem(m, o.textContent, function () { setArrange(o.value); }, { glyph: o.value === state.arrange ? '✓' : '' }); });
    }
    if (over('traceReset')) { m.appendChild(el('div', { 'class': 'sep' })); ctxItem(m, 'Reset to start', traceReset, { danger: true, title: $('traceReset').title }); }
    placeCtx({ x: r.left, y: r.bottom + 4 });
  }

  /** Redraw after the shown set changed. `fit` refits the whole trace; otherwise the view only pans to what was added. */
  function traceChanged(newIds, fit) {
    state.graph.refreshDerived();
    updateTimebar(); updateAmount(); updateScriptChips();
    refresh({ relayout: true, traceChanged: true, fit: !!fit });
    if (!fit && newIds && newIds.length) renderer.ensureVisible(newIds);
    updateTraceUi(); showInspector(true); scheduleSave(); aiHideRowsNow();
  }

  /**
   * One click on a handle (or ] / [ / double-click): reveal one wallet hop in a direction, loading what is needed.
   * o.only = a Set of ids: show just those (the chooser).
   */
  function traceExpand(id, dir, o) {
    o = o || {};
    var g = state.graph, T = state.trace, n = g.nodes.get(id);
    if (!traceOn() || !n) return Promise.resolve(false);
    if (n.type !== 'tx' && n.type !== 'addr') { toast('Nothing lies beyond ' + (n.type === 'coinbase' ? 'a coinbase' : n.type === 'data' ? 'an OP_RETURN output' : 'this output') + '.'); return Promise.resolve(false); }
    var mode = o.mode || state.stepMode, N = state.stepSize, nodes0 = g.nodes.size, asked = false;
    var opts = { limit: o.only ? 100000 : mode === 'batch' ? Math.min(N, state.capTx) : state.capTx, inner: 8, only: o.only || null, range: o.only ? null : traceRange() }, combined = null, revealedIds = [];
    function add(r) {
      if (!r) return;
      combined = combined || { added: 0, addedEdges: 0, requests: 0, truncated: false, errors: [] };
      combined.requests += r.requests || 0; combined.truncated = combined.truncated || !!r.truncated; combined.errors = combined.errors.concat(r.errors || []);
      if (r.failed) combined.failed = true;
    }
    var title = (dir === 'next' ? 'Show forward from ' : 'Show backward from ') + S.shortId(n.type === 'tx' ? n.txid : n.address, 6);
    return run(title, function () {
      var ex = state.explorer, chain = Promise.resolve();
      if (n.type === 'tx' && (n.loaded === false || M.txPartial(g, n, dir) || (dir === 'next' && !n.outspendsLoaded))) chain = chain.then(function () { return ex.loadTx(n.txid).then(add); });
      chain = chain.then(function () {
        var h = TR.hidden(g, trShown(id, dir), id, dir), nd = g.nodes.get(id);                  // not narrowed by the time window: this asks whether anything is known at all
        if (nd.type === 'addr' && h.known === 0 && h.unknown) {                    // nothing known yet: ask for the wallet's history
          return ex.expandAddress(nd.address, { pages: state.capPages, cap: state.capPages * 25, after: nd.histNext || undefined }).then(function (r) {
            nd.histNext = r.last || null; nd.histDone = !r.last && !r.truncated && !(r.errors && r.errors.length); add(r);
          });
        }
      });
      chain = chain.then(function () {
        if (!o.only && mode === 'ask' && trHidden(id, dir).known > N) { asked = true; return; }   // too many to show unasked: the list opens instead, and nothing more is loaded for it
        var p = TR.plan(g, trShown(id, dir), id, dir, opts);
        if (p.needLoad.length) return ex.loadMany(p.needLoad, opts.limit, dir === 'next').then(add);       // the transactions between wallets, to see the wallets beyond
      });
      return chain.then(function () {
        g.refreshDerived();
        if (asked) { combined = combined || { added: 0, addedEdges: 0, requests: 0, truncated: false, errors: [] }; combined.added = Math.max(0, g.nodes.size - nodes0); return combined; }
        var p = TR.plan(g, trShown(id, dir), id, dir, opts), rev = TR.revealed(p, id, dir);
        if (rev.length) {
          TR.place(T.pos, id, dir, p).forEach(function (v, k) { T.pos.set(k, v); });
          unfoldLog = [];
          rev.forEach(function (x) { traceUnfold(x.id); T.shown.add(x.id); T.prov.set(x.id, { via: x.via, dir: x.dir }); revealedIds.push(x.id); });
          traceRecord({ type: 'reveal', ids: revealedIds.slice(), unfolded: unfoldLog }); unfoldLog = null;
        }
        combined = combined || { added: 0, addedEdges: 0, requests: 0, truncated: false, errors: [] };
        combined.added = revealedIds.length;
        return combined;
      });
    }).then(function (r) {
      if (!r) return false;
      if (asked) { traceChoose(id, dir, o.at); return false; }
      if (!revealedIds.length) {
        var hh = trHidden(id, dir);
        if (!r.failed) toast(!hh.known && hh.outside ? (state.expandRange ? 'Nothing inside the range you drew on the time line: ' + hh.outside + ' more fall outside it (draw another range, or clear it with the × beside the time line).' : 'Nothing inside the time bar\'s range: ' + hh.outside + ' more fall outside it (widen the range, or switch off "Arrows stay within the time bar" under Expansion limits).') : ST.emptyReason(g, id, dir, { viaWallets: true }));
        return false;
      }
      traceChanged(revealedIds, false);
      return true;
    });
  }

  /**
   * The list behind an arrow: what is hidden in that direction, to tick the ones to show. It opens by itself when a click would
   * show more than the step size (so nothing floods the screen), and on Shift-click. The top few (in the order shown) come ticked;
   * the list can be sorted, narrowed by amount and by date, and each row says who is on the other side. Rows that look alike fold
   * into one line with a box that ticks them all; its arrow opens them.
   */
  function traceChoose(id, dir, at, opts) {
    opts = opts || {};
    var g = state.graph, T = state.trace, n = g.nodes.get(id), grp = opts.group ? T.groups.get(opts.group) : null;       // grp: choose from what is folded in this group
    if (!n || !walletOrTx(id)) return;
    var h = grp ? { known: grp.members.length, outside: 0 } : trHidden(id, dir);
    if (!h.known) { traceExpand(id, dir, { at: at }); return; }                      // nothing to choose from yet: this loads it
    var N = state.stepSize, rows = grp ? groupRows(grp) : trRows(id, dir), gdir = dir === 'next' ? 'out' : 'in';
    var sm = grp ? (function (s) { return { total: s.total, largest: s.max, first: s.first, last: s.last }; }(GR.stats(rows))) : trSummary(id, dir);
    var noun = n.type === 'addr' ? 'transaction' : dir === 'next' ? 'output' : 'input';
    var m = $('ctxMenu'); m.textContent = ''; m.classList.add('choosing'); closeStepMenu(); $('tooltip').hidden = true;
    m.appendChild(el('div', { 'class': 'ctxhead', text: (grp ? 'Choose from the group · ' : 'Choose what to show ' + (dir === 'next' ? '▶' : '◀') + ' · ') + rows.length + ' hidden' }));
    m.appendChild(el('div', { 'class': 'chooserinfo', text: summaryText(sm) + (h.outside ? ' · ' + h.outside + ' more fall outside ' + rangeWhat() + ' and are not listed' : '') }));
    if (!grp && n.type === 'addr' && !n.histDone && M.historyOpen(n)) {            // the wallet has more history than is loaded: the list can fetch it
      m.appendChild(el('div', { 'class': 'choosermore' }, [
        el('button', { type: 'button', 'class': 'loadmore', text: 'Load more history', title: 'Fetch the next ' + plural(state.capPages * 25, 'transaction') + ' of this wallet, then open this list again',
                       onclick: function () { closeCtx(); loadMoreHistory(id).then(function () { traceChoose(id, dir, at, opts); }); } }),
        el('span', { 'class': 'chooserinfo', text: n.txCount != null ? fmtInt(n.txCount) + ' on chain, not all loaded' : 'not fully loaded' })]));
    }
    var sortSel = el('select', { 'aria-label': 'Order' }, [el('option', { value: 'big', text: 'Largest first' }), el('option', { value: 'small', text: 'Smallest first' }), el('option', { value: 'new', text: 'Newest first' }), el('option', { value: 'old', text: 'Oldest first' }), el('option', { value: 'known', text: 'Known or labelled first' })]);
    sortSel.value = state.chooseSort;                                                  // the order you used last time
    var minIn = el('input', { type: 'text', inputmode: 'decimal', placeholder: '0', size: '6', 'aria-label': 'Smallest amount, in BTC' });
    var fromIn = el('input', { type: 'date', 'aria-label': 'From date' }), toIn = el('input', { type: 'date', 'aria-label': 'To date' });
    var info = el('span', { 'class': 'chooserinfo' });
    var groupChk = el('input', { type: 'checkbox', 'aria-label': 'Group similar rows' });
    groupChk.checked = state.groupRows;
    var knownSel = el('select', { 'aria-label': 'Which wallets', title: 'Known = on the built-in list or a label list you loaded (exchanges, services); labelled = a label or tag you gave it' }, [el('option', { value: 'any', text: 'any wallet' }), el('option', { value: 'skip', text: 'skip known services' }), el('option', { value: 'only', text: 'only known or labelled' })]);
    var unspentChk = el('input', { type: 'checkbox', 'aria-label': 'Unspent only' });
    // One box that rotates on each click: all listed, none, the top few, and round again. Ticked = all, empty = none, a dash = the top few (or some other mix).
    var tickAll = el('input', { type: 'checkbox', 'class': 'tickall', 'aria-label': 'Tick all listed, none, or the top few: click to rotate' });
    var tickWord = { all: el('span', { text: 'all' }), none: el('span', { text: 'none' }), top: el('span', { text: 'top ' + Math.min(state.stepSize, rows.length) }) }, tickTop = el('span', {}, [' · ', tickWord.top]);
    m.appendChild(el('div', { 'class': 'choosertools' }, [el('div', { 'class': 'toolrow' }, [sortSel, el('label', {}, ['at least ', minIn, ' BTC'])]), el('div', { 'class': 'toolrow' }, [el('label', {}, ['from ', fromIn]), el('label', {}, ['to ', toIn]), info]),
      el('div', { 'class': 'toolrow' }, [el('label', {}, ['show ', knownSel]), el('label', { 'class': 'unspentopt', title: 'Only where the output between the two is still unspent' }, [unspentChk, ' unspent only'])]),
      grp ? null : el('div', { 'class': 'toolrow' }, [el('label', { title: 'Fold rows that look alike into one line: the same wallet on the other side three times or more, or small amounts, or the same month, week, day or year' }, [groupChk, ' Group similar rows']), groupBySelect(render)]),
      el('div', { 'class': 'toolrow' }, [el('label', { 'class': 'tickallrow', title: 'Click to rotate: tick every row listed, then none, then only the top ' + Math.min(state.stepSize, rows.length) + ' in the order shown, and round again. Rows that do not match the choices above are not listed and are never ticked' },
                                              [tickAll, ' Tick ', tickWord.all, ' · ', tickWord.none, tickTop])])]));
    var list = el('div', { 'class': 'chooser' }), openG = new Set(), heads = [], grp0 = grp;                         // grp0: inside a group's own list nothing is folded again
    var items = rows.map(function (r) {
      var t = stepRowText(r), parties = n.type === 'addr' && r.type === 'tx' ? partiesOf(r.id, dir === 'next' ? 'out' : 'in', id) : null;
      var who = parties ? (dir === 'next' ? 'to ' : 'from ') + partiesText(parties, 'itself') : '';
      var sub = [t.sub, who].filter(Boolean).join(' · ');                              // the time first: it stays whole, and a long list of wallets is what wraps
      var cb = el('input', { type: 'checkbox', 'aria-label': t.what });
      var pids = parties ? parties.ids : (r.type === 'addr' ? [r.id] : []), levels = pids.map(knownLevel);                // how well known the wallets on the other side are
      var it = { r: r, cb: cb, ok: true, level: levels.reduce(function (a, b) { return Math.max(a, b); }, 0), service: levels.indexOf(1) >= 0, row: el('label', { 'class': 'chooserrow' }, [cb, el('span', { 'class': 'what' }, [t.what, sub ? el('small', { text: sub }) : null]), el('span', { 'class': 'amt', text: t.amt })]) };
      it.g = { id: r.id, dir: gdir, amount: r.amount, time: r.time, parties: parties ? parties.ids : [], item: it };      // what the grouping sees
      cb.addEventListener('change', ticks);
      return it;
    });
    var canUnspent = items.some(function (it) { return it.r.unspent !== null && it.r.unspent !== undefined; });
    unspentChk.parentNode.hidden = !canUnspent;
    function matches(it) {
      var r = it.r;
      if (knownSel.value === 'skip' && it.service) return false;
      if (knownSel.value === 'only' && it.level < 1) return false;
      if (canUnspent && unspentChk.checked && r.unspent !== true) return false;
      var min = parseFloat(String(minIn.value).replace(',', '.')), from = fromIn.value ? Date.parse(fromIn.value + 'T00:00:00Z') / 1000 : null, to = toIn.value ? Date.parse(toIn.value + 'T23:59:59Z') / 1000 : null;
      if (isFinite(min) && min > 0 && r.amount < Math.round(min * 1e8)) return false;
      if (from != null && isFinite(from) && (r.time == null || r.time < from)) return false;
      if (to != null && isFinite(to) && (r.time == null || r.time > to)) return false;
      return true;
    }
    function ordered() {
      var k = sortSel.value;
      return items.slice().sort(function (x, y) {
        var byAmt = y.r.amount - x.r.amount || (x.r.id < y.r.id ? -1 : 1);
        if (k === 'big') return byAmt;
        if (k === 'small') return x.r.amount - y.r.amount || (x.r.id < y.r.id ? -1 : 1);
        if (k === 'known') return (y.level - x.level) || byAmt;                                                   // labelled by you, then known, then the rest, each largest first
        var tx = x.r.time, ty = y.r.time;
        if (tx == null || ty == null) return (tx == null ? 1 : 0) - (ty == null ? 1 : 0) || byAmt;                // unknown times last
        return (k === 'new' ? ty - tx : tx - ty) || byAmt;
      });
    }
    var go = el('button', { type: 'button', 'class': 'primary', onclick: function () {
      var only = new Set(items.filter(function (it) { return it.cb.checked; }).map(function (it) { return it.r.id; }));
      closeCtx(); if (!only.size) return;
      if (grp) traceExpandGroup(grp.id, { ids: Array.from(only), at: at }); else traceExpand(id, dir, { only: only });
    } });
    var count = function () { var k = items.filter(function (it) { return it.cb.checked; }).length; go.textContent = 'Show ' + k + ' ticked'; go.disabled = !k; };
    function syncHeads() {                                                                 // a group's box: ticked when all its listed rows are, half-ticked when some are
      heads.forEach(function (hd) {
        var vis = hd.g.members.filter(function (x) { return x.item.ok; }), on = vis.filter(function (x) { return x.item.cb.checked; }).length;
        hd.cb.checked = on > 0 && on === vis.length; hd.cb.indeterminate = on > 0 && on < vis.length;
      });
    }
    function tickMode() {                                                                  // what is ticked now: all that are listed, none, exactly the top few, or some other mix
      var vis = visible(), on = vis.filter(function (it) { return it.cb.checked; });
      if (!vis.length || !on.length) return 'none';
      if (on.length === vis.length) return 'all';
      var top = vis.slice(0, N);
      return on.length === top.length && top.every(function (it) { return it.cb.checked; }) ? 'top' : 'custom';
    }
    function syncAll() {                                                                   // the box follows the rows, and the word for what is ticked now is lit
      var vis = visible(), mode = tickMode();
      tickAll.setAttribute('data-mode', mode); tickAll.checked = mode === 'all'; tickAll.indeterminate = mode === 'top' || mode === 'custom'; tickAll.disabled = !vis.length;
      Object.keys(tickWord).forEach(function (k) { tickWord[k].classList.toggle('on', mode === k); });
      tickTop.hidden = vis.length <= N;                                                    // with no more rows than the top few, "top" is "all": the rotation is all, none
    }
    function ticks() { count(); syncHeads(); syncAll(); }
    function visible() { return ordered().filter(function (it) { return it.ok; }); }
    function topN() { visible().forEach(function (it, i) { it.cb.checked = i < N; }); ticks(); }
    function groupBlock(grp) {
      var st = grp.stats, open = openG.has(grp.key), vis = grp.members.filter(function (x) { return x.item.ok; });
      var wrap = el('div', { 'class': 'choosergroup' });
      grp.members.forEach(function (x) { x.item.row.hidden = !x.item.ok; });
      var what = groupWhat(grp, noun, st);
      var range = dateRange(st.first, st.last, ' → ');
      var sub = [range, S.fmtBtc(st.min) + ' to ' + S.fmtBtc(st.max) + ' BTC each', vis.length < st.count ? vis.length + ' of ' + st.count + ' match' : ''].filter(Boolean).join(' · ');
      var hcb = el('input', { type: 'checkbox', 'aria-label': 'Tick all: ' + what });
      heads.push({ g: grp, cb: hcb });
      hcb.addEventListener('change', function () { vis.forEach(function (x) { x.item.cb.checked = hcb.checked; }); ticks(); });
      var asOne = grp0 ? null : el('button', { type: 'button', 'class': 'groupone', text: '◼ as one', title: 'Show these ' + vis.length + ' as ONE vertex on the trace (one click shows them one by one later)',
                                               onclick: function () { var ids = vis.map(function (x) { return x.item.r.id; }); closeCtx(); traceMakeGroup(id, dir, ids, { kind: grp.kind, party: grp.party, bucket: grp.bucket }); } });
      var fold = el('button', { type: 'button', 'class': 'groupfold', 'aria-expanded': String(open), text: open ? '▾' : '▸', title: open ? 'Fold them' : 'List them one by one',
                                onclick: function () { if (openG.has(grp.key)) openG.delete(grp.key); else openG.add(grp.key); render(); } });
      wrap.appendChild(el('div', { 'class': 'chooserrow grouphead' }, [hcb, el('span', { 'class': 'what' }, [what, el('small', { text: sub })]),
        el('span', { 'class': 'amt', text: S.fmtBtc(vis.reduce(function (t, x) { return t + x.amount; }, 0)) + ' BTC' }), asOne, fold]));
      var body = el('div', { 'class': 'groupmembers' });
      grp.members.forEach(function (x) { body.appendChild(x.item.row); });
      body.hidden = !open; wrap.appendChild(body);
      wrap.hidden = !vis.length;
      return wrap;
    }
    function render() {
      var order = ordered(), ok = 0;
      order.forEach(function (it) { it.ok = matches(it); if (!it.ok) it.cb.checked = false; else ok++; });
      list.textContent = ''; heads = [];
      var flat = order.map(function (it) { return it.g; });
      var lay = state.groupRows && !grp ? GR.layout(flat, GR.make(flat, { minSize: 3, dustSats: state.dustSats, by: state.groupBy })) : flat.map(function (x) { return { type: 'row', row: x }; });          // inside a group's own list nothing is folded again
      lay.forEach(function (x) {
        if (x.type === 'row') { x.row.item.row.hidden = !x.row.item.ok; list.appendChild(x.row.item.row); }
        else list.appendChild(groupBlock(x.group));
      });
      info.textContent = ok === items.length ? '' : ok + ' of ' + items.length + ' match';
      ticks(); clampCtx();
    }
    [knownSel, unspentChk].forEach(function (c) { c.addEventListener('change', render); });
    [sortSel, minIn, fromIn, toIn].forEach(function (c) { c.addEventListener(c === sortSel || c.type === 'date' ? 'change' : 'input', function () { if (c === sortSel) { state.chooseSort = sortSel.value; savePrefs(); } render(); }); });
    groupChk.addEventListener('change', function () { state.groupRows = groupChk.checked; $('groupRows').checked = groupChk.checked; savePrefs(); render(); });
    tickAll.addEventListener('change', function () {                                       // each click goes one step round: top few -> all -> none -> top few; anything else -> all
      var mode = tickMode(), hasTop = visible().length > N, next = mode === 'all' ? 'none' : mode === 'none' ? (hasTop ? 'top' : 'all') : 'all';
      if (next === 'top') topN(); else { items.forEach(function (it) { it.cb.checked = next === 'all' && it.ok; }); ticks(); }
    });
    m.appendChild(list);
    list.addEventListener('keydown', function (e) {
      var boxes = Array.prototype.slice.call(list.querySelectorAll('input[type=checkbox]')).filter(function (b) { return b.offsetParent !== null; }), i = boxes.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' && i >= 0) { boxes[Math.min(boxes.length - 1, i + 1)].focus(); e.preventDefault(); }
      else if (e.key === 'ArrowUp' && i >= 0) { boxes[Math.max(0, i - 1)].focus(); e.preventDefault(); }
      else if (e.key === 'Enter' && !go.disabled) { e.preventDefault(); go.click(); }
    });
    var oneBtn = grp ? null : el('button', { type: 'button', 'class': 'oneticked', text: 'Ticked as one', disabled: 'disabled', title: 'Show the ticked rows as ONE vertex on the trace',
                                             onclick: function () { var ids = items.filter(function (it) { return it.cb.checked; }).map(function (it) { return it.r.id; }); closeCtx(); traceMakeGroup(id, dir, ids, { kind: 'picked' }); } });
    var tickCount = count;
    count = function () { tickCount(); if (oneBtn) oneBtn.disabled = items.filter(function (it) { return it.cb.checked; }).length < 2; };
    m.appendChild(el('div', { 'class': 'chooserfoot' }, [go, oneBtn,
      el('button', { type: 'button', text: 'Cancel', onclick: closeCtx })]));
    render(); topN();
    placeCtx(at || clientPosOf(id));
    var first = m.querySelector('.chooser input'); if (first) first.focus();
  }

  // ---- groups: several hidden neighbours shown as ONE vertex on the trace -----------------------------
  // A group is a view device: it lives in the trace (and the saved session), is drawn on the canvas, and is never written into the graph,
  // so the exports, the analysis and the report's evidence see only what is on the chain. Its members stay hidden until you show them.
  function groupSpecClone(g) {
    var c = { id: g.id, anchor: g.anchor, dir: g.dir, kind: g.kind, party: g.party || null, members: g.members.slice() };
    ['bucket', 'label', 'note', 'tag', 'color', 'shape'].forEach(function (k) { if (g[k]) c[k] = g[k]; });           // its period and what you wrote on it stay with it (Undo, Hide)
    return c;
  }

  /** The members of a group as rows { id, type, amount, time, unspent }, largest first (members that are no longer neighbours of the anchor are left out). */
  /** The "group by" choice as a small select (the same one in the wallet's list, the list behind an arrow and Expansion limits). */
  function groupBySelect(onChange) {
    var s = el('select', { 'aria-label': 'Group rows by', title: 'How rows that look alike are folded together' }, [
      el('option', { value: 'party', text: 'by wallet and small amounts' }), el('option', { value: 'month', text: 'by month' }), el('option', { value: 'week', text: 'by week' }),
      el('option', { value: 'day', text: 'by day' }), el('option', { value: 'year', text: 'by year' })]);
    s.value = state.groupBy;
    s.addEventListener('change', function () { state.groupBy = cleanGroupBy(s.value); $('groupBy').value = state.groupBy; savePrefs(); onChange(); });
    return s;
  }
  function cleanGroupBy(v) { return v === 'party' || GR.BUCKETS.indexOf(v) >= 0 ? v : 'party'; }
  /** What a group of rows is called: "6 transactions to bc1q…", "12 small transactions (each under …)", "9 transactions in Apr 2022". */
  function groupWhat(g, noun, st) {
    if (g.kind === 'time') return plural(st.count, noun) + ' in ' + GR.bucketLabel(g.bucket) + (g.dir === 'in' ? ' (in)' : g.dir === 'out' ? ' (out)' : '');
    if (g.kind === 'party') return plural(st.count, noun) + (g.dir === 'in' ? ' from ' : ' to ') + focusLabel(g.party);
    return plural(st.count, 'small ' + noun) + ' (each under ' + S.fmtBtc(state.dustSats) + ' BTC)';
  }

  function groupRows(grp) {
    var nb = TR.neighbours(state.graph, grp.anchor, grp.dir), rows = [];
    grp.members.forEach(function (id) { var r = nb.get(id); if (r) rows.push(r); });
    return rows.sort(function (a, b) { return b.amount - a.amount || (a.id < b.id ? -1 : 1); });
  }
  /** The text on the canvas: "6 transactions to bc1q…", "12 outputs (small)". */
  function groupText(grp, anchorType, count) {
    var noun = anchorType === 'addr' ? plural(count, 'transaction') : grp.dir === 'next' ? plural(count, 'output') : plural(count, 'input');
    if (grp.kind === 'party' && grp.party) return noun + (grp.dir === 'prev' ? ' from ' : ' to ') + focusLabel(grp.party);
    if (grp.kind === 'time' && grp.bucket) return noun + ' in ' + GR.bucketLabel(grp.bucket);
    return noun + (grp.kind === 'small' ? ' (small)' : '');
  }
  /** The vertex and the edge that stand for a group on the canvas; null when its anchor is gone or none of its members is left. */
  function groupVertex(grp) {
    var a = state.graph.nodes.get(grp.anchor); if (!a) return null;
    var rows = groupRows(grp); if (!rows.length) return null;
    var v = GR.vertex(grp, a.type, rows);
    v.node.groupText = groupText(grp, a.type, rows.length);
    ['label', 'note', 'tag', 'color', 'shape'].forEach(function (k) { if (grp[k]) v.node[k] = grp[k]; });
    return v;
  }
  /** The graph as the canvas draws it: the real one, plus a vertex and an edge for each group in the trace. The real graph is not touched. */
  function viewGraph() {
    var g = state.graph, groups = traceOn() ? Array.from(state.trace.groups.values()) : activeViewGroups();
    if (!groups.length) return g;
    var v = Object.create(Object.getPrototypeOf(g));
    v.nodes = new Map(g.nodes); v.edges = new Map(g.edges); v.adj = new Map(g.adj);
    groups.forEach(function (grp) {
      var gv = groupVertex(grp); if (!gv) return;
      v.nodes.set(gv.node.id, gv.node); v.edges.set(gv.edge.id, gv.edge); v.adj.set(gv.node.id, new Set([gv.edge.id]));
      var adj = new Set(v.adj.get(grp.anchor) || []); adj.add(gv.edge.id); v.adj.set(grp.anchor, adj);        // a copy: the real graph's set stays as it is
    });
    return v;
  }
  /** The vertex of a group by id, or undefined (for the tooltip, the details and the menu). */
  function groupNodeOf(id) { var grp = groupSpec(id), gv = grp && groupVertex(grp); return gv ? gv.node : undefined; }

  // ---- view groups: neighbours the Focus view keeps off the screen, shown as ONE vertex (Flow, Timeline and Force) --------------
  // In the Trace layout a group stands for hidden neighbours of a vertex (state.trace.groups). In the other layouts the same device is kept here: it stands for
  // neighbours of a vertex on the screen that the Focus view keeps off it, so a busy wallet is not buried by them and the Focus view need not be switched off just to
  // see that they exist. Like a trace group it is a view device: saved with the session and the JSON file, drawn, never written into the graph, and its members stay
  // off the screen until you open it. Opening it shows them (which switches the Focus view off, as + show does); with the Focus view off there is nothing left to
  // stand for and the groups open.
  /** The spec of a group vertex in the layout that is showing: a trace group in the Trace layout, a view group elsewhere. */
  function groupSpec(gid) { return traceOn() ? state.trace.groups.get(gid) : state.vgroups.get(gid); }
  function isGroupVertex(id) { return !!groupSpec(id); }
  /** The vertices that view groups keep off the screen. */
  function viewGroupMembers() {
    var s = new Set(); if (traceOn()) return s;
    state.vgroups.forEach(function (grp) { grp.members.forEach(function (m) { s.add(m); }); });
    return s;
  }
  /** The view groups that are drawn: those whose vertex is not hidden (a group goes with the vertex it hangs from). */
  function activeViewGroups() {
    var out = []; if (traceOn()) return out;
    state.vgroups.forEach(function (grp) { if (state.graph.nodes.has(grp.anchor) && !state.hidden.has(grp.anchor)) out.push(grp); });
    return out;
  }
  /**
   * F.computeVisible over what the canvas draws. In the Trace layout the groups are part of the graph. Elsewhere a view group is added to what is visible when the vertex it
   * hangs from is: the Focus view cuts the graph at its hops, and a group is exactly what sits beyond them, so it must not be cut by them.
   */
  function computeView(filter, keep, focus, only, hidden) {
    if (traceOn() || !state.vgroups.size) return F.computeVisible(viewGraph(), filter, keep, focus, only, hidden);
    var vis = F.computeVisible(state.graph, filter, keep, focus, only, hidden);
    activeViewGroups().forEach(function (grp) {
      var gv = vis.nodes.has(grp.anchor) ? groupVertex(grp) : null;
      if (gv) { vis.nodes.add(gv.node.id); vis.edges.add(gv.edge.id); }
    });
    return vis;
  }
  /** Before every draw: a view group needs the Focus view on, its vertex in the workspace, and at least two members that are still its neighbours and were not made the focus. */
  function cleanViewGroups() {
    if (!state.vgroups.size || traceOn()) return;
    if (!state.focusOn) { state.vgroups.clear(); return; }
    var g = state.graph;
    Array.from(state.vgroups.keys()).forEach(function (gid) {
      var grp = state.vgroups.get(gid);
      if (!g.nodes.has(grp.anchor)) { state.vgroups.delete(gid); state.selected.delete(gid); state.pinned.delete(gid); return; }
      var nb = TR.neighbours(g, grp.anchor, grp.dir);
      grp.members = grp.members.filter(function (m) { return nb.has(m) && m !== state.focus; });
      if (grp.members.length < 2) { state.vgroups.delete(gid); state.selected.delete(gid); state.pinned.delete(gid); }
    });
  }
  /** Fold neighbours of `anchor` that are not on the screen into one vertex beside it. Returns the group's id, or null (and says why). */
  function viewMakeGroup(anchor, dir, ids, spec) {
    var g = state.graph; spec = spec || {};
    if (traceOn()) return null;
    if (!state.focusOn) { toast('A group stands for what the Focus view keeps off the screen: switch the Focus view on first.', true); return null; }
    var vis = renderer.data ? renderer.data.visible.nodes : new Set();
    if (!g.nodes.has(anchor) || !vis.has(anchor)) { toast('A group hangs from a vertex on the screen: this one is not on it.', true); return null; }
    var taken = new Set(); state.vgroups.forEach(function (x) { if (x.anchor === anchor && x.dir === dir) x.members.forEach(function (m) { taken.add(m); }); });
    var nb = TR.neighbours(g, anchor, dir), members = [];
    ids.forEach(function (id) { if (nb.has(id) && !vis.has(id) && !taken.has(id) && members.indexOf(id) < 0) members.push(id); });
    if (members.length < 2) { toast('A group needs at least two vertices that are not on the screen.'); return null; }
    var id; do { id = 'grp:' + (++state.vseq); } while (state.vgroups.has(id));
    var made = { id: id, anchor: anchor, dir: dir, kind: spec.kind === 'party' || spec.kind === 'small' || (spec.kind === 'time' && GR.isBucketKey(spec.bucket)) ? spec.kind : 'picked', party: spec.party || null, members: members };
    if (made.kind === 'time') made.bucket = spec.bucket;
    state.vgroups.set(id, made);
    state.selected = new Set([id]); state.selectedEdge = null;
    afterGraphChange({ fit: false }); syncSelection(); scheduleSave();
    toast('Folded ' + plural(members.length, 'vertex', 'vertices') + ' into one. Open the group to show them (that switches the Focus view off).');
    return id;
  }
  /** Open a view group: its members are shown on the graph (the Focus view goes off if it is what kept them away), and the group is gone. */
  function viewExpandGroup(gid) {
    var grp = state.vgroups.get(gid); if (!grp) return false;
    var ids = grp.members.slice();
    state.vgroups.delete(gid); state.selected.delete(gid); state.pinned.delete(gid);
    afterGraphChange({ fit: false });
    showOnGraph(ids);
    syncSelection(); scheduleSave();
    return true;
  }
  function viewDropGroup(gid) { if (!state.vgroups.delete(gid)) return; state.selected.delete(gid); state.pinned.delete(gid); afterGraphChange({ fit: false }); syncSelection(); scheduleSave(); }
  /** The groups of the other layouts as they are saved: what they stand for, and what you wrote on them. */
  function viewGroupData() {
    if (!state.vgroups.size) return undefined;
    var out = []; state.vgroups.forEach(function (grp) { var c = groupSpecClone(grp); out.push(c); });
    return out;
  }
  /** Read saved view groups back: only well-formed ones (an id of our own kind, a vertex id, a direction, a list of vertex ids); refresh drops the rest. */
  function loadViewGroups(list) {
    state.vgroups = new Map(); state.vseq = 0;
    if (!Array.isArray(list)) return;
    list.slice(0, 200).forEach(function (x) {
      if (!x || typeof x !== 'object' || !GR.isGroupId(x.id) || state.vgroups.has(x.id) || typeof x.anchor !== 'string' || !NV.isId(x.anchor) || (x.dir !== 'next' && x.dir !== 'prev') || !Array.isArray(x.members)) return;
      var members = x.members.filter(function (m) { return typeof m === 'string' && NV.isId(m); }).slice(0, 5000).map(canonicalId);
      if (members.length < 2) return;
      var spec = { id: x.id, anchor: canonicalId(x.anchor), dir: x.dir, kind: x.kind === 'party' || x.kind === 'small' || (x.kind === 'time' && GR.isBucketKey(x.bucket)) ? x.kind : 'picked', party: typeof x.party === 'string' && NV.isId(x.party) ? canonicalId(x.party) : null, members: members };
      if (spec.kind === 'time') spec.bucket = x.bucket;
      if (typeof x.label === 'string' && x.label) spec.label = LB.cleanText(x.label, 120);
      if (typeof x.note === 'string' && x.note) spec.note = x.note.slice(0, 4000);
      if (typeof x.tag === 'string' && x.tag) spec.tag = x.tag.slice(0, 40);
      if (typeof x.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(x.color)) spec.color = x.color;
      if (typeof x.shape === 'string' && x.shape) spec.shape = x.shape.slice(0, 20);
      state.vgroups.set(spec.id, spec); state.vseq = Math.max(state.vseq, Number(x.id.slice(4)));
    });
  }

  function traceDropGroup(id) { var T = state.trace; T.groups.delete(id); T.pos.delete(id); T.prov.delete(id); state.selected.delete(id); }
  /** Forget groups whose anchor is gone, and members that are no longer neighbours or are shown; a group of fewer than two is no group. */
  function traceCleanGroups() {
    var T = state.trace, g = state.graph;
    Array.from(T.groups.keys()).forEach(function (gid) {
      var grp = T.groups.get(gid);
      if (!T.shown.has(grp.anchor) || !g.nodes.has(grp.anchor)) { traceDropGroup(gid); return; }
      var nb = TR.neighbours(g, grp.anchor, grp.dir);
      grp.members = grp.members.filter(function (m) { return nb.has(m) && !T.shown.has(m); });
      if (grp.members.length < 2) traceDropGroup(gid);
    });
  }
  var unfoldLog = null;                                                          // while a step that shows vertices is made: the groups they left, as they were, so Undo can fold them back
  /** A vertex that is about to be shown for real leaves any group it was folded into. */
  function traceUnfold(id) {
    var T = state.trace;
    Array.from(T.groups.keys()).forEach(function (gid) {
      var grp = T.groups.get(gid), i = grp.members.indexOf(id);
      if (i < 0) return;
      if (unfoldLog && !unfoldLog.some(function (u) { return u.before.id === gid; })) { var gp = T.pos.get(gid); unfoldLog.push({ before: groupSpecClone(grp), pos: gp ? { x: gp.x, y: gp.y } : null, prov: T.prov.get(gid) || null }); }
      grp.members.splice(i, 1);
      if (grp.members.length < 2) traceDropGroup(gid);
    });
  }

  /**
   * Fold hidden neighbours of `anchor` (the vertices behind its arrow in direction `dir`) into one group vertex beside it. `ids` are the members;
   * spec = { kind: 'party' | 'small' | 'picked', party }. Returns the group's id, or null (fewer than two usable members).
   */
  function traceMakeGroup(anchor, dir, ids, spec) {
    var T = state.trace, g = state.graph; spec = spec || {};
    if (!traceOn() || !T.shown.has(anchor) || !g.nodes.has(anchor)) return null;
    var taken = new Set(); T.groups.forEach(function (x) { if (x.anchor === anchor && x.dir === dir) x.members.forEach(function (m) { taken.add(m); }); });
    var nb = TR.neighbours(g, anchor, dir), members = [];
    ids.forEach(function (id) { if (nb.has(id) && !T.shown.has(id) && !taken.has(id) && members.indexOf(id) < 0) members.push(id); });
    if (members.length < 2) { toast('A group needs at least two vertices that are not shown yet.'); return null; }
    var id = 'grp:' + (++T.seq);
    var made = { id: id, anchor: anchor, dir: dir, kind: spec.kind === 'party' || spec.kind === 'small' || (spec.kind === 'time' && GR.isBucketKey(spec.bucket)) ? spec.kind : 'picked', party: spec.party || null, members: members };
    if (made.kind === 'time') made.bucket = spec.bucket;
    T.groups.set(id, made);
    TR.place(T.pos, anchor, dir, { primary: [{ id: id }], secondary: [] }).forEach(function (v, k) { T.pos.set(k, v); });
    T.prov.set(id, { via: anchor, dir: dir });
    traceRecord({ type: 'group', id: id });
    state.selected = new Set([id]); state.selectedEdge = null; syncSelection();
    traceChanged([id], false);
    return id;
  }

  /**
   * Show members of a group as ordinary vertices: o.limit = the largest few, o.ids = these, neither = all of them. What is left stays folded
   * (a group of fewer than two is dissolved). One undo step takes the shown vertices back and restores the group as it was.
   */
  function traceExpandGroup(gid, o) {
    o = o || {};
    var T = state.trace, grp = T.groups.get(gid);
    if (!grp) return Promise.resolve(false);
    var rows = groupRows(grp), pick = o.ids ? rows.filter(function (r) { return o.ids.indexOf(r.id) >= 0; }) : o.limit ? rows.slice(0, o.limit) : rows;
    if (!pick.length) return Promise.resolve(false);
    var before = groupSpecClone(grp), p0 = T.pos.get(gid), pos = p0 ? { x: p0.x, y: p0.y } : null, prov = T.prov.get(gid) || null, n0 = T.undo.length;
    var chosen = new Set(pick.map(function (r) { return r.id; }));
    grp.members = grp.members.filter(function (m) { return !chosen.has(m); });
    if (grp.members.length < 2) traceDropGroup(gid);                                // one left is just that one
    syncSelection();
    return traceExpand(before.anchor, before.dir, { only: chosen, at: o.at }).then(function (ok) {
      if (!ok) {                                                                    // nothing was shown (an error, or busy): the group stays as it was
        T.groups.set(gid, groupSpecClone(before));
        if (pos) T.pos.set(gid, pos);
        if (prov) T.prov.set(gid, prov);
        traceChanged(null, false);
        return false;
      }
      var revealed = []; T.undo.splice(n0).forEach(function (u) { if (u.type === 'reveal') revealed = revealed.concat(u.ids); });
      traceRecord({ type: 'regroup', before: before, pos: pos, prov: prov, ids: revealed });
      return true;
    });
  }

  // ---- taking things off the screen (always undoable) -------------------------------------------
  /** Hide vertices. They stay loaded and their neighbours' handles count them again, so they can be shown again. */
  function traceHideIds(ids) {
    var T = state.trace, gids = ids.filter(function (id) { return T.groups.has(id); });
    ids = ids.filter(function (id) { return T.shown.has(id); });
    if (!ids.length && !gids.length) return 0;
    if (ids.length && ids.length >= T.shown.size) { toast('Keep at least one vertex on screen: use "Reset to start" or open something else.', true); return 0; }
    T.groups.forEach(function (g, gid) { if (ids.indexOf(g.anchor) >= 0 && gids.indexOf(gid) < 0) gids.push(gid); });         // a group hangs from its anchor: it goes with it
    var items = ids.map(function (id) { var p = T.pos.get(id); return { id: id, pos: p ? { x: p.x, y: p.y } : null, prov: T.prov.get(id) || null, seed: T.seeds.indexOf(id) >= 0 }; });
    gids.forEach(function (gid) { var p = T.pos.get(gid); items.push({ id: gid, pos: p ? { x: p.x, y: p.y } : null, prov: T.prov.get(gid) || null, group: groupSpecClone(T.groups.get(gid)) }); });
    ids.forEach(traceDrop); gids.forEach(traceDropGroup);
    var hadSeed = T.seeds.length; syncSeed();
    if (!T.seeds.length && T.shown.size) {                                         // every starting point was hidden: the oldest remaining vertex becomes the start
      var first = Array.from(T.shown)[0]; T.seeds = [first]; T.seed = first;
    }
    traceRecord({ type: 'hide', items: items });
    syncSelection(); traceChanged(null, false);
    return ids.length + gids.length;
  }
  function traceHideSelected() {
    var ids = traceSelected();
    if (!ids.length) { toast('Select the vertices to hide first (click, Shift-click, or Ctrl+A).'); return; }
    var k = traceHideIds(ids); if (k) toast('Hid ' + k + (k === 1 ? ' vertex' : ' vertices') + ' (they stay loaded; Ctrl+Z brings them back).');
  }
  function traceKeepOnly(ids) {
    var T = state.trace; ids = ids.filter(function (id) { return T.shown.has(id) || T.groups.has(id); });
    if (!ids.length) { toast('Select the vertices to keep first.'); return; }
    var keep = new Set(ids), rest = Array.from(T.shown).filter(function (id) { return !keep.has(id); }).concat(Array.from(T.groups.keys()).filter(function (id) { return !keep.has(id); }));
    if (!rest.length) { toast('Everything shown is selected: nothing to hide.'); return; }
    var k = traceHideIds(rest); if (k) toast('Kept ' + ids.length + ', hid ' + k + ' (Ctrl+Z brings them back).');
  }
  /** A vertex and everything that was revealed because of it. */
  function traceBranch(id) { return [id].concat(TR.descendants(state.trace.prov, id)).filter(function (x) { return state.trace.shown.has(x) || state.trace.groups.has(x); }); }
  function traceHideBranch(id) {
    var ids = traceBranch(id), k = traceHideIds(ids);
    if (k) toast('Hid ' + k + (k === 1 ? ' vertex' : ' vertices') + ' (Ctrl+Z brings them back).');
  }
  function traceSelectBranch(id) { state.selected = new Set(traceBranch(id)); state.selectedEdge = null; syncSelection(); }
  function traceSelectAll() { state.selected = new Set(Array.from(state.trace.shown).filter(function (id) { return state.graph.nodes.has(id); }).concat(Array.from(state.trace.groups.keys()))); state.selectedEdge = null; syncSelection(); }

  function traceUndoStep() {
    var T = state.trace, last = T.undo.pop();
    if (!last) return false;
    var back = [], fit = false, ok = true, direct = false;
    /** The groups a step had taken vertices out of, as they were before it (only where their anchor is still on the trace). */
    function refold(list) {
      (list || []).forEach(function (u) {
        var S0 = state.trace; if (!S0.shown.has(u.before.anchor)) return;
        S0.groups.set(u.before.id, groupSpecClone(u.before));
        if (u.pos) S0.pos.set(u.before.id, u.pos); if (u.prov) S0.prov.set(u.before.id, u.prov);
        back.push(u.before.id);
      });
    }
    if (last.type === 'restart') {                                                 // the trace as it was before "Reset to start" / "Start over", with its own steps
      var keepUndo = last.snap.undo;
      if (loadTraceData(last.snap.data)) { state.trace.undo = keepUndo; T = state.trace; traceSanitize(); T = state.trace; back = Array.from(T.shown); fit = true; }
      else { T.undo.push(last); ok = false; }
    } else if (last.type === 'group') {                                            // a group was made: take it apart (its members were never shown)
      traceDropGroup(last.id);
    } else if (last.type === 'regroup') {                                          // some of a group were shown: hide those again and put the group back as it was
      last.ids.forEach(traceDrop);
      T.groups.set(last.before.id, groupSpecClone(last.before));
      if (last.pos) T.pos.set(last.before.id, last.pos);
      if (last.prov) T.prov.set(last.before.id, last.prov);
      back.push(last.before.id);
    } else if (last.type === 'hide') {
      last.items.forEach(function (it) {
        if (it.group) {                                                            // a hidden group comes back as a group
          T.groups.set(it.id, groupSpecClone(it.group)); back.push(it.id);
          if (it.pos) T.pos.set(it.id, it.pos);
          if (it.prov) T.prov.set(it.id, it.prov);
          return;
        }
        T.shown.add(it.id); back.push(it.id);
        if (it.pos) T.pos.set(it.id, it.pos);
        if (it.prov) T.prov.set(it.id, it.prov);
        if (it.seed && T.seeds.indexOf(it.id) < 0) T.seeds.push(it.id);
      });
    } else if (last.type === 'seed') {
      T.seeds = T.seeds.filter(function (s) { return s !== last.id; });
      if (last.added) { traceDrop(last.id); refold(last.unfolded); }
    } else if (last.type === 'layout') {                                           // a Re-layout: every vertex goes back to where it was
      if (last.pos) { last.pos.forEach(function (a) { if (T.shown.has(a[0]) || T.groups.has(a[0])) T.pos.set(a[0], { x: a[1], y: a[2] }); }); if (last.pins) pinsRestore(last.pins); fit = true; }
      else if (last.arr === state.arrange) { posSnapRestore(last.snap); direct = true; }
      else { toast('That Re-layout was in another arrangement: nothing to take back here.'); ok = false; }
    } else { last.ids.forEach(traceDrop); refold(last.unfolded); }
    if (!T.seeds.length && T.shown.size) T.seeds = [Array.from(T.shown)[0]];
    syncSeed(); syncSelection();
    if (direct) { refresh({}); updateTraceUi(); } else traceChanged(back, fit);
    return ok;
  }
  // ---- Undo, Redo and taking back a Re-layout ---------------------------------------------------------
  /** What an Undo step did, in a few words: the Undo and Redo buttons of the Trace bar name it. */
  function stepName(s) {
    switch (s.type) {
      case 'reveal': return 'Reveal ' + plural(s.ids.length, 'vertex', 'vertices');
      case 'hide': return 'Hide ' + plural((s.items || s.ids || []).length, 'vertex', 'vertices');
      case 'show': return 'Show ' + plural((s.ids || []).length, 'vertex', 'vertices') + ' again';
      case 'group': return 'Group';
      case 'regroup': return 'Show part of a group';
      case 'seed': return 'Add a starting point';
      case 'restart': return 'Start over';
      default: return s.name || 'Re-layout';
    }
  }
  /** Record a step the Undo button can take back. A new step also ends the chain of steps Redo could put back. */
  function traceRecord(step) { var T = state.trace; T.undo.push(step); T.redo = []; }

  /** The trace as plain data, with its Undo steps: what Redo puts back after an Undo. null for an empty trace. */
  function traceSnap() { var d = traceData(); return d ? { data: d, undo: clone(state.trace.undo) } : null; }

  /** Which vertices were dragged, and where to: [id, x, y]. A step of the Columns arrangement that can move them keeps this for Undo and Redo. */
  function pinsList() { var out = []; state.pinned.forEach(function (p, id) { out.push([id, p.x, p.y]); }); return out; }
  function pinsRestore(list) { state.pinned = new Map(list.map(function (a) { return [a[0], { x: a[1], y: a[2] }]; })); }
  /** Where every vertex is drawn and which ones were dragged: what a Re-layout overwrites and Undo puts back. */
  function posSnap() {
    var cur = [], pinned = [];
    renderer.cur.forEach(function (p, id) { cur.push([id, p.x, p.y]); });
    state.pinned.forEach(function (p, id) { pinned.push([id, p.x, p.y]); });
    return { cur: cur, pinned: pinned };
  }
  function posSnapRestore(s) {
    var m = new Map();
    s.cur.forEach(function (a) { m.set(a[0], { x: a[1], y: a[2] }); });
    state.pinned = new Map(s.pinned.map(function (a) { return [a[0], { x: a[1], y: a[2] }]; }));
    if (state.layoutRes) state.layoutRes.pos = m;
    renderer.setPositions(m, false);
  }
  function posKey(list) { return JSON.stringify(list.map(function (a) { return [a[0], Math.round(a[1] * 10), Math.round(a[2] * 10)]; }).sort()); }

  function traceUndo() {
    var T = state.trace; if (!T.undo.length) return;
    var snap = traceSnap(), last = T.undo[T.undo.length - 1], redo = T.redo, arr = state.arrange;
    var view = last.type === 'layout' && last.arr ? posSnap() : null, pins = last.type === 'layout' && last.pins ? pinsList() : null;
    var ok = traceUndoStep();
    var N = state.trace; N.redo = redo;
    if (ok && snap) redo.push({ snap: snap, len: N.undo.length, view: view, arr: arr, pins: pins, name: stepName(last) });
    updateTraceUi();
  }
  function traceRedo() {
    var T = state.trace, e = T.redo.length ? T.redo[T.redo.length - 1] : null;
    if (!e) return;
    if (e.len !== T.undo.length) { T.redo = []; updateTraceUi(); return; }           // something new was done since: there is nothing to put back any more
    T.redo.pop();
    var redo = T.redo, was = new Set(T.shown);
    if (!loadTraceData(e.snap.data)) { T.redo = redo; toast('Could not put that back.', true); return; }
    state.trace.undo = clone(e.snap.undo); traceSanitize(); state.trace.redo = redo;
    var N = state.trace, added = Array.from(N.shown).filter(function (id) { return !was.has(id); });
    if (e.pins) pinsRestore(e.pins);
    syncSeed(); syncSelection();
    if (e.view && e.arr === state.arrange) { posSnapRestore(e.view); refresh({}); updateTraceUi(); }
    else traceChanged(added, !added.length);
  }
  function canRedo() {
    if (traceOn()) { var T = state.trace, e = T.redo.length ? T.redo[T.redo.length - 1] : null; return !!e && e.len === T.undo.length; }
    return state.hideRedo.length > 0;
  }
  function redoLast() { if (traceOn()) traceRedo(); else hideRedoLast(); }

  /** The positions of what the trace shows, as [id, x, y]: what the Columns arrangement keeps and a Re-layout overwrites. */
  function tracePosList() {
    var T = state.trace, out = [];
    T.pos.forEach(function (p, id) { if (T.shown.has(id) || T.groups.has(id)) out.push([id, p.x, p.y]); });
    return out;
  }
  /** Re-layout outside the Columns arrangement: release the dragged vertices and place everything again, as one step Undo can take back. */
  function relayoutAll() {
    var before = posSnap(), arr = state.arrange, lay = state.layout, inTrace = traceOn();
    state.pinned.clear(); refresh({ relayout: true, fit: true });
    var after = [];
    if (state.layoutRes && state.layoutRes.pos) state.layoutRes.pos.forEach(function (p, id) { after.push([id, p.x, p.y]); });
    var ids = new Set(after.map(function (a) { return a[0]; }));
    if (!before.pinned.length && posKey(before.cur.filter(function (a) { return ids.has(a[0]); })) === posKey(after)) return;      // nothing moved
    if (inTrace) traceRecord({ type: 'layout', arr: arr, snap: before });
    else { state.hideUndo.push({ type: 'layout', layout: lay, snap: before }); state.hideRedo = []; }
    updateTraceUi();
    toast('Re-arranged. Undo (Ctrl+Z) puts every vertex back where it was.', false, { text: 'Undo', fn: undoLast });
  }
  function layoutStepUndo(e) {
    if (e.layout !== state.layout) { toast('That Re-layout was in another layout: nothing to take back here.'); return; }
    e.after = posSnap(); posSnapRestore(e.snap); state.hideRedo.push(e); refresh({}); updateTraceUi();
  }
  function layoutStepRedo(e) {
    if (e.layout !== state.layout || !e.after) { toast('That Re-layout was in another layout: nothing to put back here.'); return; }
    posSnapRestore(e.after); state.hideUndo.push(e); refresh({}); updateTraceUi();
  }

  // ---- Spread, Tighten and Declutter: moving vertices without placing them all again ------------------------------------------------------------
  /** Where the positions of what is drawn are kept: the trace's own in the Columns arrangement, the layout's otherwise. */
  function posStore() { return traceOn() && state.arrange === 'columns' ? state.trace.pos : state.layoutRes && state.layoutRes.pos ? state.layoutRes.pos : null; }
  /** Change positions as one step that Undo (Ctrl+Z) takes back, like a Re-layout: `change()` moves what it moves in the store and returns how many vertices it moved. */
  function layoutEdit(change, name) {
    var columns = traceOn() && state.arrange === 'columns', inTrace = traceOn(), lay = state.layout, arr = state.arrange, before = columns ? tracePosList() : posSnap(), pins = columns ? pinsList() : null;
    var n = change();
    if (!n) return 0;
    if (columns) { traceRecord({ type: 'layout', pos: before, pins: pins, name: name }); refresh({ traceChanged: true }); }
    else {
      renderer.setPositions(state.layoutRes.pos, false);
      if (inTrace) traceRecord({ type: 'layout', arr: arr, snap: before, name: name }); else { state.hideUndo.push({ type: 'layout', layout: lay, snap: before, name: name }); state.hideRedo = []; }
      refresh({});
    }
    updateTraceUi();
    return n;
  }
  /**
   * Spread (factor > 1) or tighten (< 1): every vertex moves away from, or towards, the middle of what is on screen, so the arrangement stays and the room between the
   * vertices changes. What you dragged stays pinned (and moves with the rest); where x is time only the heights change. The view is not fitted again: Fit (F) shows it all.
   */
  function spreadLayout(factor) {
    var vis = renderer.data && renderer.data.visible ? renderer.data.visible.nodes : null, store = posStore();
    if (!vis || vis.size < 2 || !store) { toast('Nothing to ' + (factor > 1 ? 'spread' : 'tighten') + ': fewer than two vertices are on screen.'); return; }
    var lockX = timeScaleOn();
    var n = layoutEdit(function () {
      var cur = new Map(); vis.forEach(function (id) { var p = store.get(id) || renderer.cur.get(id); if (p) cur.set(id, p); });
      var about = L.spread(cur, factor, { lockX: lockX }).about, all = L.spread(store, factor, { lockX: lockX, about: about });
      all.pos.forEach(function (p, id) { store.set(id, p); });
      state.pinned.forEach(function (p, id) { state.pinned.set(id, L.spread(new Map([[id, p]]), factor, { lockX: lockX, about: about }).pos.get(id)); });
      return all.pos.size;
    }, factor > 1 ? 'Spread' : 'Tighten');
    if (n) toast((factor > 1 ? 'More room between the vertices' : 'The vertices are closer together') + (factor > 1 ? ' (Fit, F, shows it all)' : '') + '. Undo (Ctrl+Z) puts them back.', false, { text: 'Undo', fn: undoLast });
  }
  /**
   * One look at what overlaps right now: draw once to see what each vertex takes up (Renderer.footprints and edgeFootprints, at this zoom) and say where the vertices that touch
   * another one, sit on the line of an edge they are not an end of, or are under its amount, should go (HoplineLayout.declutter). { pos, moved, settled }.
   */
  function declutterStep() {
    var fp = renderer.footprints(), k = renderer.view.k, cur = new Map(), boxes = new Map();
    fp.forEach(function (b, id) {
      var p = renderer.cur.get(id); if (!p) return;
      cur.set(id, { x: p.x, y: p.y }); boxes.set(id, { l: b.l / k, t: b.t / k, r: b.r / k, b: b.b / k });
    });
    var edges = renderer.edgeFootprints().map(function (e) { return { a: e.a, b: e.b, half: (e.w / 2 + 2) / k, label: e.label ? { t: e.label.t, w: e.label.w / k, h: e.label.h / k, dy: e.label.dy / k } : null }; });
    return L.declutter(cur, boxes, { pad: 5 / k, stay: new Set(state.pinned.keys()), lockX: timeScaleOn(), edges: edges });
  }
  /**
   * Move apart only the vertices whose shapes, labels, badges or handles touch, and the vertices that sit on the line of an edge they are not an end of or under its amount; everything
   * else stays where it is. What you dragged gives way last: next to a vertex you did not drag it stays and the other one moves, but two dragged ones that touch, or a dragged one on
   * the line of an edge, would never clear otherwise, so those move, as little as it takes, and stay pinned where they are now. Where x is time only the heights change. Moving a
   * vertex moves its edges and their amounts (which the canvas places again), so it looks again after each move, up to six times, and it is one Undo step.
   */
  function declutterLayout() {
    var store = posStore(), first = store && renderer.footprints().size >= 2 ? declutterStep() : null;
    if (!first) { toast('Nothing to declutter: fewer than two vertices are on screen.'); return; }
    if (!first.moved) { toast('Nothing overlaps: every vertex has its own room, with its label and handles, at this zoom.'); return; }
    var all = new Set(), dragged = new Set(), settled = true;
    var n = layoutEdit(function () {
      var start = new Map(); renderer.cur.forEach(function (p, id) { start.set(id, { x: p.x, y: p.y }); });
      var res = first;
      for (var round = 0; round < 6 && res && res.moved; round++) {
        settled = res.settled;
        var now = new Map(renderer.cur);
        res.pos.forEach(function (p, id) { store.set(id, p); now.set(id, p); all.add(id); if (state.pinned.has(id)) { state.pinned.set(id, { x: p.x, y: p.y }); dragged.add(id); } });
        renderer.setPositions(now, true);                                                  // at once, so that the next look sees the new places
        res = round < 5 ? declutterStep() : null;
      }
      renderer.setPositions(start, true);                                                  // and back, so that the move to the new places is animated as one
      return all.size;
    }, 'Declutter');
    if (n) toast('Moved ' + plural(n, 'vertex', 'vertices') + ' apart so that nothing touches' + (dragged.size ? ' (' + dragged.size + ' of them you had dragged, which stay pinned where they are now)' : '') + (settled ? '' : ' (some still do: run it again)') + '. Undo (Ctrl+Z) puts them back.', false, { text: 'Undo', fn: undoLast });
  }

  function traceReset() {
    var T = state.trace; if (!T.seed) return;
    var seed = T.seed;
    traceRestart(seed); state.selected = new Set([seed]); syncSelection(); traceChanged(null, true);
  }
  /** [ and ] in a trace: expand the selected wallet or transaction, or the start. */
  function traceKey(dir) {
    var id = Array.from(state.selected).filter(function (x) { return state.trace.shown.has(x) && walletOrTx(x); })[0] || state.trace.seed;
    if (id) traceExpand(id, dir);
  }
  /** Re-run the automatic left-to-right layout over what is shown (positions are otherwise yours). */
  function traceTidy() {
    if (state.arrange !== 'columns') { relayoutAll(); return; }
    var T = state.trace, before = tracePosList(), vg = viewGraph(), vis = F.computeVisible(vg, state.filter, state.keep, null, traceOnly());
    L.layoutFlow(vg, vis, {}).pos.forEach(function (p, id) { T.pos.set(id, { x: p.x, y: p.y }); });
    if (posKey(before) !== posKey(tracePosList())) {
      traceRecord({ type: 'layout', pos: before });
      toast('Re-arranged. Undo (Ctrl+Z) puts every vertex back where it was.', false, { text: 'Undo', fn: undoLast });
    }
    traceChanged(null, true);
  }

  /** The trace as plain data for the saved session and the export. */
  function traceData() {
    var T = state.trace; if (!T.seed) return null;
    var pos = {}, prov = {};
    T.pos.forEach(function (p, id) { if (T.shown.has(id)) pos[id] = [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]; });
    T.prov.forEach(function (p, id) { if (T.shown.has(id)) prov[id] = [p.via, p.dir]; });
    var out = { seed: T.seed, seeds: T.seeds.slice(), shown: Array.from(T.shown), pos: pos, prov: prov };
    if (T.groups.size) {                                                           // groups are saved by what they stand for; their vertex and edge are rebuilt from the graph
      out.groups = Array.from(T.groups.values()).map(function (g) { var p = T.pos.get(g.id); var o = { id: g.id, anchor: g.anchor, dir: g.dir, kind: g.kind, party: g.party, members: g.members.slice(), pos: p ? [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10] : null };
        ['bucket', 'label', 'note', 'tag', 'color', 'shape'].forEach(function (k) { if (g[k]) o[k] = g[k]; });
        return o; });
      out.seq = T.seq;
    }
    return out;
  }
  function loadTraceData(d) {
    if (!d || typeof d !== 'object' || typeof d.seed !== 'string' || !NV.isId(d.seed)) return false;
    var T = state.trace, shown = new Set(), pos = new Map(), prov = new Map();
    (Array.isArray(d.shown) ? d.shown : []).slice(0, 5000).forEach(function (id) { if (typeof id === 'string' && NV.isId(id)) shown.add(canonicalId(id)); });
    var seed = canonicalId(d.seed); shown.add(seed);
    var seeds = (Array.isArray(d.seeds) ? d.seeds : []).filter(function (id) { return typeof id === 'string' && NV.isId(id); }).map(canonicalId).filter(function (id) { return shown.has(id); });
    if (seeds.indexOf(seed) < 0) seeds.unshift(seed);
    if (d.pos && typeof d.pos === 'object') Object.keys(d.pos).forEach(function (id) {
      var a = d.pos[id]; if (NV.isId(id) && Array.isArray(a) && a.length === 2 && isFinite(a[0]) && isFinite(a[1]) && Math.abs(a[0]) < 1e6 && Math.abs(a[1]) < 1e6) pos.set(canonicalId(id), { x: a[0], y: a[1] });
    });
    if (d.prov && typeof d.prov === 'object') Object.keys(d.prov).forEach(function (id) {
      var a = d.prov[id]; if (NV.isId(id) && Array.isArray(a) && typeof a[0] === 'string' && NV.isId(a[0]) && (a[1] === 'next' || a[1] === 'prev')) prov.set(canonicalId(id), { via: canonicalId(a[0]), dir: a[1] });
    });
    var i = 0;
    shown.forEach(function (id) { if (!pos.has(id)) { pos.set(id, id === seed ? { x: 0, y: 0 } : { x: (i % 8) * 200, y: Math.floor(i / 8) * 60 + 120 }); i++; } });
    T.seed = seeds[0]; T.seeds = seeds; T.shown = shown; T.pos = pos; T.prov = prov; T.undo = []; T.redo = []; T.groups = new Map(); T.seq = 0;
    if (Array.isArray(d.groups)) d.groups.slice(0, 200).forEach(function (x) {      // groups: only well-formed ones whose anchor is on the trace
      if (!x || typeof x !== 'object' || !GR.isGroupId(x.id) || T.groups.has(x.id)) return;
      var anchor = typeof x.anchor === 'string' && NV.isId(x.anchor) ? canonicalId(x.anchor) : null;
      if (!anchor || !shown.has(anchor) || (x.dir !== 'next' && x.dir !== 'prev') || !Array.isArray(x.members)) return;
      var members = x.members.slice(0, 5000).filter(function (m) { return typeof m === 'string' && NV.isId(m); }).map(canonicalId);
      if (members.length < 2) return;
      var spec = { id: x.id, anchor: anchor, dir: x.dir, kind: x.kind === 'party' || x.kind === 'small' || (x.kind === 'time' && GR.isBucketKey(x.bucket)) ? x.kind : 'picked',
                   party: typeof x.party === 'string' && NV.isId(x.party) ? canonicalId(x.party) : null, members: members };
      var lab = typeof x.label === 'string' ? LB.cleanText(x.label, 120) : '', nt = typeof x.note === 'string' ? x.note.slice(0, 4000) : '';
      if (spec.kind === 'time') spec.bucket = x.bucket;
      if (lab) spec.label = lab; if (nt) spec.note = nt;
      ['tag', 'color', 'shape'].forEach(function (k) { if (typeof x[k] === 'string') spec[k] = x[k]; }); TG.sanitize(spec);                    // only valid tags, colours and shapes ever reach a canvas
      T.groups.set(x.id, spec);
      var gp = Array.isArray(x.pos) && x.pos.length === 2 && isFinite(x.pos[0]) && isFinite(x.pos[1]) && Math.abs(x.pos[0]) < 1e6 && Math.abs(x.pos[1]) < 1e6 ? { x: x.pos[0], y: x.pos[1] } : null, ap = pos.get(anchor) || { x: 0, y: 0 };
      T.pos.set(x.id, gp || { x: ap.x + (x.dir === 'next' ? 200 : -200), y: ap.y });
      T.prov.set(x.id, { via: anchor, dir: x.dir });
      T.seq = Math.max(T.seq, parseInt(x.id.slice(4), 10) || 0);
    });
    if (typeof d.seq === 'number' && isFinite(d.seq)) T.seq = Math.max(T.seq, Math.min(1000000000, Math.floor(d.seq)));
    return true;
  }
  /** After a graph was merged in: forget trace vertices that are not in it. */
  function traceSanitize() {
    var T = state.trace, g = state.graph;
    Array.from(T.shown).forEach(function (id) { if (!g.nodes.has(id)) { T.shown.delete(id); T.pos.delete(id); T.prov.delete(id); } });
    syncSeed();
    if (!T.seeds.length && T.shown.size) { T.seeds = [Array.from(T.shown)[0]]; T.seed = T.seeds[0]; }
    if (!T.shown.size) state.trace = emptyTrace(); else traceCleanGroups();
  }
  /** A vertex was deleted from the workspace altogether. */
  function traceForget(ids) {
    var T = state.trace;
    ids.forEach(function (id) { T.shown.delete(id); T.pos.delete(id); T.prov.delete(id); });
    syncSeed();
    if (!T.seeds.length && T.shown.size) { T.seeds = [Array.from(T.shown)[0]]; T.seed = T.seeds[0]; }
    if (!T.shown.size) state.trace = emptyTrace(); else traceCleanGroups();
  }

  // ---- Previous / Next: follow the money ------------------------------------------------------
  function stepOpts() { return { viaWallets: state.viaWallets }; }
  function closeStepMenu() {
    var m = $('stepMenu'); if (m.hidden) return;
    m.hidden = true; $('stepPrev').setAttribute('aria-expanded', 'false'); $('stepNext').setAttribute('aria-expanded', 'false');
  }

  var KIND_NAME = { tx: 'Transaction', addr: 'Wallet', coinbase: 'Coinbase', data: 'OP_RETURN', nonstd: 'Output' };

  function renderStepBar() {
    var bar = $('stepbar'), g = state.graph, id = state.focus, n = id && g.nodes.get(id);
    closeStepMenu();
    if (!n || traceOn()) { bar.hidden = true; return; }
    bar.hidden = false;
    var c = ST.counts(g, id, stepOpts());
    [['prev', c.prev, $('stepPrev'), $('stepPrevN')], ['next', c.next, $('stepNext'), $('stepNextN')]].forEach(function (x) {
      x[2].disabled = x[1] === 0; x[3].textContent = x[1] ? String(x[1]) : '';
      x[2].title = x[1] === 0 ? ST.emptyReason(g, id, x[0], stepOpts()) : (x[0] === 'prev' ? 'Where the money came from ([)' : 'Where the money went (])');
    });
    $('stepKind').textContent = KIND_NAME[n.type] || 'Vertex';
    $('stepName').textContent = focusLabel(id).replace(/^tx /, '');
    var sc = $('stepCopy'), plain = n.type === 'tx' ? n.txid : n.type === 'addr' ? n.address : null, what = n.type === 'tx' ? 'transaction id' : 'address';
    sc.hidden = !plain; sc.title = 'Copy ' + what; sc.setAttribute('aria-label', 'Copy ' + what); sc.onclick = plain ? function () { copy(plain, what); sc.classList.add('done'); setTimeout(function () { sc.classList.remove('done'); }, 1200); } : null;
    var amt = '';
    if (n.type === 'tx') amt = (n.time != null ? S.fmtTime(n.time, false) + ' · ' : n.confirmed === false ? 'unconfirmed · ' : '') + (n.loaded ? amountText(n.valueOut, n.time) : 'not loaded');
    else if (n.type === 'addr') amt = 'received ' + mixText(S.fmtBtc(n.received) + ' BTC', fiatSum(n, true)) + (n.txCount != null ? ' · ' + fmtInt(n.txCount) + ' txs on chain' + (M.historyRead(n) || !M.historyOpen(n) ? '' : ', history not loaded') : ' · history not loaded');
    $('stepAmt').textContent = amt;
    var load = $('stepLoad');
    load.hidden = !(n.type === 'addr' && M.historyOpen(n));
    load.textContent = n.histNext ? 'Load more history' : 'Load history';
  }

  /** Describe one step row for the list: { what, sub, amt, title }. */
  /** When something happened, to the minute and in UTC; when it is not known, why: "unconfirmed" (not in a block yet) or "date unknown" (its details are not loaded). `node`: the transaction, if there is one. */
  function stampText(time, node) {
    if (time != null) return S.fmtTime(time);
    if (node && node.confirmed === false) return 'unconfirmed';
    return node && node.loaded === false ? 'date unknown (not loaded yet)' : 'date unknown';
  }
  function stepRowText(r) {
    var g = state.graph, node = r.id && g.nodes.get(r.id), via = r.via && g.nodes.get(r.via);
    var viaText = via ? 'via ' + focusLabel(via.id) : '';
    var what, sub = '';
    if (r.type === 'addr') {
      what = focusLabel(r.id);
      var known = node && node.address && KNOWN[node.address];
      if (known && node.label) what += ' (' + known.label + ')';              // without your own label the known one is already the name
      sub = [stampText(r.time, null), r.spent === true ? 'spent' + (r.spender ? ' in ' + S.shortId(r.spender, 5) : '') : r.spent === false ? 'unspent so far' : ''].filter(Boolean).join(' · ');       // the time of the transaction that links it
    } else if (r.type === 'tx') {
      what = 'tx ' + S.shortId(node ? node.txid : r.id.slice(3), 6);
      sub = [stampText(node && node.time != null ? node.time : r.time, node), viaText].filter(Boolean).join(' · ');
    } else {
      what = r.type === 'coinbase' ? 'Coinbase' : r.type === 'unspent' ? 'Unspent output' : r.type === 'data' ? 'OP_RETURN data' : 'Non-standard output';
      sub = [r.note, viaText].filter(Boolean).join(' · ');
    }
    if (r.count > 1) sub = (sub ? sub + ' · ' : '') + r.count + ' transfers';
    return { what: what, sub: sub, amt: mixText(S.fmtBtc(r.amount) + ' BTC', fiatOf(r.amount, r.time)) };
  }

  function openStepMenu(dir) {
    var g = state.graph, rows = ST.neighbours(g, state.focus, dir, stepOpts()), menu = $('stepMenu');
    menu.textContent = '';
    menu.appendChild(el('div', { 'class': 'menuhead', text: dir === 'prev' ? 'Previous: where the money came from' : 'Next: where the money went' }));
    rows.forEach(function (r) {
      var t = stepRowText(r), kids = [el('span', { 'class': 'what' }, [t.what, t.sub ? el('small', { text: t.sub }) : null]), el('span', { 'class': 'amt', text: t.amt })];
      if (r.navigable) {
        var rowBtn = el('button', { type: 'button', 'class': 'steprow', role: 'menuitem', title: r.id, onclick: function () { closeStepMenu(); stepTo(r); } }, kids);
        menu.appendChild(/^(tx|addr):/.test(r.id) ? el('div', { 'class': 'steprowwrap' }, [rowBtn, copyBtn(plainId(r.id), r.id.indexOf('tx:') === 0 ? 'transaction id' : 'address')]) : rowBtn);
      }
      else menu.appendChild(el('div', { 'class': 'steprow info' }, kids));
    });
    $('toast').hidden = true;
    menu.style.left = dir === 'prev' ? '0' : 'auto'; menu.style.right = dir === 'next' ? '0' : 'auto';
    menu.hidden = false;
    $('stepPrev').setAttribute('aria-expanded', String(dir === 'prev')); $('stepNext').setAttribute('aria-expanded', String(dir === 'next'));
    var first = menu.querySelector('button'); if (first) first.focus();
  }

  function stepTo(row) { navigate(row.id, { light: true }); }

  /** Previous / Next: one place to go means going; several open the list. */
  function stepClick(dir) {
    if (!state.focus || !state.graph.nodes.has(state.focus)) return;
    var menuOpenFor = !$('stepMenu').hidden && $('stepMenu').firstChild && $('stepMenu').firstChild.textContent.indexOf(dir === 'prev' ? 'Previous' : 'Next') === 0;
    if (menuOpenFor) { closeStepMenu(); return; }
    var go = ST.neighbours(state.graph, state.focus, dir, stepOpts()).filter(function (r) { return r.navigable; });
    if (!go.length) { toast(ST.emptyReason(state.graph, state.focus, dir, stepOpts())); return; }
    if (go.length === 1) { stepTo(go[0]); return; }
    openStepMenu(dir);
  }

  /** Back / forward by `delta` steps through the trail. */
  function stepNav(delta) {
    var target = state.nav.index + delta;
    if (target < 0 || target >= state.nav.entries.length || !delta) return;
    if (state.histOk) window.history.go(delta);                        // the popstate handler does the rest
    else { var id = state.nav.goto(target); if (id) navigate(id, { fromHistory: true }); }
  }

  function onPopState() {
    if (SH.isShareHash(window.location.hash)) { openShared(window.location.hash); return; }          // a share link pasted into the address bar of a page that is open
    if (SH.isIdsHash(window.location.hash)) { openIdLink(window.location.hash); return; }
    var p = NV.parseHash(window.location.hash);
    if (!p) return;
    p.id = canonicalId(p.id);
    if (state.nav.entries[p.index] === p.id) {
      if (p.index !== state.nav.index) { state.nav.goto(p.index); navigate(p.id, { fromHistory: true }); }
    } else {                                                           // an address typed or shared by hand
      state.nav.reset(); navigate(p.id);
    }
  }

  /** More of a wallet's history (the next pages after what is loaded). Resolves when it is done; the details panel is drawn again. */
  function loadMoreHistory(id, o) {
    var n = state.graph.nodes.get(id);
    if (!n || n.type !== 'addr') return Promise.resolve(null);
    var more = n.histNext;
    return run((more ? 'More history of ' : 'History of ') + S.shortId(n.address, 8), function () {
      return state.explorer.expandAddress(n.address, { pages: state.capPages, cap: state.capPages * 25, after: more || undefined }).then(function (r) {
        var node = state.graph.nodes.get(id);
        if (node) { node.histNext = r.last || null; node.histDone = !r.last && !r.truncated && !(r.errors && r.errors.length); }
        return r;
      });
    }, o).then(function (r) { showInspector(); return r; });
  }
  function expandNode(id, direction) {
    var n = state.graph.nodes.get(id); if (!n) return;
    if (n.type === 'tx') {
      var dirLabel = direction === 'forward' ? 'spenders' : direction === 'backward' ? 'funding transactions' : 'both directions';
      return run('Expand ' + S.shortId(n.txid, 6) + ' (' + dirLabel + ')', function () { return state.explorer.expandTx(n.txid, direction || 'both', state.capTx); });
    } else if (n.type === 'addr') {
      loadMoreHistory(id);
    } else {
      toast('Nothing to expand here: this is a ' + (n.type === 'coinbase' ? 'coinbase (newly created coins)' : n.type === 'data' ? 'OP_RETURN data output' : 'non-standard output') + '.');
    }
  }

  // ---- bringing what is loaded up to date ---------------------------------------------------------
  // A file or a session shows the chain as it was when it was made: a wallet whose history was loaded is marked complete and is not asked again. "Update from the chain" asks the
  // server again (never what the browser kept) about what can have changed. It runs when asked, or when "Update from the chain when I open a file" is on and a file is opened.
  var STALE_MS = 10 * 60 * 1000, TRACE_NEW_MAX = 60;
  function ago(ms) {
    var m = Math.max(1, Math.round(ms / 60000));
    if (m < 90) return plural(m, 'minute');
    var hrs = Math.round(m / 60);
    return hrs < 48 ? plural(hrs, 'hour') : plural(Math.round(hrs / 24), 'day');
  }
  function planText(p) {
    var bits = [];
    if (p.wallets.length) bits.push(plural(p.wallets.length, 'wallet'));
    if (p.confirm.length) bits.push(plural(p.confirm.length, 'unconfirmed transaction'));
    if (p.spends.length) bits.push(plural(p.spends.length, 'transaction') + ' with an output not known to be spent');
    return bits.join(', ');
  }
  /** The Update button: off while there is nothing loaded or something is running. */
  function syncUpdateBtn() { var b = $('btnUpdate'); if (b) b.disabled = !state.graph.nodes.size || state.busy; }
  /** Its hint says what it would ask, worked out when the pointer arrives (not on every change of the canvas). */
  function updateBtnTitle() {
    var b = $('btnUpdate'); if (!b || b.disabled || !state.explorer) return;
    var p = state.explorer.refreshPlan();
    b.title = 'Update from the chain: ' + (p.requests ? 'ask the server again about ' + planText(p) + ': at least ' + plural(p.requests, 'request') + (p.requests > state.capReq ? ' (more than the request limit of ' + state.capReq + ': the rest is not asked)' : '') + '. ' : 'nothing here can have changed that a request would find: no wallet with its totals read, no unconfirmed transaction, no output recorded as unspent. ')
      + 'Nothing you wrote is touched, and Undo load takes it back';
  }
  function hideStale() { state.stale = null; var b = $('staleBar'); if (b && !b.hidden) { b.hidden = true; if (renderer) renderer.resize(); } }
  /** A bar after a file made a while ago was opened: what it costs, and the choice. Nothing is asked until the button is pressed. */
  function offerUpdate(exportedMs, ids) {
    var plan = state.explorer.refreshPlan({ ids: ids });
    if (!plan.requests) { hideStale(); return false; }
    state.stale = { ids: ids };
    $('staleText').textContent = 'This file was made ' + S.fmtTime(exportedMs / 1000) + ' (' + ago(Date.now() - exportedMs) + ' ago), so it shows the chain as it was then: a wallet can have new payments, a transaction can have confirmed and an output can have been spent. '
      + 'Updating asks the server about ' + planText(plan) + ' (about ' + plural(plan.requests, 'request') + (plan.requests > state.capReq ? ', more than the request limit of ' + state.capReq : '') + ') and changes nothing you wrote.';
    $('staleBar').hidden = false; renderer.resize();
    return true;
  }
  function syncUpdateChip() {
    var u = state.updated, chip = $('updateChip');
    chip.hidden = !u;
    if (u) { $('updateChipText').textContent = u.text; $('updateChipSelect').hidden = !u.ids.length; }
  }
  /** In the Trace layout: show the new transactions beside the wallet they belong to (one that paid it on its left, one that spent from it on its right), as one step Ctrl+Z takes back. */
  function traceRevealNew(r) {
    var g = state.graph, T = state.trace, revealed = [], left = TRACE_NEW_MAX, fresh = new Set(r.newIds || []);
    unfoldLog = [];
    (r.changedWallets || []).forEach(function (w) {
      var wid = ID.addr(w.address);
      if (!T.shown.has(wid)) return;
      ['prev', 'next'].forEach(function (dir) {
        if (left <= 0) return;
        var rows = Array.from(TR.neighbours(g, wid, dir).values()).filter(function (x) { return x.type === 'tx' && fresh.has(x.id); }).slice(0, left);
        left -= rows.length;
        tracePut(wid, rows.map(function (x) { return x.id; }), dir, revealed);
      });
    });
    revealed.unfolded = unfoldLog; unfoldLog = null;
    if (revealed.length) { traceRecord({ type: 'reveal', ids: revealed.slice(), unfolded: revealed.unfolded }); traceChanged(revealed, false); }
    return revealed.length;
  }
  /** From a refresh: the wallets whose confirmed balance went to nothing, and the ones that went from nothing to something (a move between two amounts is not one of these). */
  function balanceMoves(r) {
    var out = { emptied: [], funded: [] };
    ((r && r.balanceChanges) || []).forEach(function (c) { if (c.before > 0 && c.after === 0) out.emptied.push(c.address); else if (c.before === 0 && c.after > 0) out.funded.push(c.address); });
    return out;
  }
  /** Their names for the note, when there are few: a label if you gave one, else the short address. */
  function moveNames(addrs) {
    if (addrs.length > 3) return '';
    return ' (' + addrs.map(function (a) { var n = state.graph.nodes.get(ID.addr(a)); return n && n.label ? n.label : S.shortId(a, 6); }).join(', ') + ')';
  }
  /** One sentence on what changed. `plan` is what was asked, `r` what came back. */
  function updateNote(plan, r) {
    if (!r) return '';
    var bits = [];
    if (r.newTx) bits.push(plural(r.newTx, 'new transaction') + ' in ' + plural(r.changedWallets.length, 'wallet'));
    else if (r.totalsChanged) bits.push(plural(r.totalsChanged, 'wallet') + ' with new totals');
    if (r.confirmed) bits.push(plural(r.confirmed, 'transaction') + ' confirmed');
    if (r.spent) bits.push(plural(r.spent, 'output') + ' now spent');
    var mv = balanceMoves(r);
    if (mv.emptied.length) bits.push(plural(mv.emptied.length, 'wallet') + ' now empty' + moveNames(mv.emptied));
    if (mv.funded.length) bits.push(plural(mv.funded.length, 'wallet') + (mv.funded.length === 1 ? ' now holds' : ' now hold') + ' funds' + moveNames(mv.funded));
    var s = bits.length ? bits.join(', ') + '.' : 'Nothing has changed.';
    if (r.more) s += ' A wallet has more new payments than were read: its Load more history goes on from there.';
    if (r.checked < plan.wallets.length) s += ' ' + (plan.wallets.length - r.checked) + ' of ' + plural(plan.wallets.length, 'wallet') + ' could not be checked (request limit or a failed request).';
    if (r.hidden) s += ' ' + plural(r.hidden, 'new transaction') + (r.hidden === 1 ? ' is' : ' are') + ' loaded but not on the trace: Show forward or Show backward from its wallet reveals ' + (r.hidden === 1 ? 'it' : 'them') + '.';
    return s;
  }
  /** Ask the server again about what is loaded (opts.ids: only these vertices). One cancellable action under the request limit; Undo load takes it back. */
  function updateFromChain(o) {
    o = o || {};
    if (!state.graph.nodes.size) { toast('Nothing is loaded yet.'); return Promise.resolve(null); }
    var plan = state.explorer.refreshPlan({ ids: o.ids }), last = null;
    if (!plan.requests) { toast('Nothing to ask the server about: no wallet with its totals read, no unconfirmed transaction and no output recorded as unspent.'); return Promise.resolve(null); }
    hideStale();
    var sinceSnap = sinceTake('the workspace before the update of ' + new Date().toISOString().slice(11, 16) + ' UTC');
    return run(o.title || 'Update from the chain', function () {
      return state.explorer.refresh({ ids: o.ids }).then(function (r) {
        state.moneyRev = (state.moneyRev || 0) + 1;                                              // what was spent or paid since changes where the money is
        r.more = r.truncated; r.truncated = false;                                              // "stopped at the per-expand limit" is not what happened: the note says it
        if (traceOn() && state.trace.seed) traceRevealNew(r);
        r.hidden = traceOn() && state.trace.seed ? Math.max(0, (r.newIds || []).filter(function (id) { var n = state.graph.nodes.get(id); return n && n.type === 'tx' && n.loaded && !state.trace.shown.has(id); }).length) : 0;
        last = r; return r;
      });
    }, { changed: function (r) { return r.confirmed || r.spent || r.totalsChanged ? 'updated from the chain' : null; }, note: function () { return updateNote(plan, last); } }).then(function (r) {
      if (r) {
        var g = state.graph, ids = (r.newIds || []).filter(function (id) { var n = g.nodes.get(id); return n && n.type === 'tx' && n.loaded; }), bits = [];
        if (ids.length) bits.push(ids.length + ' new');
        if (r.confirmed) bits.push(r.confirmed + ' confirmed');
        if (r.spent) bits.push(r.spent + ' spent');
        var mv = balanceMoves(r);
        if (mv.emptied.length) bits.push(mv.emptied.length + ' emptied');
        if (mv.funded.length) bits.push(mv.funded.length + ' funded');
        state.updated = bits.length ? { ids: ids, text: 'Updated ' + new Date().toISOString().slice(11, 16) + ' UTC: ' + bits.join(' · ') } : null;
        syncUpdateChip(); sinceAfter(sinceSnap);
      }
      return r;
    });
  }

  // ---- what is new since an earlier state (hopline-whatsnew.js) ----------------------------------------
  // The earlier state is a snapshot taken before an update from the chain or before a file was merged in, or the contents of an older workspace file that is only read and compared.
  // It is kept in this page's memory only: it is not saved with the session and not in any file the page writes.
  var sinceRevN = 0;
  function sinceFirstSeen(n) { return XT.firstSeen(n.ext); }
  /** A record of what is loaded now, to compare with later. */
  function sinceTake(label, at) { return WN.snapshot(state.graph, { label: label, at: at == null ? Date.now() : at, firstSeen: sinceFirstSeen }); }
  /** How the comparison names wallets, tells a service wallet and finds the wallets of the case (the tags THREAT, WATCH and VICTIM, and the starting points of the trace). */
  function sinceOpts() {
    return { name: function (id) { var n = state.graph.nodes.get(id); return n && n.type === 'addr' ? markOf(n.address) || '' : ''; }, hub: routeHub, firstSeen: sinceFirstSeen,
             starts: RT.startsOf(state.graph, { routeRef: state.routeRef, trace: { seeds: state.trace.seeds } }, []) };
  }
  /** What is new in the loaded graph since the earlier state, or null when there is none. Worked out again only when what it rests on changed. */
  function sinceResult() {
    var s = state.since; if (!s) return null;
    var an = analysis(), key = (state.moneyRev || 0) + '|' + state.trace.seeds.join(',') + '|' + state.knownVersion + '|' + (state.routeRef || '');
    if (!s.res || s.an !== an || s.key !== key) { s.res = WN.compare(s.snap, state.graph, sinceOpts()); s.an = an; s.key = key; }                  // analysis() is a new object whenever the graph is another one or has changed
    return s.res;
  }
  function sinceSig() {
    var r = sinceResult(), c = r && r.counts;
    return r ? state.since.rev + ':' + [c.tx, c.wallets, c.spentOut, c.holds, c.confirmed, c.times, c.named].join('/') : '';
  }
  function sinceSet(snap, kind) { state.since = { snap: snap, kind: kind, rev: ++sinceRevN }; findingsFor = null; updateFindings(); refreshReportSince(); }
  function sinceClear() { if (!state.since) return; state.since = null; findingsFor = null; updateFindings(); refreshReportSince(); }
  /** The box in the Export menu that puts what is new in the report: only there while an earlier state is kept, and it says which one. */
  function refreshReportSince() {
    var row = $('reportSinceRow'); if (!row) return;
    row.hidden = !state.since;
    if (state.since) $('reportSinceText').textContent = ' Include what is new since ' + (state.since.snap.label || 'the earlier state');
  }
  /** After an update or a merge: the state from before it becomes what "new" is measured from, unless the person compared with a file (that stays the measure) or nothing came of it. True when it was set. */
  function sinceAfter(snap) {
    if (!snap || (state.since && state.since.kind === 'file')) return false;
    if (WN.compare(snap, state.graph, sinceOpts()).empty) return false;
    sinceSet(snap, 'auto');
    return true;
  }
  /** Compare the open workspace with an older workspace file: the file is read and left alone (nothing is imported). */
  function sinceFromFile(text) {
    var r;
    try { r = IO.fromJson(text); } catch (e) { toast('That file could not be read: ' + e.message, true); return; }
    if (!state.graph.nodes.size) { toast('Open the newer workspace first, then choose the earlier file to compare it with.', true); return; }
    var label = r.exported != null ? 'the file made ' + S.fmtTime(r.exported / 1000) : 'the earlier file';           // never its name: a file name may identify a client, and the label goes into what is copied
    var snap = WN.snapshot(r.graph, { label: label, at: r.exported, firstSeen: sinceFirstSeen });
    sinceSet(snap, 'file');
    var res = sinceResult();
    toast(res.empty ? 'Nothing is new since ' + label + '.' : plural(res.counts.tx, 'transaction') + ' and ' + plural(res.counts.wallets, 'wallet') + ' are new since ' + label + (res.counts.spentOut ? ', and ' + plural(res.counts.spentOut, 'spend') + ' of coins that were not known to be spent' : '') + '.'
                                  + (!res.common ? ' No vertex is in both: this is probably not the same case.' : ''), !res.common);
    openFindings('since');
  }
  /** The What's new group of the Findings. */
  function sinceBlock(box, u) {
    var r = sinceResult(); if (!r) return;
    var c = r.counts, COL = '#c792ea';
    function btc(sats) { return S.fmtBtc(sats) + ' BTC'; }
    box.appendChild(u.head('What\'s new', 'since'));
    box.appendChild(el('p', { 'class': 'hint', text: 'Since ' + r.baseline.label + '. What changed in what is loaded, not a finding: a transaction that is new here may be old on the chain, and a coin that is not shown as spent may have been spent where nobody looked.' }));
    if (!r.common && r.baseline.nodes) box.appendChild(el('p', { 'class': 'hint warn', text: 'No vertex of the earlier state is in this workspace: this is probably not the same case.' }));
    var actions = el('div', { 'class': 'insp-actions' });
    if (r.ids.length) actions.appendChild(el('button', { type: 'button', text: 'Select the ' + r.ids.length + ' new', title: 'Select every new transaction and wallet', onclick: function () { var now = sinceResult(); if (now) selectIds(now.ids, 'new vertices'); } }));
    if (!r.empty) {
      actions.appendChild(el('button', { type: 'button', text: 'Copy as text', title: 'Copy the whole list as text: nothing is left out', onclick: function () { var now = sinceResult(); if (now) copy(WN.text(now).join(NL), 'what is new'); } }));
      actions.appendChild(el('button', { type: 'button', text: 'Download CSV', title: 'One row for each entry of the lists below, none left out', onclick: function () { var now = sinceResult(); if (now) download('hopline-whatsnew-' + stamp() + '.csv', WN.csv(now), 'text/csv;charset=utf-8'); } }));
    }
    actions.appendChild(el('button', { type: 'button', text: 'Dismiss', title: 'Forget the earlier state: nothing in the workspace changes', onclick: sinceClear }));
    if (r.empty) { box.appendChild(el('p', { 'class': 'hint', text: 'Nothing is new since then.' })); box.appendChild(actions); return; }
    var heads = [];
    if (c.restingMoved) heads.push(c.restingMoved + (c.restingMoved === 1 ? ' spends' : ' spend') + ' coins that were unspent in the earlier state');
    if (c.trackedMoved) heads.push(c.trackedMoved + (c.trackedMoved === 1 ? ' moves' : ' move') + ' money from a wallet of the case (tagged THREAT, WATCH or VICTIM, or a starting point)');
    box.appendChild(el('p', { 'class': 'hint', text: plural(c.tx, 'new transaction') + ' and ' + plural(c.wallets, 'new wallet') + (heads.length ? ': ' + heads.join('; ') : '') + '.' }));
    box.appendChild(actions);
    function part(title, rows, make, cap) {
      if (!rows.length) return;
      box.appendChild(el('p', { 'class': 'hint' }, [el('b', { text: title + ' · ' + rows.length })]));
      rows.slice(0, cap).forEach(function (x) { box.appendChild(make(x)); });
      if (rows.length > cap) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (rows.length - cap) + ' more (Copy as text and Download CSV have them all)' }));
    }
    function txRow(x) {
      var b = WN.brief(x), when = WN.utc(x.time).replace(' UTC', '');
      return u.row(el('span', { 'class': 'rowtext' }, [b.text, el('small', { text: when })]), b.amount, WN.lineOf(x) + ' · select it and bring it into view', function () { findKeep(x.id); }, x.txid, 'transaction id', [x.id].concat(x.from.map(function (f) { return f.id; })), COL);
    }
    part('Money moved from wallets that were already here', r.moved, txRow, 12);
    part('Coins now spent by a transaction that is not new here', r.spentOut, function (x) {
      return u.row(el('span', { 'class': 'rowtext' }, [WN.spentLine(x).split(' · ').slice(1).join(' · ')]), btc(x.amount), WN.spentLine(x) + ' · select the wallets that held them', function () { selectIds(x.wallets, 'wallets whose coins were spent'); }, x.txid, 'transaction id', x.wallets, COL);
    }, 8);
    part('New payments to wallets that were already here', r.paid, txRow, 8);
    part('New wallets that hold unspent coins', r.holds, function (x) {
      var nm = x.name || x.tag, left = [nm || S.shortId(plainId(x.id), 8)];
      if (nm) left.push(el('small', { 'class': 'mono', text: S.shortId(plainId(x.id), 6) }));
      return u.row(el('span', { 'class': 'rowtext' }, left), btc(x.amount), WN.holdLine(x) + ' · what the graph knows to be unspent, not a balance read from the server', function () { findKeep(x.id); }, plainId(x.id), 'address', [x.id], COL);
    }, 8);
    part('Other new transactions', r.other, txRow, 6);
    function summary(text, ids, what) {
      if (!ids.length) return;
      box.appendChild(u.row(el('span', { 'class': 'rowtext', text: text }), String(ids.length), 'Select these ' + ids.length, function () { selectIds(ids, what); }, undefined, undefined, ids, COL));
    }
    summary('Confirmed since', r.confirmed, 'transactions that confirmed');
    summary('First-seen time added', r.times, 'transactions with a first-seen time');
    summary('Names or tags new or changed', r.named.map(function (x) { return x.id; }), 'wallets whose name or tag changed');
    if (r.gone) box.appendChild(el('p', { 'class': 'hint', text: plural(r.gone, 'vertex of the earlier state is', 'vertices of the earlier state are') + ' not in this workspace.' }));
  }

  // ---- hiding and selecting, in every layout -----------------------------------------------------
  // Hiding never deletes: a hidden vertex stays loaded, every hide can be undone, and what you hid is saved with the session.
  // (In the Trace layout the same buttons work on what the trace shows: see traceHideIds.)
  function hiddenOpt() {
    if (traceOn()) return null;
    var extra = viewGroupMembers();
    if (!extra.size) return state.hidden.size ? state.hidden : null;
    var s = new Set(state.hidden); extra.forEach(function (m) { s.add(m); });
    return s;
  }
  function hiddenCount() { var k = 0; state.hidden.forEach(function (id) { if (state.graph.nodes.has(id)) k++; }); return k; }
  function visibleIds() { return renderer && renderer.data ? Array.from(renderer.data.visible.nodes) : []; }
  function afterHide() { afterGraphChange(); syncSelection(); scheduleSave(); aiHideRowsNow(); }

  /** Hide vertices (outside a trace). The focused vertex stays: the Focus view needs it. Returns how many were hidden. */
  function hideIds(ids) {
    if (traceOn()) return traceHideIds(ids);
    var g = state.graph, list = [], skipped = false;
    ids.forEach(function (id) {
      if (!g.nodes.has(id) || state.hidden.has(id) || list.indexOf(id) >= 0) return;
      if (state.focusOn && state.focus === id) { skipped = true; return; }
      list.push(id);
    });
    if (!list.length) { if (skipped) toast('The focused vertex stays: move the focus first, or untick Focus.'); return 0; }
    list.forEach(function (id) { state.hidden.add(id); state.selected.delete(id); });
    state.selectedEdge = null; state.hideUndo.push({ type: 'hide', ids: list }); state.hideRedo = [];
    if (skipped) toast('The focused vertex was not hidden: move the focus first, or untick Focus.');
    afterHide();
    return list.length;
  }
  function showIds(ids) {
    var list = ids.filter(function (id) { return state.hidden.has(id); });
    if (!list.length) return 0;
    list.forEach(function (id) { state.hidden.delete(id); });
    state.hideUndo.push({ type: 'show', ids: list }); state.hideRedo = []; afterHide();
    return list.length;
  }
  function hideUndoLast() {
    var e = state.hideUndo.pop(); if (!e) return;
    if (e.type === 'layout') { layoutStepUndo(e); return; }
    e.ids.forEach(function (id) { if (e.type === 'hide') state.hidden.delete(id); else state.hidden.add(id); });
    state.hideRedo.push(e);
    afterHide();
  }
  function hideRedoLast() {
    var e = state.hideRedo.pop(); if (!e) return;
    if (e.type === 'layout') { layoutStepRedo(e); return; }
    e.ids.forEach(function (id) { if (e.type === 'hide') state.hidden.add(id); else state.hidden.delete(id); });
    state.hideUndo.push(e);
    afterHide();
  }
  function undoLast() { if (traceOn()) traceUndo(); else hideUndoLast(); }
  function hideSelected() {
    if (traceOn()) { traceHideSelected(); return; }
    var ids = Array.from(state.selected).filter(function (id) { return state.graph.nodes.has(id); });
    if (!ids.length) { toast('Select the vertices to hide first (click, Shift-click, drag a box, or use Select).'); return; }
    var k = hideIds(ids);
    if (k) toast('Hid ' + plural(k, 'vertex', 'vertices') + ' (they stay loaded; Ctrl+Z brings them back).');
  }
  function keepOnly(ids) {
    if (traceOn()) { traceKeepOnly(ids); return; }
    var vis = visibleIds(), keep = new Set(ids.filter(function (id) { return vis.indexOf(id) >= 0; }));
    if (!keep.size) { toast('Select the vertices to keep first.'); return; }
    var rest = vis.filter(function (id) { return !keep.has(id); });
    if (!rest.length) { toast('Everything shown is selected: nothing to hide.'); return; }
    var k = hideIds(rest);
    if (k) toast('Kept ' + keep.size + ', hid ' + k + ' (Ctrl+Z brings them back).');
  }
  function hideBtn(ids) {
    if (traceOn()) return null;                                                     // in a trace the "Hide … from the trace" button is the hide
    return el('button', { type: 'button', text: ids.length > 1 ? 'Hide ' + ids.length : 'Hide', title: 'Take off the screen; it stays loaded and Ctrl+Z brings it back',
                          onclick: function () { var k = hideIds(ids); if (k) toast('Hid ' + plural(k, 'vertex', 'vertices') + ' (Ctrl+Z brings them back).'); } });
  }

  function setSel(ids) { state.selected = new Set(ids); state.selectedEdge = null; syncSelection(); }
  /** The vertex a Select all came from, while exactly the vertices it selected are still selected; null once the selection is anything else (or that vertex is gone). */
  function backTarget() {
    var f = state.selectedFrom;
    if (!f || !state.graph.nodes.has(f.id) || f.ids.length !== state.selected.size) return null;
    return f.ids.every(function (id) { return state.selected.has(id); }) ? f.id : null;
  }
  /** At the top of "N selected": the way back to the transaction (or wallet) whose Funded by / Spent by list was selected, and Clear selection. */
  function selectionButtons(ids) {
    var btns = [], from = backTarget(), n = from ? state.graph.nodes.get(from) : null;
    if (n) {
      var kind = n.type === 'tx' ? 'transaction' : n.type === 'addr' ? 'wallet' : 'vertex', back = el('button', { type: 'button', 'class': 'selback', text: '← Back to the ' + kind,
        title: 'Select just the ' + kind + ' these were listed under again (' + (n.label || plainId(from)) + ')', onclick: function () { selectIds([from], kind === 'transaction' ? 'transactions' : 'wallets'); } });
      lit(back, [from], null);
      btns.push(back);
    }
    btns.push(el('button', { type: 'button', 'class': 'selclear', text: 'Clear selection', title: 'Deselect all ' + ids.length + ' (Esc, or a click on empty space on the graph, does the same)', onclick: function () { setSel([]); } }));
    return el('div', { 'class': 'insp-actions selbuttons' }, btns);
  }
  function selectAllVisible() { setSel(visibleIds()); }
  function setBoxMode(on) {
    state.boxMode = !!on; renderer.boxMode = state.boxMode;
    document.body.classList.toggle('box-mode', state.boxMode); $('boxSel').setAttribute('aria-pressed', String(state.boxMode));
    renderer.canvas.style.cursor = state.boxMode ? 'crosshair' : 'grab';
  }
  /** Keep only the wallets (or only the transactions) of the current selection. */
  function narrowSelection(type) { setSel(Array.from(state.selected).filter(function (id) { var n = state.graph.nodes.get(id); return n && n.type === type; })); }

  /** What a balance is worth now (today's price, whatever basis the rest of the view uses): {text, title, approx} or null. */
  function fiatToday(sats) {
    if (sats == null || !fiatOn()) return null;
    var td = todayRate(); if (!td) return null;
    var cur = state.fiat.currency, v = PR.convert(sats, td.price);
    return { value: v, text: PR.format(v, cur), approx: false, title: PR.format(td.price, cur) + ' per BTC today' };
  }
  /** Read the totals the server keeps for these addresses (what they hold now): one request each. */
  function loadBalances(ids) {
    var g = state.graph, addrs = ids.map(function (id) { var n = g.nodes.get(id); return n && n.type === 'addr' ? n.address : null; }).filter(Boolean);
    if (!addrs.length) { toast('Select wallets to read the balance of.'); return Promise.resolve(null); }
    return run('Read ' + plural(addrs.length, 'balance'), function () { return state.explorer.loadBalances(addrs, 100); }).then(function (r) { showInspector(true); return r; });
  }
  var autoBal = { timer: null, tried: new Set(), hist: new Set() };
  /** How many transactions one click loads (Address history pages x 25), which is also how small a wallet has to be for its history to load by itself. */
  function histCap() { return state.capPages * 25; }
  function syncAutoHistN() { $('autoHistN').textContent = String(histCap()); }
  /**
   * One wallet selected, nothing else running -> read what it needs, quietly. Waits a moment so a click that is followed by another costs nothing, asks once per wallet
   * (a failure is not retried by itself) and never runs for a box of wallets, a transaction or a wallet that is not loaded.
   *   "Read the balance when I select a wallet": its totals, when not read yet (one request, no history).
   *   "Load the history of a selected wallet when it is small", in the Trace layout only: its totals say it has no more transactions than one click loads, and its history is
   *   not loaded -> load all of it (the totals come first, so one more request when they were not read yet). The trace shows what you reveal, so nothing is added to it: the
   *   handles of the wallet count what is there instead of asking "?". A larger wallet keeps its handle, and no load of this kind is an entry in Undo load.
   */
  function autoReadSoon() {
    clearTimeout(autoBal.timer);
    if (!(state.autoBalance || (state.autoHistory && traceOn())) || state.selected.size !== 1) return;
    var id = Array.from(state.selected)[0];
    autoBal.timer = setTimeout(function () { autoRead(id); }, 350);
  }
  function autoRead(id) {
    function current() { var n = state.graph.nodes.get(id); return !state.busy && n && n.type === 'addr' && state.selected.has(id) && state.selected.size === 1 ? n : null; }
    var n = current();
    if (!n) return;
    var wantHistory = state.autoHistory && traceOn(), totals = Promise.resolve();
    if ((state.autoBalance || wantHistory) && !balanceOf(n) && !autoBal.tried.has(n.address)) {
      autoBal.tried.add(n.address);
      totals = run('Read the balance', function () { return state.explorer.loadBalances([n.address], 100); }, { quiet: true }).then(function () { showInspector(true); });
    }
    totals.then(function () {
      var w = current();
      if (!w || !state.autoHistory || !traceOn() || M.historyRead(w) || autoBal.hist.has(w.address) || !w.txCount || w.txCount > histCap()) return;
      autoBal.hist.add(w.address);
      loadMoreHistory(id, { quiet: true, noUndo: true });
    });
  }
  function balanceText(b) { return S.fmtBtc(b.confirmed) + ' BTC'; }
  /** The balance rows of one wallet's details, or what to do to get them. */
  function balanceRows(dl, n, box) {
    var b = balanceOf(n);
    if (!b) {
      dl.appendChild(el('dt', { text: 'Balance' })); dl.appendChild(el('dd', { text: 'not loaded yet: press Load balance to read it' }));
      return el('button', { type: 'button', text: 'Load balance', title: 'Ask the server what this wallet holds now (one request, no history)', onclick: function () { loadBalances([n.id]); } });
    }
    kvf(dl, 'Balance', balanceText(b), fiatToday(b.confirmed));
    if (b.pending) kv(dl, 'Unconfirmed', (b.pending > 0 ? '+' : '') + S.fmtBtc(b.pending) + ' BTC (not in the balance above)');
    kv(dl, 'On chain', 'received ' + S.fmtBtc(b.received) + ' BTC, sent ' + S.fmtBtc(b.sent) + ' BTC');
    var lostOut = b.sent - (n.sent || 0), lostIn = b.received - (n.received || 0);                  // the server counts all of its history; the graph only what is loaded
    if (!n.histDone && (lostOut > 0 || lostIn > 0))
      kv(dl, 'Not in the graph yet', [lostOut > 0 ? 'sent ' + S.fmtBtc(lostOut) + ' BTC' : '', lostIn > 0 ? 'received ' + S.fmtBtc(lostIn) + ' BTC' : ''].filter(Boolean).join(', ') + ': press ' + (n.histNext ? 'Load more history' : 'Load history') + ' to bring it in');
    if (n.statsAt != null) kv(dl, 'Balance as of', S.fmtTimeFull(n.statsAt) + (n.statsSource ? ' from ' + n.statsSource.replace(/^https?:\/\//i, '').replace(/\/api\/?$/, '') : ''));
    return null;
  }

  /** The balance of every selected wallet in one list, largest first, with the total of those that are known. */
  function balanceList(addrIds) {
    var g = state.graph, rows = [], total = 0, known = 0, unknown = [];
    addrIds.forEach(function (id) {
      var n = g.nodes.get(id), b = balanceOf(n);
      if (b) { rows.push({ id: id, n: n, b: b }); total += b.confirmed; known++; } else unknown.push(id);
    });
    rows.sort(function (a, c) { return c.b.confirmed - a.b.confirmed; });
    var list = el('div', { 'class': 'balrows' });
    rows.slice(0, 30).forEach(function (r) {
      var who = r.n.label || (KNOWN[r.n.address] && KNOWN[r.n.address].label) || S.shortId(r.n.address, 8), fx = fiatToday(r.b.confirmed);
      list.appendChild(withCopy(el('div', { 'class': 'balrow', title: r.n.address + (fx ? ' · ' + fx.text : '') }, [el('span', { text: who }), el('span', { 'class': 'amt', text: balanceText(r.b) })]), r.n.address, 'address'));
    });
    if (rows.length > 30) list.appendChild(el('div', { 'class': 'hint', text: '… and ' + (rows.length - 30) + ' more' }));
    var kids = [el('span', { 'class': 'lbl', text: 'Balances (' + addrIds.length + ' wallet' + (addrIds.length === 1 ? '' : 's') + ')' })];
    if (known) { var dl = el('dl', { 'class': 'kv' }); kvf(dl, 'Total of ' + known, S.fmtBtc(total) + ' BTC', fiatToday(total)); kids.push(dl); kids.push(list); }
    if (unknown.length) {
      var loadText = 'Load ' + plural(unknown.length, 'balance');
      kids.push(el('p', { 'class': 'hint', text: plural(unknown.length, 'wallet') + (known ? ' not loaded yet: press ' : ': balances not loaded yet. Press ') + loadText + ' to read ' + (unknown.length === 1 ? 'it' : 'them') + '.' }));
      kids.push(el('div', { 'class': 'insp-actions' }, [el('button', { type: 'button', text: loadText, title: 'One request per wallet, no history', onclick: function () { loadBalances(unknown); } })]));
    }
    return el('div', { 'class': 'insp-section' }, kids);
  }

  /** The Select menu: everything on screen, by kind, by amount, by tag. */
  function openSelectMenu() { openSelectMenuAt($('selMenu').getBoundingClientRect()); }
  function openSelectMenuAt(r) {
    var m = $('ctxMenu'), g = state.graph, vis = visibleIds();
    closeStepMenu(); $('tooltip').hidden = true; m.textContent = '';
    function ofType(t) { return vis.filter(function (id) { var n = g.nodes.get(id); return n && n.type === t; }); }
    var wallets = ofType('addr'), txs = ofType('tx');
    m.appendChild(el('div', { 'class': 'ctxhead', text: 'Select (what is on screen)' }));
    ctxItem(m, 'All', function () { selectAllVisible(); }, { right: vis.length + ' · Ctrl+A' });
    ctxItem(m, 'None', function () { setSel([]); }, { disabled: !state.selected.size });
    ctxItem(m, 'Invert', function () { var cur = state.selected; setSel(vis.filter(function (id) { return !cur.has(id); })); });
    m.appendChild(el('div', { 'class': 'sep' }));
    ctxItem(m, 'All wallets', function () { setSel(wallets); }, { right: String(wallets.length), disabled: !wallets.length });
    ctxItem(m, 'All transactions', function () { setSel(txs); }, { right: String(txs.length), disabled: !txs.length });
    m.appendChild(el('div', { 'class': 'sep' }));
    var input = el('input', { type: 'number', min: '0', step: 'any', value: '0.1', 'aria-label': 'Amount in BTC', style: 'width:90px' });
    function byAmount(types) {
      var sats = Math.round(Number(input.value) * 1e8);
      if (!isFinite(sats) || sats < 0) { toast('Enter an amount in BTC.', true); return; }
      var vs = renderer.data.visible;
      var ids = vis.filter(function (id) { var n = g.nodes.get(id); return n && types.indexOf(n.type) >= 0 && L.vertexAmount(g, vs, id) >= sats; });
      closeCtx(); setSel(ids); toast(plural(ids.length, 'vertex', 'vertices') + ' of ' + S.fmtBtc(sats) + ' BTC or more selected.');
    }
    m.appendChild(el('div', { 'class': 'chooserfoot' }, [el('span', { text: 'Amount ≥' }), input, el('span', { text: 'BTC' })]));
    m.appendChild(el('div', { 'class': 'chooserfoot' }, [
      el('button', { type: 'button', text: 'Wallets', onclick: function () { byAmount(['addr']); } }), el('button', { type: 'button', text: 'Transactions', onclick: function () { byAmount(['tx']); } }),
      el('button', { type: 'button', text: 'Both', onclick: function () { byAmount(['addr', 'tx']); } })]));
    var tags = TG.summarise(Array.from(g.nodes.values()));
    if (tags.length) {
      m.appendChild(el('div', { 'class': 'sep' }));
      tags.forEach(function (t) {
        var ids = vis.filter(function (id) { var n = g.nodes.get(id); return n && n.tag === t.tag; });
        ctxItem(m, 'Tagged ' + t.tag, function () { setSel(ids); }, { right: String(ids.length), disabled: !ids.length, glyph: SHAPE_GLYPH[t.shape] || '●', glyphColor: t.color });
      });
    }
    placeCtx({ x: r.left, y: r.bottom + 4 });
  }

  /** The Hidden menu: the vertices you hid, to show some or all of them again. */
  function openHiddenMenu() {
    var g = state.graph, ids = Array.from(state.hidden).filter(function (id) { return g.nodes.has(id); }), r = $('hiddenBtn').getBoundingClientRect();
    if (!ids.length) { toast('Nothing is hidden.'); return; }
    ids.sort(function (a, b) { return L.vertexAmount(g, null, b) - L.vertexAmount(g, null, a); });
    var m = $('ctxMenu'); m.textContent = ''; closeStepMenu(); $('tooltip').hidden = true;
    m.appendChild(el('div', { 'class': 'ctxhead', text: 'Hidden · ' + ids.length }));
    var boxes = [], list = el('div', { 'class': 'chooser' });
    ids.slice(0, 300).forEach(function (id) {
      var n = g.nodes.get(id), cb = el('input', { type: 'checkbox', 'aria-label': focusLabel(id) });
      cb.addEventListener('change', count); boxes.push({ cb: cb, id: id });
      list.appendChild(el('label', { 'class': 'chooserrow' }, [cb, el('span', { 'class': 'what' }, [focusLabel(id), el('small', { text: (KIND_NAME[n.type] || 'Vertex') + (n.tag ? ' · ' + n.tag : '') })]), el('span', { 'class': 'amt', text: S.fmtBtcShort(L.vertexAmount(g, null, id)) })]));
    });
    m.appendChild(list);
    if (ids.length > 300) m.appendChild(el('div', { 'class': 'hint', text: '… and ' + (ids.length - 300) + ' more (Show all brings them back)' }));
    var go = el('button', { type: 'button', 'class': 'primary', onclick: function () {
      var pick = boxes.filter(function (b) { return b.cb.checked; }).map(function (b) { return b.id; });
      closeCtx(); if (pick.length) { var k = showIds(pick); toast('Showing ' + plural(k, 'vertex', 'vertices') + ' again.'); }
    } });
    function count() { var k = boxes.filter(function (b) { return b.cb.checked; }).length; go.textContent = 'Show ' + k + ' selected'; go.disabled = !k; }
    m.appendChild(el('div', { 'class': 'chooserfoot' }, [go,
      el('button', { type: 'button', text: 'Show all ' + ids.length, onclick: function () { closeCtx(); var k = showIds(ids); toast('Showing ' + plural(k, 'vertex', 'vertices') + ' again.'); } }),
      el('button', { type: 'button', text: 'Cancel', onclick: closeCtx })]));
    count(); placeCtx({ x: r.left, y: r.bottom + 4 });
  }

  // ---- how a trace is arranged: columns you build, or spread over time / by force / by time and amount ----
  /** Where x is time a transaction may only be dragged up and down (Shift frees it); wallets, coinbase, data outputs and groups have no time of their own and move freely. */
  function lockedToTime(id) {
    if (!timeScaleOn()) return false;
    var n = state.graph.nodes.get(id);
    return !!n && n.type === 'tx';
  }
  var MOVE_HINT = 'Dragging moves a transaction up and down only, so it stays at its time. Hold Shift to move it sideways too.';
  function moveHint(id) {                                                                  // said once per visit when a transaction is clicked; the details panel says it every time
    if (state.moveHinted || !lockedToTime(id)) return;
    state.moveHinted = true; toast(MOVE_HINT);
  }
  function timeScaleOn() { return state.layout === 'timeline' || (traceOn() && !!TIME_ARR[state.arrange]); }           // x IS time: a real axis, with its scale choice
  /** Columns in a trace: x is not time, but the transactions on screen have times, so the line over them carries their timestamps. */
  function marksOn() {
    if (!traceOn() || state.arrange !== 'columns') return false;
    var any = false;
    state.trace.shown.forEach(function (id) { var n = state.graph.nodes.get(id); if (n && n.type === 'tx' && n.time != null) any = true; });
    return any;
  }
  function usesAxis() { return timeScaleOn() || marksOn(); }
  function updateScaleRow() { $('scaleRow').hidden = !timeScaleOn(); }
  function setArrange(name) {
    if (!ARRANGE[name]) return;
    state.arrange = name; $('traceArrange').value = name; updateScaleRow();
    state.pinned.clear(); state.layoutRes = null; refresh({ relayout: true, fit: true }); scheduleSave();
  }

  // ---- Find: which of the loaded vertices match what was typed -----------------------------------------------
  var find = { open: false, results: [], total: 0, index: 0, timer: null, pending: false, query: '' };
  var FIND_FIELDS = { id: 'id', label: 'label', tag: 'tag', note: 'note', known: 'known as', cluster: 'cluster', block: 'block' };

  function findTagName(tag) { var p = TG.PRESETS.filter(function (x) { return x.id === tag; })[0]; return p ? p.name : ''; }
  function findIsShown(id) { return !!(renderer && renderer.data && renderer.data.visible.nodes.has(id)); }
  function findStatus(id) { return findIsShown(id) ? 'on screen' : state.hidden.has(id) ? 'hidden by you' : 'not shown'; }
  function findLoaded() { var n = 0; state.graph.nodes.forEach(function (v) { if (v.type === 'tx' || v.type === 'addr') n++; }); return n; }
  function findMarked(text, at, len, max) { var s = FD.snippet(text, at, len, max); return [s.before, el('mark', { text: s.hit }), s.after]; }

  function findRun() {
    clearTimeout(find.timer); find.pending = false;
    var q = $('findQ').value; find.query = q;
    var r = FD.search(state.graph, q, {
      known: function (a) { return KNOWN[a] || null; },
      clusterOf: function (id) { var cl = analysis().clusters.byAddr.get(id); return cl ? { label: cl.label } : null; },
      tagName: findTagName, limit: FD.LIMIT
    });
    find.results = r.results; find.total = r.total; find.index = 0;
    findRender();
  }
  function findRender() {
    var list = $('findList'), foot = $('findFoot'), q = find.query.trim();
    list.textContent = '';
    $('findQ').setAttribute('aria-expanded', String(find.results.length > 0));
    $('findQ').removeAttribute('aria-activedescendant');
    if (!q) { foot.textContent = 'Type part of an id or address, a label, a note, a tag, a name (for example Binance) or a cluster (C3). Several words must all match. ' + plural(findLoaded(), 'transaction or wallet is', 'transactions and wallets are') + ' loaded.'; return; }
    if (q.length < 2) { foot.textContent = 'Keep typing: at least two characters.'; return; }
    if (!find.results.length) {
      foot.textContent = '';
      var chk = A.checkQuery(q), kids = [el('span', { text: 'Nothing among the ' + plural(findLoaded(), 'loaded transaction or wallet', 'loaded transactions and wallets') + '.' })];
      if (chk.ok) { kids.push(el('span', { text: 'That looks like an id that is not in the workspace yet.' })); kids.push(el('button', { type: 'button', 'class': 'primary', text: 'Add ' + S.shortId(chk.value, 8), onclick: function () { findReset(); findClose(false); openQuery(q); } })); }
      list.appendChild(el('div', { 'class': 'findnone' }, kids));
      return;
    }
    find.results.forEach(function (r, i) {
      var st = findStatus(r.id), why = r.why, titleKids, subs = [], idShown = false;
      var lab = why.filter(function (w) { return w.field === 'label' && w.text === r.label; })[0];
      titleKids = r.label ? (lab ? findMarked(r.label, lab.at, lab.len, 80) : [r.label]) : [S.shortId(r.value, 14)];
      why.forEach(function (w) {
        if (w === lab) return;
        if (w.field === 'id') idShown = true;
        subs.push(el('div', { 'class': 'findsub' }, [el('b', { text: FIND_FIELDS[w.field] + ': ' })].concat(findMarked(w.text, w.at, w.len, 64))));
      });
      if (r.label && !idShown) subs.push(el('div', { 'class': 'findsub', text: S.shortId(r.value, 16) }));
      list.appendChild(el('div', { 'class': 'findrow' + (i === find.index ? ' on' : ''), role: 'option', id: 'findOpt' + i, 'aria-selected': i === find.index ? 'true' : 'false',
        title: r.value, onclick: function () { findPick(i); }, onmouseenter: function () { findSet(i, false); } }, [
        el('span', { 'class': 'tag', text: r.type === 'tx' ? 'TX' : 'WALLET' }),
        el('div', { 'class': 'findmain' }, [el('div', null, titleKids)].concat(subs)),
        el('span', { 'class': 'findstat' + (st === 'on screen' ? ' on' : ''), text: st })]));
    });
    foot.textContent = (find.total > find.results.length ? 'The best ' + find.results.length + ' of ' + find.total + ': type more to narrow it down.' : plural(find.total, 'match', 'matches')) + ' · ↑ ↓ choose · Enter goes to it · Esc closes';
    $('findQ').setAttribute('aria-activedescendant', 'findOpt' + find.index);
  }
  function findSet(i, scroll) {
    find.index = i;
    Array.prototype.forEach.call($('findList').querySelectorAll('.findrow'), function (row, k) {
      var on = k === i; row.classList.toggle('on', on); row.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on && scroll && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
    });
    $('findQ').setAttribute('aria-activedescendant', 'findOpt' + i);
  }
  function findMove(d) { if (!find.results.length) return; findSet((find.index + d + find.results.length) % find.results.length, true); }
  /** Drop the matches down from the field in the top bar (the field has the keyboard, or was clicked). */
  function findShow() {
    var box = $('findBox');
    box.style.top = Math.round($('top').getBoundingClientRect().bottom + 6) + 'px';
    box.hidden = false; find.open = true; findRun();
  }
  function findOpen() { var inp = $('findQ'); inp.focus(); inp.select(); if (!find.open) findShow(); }
  function findClose(refocus) {
    $('findBox').hidden = true; find.open = false; clearTimeout(find.timer); find.pending = false;
    $('findQ').setAttribute('aria-expanded', 'false');
    if (refocus !== false) $('cv').focus();
  }
  function findReset() { $('findQ').value = ''; find.query = ''; find.results = []; find.total = 0; }
  function findPick(i) {
    var r = find.results[i]; if (!r) return;
    findReset(); findClose(); findGo(r.id);
  }
  /** Select the vertex and bring it into view. One that is loaded but not on screen is brought in: in a trace it is added as another starting point (Undo takes it back), elsewhere it is un-hidden or the focus moves to it. */
  /** Select a vertex and bring it into view (adding it first when it is not there). `keep`: from the Findings, so the right-hand panel stays on them. */
  function findGo(id, keep) {
    if (!state.graph.nodes.has(id)) return;
    function show() { if (keep) holdRight++; try { setSel([id]); } finally { if (keep) holdRight--; } renderer.centerOn(id); renderer.pulse([id]); }
    if (findIsShown(id)) { show(); return; }
    if (!traceOn() && state.hidden.has(id)) { showIds([id]); if (findIsShown(id)) { show(); return; } }
    navigate(id).then(function (ok) {
      if (ok === false) return;
      if (keep) { state.rightTab = 'findings'; showInspector(true); }
      if (findIsShown(id)) { show(); if (traceOn()) { var note = addedNote(id, true); toast('Added to the trace as another starting point (Ctrl+Z takes it back).' + (note ? ' ' + note.text : ''), false, note ? note.action : null); } }
      else toast('It is loaded but not on screen: a filter or the time bar hides it (see Filters and the time range).', true);
    });
  }
  function findEnter() {
    if (find.pending) findRun();
    if (find.results.length) { findPick(find.index); return; }
    var chk = A.checkQuery(find.query);
    if (chk.ok) { var again = find.query; findReset(); findClose(false); openQuery(again); }
  }

  // ---- selection and inspector ----------------------------------------------------------------
  function selectOnly(id) { state.selected = id ? new Set([id]) : new Set(); state.selectedEdge = null; syncSelection(); }
  function syncSelection() {
    if (state.selectedFrom && !backTarget()) state.selectedFrom = null;                  // the selection is not what Select all made any more: it is forgotten, even if the same vertices are picked again by hand
    renderer.setSelection(Array.from(state.selected)); renderer.selectedEdge = state.selectedEdge;
    if (!holdRight && (state.selected.size || state.selectedEdge)) state.rightTab = 'details';
    showInspector(); updateTraceUi(); updateAutoUi(); detMarkSel(); autoReadSoon(); textRefresh();
  }

  /** Put text on the clipboard. `what` names it in the message ("address", "3 transaction ids"). Falls back to the old way where the clipboard API is not offered. */
  function copy(text, what, onDone) {
    var done = function () { if (onDone) onDone(); else toast(what ? 'Copied ' + what + '.' : 'Copied.'); };
    function legacy() {
      try {
        var ta = el('textarea', { readonly: 'readonly', 'aria-hidden': 'true', style: 'position:fixed;left:-9999px;top:0;opacity:0' });
        ta.value = text; document.body.appendChild(ta); ta.select();
        var ok = document.execCommand('copy'); ta.remove(); return ok;
      } catch (e) { return false; }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { if (legacy()) done(); else toast('Could not copy; select the text manually.', true); });
    else if (legacy()) done();
    else toast('Copy is not available in this browser.', true);
  }
  var NL = String.fromCharCode(10);
  /** The address or transaction id inside a vertex id ("tx:abc" -> "abc"). */
  function plainId(id) { return /^(tx|addr):/.test(id) ? id.slice(id.indexOf(':') + 1) : id; }
  function copyIconSvg() {
    var NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg');
    ['viewBox', '0 0 16 16', 'width', '13', 'height', '13', 'fill', 'none', 'stroke', 'currentColor', 'stroke-width', '1.5', 'stroke-linecap', 'round', 'stroke-linejoin', 'round', 'aria-hidden', 'true'].forEach(function (v, i, a) { if (i % 2 === 0) s.setAttribute(v, a[i + 1]); });
    var back = document.createElementNS(NS, 'path'); back.setAttribute('d', 'M10.5 5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5H5');
    var front = document.createElementNS(NS, 'rect'); ['x', '5', 'y', '5', 'width', '9', 'height', '9', 'rx', '1.5'].forEach(function (v, i, a) { if (i % 2 === 0) front.setAttribute(v, a[i + 1]); });
    s.appendChild(back); s.appendChild(front);
    return s;
  }
  /** A small copy icon: copies `text`, flashes green, and says what it copied. */
  function copyBtn(text, what) {
    var b = el('button', { type: 'button', 'class': 'copybtn', title: 'Copy ' + what, 'aria-label': 'Copy ' + what,
                           onclick: function (e) { e.stopPropagation(); copy(text, what); b.classList.add('done'); setTimeout(function () { b.classList.remove('done'); }, 1200); } });
    b.appendChild(copyIconSvg());
    return b;
  }
  /** An element with a copy icon beside it (the element stays whatever it was: a row you can click keeps working). */
  function withCopy(node, text, what) { return el('div', { 'class': 'rowcopy' }, [node, copyBtn(text, what)]); }
  /** An id shown in full with its copy icon. */
  function idRow(text, what) { return el('div', { 'class': 'idrow' }, [el('span', { 'class': 'mono', text: text }), copyBtn(text, what)]); }
  /** What a set of vertices is made of for copying: the addresses and the transaction ids among them. */
  function idLists(ids) {
    var g = state.graph, addrs = [], txs = [];
    ids.forEach(function (id) { var n = g.nodes.get(id); if (!n) return; if (n.type === 'addr') addrs.push(n.address); else if (n.type === 'tx') txs.push(n.txid); });
    return { addrs: addrs, txs: txs };
  }
  function copyButtons(ids) {
    var l = idLists(ids), out = [];
    if (l.addrs.length) out.push(el('button', { type: 'button', text: 'Copy ' + plural(l.addrs.length, 'address', 'addresses'), title: 'One per line', onclick: function () { copy(l.addrs.join(NL), plural(l.addrs.length, 'address', 'addresses')); } }));
    if (l.txs.length) out.push(el('button', { type: 'button', text: 'Copy ' + plural(l.txs.length, 'transaction id'), title: 'One per line', onclick: function () { copy(l.txs.join(NL), plural(l.txs.length, 'transaction id')); } }));
    return out;
  }
  /** Ctrl+C on the graph: the selected addresses and transaction ids, one per line. False when there is nothing to copy (or text is selected, which keeps its normal copy). */
  function copySelection() {
    var sel = window.getSelection && window.getSelection().toString();
    if (sel) return false;
    var l = idLists(Array.from(state.selected));
    var lines = l.addrs.concat(l.txs);
    if (!lines.length) return false;
    copy(lines.join(NL), lines.length === 1 ? (l.addrs.length ? 'the address' : 'the transaction id') : (l.addrs.length ? plural(l.addrs.length, 'address', 'addresses') : '') + (l.addrs.length && l.txs.length ? ' and ' : '') + (l.txs.length ? plural(l.txs.length, 'transaction id') : ''));
    return true;
  }
  function kv(dl, k, v) { if (v === null || v === undefined || v === '') return; dl.appendChild(el('dt', { text: k })); dl.appendChild(el('dd', { text: String(v) })); }
  /** A row with a Bitcoin amount and, when conversion is on, its fiat value beside it. */
  function kvf(dl, k, btcText, fx) {
    var mode = fiatOn() && fx ? state.fiat.show : 'btc';
    dl.appendChild(el('dt', { text: k }));
    if (mode === 'fiat') {
      var sp = fiatSpan(fx); sp.className += ' primary'; sp.title = fx.title + ' · ' + btcText;
      dl.appendChild(el('dd', {}, [sp]));
    } else dl.appendChild(el('dd', { text: btcText }, mode === 'both' ? [fiatSpan(fx)] : []));
  }
  /** One line of text for an amount, following the chosen display (Bitcoin / both / fiat). */
  function mixText(btcText, fx) {
    var mode = fiatOn() && fx ? state.fiat.show : 'btc';
    return mode === 'fiat' ? fx.text : mode === 'both' ? btcText + ' · ' + fx.text : btcText;
  }
  function amountText(sats, time) { return mixText(S.fmtBtc(sats) + ' BTC', fiatOn() ? fiatOf(sats, time) : null); }

  var edgeLabelCache = new Map();
  /** The short text drawn along an edge. Cached until the data or the display choice changes. */
  function edgeLabelFor(e) {
    var key = e.count > 1 ? 'b' + e.id : e.id, hit = edgeLabelCache.get(key); if (hit !== undefined) return hit;
    var fx = fiatOn() && !e.virtual ? fiatOfEdge(e) : null, mode = fx ? state.fiat.show : 'btc', btc = S.fmtBtcShort(e.amount);      // a group's total spans many moments: no single price fits, so it is shown in BTC only
    var t = mode === 'fiat' ? fx.text : mode === 'both' ? btc + ' · ' + fx.text : btc;
    if (e.count > 1) t = e.count + (e.kind === 'out' ? ' outputs' : ' inputs') + ' · ' + t;                                             // several coins drawn as one arrow: how many, and their total
    var cm = null;
    if (state.analysis.change && state.an) {
      if (e.parts) { for (var i = 0; i < e.parts.length && !cm; i++) cm = state.an.changeEdges.get(e.parts[i]); }
      else cm = state.an.changeEdges.get(e.id);
    }
    if (cm) t += ' · ' + (cm.confidence === 'high' ? 'likely change' : 'change?');
    edgeLabelCache.set(key, t);
    return t;
  }
  /** The coins on the same arrow as this edge (the same two ends and kind, on screen), this one first; just [e] when the option is off or it is alone. */
  function parallelEdges(e) {
    if (!state.bundleEdges || e.virtual) return [e];
    var vis = renderer && renderer.data ? renderer.data.visible.edges : null, out = [e];
    state.graph.edgesOf(e.source).forEach(function (x) { if (x !== e && x.kind === e.kind && x.source === e.source && x.target === e.target && (!vis || vis.has(x.id))) out.push(x); });
    return out;
  }
  /** Every coin of an arrow in the details: where it came from (or whether it is spent) and its amount, largest first; a click selects that coin. */
  function parallelList(sel, par) {
    var rows = par.slice().sort(function (a, b) { return (b.amount || 0) - (a.amount || 0); }), list = el('div', { 'class': 'linkrows' });
    rows.slice(0, 60).forEach(function (x) {
      var what = x.kind === 'in' ? (x.prev ? 'from ' + S.shortId(x.prev.txid, 6) + ' : ' + x.prev.vout : 'input ' + x.vin) : 'output ' + x.vout + (x.spent === true ? ' · spent' : x.spent === false ? ' · unspent' : '');
      list.appendChild(el('button', { type: 'button', 'class': 'linkrow' + (x.id === sel.id ? ' on' : ''), title: 'Select this coin', onclick: function () { state.selectedEdge = x.id; state.selected = new Set(); syncSelection(); } },
                          [el('span', { 'class': 'who', text: what }), el('span', { 'class': 'amt', text: S.fmtBtc(x.amount) + ' BTC' })]));
    });
    var box = el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Coins on this arrow' }), list]);
    if (rows.length > 60) box.appendChild(el('p', { 'class': 'hint', text: '… and ' + (rows.length - 60) + ' more, smaller' }));
    return box;
  }
  function fiatSpan(fx) { return el('span', { 'class': 'fiat' + (fx.approx ? ' approx' : ''), title: fx.title, text: fx.text }); }

  // ---- fiat conversion ------------------------------------------------------------------------
  function fiatOn() { return state.fiat.currency !== 'off'; }

  /** Today's price, or null when not loaded. */
  function todayRate() { return state.today ? PR.parseToday(state.today, state.fiat.currency) : null; }

  /**
   * The price to use for something that happened at `time` (unix seconds; null = not confirmed yet), following the
   * chosen basis. Returns {price, label, approx, note} or null when the prices are not loaded (yet).
   */
  function fiatCtx() { return { books: state.books, today: state.today, fmtTime: S.fmtTime }; }
  function fiatRate(time) { return PR.rateFor(state.fiat, time, fiatCtx()); }

  /** {value, text, title, approx, rate} for `sats` at `time`, or null. */
  function fiatOf(sats, time) { return PR.amountOf(state.fiat, sats, time, fiatCtx()); }
  /** The moment an edge's amount is worth: its transaction's time; for a transaction not loaded yet, when its output was spent. */
  function edgeMoment(e) {
    var t = F.edgeTime(state.graph, e);
    if (t != null) return t;
    var tx = state.graph.nodes.get(e.kind === 'out' ? e.source : e.target);
    if (tx && tx.confirmed === false) return null;                                       // genuinely unconfirmed: today's price
    return e.spentBy && e.spentBy.time != null ? e.spentBy.time : null;
  }
  function fiatOfEdge(e) { return fiatOf(e.amount, edgeMoment(e)); }

  /** Sum over an address's edges, each at its own transaction's time: what it received or sent. */
  function fiatSum(n, received) {
    var sum = 0, any = false, approx = false, cur = state.fiat.currency;
    state.graph.edgesOf(n.id).forEach(function (e) {
      var hit = received ? (e.kind === 'out' && e.target === n.id) : (e.kind === 'in' && e.source === n.id);
      if (!hit) return;
      var x = fiatOfEdge(e); if (!x) return;
      sum += x.value; any = true; approx = approx || x.approx;
    });
    if (!any) return null;
    return { value: sum, approx: approx, text: (approx ? '≈ ' : '') + PR.format(sum, cur),
             title: 'Sum of each transfer converted at its own ' + (state.fiat.basis === 'today' ? "(today's)" : state.fiat.basis === 'ref' ? '(reference)' : 'transaction') + ' price' };
  }

  /** The fiat value of amounts [{ sats, time }], each at its own transaction's time, as fiatSum gives it ({ value, approx, text, title }), or null. */
  function fiatSumList(items) {
    var sum = 0, any = false, approx = false, cur = state.fiat.currency;
    if (!fiatOn()) return null;
    items.forEach(function (it) {
      if (!(it.sats > 0)) return;
      var x = fiatOf(it.sats, it.time); if (!x) return;
      sum += x.value; any = true; approx = approx || x.approx;
    });
    if (!any) return null;
    return { value: sum, approx: approx, text: (approx ? '≈ ' : '') + PR.format(sum, cur),
             title: 'Sum of each transfer converted at its own ' + (state.fiat.basis === 'today' ? "(today's)" : state.fiat.basis === 'ref' ? '(reference)' : 'transaction') + ' price' };
  }
  /** What an address received from and sent to others, leaving its own change out (see Graph.flowOf), as fiat sums: { from, to }. */
  function fiatFlow(flow) {
    return { from: fiatSumList(flow.txs.map(function (r) { return { sats: r.recv - Math.min(r.recv, r.sent), time: r.time }; })),
             to: fiatSumList(flow.txs.map(function (r) { return { sats: r.sent - Math.min(r.recv, r.sent), time: r.time }; })) };
  }

  function fiatLoaded() {
    var f = state.fiat;
    if (f.currency === 'off') return false;
    return !!state.today && (f.basis === 'today' || !!state.books[f.currency]);
  }

  /** For exports: edge -> {value, currency, price, basis} as strings, or null. */
  function exportFiat() {
    if (!fiatOn()) return null;
    var cur = state.fiat.currency;
    return function (e) {
      var x = fiatOfEdge(e); if (!x) return null;
      return { value: PR.plain(x.value, cur), currency: cur, price: String(Math.round(x.rate.price * 100) / 100), basis: x.rate.label + (x.approx ? ' ~' : '') };
    };
  }

  function setFiatStatus(text, bad) { var s = $('fiatStatus'); s.textContent = text; s.style.color = bad ? 'var(--danger)' : ''; }

  function updateFiatStatus() {
    var f = state.fiat;
    if (f.currency === 'off') { setFiatStatus(''); return; }
    if (state.fiatError) { setFiatStatus(state.fiatError, true); return; }
    var parts = [], book = state.books[f.currency], td = todayRate();
    if (!priceBase()) { setFiatStatus('Prices need a mempool-compatible server: enter your URL under Data source or pick another source.', true); return; }
    if (td) parts.push('1 BTC = ' + PR.format(td.price, f.currency) + ' today');
    if (book && f.basis !== 'today') parts.push('history to ' + S.fmtTime(book.lastTime(), false) + ' (' + fmtInt(book.size()) + ' points)');
    if (f.basis === 'ref' && !f.ref) parts.push('no reference transaction chosen: using today\'s price');
    if (!parts.length) parts.push('Prices not loaded yet.');
    var base = priceBase();
    setFiatStatus('Prices from ' + (base === A.ONION ? 'mempool.space over Tor' : base.replace(/^https?:\/\//, '').replace(/\/api\/?$/, '')) + '. ' + parts.join(' · '));
  }

  function syncFiatUi() {
    var f = state.fiat, on = fiatOn();
    $('fiatCur').value = f.currency;
    Array.prototype.forEach.call(document.querySelectorAll('input[name=fiatBasis]'), function (r) { r.disabled = !on; r.checked = r.value === f.basis; });
    $('fiatPick').disabled = !on;
    Array.prototype.forEach.call($('showSeg').querySelectorAll('button'), function (b) { b.disabled = !on; b.setAttribute('aria-checked', String(b.getAttribute('data-show') === f.show)); });
    var ab = $('btnAmounts'); ab.hidden = !on;
    ab.textContent = f.show === 'btc' ? '₿ only' : f.show === 'fiat' ? f.currency + ' only' : '₿ + ' + f.currency;
    $('fiatRefRow').hidden = f.basis !== 'ref';
    $('fiatRef').textContent = f.ref ? 'tx ' + S.shortId(f.ref.txid, 5) + ' · ' + S.fmtTime(f.ref.time) : 'none chosen';
    updateFiatStatus();
  }

  /** Fetch whatever prices the current choice needs, then redraw what shows amounts. */
  function ensurePrices() {
    var f = state.fiat; state.fiatError = '';
    if (f.currency === 'off') { syncFiatUi(); refreshFiatViews(); return Promise.resolve(); }
    var pc = state.priceClient, cur = f.currency, jobs = [];
    if (!pc) { state.fiatError = 'Prices need a mempool-compatible server: enter your URL under Data source or pick another source.'; syncFiatUi(); return Promise.resolve(); }
    pc.resume();
    if (!state.today || Date.now() - state.todayAt > 600000) jobs.push(pc.prices().then(function (j) { state.today = j; state.todayAt = Date.now(); }));
    if (f.basis !== 'today' && !state.books[cur]) {
      jobs.push(pc.historicalPrices(cur).then(function (j) {
        var b = new PR.PriceBook(j, cur);
        if (!b.size() && !b.usd.length) throw new Error('the server returned no price history');
        state.books[cur] = b;
      }));
    }
    if (!jobs.length) { syncFiatUi(); refreshFiatViews(); return Promise.resolve(); }
    setFiatStatus('Loading prices…');
    return Promise.all(jobs).catch(function (e) {
      state.fiatError = 'Could not load prices: ' + (e && e.message ? e.message : e) + (state.source === 'tor' ? ' (the onion service may not offer prices; try another source)' : '');
    }).then(function () { syncFiatUi(); refreshFiatViews(); updateReqStats(); });
  }

  function refreshFiatViews() { $('tooltip').hidden = true; showInspector(); refresh(); renderStepBar(); }

  function setShow(mode) {
    if (mode !== 'btc' && mode !== 'both' && mode !== 'fiat') return;
    state.fiat.show = mode; savePrefs(); scheduleSave(); syncFiatUi(); refreshFiatViews();
  }

  /** Make `n` (a confirmed transaction) the one moment every amount is converted at. */
  function setRef(n) {
    if (!n || n.type !== 'tx' || n.time == null) { toast('Choose a confirmed transaction: it needs a timestamp.', true); return; }
    if (!fiatOn()) state.fiat.currency = 'USD';
    state.fiat.ref = { txid: n.txid, time: n.time }; state.fiat.basis = 'ref';
    savePrefs(); scheduleSave(); syncFiatUi(); ensurePrices();
  }
  /** The transaction to use as the price moment: the selected confirmed one, else the focused one. */
  function refCandidate() {
    var g = state.graph, ok = function (n) { return n && n.type === 'tx' && n.time != null; };
    var sel = Array.from(state.selected).map(function (id) { return g.nodes.get(id); }).filter(ok)[0];
    if (sel) return sel;
    var foc = state.focus && g.nodes.get(state.focus);
    return ok(foc) ? foc : null;
  }
  function pickRef() {
    var n = refCandidate();
    if (!n) { toast('Select (or focus) a confirmed transaction first.', true); return; }
    setRef(n);
  }
  function refBtn(n) {
    if (!fiatOn() || n.time == null) return null;
    var isRef = state.fiat.basis === 'ref' && state.fiat.ref && state.fiat.ref.txid === n.txid;
    return el('button', { type: 'button', text: isRef ? 'Converting at this time' : 'Convert all at this time', disabled: isRef ? 'disabled' : null,
                          title: 'Use this transaction\'s timestamp as the price moment for every amount', onclick: function () { setRef(n); } });
  }

  /** A vertex id with the address part in its proper case (bech32 lower-cased). */
  function canonicalId(id) { return typeof id === 'string' && id.indexOf('addr:') === 0 ? 'addr:' + AD.normalise(id.slice(5)) : id; }
  function extLink(path, text) { return el('a', { href: explorerOrigin() + path, target: '_blank', rel: 'noopener noreferrer', text: text }); }
  var ARKHAM_TITLE = 'Opens Arkham in a new tab, with your own Arkham account if you are signed in there. Arkham is told which one you are looking at; no key or proxy is used.';
  /** Arkham's page for a wallet or transaction vertex, or '' (not for Tor: it would go outside Tor and tell Arkham what you are looking at). */
  function arkhamHref(n) {
    if (!n || state.source === 'tor') return '';
    return n.type === 'tx' ? XT.arkhamUrl('tx', n.txid) : n.type === 'addr' ? XT.arkhamUrl('address', n.address) : '';
  }
  var RELAY_TITLE = 'Opens Relay\'s page for this request in a new tab. Relay is told which request you are looking at; no key or proxy is used. The page says which other chain the money went to and the address it was paid out to.';
  /** Relay's page for the request ID a transaction carries in its OP_RETURN, or null (not for Tor, as for Arkham). */
  function relayLink(n) {
    if (!n || n.type !== 'tx' || state.source === 'tor') return null;
    var m = AN.swapOf(AN.txView(state.graph, n.id)), href = m && m.form === 'request' ? XT.relayUrl(m.requestId) : '';
    return href ? el('a', { href: href, target: '_blank', rel: 'noopener noreferrer', title: RELAY_TITLE, text: 'Look up in Relay ↗' }) : null;
  }
  /**
   * What a payout, a refund or a peg-in memo names, as buttons in the details of its transaction: the hash of the inbound transaction of a payout (it is usually on another chain, so it is only copied),
   * the payment a refund gives back (it is on this chain: it can be opened here), the destination address of a peg-in on Rootstock (copied). Nothing is sent anywhere.
   */
  function memoButtons(n) {
    if (!n || n.type !== 'tx') return [];
    var m = AN.swapOf(AN.txView(state.graph, n.id));
    if (!m) return [];
    if (m.form === 'payout') return [el('button', { type: 'button', text: 'Copy inbound hash', title: 'The hash in the memo: the transaction that began the swap, usually on another chain. Look it up on that chain\'s explorer or on THORChain\'s.', onclick: function () { copy(m.hash, 'the inbound transaction hash'); } })];
    if (m.form === 'refund') return [el('button', { type: 'button', text: 'Open the refunded payment', title: 'Load and show the transaction the memo names: the payment that is given back', onclick: function () { navigate(ID.tx(m.hash)); } }),
                                      el('button', { type: 'button', text: 'Copy hash', title: 'The hash in the memo', onclick: function () { copy(m.hash, 'the transaction hash'); } })];
    if (m.form === 'rootstock') return [el('button', { type: 'button', text: 'Copy Rootstock address', title: 'The destination the peg-in asks the bridge to credit, on Rootstock', onclick: function () { copy(m.dest, 'the Rootstock address'); } })];
    return [];
  }
  function arkhamLink(n) {
    var href = arkhamHref(n);
    return href ? el('a', { href: href, target: '_blank', rel: 'noopener noreferrer', title: ARKHAM_TITLE, text: 'Check in Arkham ↗' }) : null;
  }

  // ---- a note a model wrote: kept apart until you keep it, and marked while it is part of your note -----------------------------------------
  function keepSuggestion(id) {
    var n = state.graph.nodes.get(id), by = n && n.suggestion ? n.suggestion.by : '';
    if (!state.graph.keepSuggestion(id)) { toast('The suggestion could not be kept: with your note it would be over ' + 4000 + ' characters. Shorten your note first.', true); return false; }
    log('Kept a note suggested by ' + (by || 'a model') + ' as your note; it carries the mark of the model.');
    refresh(); scheduleSave(); showInspector(); aiActionsNow();
    return true;
  }
  function dropSuggestion(id) {
    if (!state.graph.dropSuggestion(id)) return false;
    log('Discarded a note a model had suggested.');
    refresh(); scheduleSave(); showInspector(); aiActionsNow();
    return true;
  }
  function markNoteMine(id) {
    if (!state.graph.markNoteMine(id)) return false;
    log('The note is marked as yours: the mark of the model was taken off.');
    refresh(); scheduleSave(); showInspector();
    return true;
  }
  /** The note a model proposed for this vertex, apart from your own: its words, who wrote them, and what you can do with it. */
  function suggestionBlock(n) {
    var s = n.suggestion;
    if (!s) return null;
    return el('div', { 'class': 'suggestion', 'data-suggestion': '1' }, [
      el('span', { 'class': 'lbl', text: 'A model suggests this note (not yours yet)' }),
      el('p', { 'class': 'sugtext', text: s.text }),
      el('p', { 'class': 'hint', text: 'Written by ' + s.by + (s.at ? ', ' + S.fmtTimeFull(s.at) : '') + '. It is kept apart from your note, and it is not in the report or in what the assistant is shown, until you keep it.' }),
      el('div', { 'class': 'insp-actions' }, [
        el('button', { type: 'button', 'data-keep': '1', text: 'Keep as my note', title: 'Add these words to your note. The note then shows the mark of the model that wrote them until you say it is yours.', onclick: function () { keepSuggestion(n.id); } }),
        el('button', { type: 'button', 'data-drop': '1', text: 'Discard', onclick: function () { dropSuggestion(n.id); } })])]);
  }
  /** Under a note that includes words a model wrote: the LLM mark with the model's name, and the way to take it off. */
  function noteByRow(n) {
    return el('div', { 'class': 'noteby', 'data-noteby': '1', hidden: n.noteBy ? null : 'hidden' }, [
      el('span', { 'class': 'llmbadge', text: 'LLM' }),
      el('span', { 'class': 'hint', text: 'This note includes words written by ' + (n.noteBy || 'a model') + ', which you kept. The mark stays when you edit the text.' }),
      el('button', { type: 'button', 'data-mine': '1', text: 'Mark as mine', title: 'Take the mark off: the note is yours', onclick: function () { markNoteMine(n.id); } })]);
  }

  function annotateBox(n) {
    var lab = el('input', { type: 'text', id: 'fLabel', maxlength: '120', placeholder: 'Your label (shown on the graph)' });
    var note = el('textarea', { id: 'fNote', maxlength: '4000', placeholder: 'Notes' });
    var basis = n.type === 'addr' ? el('input', { type: 'text', id: 'fBasis', maxlength: '300', placeholder: 'Where the name comes from: a source, a link, a date', title: 'The basis of your own name for this wallet. It is kept in the file and shown in the report, so that whoever reads it can tell a name that rests on a report from one that is a hunch.' }) : null;
    lab.value = n.label || ''; note.value = n.note || ''; if (basis) basis.value = n.basis || '';
    var by = noteByRow(n), sug = suggestionBlock(n);
    var apply = function () { state.graph.annotate(n.id, lab.value, note.value, basis ? basis.value : undefined); by.hidden = !(state.graph.nodes.get(n.id) || {}).noteBy; refresh(); scheduleSave(); };
    lab.addEventListener('input', apply); note.addEventListener('input', apply); if (basis) basis.addEventListener('input', apply);
    var parts = [el('label', { 'for': 'fLabel', 'class': 'lbl', text: 'Label' }), lab];
    if (basis) { parts.push(el('label', { 'for': 'fBasis', 'class': 'lbl', text: 'Basis for the name' }), basis); }
    parts.push(tagControls([n.id]), el('label', { 'for': 'fNote', 'class': 'lbl', text: 'Notes' }), note, by);
    if (sug) parts.push(sug);
    return el('div', { 'class': 'insp-section' }, parts);
  }

  var SHAPE_GLYPH = { circle: '●', square: '■', diamond: '◆', hexagon: '⬢', triangle: '▲', 'triangle-down': '▼', star: '★', cross: '✚' };
  var SHAPE_NAME = { circle: 'Circle', square: 'Square', diamond: 'Diamond', hexagon: 'Hexagon', triangle: 'Triangle', 'triangle-down': 'Triangle (down)', star: 'Star', cross: 'Cross' };
  var DEFAULT_SHAPE_OF = { tx: 'square', coinbase: 'diamond', data: 'hexagon' };

  /** Tag, colour and shape for one vertex, or for every selected vertex at once. */
  function tagControls(ids, getNode) {
    var g = state.graph, get = getNode || function (id) { return g.nodes.get(id); }, nodes = ids.map(get).filter(Boolean), first = nodes[0] || {};
    var sel = el('select', { id: 'fTag', 'aria-label': 'Tag' });
    sel.appendChild(el('option', { value: '', text: 'No tag' }));
    TG.PRESETS.forEach(function (p) { sel.appendChild(el('option', { value: p.id, text: p.id + ' — ' + p.name })); });
    sel.appendChild(el('option', { value: '__custom', text: 'Custom…' }));
    var preset = first.tag && TG.preset(first.tag);
    sel.value = !first.tag ? '' : preset ? first.tag : '__custom';
    var custom = el('input', { type: 'text', id: 'fTagCustom', maxlength: '20', placeholder: 'Tag name', 'aria-label': 'Custom tag name' });
    custom.value = first.tag && !preset ? first.tag : ''; custom.hidden = sel.value !== '__custom';
    var color = el('input', { type: 'color', id: 'fColor', 'aria-label': 'Colour', title: 'Colour' });
    var shapeSel = el('select', { id: 'fShape', 'aria-label': 'Shape', title: 'Shape' });
    shapeSel.appendChild(el('option', { value: '', text: 'Usual shape' }));
    TG.SHAPES.forEach(function (s) { shapeSel.appendChild(el('option', { value: s, text: SHAPE_GLYPH[s] + ' ' + SHAPE_NAME[s] })); });
    var preview = el('span', { 'class': 'tagpreview', 'aria-hidden': 'true' });
    var swatches = el('div', { 'class': 'swatches', role: 'group', 'aria-label': 'Quick colours' });

    function sync() {
      var n = get(ids[0]) || {};
      var c = n.color || (TG.preset(n.tag) || {}).color;
      color.value = c || '#8d7f8d'; shapeSel.value = n.shape || '';
      preview.textContent = SHAPE_GLYPH[n.shape || DEFAULT_SHAPE_OF[n.type] || 'circle'];
      preview.style.color = c || '';
      Array.prototype.forEach.call(swatches.children, function (b) { b.setAttribute('aria-pressed', String(!!c && b.getAttribute('data-color') === c)); });
    }
    function apply(fields, keepStyle) {
      ids.forEach(function (id) { var nd = get(id); if (nd) TG.apply(nd, fields, keepStyle); });
      sync(); refresh(); scheduleSave();
    }
    TG.COLORS.forEach(function (c) {
      var b = el('button', { type: 'button', 'class': 'swatch', 'aria-label': 'Colour ' + c, title: c, 'data-color': c, onclick: function () { apply({ color: c }); } });
      b.style.background = c; swatches.appendChild(b);
    });
    sel.addEventListener('change', function () {
      custom.hidden = sel.value !== '__custom';
      if (sel.value === '__custom') { custom.focus(); if (custom.value) apply({ tag: custom.value }, true); return; }
      apply({ tag: sel.value });
    });
    custom.addEventListener('input', function () { apply({ tag: custom.value }, true); });
    color.addEventListener('input', function () { apply({ color: color.value }); });
    shapeSel.addEventListener('change', function () { apply({ shape: shapeSel.value }); });
    var reset = el('button', { type: 'button', text: 'Reset look', title: 'Back to the usual colour and shape (the tag stays)', onclick: function () { apply({ color: '', shape: '' }); } });
    sync();
    return el('div', { 'class': 'tagbox' }, [el('label', { 'for': 'fTag', 'class': 'lbl', text: 'Tag' }),
      el('div', { 'class': 'tagrow' }, [sel, custom]),
      el('div', { 'class': 'tagrow' }, [preview, color, shapeSel, reset]), swatches]);
  }

  // ---- external lookups (on request, one wallet) ----------------------------------------------
  function proxyUrlOk(u) { return /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?(\/.*)?$/i.test(u) || /^https:\/\/[^\s/]+(\/.*)?$/i.test(u); }

  /** One block per source in the registry (HoplineExternal): a button to ask it, and what it said, each on its own card. Nothing is asked until you press a button. */
  /**
   * The box that confirms what is sent to a third party: ticked, its button works. The tick is given for the service (`sid`) and stays for the rest of the page session, so the details drawn again after a look-up,
   * another transaction and a selection all start ticked; the label beside it says what is sent this time. It is kept in memory only (state.ext.tick): never in the workspace file, a link or the browser's storage,
   * and a reload clears it. The button itself still asks the box, not the memory, when it is pressed.
   * Returns { label, ok() }; `changed` is called when the box is ticked or unticked (the one button of the services follows the boxes).
   */
  function consentBox(changed, id, text, sid) {
    var cb = el('input', { type: 'checkbox', id: id });
    cb.checked = state.ext.tick[sid] === true;
    cb.addEventListener('change', function () { state.ext.tick[sid] = cb.checked; changed(); });
    return { label: el('label', { 'class': 'check consent', title: 'Stays ticked until you untick it or reload the page' }, [cb, ' ' + text]), ok: function () { return cb.checked; } };
  }

  function externalCard(n) {
    if (n.type === 'tx') { var tc = timeCard(n), nc = networkCard(n); return nc ? el('div', {}, [tc, nc]) : tc; }
    var box = el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'External sources' })]);
    XT.list('addr').forEach(function (s) {
      var ext = n.ext && n.ext[s.id];
      var btn = el('button', { type: 'button', id: 'btn' + capOf(s.id), text: (ext ? 'Look up again in ' : 'Look up in ') + s.short, title: sourceTip(s), onclick: function () { lookupSource(s.id, n.id); } });
      box.appendChild(el('div', { 'class': 'insp-actions' }, [btn]));
      if (ext) box.appendChild(sourceCard(n, s.id, ext));
    });
    return box;
  }
  function capOf(id) { return id.charAt(0).toUpperCase() + id.slice(1); }

  /**
   * A transaction's time evidence: a box for each service that sends the id to a third party and ONE button that asks the ones that are ticked, one after another, each with its own limit; then what each said.
   * The narrowing from block data sends nothing anywhere: it keeps its own button.
   */
  function timeCard(n) {
    var box = el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Time evidence' })]);
    var srcs = XT.list('tx').filter(function (s) { return !s.peer; }), third = srcs.filter(function (s) { return XT.source(s.id).third !== false; });          // what a source says about the peer has its own card
    if (third.length) {
      var parts = third.map(function (s) {
        var def = XT.source(s.id);
        return { s: s, ids: [n.id], had: !!(n.ext && n.ext[s.id]), boxId: 'chk' + capOf(s.id), text: 'Send the transaction id to ' + def.name + ' (' + def.host + ')' };
      });
      var grp = askGroup(parts, 'btnFirstSeen', function (ticked) {
        if (!ticked.length) return 'Ask the ticked services';
        return 'Ask ' + ticked.map(function (p) { return p.s.short; }).join(' and ') + (ticked.every(function (p) { return p.had; }) ? ' again' : ' when it was first seen');
      }, 'Sends this transaction id to each service whose box is ticked, one after another: each then knows which transaction you are looking at. Tick a box to confirm.');
      grp.labels.forEach(function (l) { box.appendChild(l); });
      box.appendChild(el('div', { 'class': 'insp-actions' }, [grp.button]));
    }
    srcs.forEach(function (s) {
      var ext = n.ext && n.ext[s.id], def = XT.source(s.id);
      if (def.third === false) box.appendChild(el('div', { 'class': 'insp-actions' }, [el('button', { type: 'button', id: 'btn' + capOf(s.id), text: def.ask[ext ? 'again' : 'button'], title: sourceTip(s), onclick: function () { lookupTxSource(s.id, [n.id], true); } })]));
      if (ext) box.appendChild(sourceCard(n, s.id, ext));
    });
    return box;
  }

  /**
   * The services that send ids to a third party, as boxes (each names its service and host, and keeps its own tick) and one button that asks the ticked ones. `parts` is
   * [{ s: the source, ids: what to ask it, boxId, text: what its box says }]; `wording(ticked)` is the button's text for the parts that are ticked. Returns { button, labels } (the boxes, in the order of `parts`).
   */
  function askGroup(parts, id, wording, tip) {
    var btn = el('button', { type: 'button', id: id, title: tip, disabled: 'disabled', onclick: function () {
      var ticked = parts.filter(function (p) { return p.consent.ok(); });
      if (!ticked.length) { toast('Tick the box of a service first.', true); return; }                  // the button itself asks the boxes, as it did when each service had its own button
      askTicked(ticked.map(function (p) { return { sid: p.s.id, ids: p.ids }; }));
    } });
    function refresh() { var ticked = parts.filter(function (p) { return p.consent.ok(); }); btn.disabled = !ticked.length; btn.textContent = wording(ticked); }
    parts.forEach(function (p) { p.consent = consentBox(refresh, p.boxId, p.text, p.s.id); });
    refresh();
    return { button: btn, labels: parts.map(function (p) { return p.consent.label; }) };
  }
  /** Ask the services in turn (one look-up runs at a time), each about its own ids and keeping its own limit; with more than one, say in one message how each went. */
  function askTicked(list) {
    var said = [];
    return list.reduce(function (p, it) {
      return p.then(function () { return lookupTxSource(it.sid, it.ids, true, list.length > 1).then(function (o) { if (o) said.push(o); }); });
    }, Promise.resolve()).then(function () {
      if (list.length > 1 && said.length) toast(said.map(function (o) { return o.text; }).join(' '), said.some(function (o) { return o.bad; }));
    });
  }
  function sourceTip(s) {
    var d = XT.source(s.id);
    if (d && d.kind === 'tx') return d.ask.tip;
    return 'Sends this wallet\'s address to ' + s.name + (s.id === 'arkham' ? ', through your local proxy' : '');
  }

  /** What a source said about a wallet: the rows it chooses to show, then buttons that apply it only when pressed, and the reply as it came. */
  function sourceCard(n, sid, ext) {
    var def = XT.source(sid), c = XT.describe(sid, ext), card = el('div', { 'class': 'extcard' }), dl = el('dl', { 'class': 'kv' }), txKind = def.kind === 'tx';
    card.appendChild(el('h4', {}, [el('span', { text: def.name }), el('small', { text: c.at ? S.fmtTime(c.at, false) : '' })]));
    if (txKind) {                                                                         // a transaction: always the rows, then what they mean
      def.fields(ext).forEach(function (r) {
        kv(dl, r[0], r[1]);
        if (r[2] && r[1] !== null && r[1] !== undefined && r[1] !== '') dl.lastChild.appendChild(copyBtn(r[2], 'the IP address'));         // a third value: what to copy (for pasting into your own tools)
      });
      card.appendChild(dl); card.appendChild(el('p', { 'class': 'hint', text: def.explain(ext) }));
    } else if (!c.found) card.appendChild(el('p', { 'class': 'hint', text: def.short + ' has no entry for this wallet.' }));
    else {
      (typeof def.fields === 'function' ? def.fields(ext) : [['Name', c.label], ['Category', c.category], ['Tags', c.tags.join(', ')], ['Note', c.note]]).forEach(function (r) { kv(dl, r[0], r[1]); });
      card.appendChild(dl);
    }
    var acts = [], text = c.label.slice(0, 120);
    if (c.found && text && !txKind) acts.push(el('button', { type: 'button', text: 'Use as label', title: 'Set your label to “' + text + '”', onclick: function () { state.graph.annotate(n.id, text, n.note); showInspector(); refresh(); scheduleSave(); } }));
    if (c.suggest && TG.preset(c.suggest)) acts.push(el('button', { type: 'button', text: 'Tag as ' + c.suggest, title: 'Suggested from ' + def.short + '\'s category: ' + TG.preset(c.suggest).name, onclick: function () { TG.apply(n, { tag: c.suggest }); showInspector(); refresh(); scheduleSave(); } }));
    acts.push(el('button', { type: 'button', text: 'Remove result', onclick: function () { delete n.ext[sid]; if (!Object.keys(n.ext).length) delete n.ext; showInspector(); refresh(); scheduleSave(); } }));
    card.appendChild(el('div', { 'class': 'insp-actions' }, acts));
    if (ext.raw) card.appendChild(el('details', {}, [el('summary', { text: 'Raw reply' }), el('pre', { text: ext.raw })]));
    return card;
  }

  /** What a source needs from this page to be asked: the lookup proxy and its token (Arkham), and a fetch. */
  function sourceCtx() {
    return { fetch: window.fetch.bind(window), proxy: state.ext.proxy, token: state.ext.token,
             client: state.client, host: state.client ? hostOf(state.client.base) : '', node: function (txid) { return state.graph.nodes.get('tx:' + txid) || null; } };
  }
  /** Where to send the person when a source is not set up yet. */
  function sourceSetup(sid) { if (sid === 'arkham') { setSideCollapsed(false); $('extSection').open = true; $('arkToken').focus(); } }

  /**
   * Ask one source about one wallet, on request. The confirmation is asked once per source for the page's lifetime; the answer is kept on the wallet under the source's id
   * and applied to nothing: the buttons on its card do that.
   */
  function lookupSource(sid, id) {
    var n = state.graph.nodes.get(id), x = state.ext, def = XT.source(sid);
    if (!def) { toast('Unknown source.', true); return; }
    if (!n || n.type !== 'addr') { toast('Look-ups are for wallets: choose a wallet.', true); return; }
    if (def.third !== false && state.source === 'tor') { toast('Look-ups are switched off while the data source is Tor: they would go outside Tor and tell ' + def.short + ' which wallet you are looking at.', true); return; }
    if (x.busy) { toast('A look-up is already running.', true); return; }
    x.busy = true;
    XT.lookupMany(sid, [n.address], { ctx: sourceCtx(), confirm: function (d, addrs) {
      if (!x.consented[sid]) {
        if (!window.confirm('This sends the wallet address\n\n' + addrs[0] + '\n\nto ' + d.name + (sid === 'arkham' ? ' (through your local proxy)' : '') + '. Continue?')) return false;
        x.consented[sid] = true;
      }
      toast('Asking ' + def.short + ' about ' + S.shortId(addrs[0], 8) + '…');
      return true;
    } }).then(function (r) {
      var res = r.results[0], node = state.graph.nodes.get(id);
      if (r.stopped === 'declined' || !res) return;
      if (res.error) { toast((res.error && res.error.message) || 'The look-up failed.', true); return; }
      if (node) { node.ext = node.ext || {}; node.ext[sid] = res.ext; }
      toast(res.found ? def.short + ': ' + (typeof def.headline === 'function' ? def.headline(res.ext) : XT.describe(sid, res.ext).label) + '. Use the buttons in the details to apply it.' : def.short + ' has no entry for this wallet.');
      showInspector(); refresh(); scheduleSave();
    }, function (e) {
      toast((e && e.message) || 'The look-up failed.', true);
      if (e && e.kind === 'setup') sourceSetup(sid);
    }).then(function () { x.busy = false; });
  }
  function lookupArkham(id) { return lookupSource('arkham', id); }

  /**
   * Ask a transaction source about some transactions, on request: BlockCypher (when it first saw them), or the data source in use (the blocks before them). A source that sends the ids to a
   * third party needs `confirmed` (the box beside its button, ticked). Each answer is kept on its transaction as it arrives, so a request limit in the middle loses nothing, and nothing else
   * changes: the time of the block stays what it is. Resolves { text, bad } (how it went; it is said in a message unless `quiet`), or null when nothing was asked.
   */
  function lookupTxSource(sid, ids, confirmed, quiet) {
    var def = XT.source(sid), x = state.ext, g = state.graph;
    if (!def || def.kind !== 'tx') { toast('Unknown source.', true); return Promise.resolve(null); }
    if (def.third !== false && state.source === 'tor') { toast('Look-ups are switched off while the data source is Tor: they would go outside Tor and tell ' + def.short + ' which transactions you are looking at.', true); return Promise.resolve(null); }
    var byTx = new Map(); (ids || []).forEach(function (id) { var n = g.nodes.get(id); if (n && n.type === 'tx' && n.txid) byTx.set(n.txid, id); });
    if (!byTx.size) { toast('Choose a transaction.', true); return Promise.resolve(null); }
    if (x.busy) { toast('A look-up is already running.', true); return Promise.resolve(null); }
    if (def.third !== false && confirmed !== true) { toast('Tick the box first: this sends ' + (byTx.size === 1 ? 'the transaction id' : 'the transaction ids') + ' to ' + def.name + '.', true); return Promise.resolve(null); }
    x.busy = true;
    var done = 0, good = 0, bad = 0, firstBad = '', asked = byTx.size, kinds = def.kinds || { good: 'useful', none: 'not useful' };
    toast((def.third === false ? 'Asking the data source about ' : 'Asking ' + def.short + ' about ') + plural(asked, 'transaction') + '…');
    var outcome = null;
    return XT.lookupMany(sid, Array.from(byTx.keys()), { ctx: sourceCtx(), confirm: function () { return confirmed === true; }, onResult: function (res) {
      var node = g.nodes.get(byTx.get(res.address));
      if (res.error) { bad++; if (!firstBad) firstBad = (res.error && res.error.message) || 'It could not be done.'; return; }
      if (!node) return;
      node.ext = node.ext || {}; node.ext[sid] = res.ext; done++; if (typeof def.useful === 'function' ? def.useful(res.ext) : res.ext.found) good++;
      if (asked > 1) toast(def.short + ': ' + done + ' of ' + asked + ' answered…');
    } }).then(function (r) {
      if (r.stopped === 'declined') return;
      var failed = r.stopped === 'failed';
      if (!failed && !done && bad) { outcome = { text: firstBad, bad: true }; return; }
      outcome = { bad: failed, text: failed ? ((r.error && r.error.message) || 'The look-up failed.') + (done ? ' ' + done + ' of ' + asked + ' were answered before that and are kept.' : '')
                   : def.short + ': ' + plural(done, 'transaction') + ' answered, ' + good + ' ' + kinds.good + ' and ' + (done - good) + ' ' + kinds.none + '.' + (bad ? ' ' + plural(bad, 'transaction') + ' could not be done: ' + firstBad : '') };
      showInspector(); updateFindings(); scheduleSave();                                     // what a service said about when changes the time of day of the trail
    }, function (e) { outcome = { text: (e && e.message) || 'The look-up failed.', bad: true }; }).then(function () { x.busy = false; if (outcome && !quiet) toast(outcome.text, outcome.bad); return outcome; });
  }

  /** In "N selected": for each transaction source, what it said about the selected transactions; for the services that send ids to a third party a box each and one button that asks the ticked ones, for the ones they were not asked about (at most 30 at a time). */
  function timeList(txIds) {
    var g = state.graph, srcs = XT.list('tx').filter(function (s) { return !s.peer; }); if (!srcs.length || !txIds.length) return null;
    var wrap = el('div', {}), parts = [], last = null;
    srcs.forEach(function (s) {
      var def = XT.source(s.id), kinds = def.kinds || { good: 'useful', none: 'not useful' }, asked = 0, good = 0, todo = [];
      txIds.forEach(function (id) {
        var n = g.nodes.get(id), e = n && n.ext && n.ext[s.id];
        if (e) { asked++; if (typeof def.useful === 'function' ? def.useful(e) : e.found) good++; } else todo.push(id);
      });
      var kids = [el('span', { 'class': 'lbl', text: (def.label || def.short) + ' (' + plural(txIds.length, 'transaction') + ')' })];
      kids.push(el('p', { 'class': 'hint', text: asked ? s.short + ' was asked about ' + asked + ': ' + good + ' ' + kinds.good + ', ' + (asked - good) + ' ' + kinds.none + '.' + (todo.length ? ' ' + todo.length + ' not asked yet.' : '') : def.intro || '' }));
      var section = el('div', { 'class': 'insp-section' }, kids);
      if (todo.length) {
        var batch = todo.slice(0, 30), count = batch.length < todo.length ? batch.length + ' of ' + todo.length : plural(batch.length, 'transaction');
        if (def.third !== false) {
          parts.push({ s: s, ids: batch, count: count, section: section, boxId: 'chk' + (def.manyId || 'btnAsk' + s.id).replace(/^btn/, ''),
                       text: 'Send ' + (batch.length === 1 ? 'the transaction id' : 'the ' + batch.length + ' transaction ids') + ' to ' + def.name + ' (' + def.host + ')' });
        } else {
          section.appendChild(el('div', { 'class': 'insp-actions' }, [el('button', { type: 'button', id: def.manyId || 'btnAsk' + s.id, text: def.ask.many.replace('%s', count), title: def.ask.manyTip, onclick: function () { lookupTxSource(s.id, batch, true); } })]));
        }
      }
      if (def.third !== false) last = section;
      wrap.appendChild(section);
    });
    if (parts.length) {
      var grp = askGroup(parts, 'btnAskTimes', function (ticked) {
        return ticked.length ? 'Ask ' + ticked.map(function (p) { return p.s.short + ' about ' + p.count; }).join(' and ') : 'Ask the ticked services';
      }, 'Sends the transaction ids to each service whose box is ticked, slowly, one service after another; each stops when its request limit is reached. Tick a box to confirm.');
      parts.forEach(function (p, k) { p.section.appendChild(grp.labels[k]); });
      wrap.insertBefore(el('div', { 'class': 'insp-section' }, [el('div', { 'class': 'insp-actions' }, [grp.button])]), last.nextSibling);
    }
    return wrap;
  }

  /**
   * The network of the peer that passed a transaction on, in the transaction's details. A service (BlockCypher) can name the first peer; this asks RIPE NCC whose network its address is on. What is sent is the PEER'S ADDRESS, not the
   * transaction id, so its box says that. Shown only when a peer is recorded or a network was asked for; with a Tor or private peer there is nothing to ask. Below the answer: how many of the peers looked up on this canvas share its network.
   */
  function networkCard(n) {
    var def = XT.source(XT.PEER_SOURCE), ext = n.ext && n.ext[def.id], relay = XT.peerOf(n);
    if (!def || (!relay && !ext)) return null;
    var box = el('div', { 'class': 'insp-section', id: 'peerNetwork' }, [el('span', { 'class': 'lbl', text: def.label })]), look = relay ? XT.lookupablePeer(relay) : { host: '', why: 'none' };
    if (relay && look.host) {
      var grp = askGroup([{ s: { id: def.id, short: def.short }, ids: [n.id], had: !!ext, boxId: 'chk' + capOf(def.id), text: 'Send the peer\'s IP address (' + look.host + ') to ' + def.name + ' (' + def.host + ')' }],
                         'btnPeerNetwork', function (ticked) { return ticked.length ? (ext ? def.ask.again : def.ask.button) : 'Tick the box to look up the network'; }, def.ask.tip);
      grp.labels.forEach(function (l) { box.appendChild(l); });
      box.appendChild(el('div', { 'class': 'insp-actions' }, [grp.button]));
    } else if (relay) {
      box.appendChild(el('p', { 'class': 'hint', text: look.why === 'onion' ? 'The peer is a Tor address: it has no network to look up.' : 'The peer is not a public address: it has no network to look up.' }));
    }
    if (ext) {
      box.appendChild(sourceCard(n, def.id, ext));
      var sh = XT.networkShare(Array.from(state.graph.nodes.values()), n);
      if (sh) box.appendChild(el('p', { 'class': 'hint', id: 'peerShare', text: sh.of > 1 ? 'On this canvas, ' + sh.same + ' of the ' + sh.of + ' peers that were looked up are on this network (' + sh.name + ').'
                                          : 'This is the only peer looked up on this canvas so far: look up more to see how common its network is.' }));
    }
    return box;
  }

  /** In "N selected": the networks of the peers of the selected transactions that were looked up, and a box and a button for the ones that were not (at most 30 at a time). null when none has a peer and none was asked. */
  function networkList(txIds) {
    var g = state.graph, def = XT.source(XT.PEER_SOURCE), asked = [], todo = [];
    if (!def) return null;
    txIds.forEach(function (id) {
      var n = g.nodes.get(id); if (!n) return;
      if (n.ext && n.ext[def.id]) asked.push(n); else if (XT.lookupablePeer(XT.peerOf(n)).host) todo.push(id);
    });
    if (!asked.length && !todo.length) return null;
    var sum = XT.networkSummary(asked), kids = [el('span', { 'class': 'lbl', text: def.label + ' (' + plural(txIds.length, 'transaction') + ')' })];
    kids.push(el('p', { 'class': 'hint', text: asked.length ? def.short + ' was asked about ' + asked.length + ': ' + sum.looked + ' with a network.' + (todo.length ? ' ' + todo.length + ' not asked yet.' : '') : def.intro }));
    if (sum.rows.length) kids.push(el('p', { 'class': 'hint', id: 'peerNetworks', text: 'Networks of those peers: ' + XT.networkSummaryText(sum, 6) + '.' }));
    var section = el('div', { 'class': 'insp-section', id: 'peerNetworkList' }, kids);
    if (todo.length) {
      var batch = todo.slice(0, 30), count = batch.length < todo.length ? batch.length + ' of ' + todo.length : plural(batch.length, 'peer');
      var grp = askGroup([{ s: { id: def.id, short: def.short }, ids: batch, count: count, boxId: 'chk' + capOf(def.manyId.replace(/^btn/, '')), text: 'Send ' + (batch.length === 1 ? 'the peer\'s IP address' : 'the ' + batch.length + ' peer IP addresses') + ' to ' + def.name + ' (' + def.host + ')' }],
                         def.manyId, function (ticked) { return ticked.length ? def.ask.many.replace('%s', count) : 'Tick the box to look up the networks'; }, def.ask.manyTip);
      grp.labels.forEach(function (l) { section.appendChild(l); });
      section.appendChild(el('div', { 'class': 'insp-actions' }, [grp.button]));
    }
    return section;
  }

  // ---- right-click menu -----------------------------------------------------------------------
  function closeCtx() { var m = $('ctxMenu'); m.classList.remove('choosing'); if (!m.hidden) { m.hidden = true; m.textContent = ''; } }

  /** Keep the menu on the screen after its content grew (a group was opened in the list behind an arrow). */
  function clampCtx() {
    var m = $('ctxMenu'); if (m.hidden) return;
    var r = m.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 8) m.style.top = Math.max(4, window.innerHeight - r.height - 8) + 'px';
    if (r.right > window.innerWidth - 8) m.style.left = Math.max(4, window.innerWidth - r.width - 8) + 'px';
  }

  function placeCtx(at) {
    var m = $('ctxMenu'); m.hidden = false;
    var w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.max(4, Math.min(at.x, window.innerWidth - w - 8)) + 'px';
    m.style.top = Math.max(4, Math.min(at.y, window.innerHeight - h - 8)) + 'px';
    var first = m.querySelector('button:not(:disabled), a'); if (first) first.focus();
  }

  function ctxItem(m, text, fn, o) {
    o = o || {};
    var b = el('button', { type: 'button', role: 'menuitem', disabled: o.disabled ? 'disabled' : null, title: o.title, 'class': o.danger ? 'danger' : null,
                           onclick: function () { if (o.keep) { fn(); } else { closeCtx(); fn(); } } },
               [el('span', {}, [o.glyph ? el('span', { 'class': 'sw', text: o.glyph, style: o.glyphColor ? 'color:' + o.glyphColor : null }) : null, text]), o.right ? el('span', { 'class': 'hint', text: o.right }) : null]);
    m.appendChild(b); return b;
  }

  function openCtx(nodeId, edgeId, at) {
    closeStepMenu(); $('tooltip').hidden = true;
    if (nodeId && !state.selected.has(nodeId)) { state.selected = new Set([nodeId]); state.selectedEdge = null; syncSelection(); }
    buildCtx(nodeId ? Array.from(state.selected) : null, at);
  }

  /** The right-click menu of a group vertex. */
  function groupCtx(gid, m, at) {
    var grp = groupSpec(gid), gn = groupNodeOf(gid); if (!grp || !gn) return;
    var rows = groupRows(grp), N = state.stepSize, trace = traceOn();
    m.appendChild(el('div', { 'class': 'ctxhead', text: 'Group · ' + gn.groupText }));
    if (!trace) ctxItem(m, 'Show all ' + rows.length + ' on the graph', function () { viewExpandGroup(gid); }, { title: 'If the Focus view is what keeps them off, it is switched off' });
    if (trace && rows.length > N) ctxItem(m, 'Show the largest ' + N, function () { traceExpandGroup(gid, { limit: N }); }, { title: 'The rest stay in the group' });
    if (trace) ctxItem(m, 'Show all ' + rows.length, function () { traceExpandGroup(gid, {}); });
    if (trace && rows.length > 2) ctxItem(m, 'Choose which…', function () { traceChoose(grp.anchor, grp.dir, at, { group: gid }); }, { keep: true });
    m.appendChild(el('div', { 'class': 'sep' }));
    var anchorIsAddr = state.graph.nodes.get(grp.anchor).type === 'addr', what = plural(rows.length, anchorIsAddr ? 'transaction id' : 'address', anchorIsAddr ? undefined : 'addresses');
    ctxItem(m, 'Copy ' + what, function () { copy(rows.map(function (r) { return plainId(r.id); }).join(NL), what); });
    m.appendChild(el('div', { 'class': 'sep' }));
    ctxItem(m, trace ? 'Hide group' : 'Remove group', function () { if (trace) traceHideIds([gid]); else viewDropGroup(gid); }, { danger: true, title: trace ? 'What is in it stays hidden (Ctrl+Z brings it back)' : 'What is in it stays off the screen, as the Focus view keeps it' });
    placeCtx(at);
  }

  function buildCtx(ids, at) {
    var m = $('ctxMenu'), g = state.graph; m.textContent = ''; m.classList.remove('choosing');
    if (!ids) {
      m.appendChild(el('div', { 'class': 'ctxhead', text: 'Graph' }));
      ctxItem(m, 'Select all', function () { selectAllVisible(); }, { right: 'Ctrl+A' });
      ctxItem(m, 'Fit view', function () { renderer.fit(); });
      ctxItem(m, 'Re-layout', function () { state.pinned.clear(); refresh({ relayout: true, fit: true }); });
      ctxItem(m, 'Spread', function () { spreadLayout(1.3); });
      ctxItem(m, 'Tighten', function () { spreadLayout(1 / 1.3); });
      ctxItem(m, 'Declutter', declutterLayout);
      placeCtx(at); return;
    }
    if (ids.length > 1) {
      m.appendChild(el('div', { 'class': 'ctxhead', text: ids.length + ' selected' }));
      ctxItem(m, 'Tag as…', function () { buildTagMenu(ids, at); }, { keep: true, right: '▸' });
      var lst = idLists(ids);
      if (lst.addrs.length) ctxItem(m, 'Copy ' + plural(lst.addrs.length, 'address', 'addresses'), function () { copy(lst.addrs.join(NL), plural(lst.addrs.length, 'address', 'addresses')); });
      if (lst.txs.length) ctxItem(m, 'Copy ' + plural(lst.txs.length, 'transaction id'), function () { copy(lst.txs.join(NL), plural(lst.txs.length, 'transaction id')); });
      if (traceOn()) {
        var sel = ids.filter(function (x) { return state.trace.shown.has(x); });
        ctxItem(m, 'Hide ' + sel.length + ' from the trace', function () { traceHideIds(sel); }, { danger: true, disabled: !sel.length || sel.length >= state.trace.shown.size });
        ctxItem(m, 'Keep only these ' + sel.length, function () { traceKeepOnly(sel); }, { disabled: !sel.length || sel.length >= state.trace.shown.size });
        ctxItem(m, 'Delete ' + ids.length + ' from workspace', function () { deleteIds(ids); }, { danger: true, title: 'Deletes them from the workspace (Hide only takes them off the screen); Undo load in the top bar brings them back' });
      } else {
        ctxItem(m, 'Hide ' + ids.length, function () { var k = hideIds(ids); if (k) toast('Hid ' + plural(k, 'vertex', 'vertices') + ' (Ctrl+Z brings them back).'); });
        ctxItem(m, 'Keep only these ' + ids.length, function () { keepOnly(ids); });
        ctxItem(m, 'Delete ' + ids.length + ' from workspace', function () { deleteIds(ids); }, { danger: true, title: 'Deletes them from the workspace (Hide only takes them off the screen); Undo load in the top bar brings them back' });
      }
      placeCtx(at); return;
    }
    if (ids.length === 1 && isGroupVertex(ids[0])) { groupCtx(ids[0], m, at); return; }
    var n = g.nodes.get(ids[0]); if (!n) return;
    m.appendChild(el('div', { 'class': 'ctxhead', text: (KIND_NAME[n.type] || 'Vertex') + ' · ' + focusLabel(n.id).replace(/^tx /, '') }));
    if (traceOn() && (n.type === 'tx' || n.type === 'addr')) {
      function lab(dir) { return TR.handleLabel(trHidden(n.id, dir)); }
      var T0 = state.trace, isSeed = T0.seeds.indexOf(n.id) >= 0, inTrace = T0.shown.has(n.id), branch = inTrace ? traceBranch(n.id) : [];
      ctxItem(m, 'Show forward ▶', function () { traceExpand(n.id, 'next', { at: at }); }, { right: lab('next') });
      ctxItem(m, '◀ Show backward', function () { traceExpand(n.id, 'prev', { at: at }); }, { right: lab('prev') });
      ctxItem(m, 'Choose what to show ▶…', function () { traceChoose(n.id, 'next', at); }, { keep: true, disabled: !trHidden(n.id, 'next').known });
      ctxItem(m, '◀ Choose what to show…', function () { traceChoose(n.id, 'prev', at); }, { keep: true, disabled: !trHidden(n.id, 'prev').known });
      m.appendChild(el('div', { 'class': 'sep' }));
      ctxItem(m, 'Hide this vertex', function () { traceHideIds([n.id]); }, { disabled: T0.shown.size <= 1, title: 'Take only this vertex off the screen; what it revealed stays' });
      ctxItem(m, 'Hide this branch', function () { traceHideBranch(n.id); }, { disabled: branch.length >= T0.shown.size, right: branch.length > 1 ? String(branch.length) : '', title: 'Hide this vertex and everything that was revealed because of it' });
      ctxItem(m, 'Select this branch', function () { traceSelectBranch(n.id); }, { disabled: branch.length < 2 });
      m.appendChild(el('div', { 'class': 'sep' }));
      ctxItem(m, isSeed ? 'Is a starting point' : 'Add as a starting point', function () { traceAddSeed(n.id, true); traceChanged(null, false); }, { disabled: isSeed });
      ctxItem(m, 'Start over from here', function () { navigate(n.id, { replaceTrace: true, light: true }); }, { title: 'Replace the trace with just this vertex' });
    } else if (n.type === 'tx' || n.type === 'addr') ctxItem(m, 'Focus here', function () { navigate(n.id); });
    if (n.type === 'tx') {
      ctxItem(m, 'Spenders →', function () { expandNode(n.id, 'forward'); });
      ctxItem(m, '← Funding', function () { expandNode(n.id, 'backward'); });
      XT.list('tx').forEach(function (s) {
        if (s.peer && !XT.peerOf(n)) return;                                                  // the network of a peer can be asked for only when a service named one
        ctxItem(m, XT.source(s.id).ask[n.ext && n.ext[s.id] ? 'again' : 'button'] + '…', function () {
          if (!s.third) { lookupTxSource(s.id, [n.id], true); return; }
          setSel([n.id]); showInspector();                                                        // the box that confirms what is sent is in the details: go there
          setTimeout(function () { var c = $('chk' + s.id.charAt(0).toUpperCase() + s.id.slice(1)); if (c) { c.scrollIntoView({ block: 'nearest' }); c.focus(); } }, 0);
        }, { right: s.third ? 'external' : 'blocks', title: sourceTip(s) });
      });
    }
    if (n.type === 'addr') {
      ctxItem(m, n.histNext ? 'Load more history' : 'Load history', function () { expandNode(n.id); }, { disabled: !!n.histDone });
      if (n.txCount != null) ctxItem(m, 'Check for new transactions', function () { updateFromChain({ ids: [n.id], title: 'Check ' + S.shortId(n.address, 6) }); }, { title: 'Ask the server again about this wallet: new payments are loaded' });
      XT.list().forEach(function (s) {
        ctxItem(m, (n.ext && n.ext[s.id] ? 'Look up again in ' : 'Look up in ') + s.short + '…', function () { lookupSource(s.id, n.id); }, { right: 'external', title: sourceTip(s) });
      });
    }
    if (n.type === 'tx' || n.type === 'addr') {
      var au = state.auto;
      m.appendChild(el('div', { 'class': 'sep' }));
      ctxItem(m, 'Auto-expand forward ▶▶', function () { autoExpand(n.id, { dir: 'next' }); }, { right: au.hops + ' hops', title: 'Follow the money forward with the settings under Auto-expand' });
      ctxItem(m, '◀◀ Auto-expand backward', function () { autoExpand(n.id, { dir: 'prev' }); }, { right: au.hops + ' hops', title: 'Follow the money backward with the settings under Auto-expand' });
      if (n.type === 'tx') ctxItem(m, 'Follow a peel chain ▶▶', function () { autoExpand(n.id, { dir: 'next', follow: 'peel', hops: Math.max(au.hops, 10) }); }, { title: 'Follow a run of single-coin payments for up to 10 hops' });
      var cl0 = n.type === 'addr' ? analysis().clusters.byAddr.get(n.id) : null;
      if (cl0) ctxItem(m, 'Select its cluster (' + cl0.size + ')', function () { selectIds(cl0.addrs, 'addresses of ' + cl0.label); }, { title: 'The addresses that were spent together with this one' });
    }
    m.appendChild(el('div', { 'class': 'sep' }));
    ctxItem(m, n.tag ? 'Tag: ' + n.tag + ' — change…' : 'Tag as…', function () { buildTagMenu(ids, at); }, { keep: true, right: '▸' });
    var idText = n.type === 'tx' ? n.txid : n.type === 'addr' ? n.address : n.id;
    ctxItem(m, n.type === 'tx' ? 'Copy txid' : n.type === 'addr' ? 'Copy address' : 'Copy id', function () { copy(idText, n.type === 'tx' ? 'the transaction id' : n.type === 'addr' ? 'the address' : ''); });
    if (n.type === 'tx' || n.type === 'addr') {
      var link = el('a', { href: explorerOrigin() + (n.type === 'tx' ? '/tx/' + n.txid : '/address/' + n.address), target: '_blank', rel: 'noopener noreferrer', role: 'menuitem', onclick: function () { closeCtx(); } }, [el('span', { text: 'Open in explorer' }), el('span', { 'class': 'hint', text: '↗' })]);
      m.appendChild(link);
      var arkHref = arkhamHref(n);
      if (arkHref) m.appendChild(el('a', { href: arkHref, target: '_blank', rel: 'noopener noreferrer', role: 'menuitem', title: ARKHAM_TITLE, onclick: function () { closeCtx(); } }, [el('span', { text: 'Check in Arkham' }), el('span', { 'class': 'hint', text: '↗' })]));
    }
    m.appendChild(el('div', { 'class': 'sep' }));
    if (traceOn()) {
      ctxItem(m, 'Hide from the trace', function () { traceHideIds(ids); }, { danger: true, disabled: state.trace.shown.size <= 1 });
      ctxItem(m, 'Delete from workspace', function () { deleteIds(ids); }, { danger: true, title: 'Deletes it from the workspace (Hide only takes it off the screen); Undo load in the top bar brings it back' });
    } else {
      ctxItem(m, 'Hide this vertex', function () { var k = hideIds(ids); if (k) toast('Hid it (Ctrl+Z brings it back).'); }, { title: 'Take it off the screen; it stays loaded' });
      ctxItem(m, 'Delete from workspace', function () { deleteIds(ids); }, { danger: true, title: 'Deletes it from the workspace (Hide only takes it off the screen); Undo load in the top bar brings it back' });
    }
    placeCtx(at);
  }

  function buildTagMenu(ids, at) {
    var m = $('ctxMenu'); m.textContent = '';
    m.appendChild(el('div', { 'class': 'ctxhead', text: ids.length > 1 ? 'Tag ' + ids.length + ' vertices as' : 'Tag as' }));
    TG.PRESETS.forEach(function (p) {
      ctxItem(m, p.id + ' — ' + p.name, function () { applyTagTo(ids, { tag: p.id }); }, { glyph: SHAPE_GLYPH[p.shape], glyphColor: p.color });
    });
    m.appendChild(el('div', { 'class': 'sep' }));
    ctxItem(m, 'Custom tag, colour or shape…', function () { openTagEditor(ids); });
    ctxItem(m, 'No tag', function () { applyTagTo(ids, { tag: '' }); });
    ctxItem(m, '← Back', function () { buildCtx(ids, at); }, { keep: true });
    placeCtx(at);
  }

  function applyTagTo(ids, fields) {
    ids.forEach(function (id) { var nd = state.graph.nodes.get(id); if (nd) TG.apply(nd, fields); });
    showInspector(); refresh(); scheduleSave();
  }

  // ---- tags from the lists ------------------------------------------------------------------------------------------------------------------------
  /** The tag of a vertex that is yours: '' when it has none, or when it only repeats what a list says (EXCH on a known exchange), which is the list's word, not yours. */
  function ownTag(n) { return n && n.tag && !(n.type === 'addr' && TG.isFromLists(n, knownEntry(n.address))) ? n.tag : ''; }
  /** The tag the lists give a wallet (an exchange: EXCH), or '' when none of its claims names a kind of service or the wallet already has a tag, colour or shape of its own. */
  function listTagFor(n) {
    if (!n || n.type !== 'addr' || n.tag || n.color || n.shape) return '';
    var k = knownEntry(n.address);
    return k ? TG.fromClaims(LB.claimsOf(k)) : '';
  }
  /** Tag these vertices from the lists; { count, by: { EXCH: 3 }, first: the name of the first one }. */
  function tagFromLists(nodes) {
    var out = { count: 0, by: {}, first: '' };
    nodes.forEach(function (n) {
      var t = listTagFor(n); if (!t) return;
      TG.apply(n, { tag: t }); out.count++; out.by[t] = (out.by[t] || 0) + 1;
      if (!out.first) out.first = knownEntry(n.address).label;
    });
    return out;
  }
  function tagsText(r) {
    var kinds = Object.keys(r.by).sort(function (a, b) { return r.by[b] - r.by[a] || (a < b ? -1 : 1); });          // the most first, then by name: the same words whatever order the wallets came in
    return plural(r.count, 'known wallet') + ' from the lists: ' + (kinds.length === 1 && r.count === 1 ? kinds[0] + ' (' + r.first + ')' : kinds.map(function (t) { return t + ' ' + r.by[t]; }).join(', '));
  }
  /**
   * Wallets that appeared since the last look get the tag the lists give them (an exchange gets EXCH), once: what you then change or remove stays as you left it. A graph that
   * is opened as a whole (a file, a saved session, a shared link, an undo) is taken as it is, and a wallet that arrives while a list is still loading is looked at again when it has.
   */
  function autoTagNew() {
    if (!state.shipped || state.shipped.some(function (p) { return p.enabled && p.loading; })) return;
    var fresh = [], seen = state.tagSeen;
    state.graph.nodes.forEach(function (n) { if (!seen.has(n.id)) { seen.add(n.id); fresh.push(n); } });
    if (!fresh.length || !state.autoTag) return;
    var r = tagFromLists(fresh);
    if (r.count) { log('Tagged ' + tagsText(r) + '.'); scheduleSave(); }
  }
  /** The button: tag every wallet here that a list names a kind of service for and that has no tag yet (the ones that were here before, or from a list switched on since). */
  function tagKnownNow() {
    var r = tagFromLists(Array.from(state.graph.nodes.values()));
    if (r.count) { showInspector(); refresh(); scheduleSave(); }
    toast(r.count ? 'Tagged ' + tagsText(r) + '. Change or remove a tag like any other.' : 'No wallet here without a tag is on a list that names a kind of service.');
  }

  /** Bring the details (with the tag controls) up for these vertices. */
  function openTagEditor(ids) {
    state.selected = new Set(ids); state.selectedEdge = null; syncSelection();
    setInspCollapsed(false);
    var s = $('fTag'); if (s) s.focus();
  }

  function ctxKeys(e) {
    var m = $('ctxMenu'); if (m.hidden) return false;
    if (m.classList.contains('choosing')) {                                              // the list of things to show: Tab and the arrow keys belong to its fields
      if (e.key === 'Escape') { closeCtx(); $('cv').focus(); e.preventDefault(); return true; }
      return false;
    }
    var items = Array.prototype.slice.call(m.querySelectorAll('button:not(:disabled), a')), i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Home') { items[0].focus(); }
    else if (e.key === 'End') { items[items.length - 1].focus(); }
    else if (e.key === 'Escape' || e.key === 'Tab') { closeCtx(); if (e.key === 'Escape') $('cv').focus(); }
    else return false;
    e.preventDefault(); return true;
  }

  /** Where a vertex is on the screen, for opening the menu from the keyboard. */
  function clientPosOf(id) {
    var p = renderer.positionOf(id), b = $('cv').getBoundingClientRect(), v = renderer.view;
    return p ? { x: b.left + p.x * v.k + v.x + 12, y: b.top + p.y * v.k + v.y + 12 } : { x: b.left + 40, y: b.top + 40 };
  }

  /** In a trace: show forward / backward from this vertex, hide it or its branch, start over from it. */
  function traceActions(n) {
    if (!traceOn() || !state.trace.shown.has(n.id)) return null;
    var T = state.trace, branch = traceBranch(n.id);
    function lbl(dir) { return TR.handleLabel(trHidden(n.id, dir)); }
    return el('div', { 'class': 'insp-section' }, [
      el('div', { 'class': 'insp-actions' }, [
        el('button', { type: 'button', text: '◀ Show backward ' + lbl('prev'), title: 'Show what came before ([). Shift-click a handle on the graph to choose which.', onclick: function () { traceExpand(n.id, 'prev'); } }),
        el('button', { type: 'button', text: 'Show forward ' + lbl('next') + ' ▶', title: 'Show what came after (])', onclick: function () { traceExpand(n.id, 'next'); } })]),
      el('div', { 'class': 'insp-actions' }, [
        el('button', { type: 'button', text: 'Hide vertex', disabled: T.shown.size <= 1 ? 'disabled' : null, title: 'Only this one; what it revealed stays', onclick: function () { traceHideIds([n.id]); } }),
        el('button', { type: 'button', text: 'Hide branch' + (branch.length > 1 ? ' (' + branch.length + ')' : ''), disabled: branch.length >= T.shown.size ? 'disabled' : null, onclick: function () { traceHideBranch(n.id); } }),
        el('button', { type: 'button', text: 'Start over from here', title: 'Replace the trace with just this vertex', onclick: function () { navigate(n.id, { replaceTrace: true, light: true }); } })])]);
  }

  function focusBtn(n) {
    if (traceOn()) {
      var start = state.trace.seeds.indexOf(n.id) >= 0;
      return el('button', { type: 'button', 'class': 'primary', text: start ? 'A starting point' : 'Add as a starting point', disabled: start ? 'disabled' : null,
                            title: 'Mark this vertex as another place the trace starts from', onclick: function () { traceAddSeed(n.id, true); traceChanged(null, false); } });
    }
    var here = state.focusOn && state.focus === n.id;
    return el('button', { type: 'button', 'class': 'primary', text: here ? 'Focused here' : 'Focus here', disabled: here ? 'disabled' : null,
                          title: 'Show this vertex and what is around it', onclick: function () { if (!state.focusOn) { state.focusOn = true; $('focusOn').checked = true; savePrefs(); } navigate(n.id); } });
  }

  /**
   * One row per neighbouring transaction; clicking moves the focus there. `row` = {id, label, amount, time, dir}.
   * Pointing at a row (or focusing it) rings that transaction on the graph and fades the rest, as the findings do, and a row is marked while its transaction is under the pointer on the graph.
   * With two or more of them in the graph the heading has "Select all": it selects the ones that are on screen, and pointing at it rings them all. `what` names them in the messages.
   */
  function linkRows(title, rows, what) {
    var LIMIT = 40, list = el('div', { 'class': 'linkrows' }), here = [];
    rows.forEach(function (r) { if (r.id && state.graph.nodes.has(r.id) && here.indexOf(r.id) < 0) here.push(r.id); });
    rows.slice(0, LIMIT).forEach(function (r) {
      var kids = [el('span', { text: r.label })];
      if (r.time != null) kids.push(el('span', { 'class': 'when', text: S.fmtTime(r.time), title: S.fmtTimeFull(r.time) }));
      if (r.amount != null) kids.push(el('span', { 'class': 'amt', text: (r.sign || '') + mixText(S.fmtBtc(r.amount) + ' BTC', r.amount != null ? fiatOf(r.amount, r.time) : null) }));
      var fx = r.amount != null ? fiatOf(r.amount, r.time) : null;
      var line = r.id && state.graph.nodes.has(r.id) ? el('button', { type: 'button', 'class': 'linkrow', title: r.id + (fx ? ' · ' + fx.text : ''), onclick: function () { navigate(r.id); } }, kids)
                                                        : el('div', { 'class': 'linkrow plain' }, kids);
      if (r.id && state.graph.nodes.has(r.id)) lit(line, [r.id], null);
      list.appendChild(r.id && /^(tx|addr):/.test(r.id) ? withCopy(line, plainId(r.id), r.id.indexOf('tx:') === 0 ? 'transaction id' : 'address') : line);
    });
    if (rows.length > LIMIT) list.appendChild(el('div', { 'class': 'hint', text: '… and ' + (rows.length - LIMIT) + ' more' }));
    var head = [el('span', { text: title + ' (' + rows.length + ')' })];
    if (here.length > 1) {
      var all = el('button', { type: 'button', 'class': 'selall', text: 'Select all ' + here.length,
                               title: 'Select ' + (here.length === rows.length ? 'all ' + here.length : 'the ' + here.length + ' that are in the graph') + ' on the graph (the ones that are on screen)', onclick: function () { selectIds(here, what, state.selected.size === 1 ? Array.from(state.selected)[0] : null); } });
      previewFor(all, function () { return { ids: here, color: null }; });
      head.push(all);
    }
    return el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl' }, head), list]);
  }

  // ---- a wallet's transactions, told apart: in and out ----------------------------------------------
  /** The other side of a transaction, without `selfId`: its output wallets (side 'out') or its input wallets (side 'in'). null when the transaction is not loaded. */
  function partiesOf(txId, side, selfId) {
    var g = state.graph, t = g.nodes.get(txId);
    if (!t || t.type !== 'tx' || t.loaded === false) return null;
    var seen = new Set(), names = [], ids = [];
    g.edgesOf(txId).forEach(function (e) {
      var other = side === 'out' ? (e.kind === 'out' && e.source === txId ? e.target : null) : (e.kind === 'in' && e.target === txId ? e.source : null);
      if (!other || other === selfId || seen.has(other) || !g.nodes.has(other)) return;
      seen.add(other); names.push(focusLabel(other));
      if (g.nodes.get(other).type === 'addr') ids.push(other);                       // the wallets (not a coinbase or a data output): what rows can be grouped by
    });
    return { names: names, ids: ids };
  }
  /** "Robinhood Hot Wallet, bc1qdg…  +2", or `itself` when nobody else is on that side. */
  function partiesText(p, itself) {
    if (!p) return '';
    if (!p.names.length) return itself;
    return p.names.slice(0, 2).join(', ') + (p.names.length > 2 ? '  +' + (p.names.length - 2) : '');
  }

  /**
   * One row per transaction that touches a wallet, with what it did to the wallet: money 'in', money 'out', or 'self'.
   * Change that came back to the same wallet is netted off, so a payment with change reads as one 'out' for what really left.
   * Row: { id, txid, time, recv, sent, dir, mixed, amount }.
   */
  /**
   * Outside the Trace layout: bring transactions onto the graph. What you hid is shown again (Undo hides it again), and the Focus view is
   * switched off when it is what keeps them out. The selection is left alone. Nothing happens to what a filter or the time bar hides.
   */
  function showOnGraph(ids) {
    ids = ids.filter(function (id) { return state.graph.nodes.has(id); });
    if (!ids.length || traceOn()) return;
    var said = [], visible = function () { return renderer.data ? renderer.data.visible.nodes : new Set(); };
    if (showIds(ids)) said.push('showed what you had hidden');
    if (ids.some(function (id) { return !visible().has(id); }) && state.focusOn) {
      state.focusOn = false; $('focusOn').checked = false; afterGraphChange({ fit: false });
      if (ids.some(function (id) { return visible().has(id); })) { said.push('switched the Focus view off'); savePrefs(); }
      else { state.focusOn = true; $('focusOn').checked = true; afterGraphChange({ fit: false }); }          // the Focus view was not the reason: leave it as it was
    }
    var on = ids.filter(function (id) { return visible().has(id); });
    if (!on.length) { toast('A filter or the time bar keeps ' + (ids.length === 1 ? 'it' : 'them') + ' off the screen (see Filters and the time range).', true); return; }
    renderer.ensureVisible(on);
    var left = ids.length - on.length;
    toast(plural(on.length, 'transaction') + ' on the graph' + (said.length ? ' (' + said.join(' and ') + ')' : '') + (left ? '; ' + left + ' stay off it because of a filter or the time bar' : '') + '.');
  }

  function walletRows(n) {
    var g = state.graph, byTx = new Map(), rows = [];
    g.edgesOf(n.id).forEach(function (e) {
      var received = e.kind === 'out' && e.target === n.id, spent = e.kind === 'in' && e.source === n.id;
      if (!received && !spent) return;
      var r = byTx.get(e.txid) || { recv: 0, sent: 0, keep: 0, unsure: false };
      if (received) { r.recv += e.amount; if (e.spent === false) r.keep += e.amount; else if (e.spent !== true) r.unsure = true; } else r.sent += e.amount;      // keep: what is still unspent here
      byTx.set(e.txid, r);
    });
    byTx.forEach(function (r, txid) {
      var id = ID.tx(txid), t = g.nodes.get(id), net = r.recv - r.sent, mixed = r.recv > 0 && r.sent > 0;
      var dir = !r.sent ? 'in' : !r.recv ? 'out' : net > 0 ? 'in' : net < 0 ? 'out' : 'self';
      var party = partiesOf(id, dir === 'in' ? 'in' : 'out', n.id);                                          // who is on the other side; null while the transaction is not loaded
      if (mixed && dir === 'out' && party && !party.names.length) dir = 'self';                              // every output came back to the wallet: it only moved money to itself
      var lv = (party ? party.ids : []).map(knownLevel);
      rows.push({ id: id, txid: txid, unspent: r.recv ? (r.unsure ? null : r.keep > 0) : false, level: lv.reduce(function (a, b) { return Math.max(a, b); }, 0), service: lv.indexOf(1) >= 0, party: party, parties: party ? party.ids : [], time: t ? t.time : null, pending: !!t && t.confirmed === false, unloaded: !!t && t.loaded === false, recv: r.recv, sent: r.sent, dir: dir, mixed: mixed, amount: dir === 'self' ? r.sent : mixed ? Math.abs(net) : (dir === 'in' ? r.recv : r.sent) });
    });
    return rows;
  }

  var DIR_TAG = { 'in': '↓ in', out: '↑ out', self: '↔ self' };

  /**
   * The Transactions list of a selected wallet: In / Out told apart, who is on the other side, sortable, with a button to put one on the
   * trace. Rows that look alike (the same wallet on the other side three times or more, or small amounts) fold into one line that can be
   * opened, copied, or put on the trace as the largest few or all of them.
   */
  function walletTxSection(n) {
    var rows = walletRows(n); if (!rows.length) return null;
    var V = state.walletView, box = el('div', { 'class': 'insp-section walletsec' });
    if (V.tickFor !== n.id) { V.tickFor = n.id; V.ticked = new Set(); }                                      // the ticks belong to the wallet they were made on
    var tickers = [], wantSet = new Set(), bar = null, pickInfo = null, pickActs = null;
    var inRows = rows.filter(function (r) { return r.dir === 'in'; }), outRows = rows.filter(function (r) { return r.dir === 'out'; });
    function total(list) { return list.reduce(function (t, r) { return t + r.amount; }, 0); }
    function when(r) { return r.pending ? Infinity : r.time == null ? -Infinity : r.time; }                       // unconfirmed is the newest; a transaction not loaded yet has no date: last
    function byTime(a, b) { var ta = when(a), tb = when(b); return ta === tb ? (b.amount - a.amount) : (tb > ta ? 1 : -1); }
    function onTrace(r) { return traceOn() ? state.trace.shown.has(r.id) : !renderer || !renderer.data || renderer.data.visible.nodes.has(r.id); }       // on the trace, or (elsewhere) on the screen
    function canShow(r) { return !traceOn() && !onTrace(r); }                                                // not on the screen: it can be brought in
    /** The same choices as the arrow list: which wallets are on the other side, only coins still unspent here, and five orders. */
    var canUnspent = rows.some(function (r) { return r.recv > 0 && r.unspent !== null; });                       // some payment in has a known spent / unspent state
    function matches(r) {
      if (V.who === 'skip' && r.service) return false;
      if (V.who === 'only' && r.level < 1) return false;
      if (canUnspent && V.unspent && r.unspent !== true) return false;
      return true;
    }
    function orderFn(k) {
      function byAmt(a, b) { return b.amount - a.amount || (a.id < b.id ? -1 : 1); }
      if (k === 'big') return byAmt;
      if (k === 'small') return function (a, b) { return a.amount - b.amount || (a.id < b.id ? -1 : 1); };
      if (k === 'known') return function (a, b) { return (b.level - a.level) || byAmt(a, b); };                  // labelled by you, then known, then the rest, each largest first
      if (k === 'old') return function (a, b) {
        var ta = a.pending ? Infinity : a.time, tb = b.pending ? Infinity : b.time;
        if (ta == null || tb == null) return (ta == null ? 1 : 0) - (tb == null ? 1 : 0) || byAmt(a, b);               // a transaction with no date comes last in either order
        return (ta - tb) || byAmt(a, b);
      };
      return byTime;
    }
    function canPut(r) { return traceOn() && state.trace.shown.has(n.id) && !state.trace.shown.has(r.id); }
    /** Put these transactions on the trace: the ones the wallet spent in come forward, the ones that paid it come from behind. */
    function putOnTrace(list) {
      var chain = Promise.resolve();
      ['next', 'prev'].forEach(function (d) {
        var ids = list.filter(function (r) { return canPut(r) && (r.sent > 0 ? 'next' : 'prev') === d; }).map(function (r) { return r.id; });
        if (ids.length) chain = chain.then(function () { return traceExpand(n.id, d, { only: new Set(ids) }); });
      });
      return chain;
    }
    /** Put these on the trace as one group vertex per direction (the ones the wallet spent in hang forward, the ones that paid it hang behind). */
    function putAsGroup(g, list) {
      ['next', 'prev'].forEach(function (d) {
        var m = list.filter(function (r) { return canPut(r) && (r.sent > 0 ? 'next' : 'prev') === d; });
        if (m.length >= 2) traceMakeGroup(n.id, d, m.map(function (r) { return r.id; }), { kind: g.kind, party: g.party, bucket: g.bucket });
        else if (m.length === 1) putOnTrace(m);
      });
    }
    /** Fold these transactions, which are not on the screen, into one vertex beside this wallet (the other layouts): one group per direction. */
    function putAsViewGroup(g, list) {
      ['next', 'prev'].forEach(function (d) {
        var m = list.filter(function (r) { return canShow(r) && (r.sent > 0 ? 'next' : 'prev') === d; });
        if (m.length >= 2) viewMakeGroup(n.id, d, m.map(function (r) { return r.id; }), { kind: g.kind, party: g.party, bucket: g.bucket });
        else if (m.length === 1) showOnGraph([m[0].id]);
      });
    }
    /** Whether a group can be made here: the Focus view is on (it is what keeps them off the screen) and this wallet is on the screen. */
    function viewGroupOk() { return !traceOn() && state.focusOn && !!renderer.data && renderer.data.visible.nodes.has(n.id); }
    var VG_TITLE = 'Needs the Focus view on, this wallet on the screen and at least two of these that are not on the screen';
    /** A tick box for these transactions (one row, or every member of a group): ticked when all are, half-ticked when some are. */
    function tickBox(ids, label) {
      var cb = el('input', { type: 'checkbox', 'class': 'rowtick', 'aria-label': label });
      cb.addEventListener('change', function () { ids.forEach(function (id) { if (cb.checked) V.ticked.add(id); else V.ticked.delete(id); }); syncTicks(); });
      tickers.push({ cb: cb, ids: ids });
      return cb;
    }
    /** The ticked rows that are in the list right now (a tick on a row the filter hides does not count until it is listed again). */
    function picked() { return rows.filter(function (r) { return V.ticked.has(r.id) && wantSet.has(r.id); }); }
    function clearTicks(list) { list.forEach(function (r) { V.ticked.delete(r.id); }); }
    function syncTicks() {
      tickers.forEach(function (t) {
        var on = t.ids.filter(function (id) { return V.ticked.has(id); }).length;
        t.cb.checked = on > 0 && on === t.ids.length; t.cb.indeterminate = on > 0 && on < t.ids.length;
      });
      if (!bar) return;
      var list = picked(), k = list.length;
      pickInfo.textContent = k ? k + ' ticked' : 'Tick rows to act on several at once';
      pickActs.textContent = '';
      if (!k) return;
      function btn(text, title, fn, off) { return el('button', { type: 'button', text: text, title: title, disabled: off ? 'disabled' : null, onclick: fn }); }
      if (traceOn() && state.trace.shown.has(n.id)) {
        var fresh = list.filter(canPut);
        pickActs.appendChild(btn('Show on graph (' + fresh.length + ')', fresh.length ? 'Put these transactions on the trace' : 'They are all on the trace already',
          function () { clearTicks(fresh); putOnTrace(fresh); }, !fresh.length));
        pickActs.appendChild(btn('As one vertex', fresh.length > 1 ? 'Put these on the trace as ONE vertex (it can be opened later)' : 'Needs at least two that are not on the trace yet',
          function () { clearTicks(fresh); putAsGroup({ kind: 'picked', party: null }, fresh); }, fresh.length < 2));
      } else if (!traceOn()) {
        var off = list.filter(canShow);
        pickActs.appendChild(btn('Show on graph (' + k + ')', off.length ? plural(off.length, 'of these is', 'of these are') + ' not on screen: ' + (off.length === 1 ? 'it is' : 'they are') + ' brought in (shown again if you hid ' + (off.length === 1 ? 'it' : 'them') + ', or the Focus view is switched off), and the view moves to take them in'
                                                                  : 'They are all on screen: the view moves to take them in',
          function () { showOnGraph(list.map(function (r) { return r.id; })); }, false));
        pickActs.appendChild(btn('As one vertex', off.length > 1 && viewGroupOk() ? 'Fold the ' + off.length + ' of these that are not on the screen into ONE vertex beside this wallet (open it later to show them)' : VG_TITLE,
          function () { clearTicks(off); putAsViewGroup({ kind: 'picked', party: null }, off); }, off.length < 2 || !viewGroupOk()));
        pickActs.appendChild(btn('Select on graph', 'Select these transactions on the graph (the ones that are on screen)', function () { selectIds(list.map(function (r) { return r.id; }), 'the ticked transactions'); }, false));
      }
      pickActs.appendChild(btn('Copy ids', 'One transaction id per line', function () { copy(list.map(function (r) { return r.txid; }).join(NL), plural(k, 'transaction id')); }, false));
      pickActs.appendChild(btn('Clear', 'Untick everything', function () { clearTicks(list); syncTicks(); }, false));
    }
    function rowEl(r) {
      var fx = fiatOf(r.amount, r.time), parties = r.dir === 'self' ? { names: [] } : r.party;
      var who = partiesText(parties, 'itself');
      var tag = el('span', { 'class': 'dirtag ' + r.dir, text: DIR_TAG[r.dir],
                             title: r.dir === 'in' ? 'Money came in' + (r.mixed ? ' (the wallet also spent in this transaction; net shown)' : '') : r.dir === 'out' ? 'Money went out' + (r.mixed ? ' (some came back to the wallet as change; net shown)' : '') : 'Moved within the wallet' });
      var kids = [tag, el('span', { 'class': 'who' }, [who ? (r.dir === 'in' ? 'from ' : r.dir === 'out' ? 'to ' : '') + who : S.shortId(r.txid, 6), who ? el('small', { text: S.shortId(r.txid, 6) }) : r.unloaded ? el('small', { text: 'no details yet' }) : null])];
      var stamp = stampText(r.time, { confirmed: r.pending ? false : null, loaded: r.unloaded ? false : true });
      kids.push(el('span', { 'class': 'when' + (r.time == null ? ' unknown' : ''), text: stamp,
                             title: r.time != null ? S.fmtTimeFull(r.time) : r.pending ? 'Not in a block yet' : r.unloaded ? 'Known only as the transaction that spent an output: its details, and so its date, are not loaded. Click the row to load them.' : 'No date is known for this transaction' }));
      kids.push(el('span', { 'class': 'amt', text: (r.dir === 'in' ? '+' : r.dir === 'out' ? '−' : '') + mixText(S.fmtBtc(r.amount) + ' BTC', fx) }));
      var line = el('button', { type: 'button', 'class': 'linkrow ' + r.dir, title: r.id + (fx ? ' · ' + fx.text : ''), onclick: function () { navigate(r.id); } }, kids);
      var parts = [tickBox([r.id], 'Tick this transaction'), line];
      if (canPut(r)) parts.push(el('button', { type: 'button', 'class': 'showbtn', text: '+ show', title: 'Put this transaction on the trace', onclick: function (ev) { ev.stopPropagation(); putOnTrace([r]); } }));
      else if (canShow(r)) parts.push(el('button', { type: 'button', 'class': 'showbtn', text: '+ show', title: 'Bring this transaction onto the graph (shown again if you hid it, or the Focus view is switched off)', onclick: function (ev) { ev.stopPropagation(); showOnGraph([r.id]); } }));
      parts.push(copyBtn(r.txid, 'transaction id'));
      var wrap = el('div', { 'class': 'rowcopy tickable' + (onTrace(r) ? '' : ' off') }, parts);
      wrap.addEventListener('mouseenter', function () { if (renderer) renderer.setHighlight(r.id); });
      wrap.addEventListener('mouseleave', function () { if (renderer) renderer.setHighlight(null); });
      return wrap;
    }
    function groupEl(g) {
      var st = g.stats, open = V.open.has(g.key), sign = g.dir === 'in' ? '+' : g.dir === 'out' ? '−' : '';
      var what = groupWhat(g, 'transaction', st);
      var range = dateRange(st.first, st.last, ' → ');
      var each = S.fmtBtc(st.min) + ' to ' + S.fmtBtc(st.max) + ' BTC each';
      var head = el('button', { type: 'button', 'class': 'linkrow groupbtn ' + g.dir, 'aria-expanded': String(open), title: each + '. Click to ' + (open ? 'fold them' : 'list them'),
                                onclick: function () { if (V.open.has(g.key)) V.open.delete(g.key); else V.open.add(g.key); draw(); } },
        [el('span', { 'class': 'dirtag ' + g.dir, text: DIR_TAG[g.dir] }), el('span', { 'class': 'who' }, [(open ? '▾ ' : '▸ ') + what, el('small', { text: each })]),
         el('span', { 'class': 'when', text: range }), el('span', { 'class': 'amt', text: sign + S.fmtBtc(st.total) + ' BTC' })]);
      var wrap = el('div', { 'class': 'groupwrap' + (open ? ' open' : '') }, [el('div', { 'class': 'rowcopy tickable' }, [tickBox(g.members.map(function (r) { return r.id; }), 'Tick all ' + st.count + ' in this group'), head, copyBtn(g.members.map(function (r) { return r.txid; }).join(NL), plural(st.count, 'transaction id'))])]);
      var off = g.members.filter(canPut);
      if (off.length) {                                                                // in a trace: the biggest few, or all of them, without opening the group
        var largest = off.slice().sort(function (a, b) { return b.amount - a.amount; }).slice(0, state.stepSize), acts = [el('span', { 'class': 'hint', text: 'On the trace:' })];
        if (off.length > largest.length) acts.push(el('button', { type: 'button', 'class': 'showbtn', text: '+ largest ' + largest.length, title: 'Put the largest ' + largest.length + ' of them on the trace', onclick: function () { putOnTrace(largest); } }));
        acts.push(el('button', { type: 'button', 'class': 'showbtn', text: '+ all ' + off.length, title: 'Put all of them on the trace', onclick: function () { putOnTrace(off); } }));
        if (off.length > 1) acts.push(el('button', { type: 'button', 'class': 'showbtn', text: '◼ as one', title: 'Put them on the trace as ONE vertex (it can be opened later)', onclick: function () { putAsGroup(g, off); } }));
        wrap.appendChild(el('div', { 'class': 'groupacts' }, acts));
      }
      var offView = g.members.filter(canShow);
      if (offView.length > 1 && viewGroupOk()) {                                       // not a trace: the ones the Focus view keeps off the screen can stand as one vertex
        wrap.appendChild(el('div', { 'class': 'groupacts' }, [el('span', { 'class': 'hint', text: 'Not on the screen:' }),
          el('button', { type: 'button', 'class': 'showbtn', text: '◼ as one', title: 'Fold the ' + offView.length + ' that are not on the screen into ONE vertex beside this wallet (open it later to show them)', onclick: function () { putAsViewGroup(g, offView); } })]));
      }
      if (open) {
        var cap = V.groupMore[g.key] || 40, list = el('div', { 'class': 'groupmembers' });
        g.members.slice(0, cap).forEach(function (r) { list.appendChild(rowEl(r)); });
        if (g.members.length > cap) list.appendChild(el('button', { type: 'button', 'class': 'moreRows', text: 'Show ' + Math.min(40, g.members.length - cap) + ' more', onclick: function () { V.groupMore[g.key] = cap + 40; draw(); } }));
        wrap.appendChild(list);
      }
      return wrap;
    }
    function draw() {
      if (renderer) renderer.setHighlight(null);
      box.textContent = ''; tickers = [];
      var inDir = rows.filter(function (r) { return V.dir === 'all' || r.dir === V.dir; });
      var want = inDir.filter(matches);
      want.sort(orderFn(V.sort));
      wantSet = new Set(want.map(function (r) { return r.id; }));
      box.appendChild(el('span', { 'class': 'lbl', text: 'Transactions (' + rows.length + ')' }));
      box.appendChild(el('div', { 'class': 'walletsum', title: 'Per transaction: what the wallet received minus what it spent in it, so change that came back is netted off' },
        ['↓ in ', el('span', { 'class': 'strong', text: S.fmtBtc(total(inRows)) + ' BTC' }), ' (' + inRows.length + ')  ·  ↑ out ', el('span', { 'class': 'strong', text: S.fmtBtc(total(outRows)) + ' BTC' }), ' (' + outRows.length + ')']));
      var seg = el('div', { 'class': 'seg walletseg', role: 'radiogroup', 'aria-label': 'Which transactions' }, [['all', 'All ' + rows.length], ['in', '↓ In ' + inRows.length], ['out', '↑ Out ' + outRows.length]].map(function (x) {
        return el('button', { type: 'button', role: 'radio', 'data-dir': x[0], 'aria-checked': String(V.dir === x[0]), text: x[1], onclick: function () { V.dir = x[0]; V.more = 40; draw(); } });
      }));
      var sortSel = el('select', { 'aria-label': 'Order', title: 'Order' }, [el('option', { value: 'new', text: 'Newest first' }), el('option', { value: 'old', text: 'Oldest first' }), el('option', { value: 'big', text: 'Largest first' }),
                                                                              el('option', { value: 'small', text: 'Smallest first' }), el('option', { value: 'known', text: 'Known or labelled first' })]);
      sortSel.value = V.sort; sortSel.addEventListener('change', function () { V.sort = sortSel.value; draw(); });
      box.appendChild(el('div', { 'class': 'walletbar' }, [seg, sortSel]));
      var whoSel = el('select', { 'aria-label': 'Which wallets', title: 'Known = on the built-in list or a label list you loaded (exchanges, services); labelled = a label or tag you gave it. This looks at the wallet on the other side of each transaction.' },
                      [el('option', { value: 'any', text: 'any wallet' }), el('option', { value: 'skip', text: 'skip known services' }), el('option', { value: 'only', text: 'only known or labelled' })]);
      whoSel.value = V.who; whoSel.addEventListener('change', function () { V.who = whoSel.value; V.more = 40; draw(); });
      var unspChk = el('input', { type: 'checkbox', 'aria-label': 'Unspent only' }); unspChk.checked = V.unspent;
      unspChk.addEventListener('change', function () { V.unspent = unspChk.checked; V.more = 40; draw(); });
      var unknownSpend = V.unspent ? inDir.filter(function (r) { return r.recv > 0 && r.unspent === null; }).length : 0;                    // loading what spent them (Spenders) tells
      var cutInfo = want.length < inDir.length ? el('span', { 'class': 'hint', text: want.length + ' of ' + inDir.length + ' listed' + (unknownSpend ? ' · ' + plural(unknownSpend, 'payment') + ' with no spend information left out' : '') }) : null;
      box.appendChild(el('div', { 'class': 'walletfilters' }, [el('label', {}, ['show ', whoSel]),
                                                               canUnspent ? el('label', { 'class': 'unspentopt', title: 'Only transactions where this wallet was paid and has not spent that money yet. It is known where the spending transaction is loaded, where the transactions were opened one by one, or where the whole history of the wallet is loaded or its totals show it never spent more than the graph holds: a payment with no information is left out.' }, [unspChk, ' unspent only']) : null, cutInfo]));
      var chk = el('input', { type: 'checkbox', 'aria-label': 'Group similar rows' });
      chk.checked = state.groupRows;
      chk.addEventListener('change', function () { state.groupRows = chk.checked; $('groupRows').checked = chk.checked; savePrefs(); draw(); });
      box.appendChild(el('div', { 'class': 'walletgroup' }, [el('label', { 'class': 'check', title: 'Fold rows that look alike into one line: the same wallet on the other side three times or more, or small amounts (the limit is under Expansion limits), or the same month, week, day or year' }, [chk, ' Group similar rows']), groupBySelect(draw)]));
      var master = tickBox(want.map(function (r) { return r.id; }), 'Tick every listed transaction (' + want.length + ')');
      pickInfo = el('span', { 'class': 'pickcount' }); pickActs = el('span', { 'class': 'pickacts' });
      bar = el('div', { 'class': 'walletpick' }, [el('label', { title: 'Tick or untick every listed transaction, including the ones inside a group' }, [master, ' all listed']), pickInfo, pickActs]);
      box.appendChild(bar);
      var items = state.groupRows ? GR.layout(want, GR.make(want, { minSize: 3, dustSats: state.dustSats, by: state.groupBy })) : want.map(function (r) { return { type: 'row', row: r }; });
      var list = el('div', { 'class': 'linkrows' });
      items.slice(0, V.more).forEach(function (it) { list.appendChild(it.type === 'row' ? rowEl(it.row) : groupEl(it.group)); });
      if (items.length > V.more) list.appendChild(el('button', { type: 'button', 'class': 'moreRows', text: 'Show ' + Math.min(40, items.length - V.more) + ' more (' + (items.length - V.more) + ' not listed)', onclick: function () { V.more += 40; draw(); } }));
      if (!items.length) list.appendChild(el('div', { 'class': 'hint', text: 'None of these.' }));
      box.appendChild(list);
      if (n.type === 'addr' && !n.histDone && M.historyOpen(n)) {                              // there is more of this wallet's history than is listed
        box.appendChild(el('div', { 'class': 'moreHistory' }, [
          el('button', { type: 'button', 'class': 'loadmore', text: 'Load more history', title: 'Fetch the next ' + plural(state.capPages * 25, 'transaction') + ' of this wallet', onclick: function () { loadMoreHistory(n.id); } }),
          el('span', { 'class': 'hint', text: n.txCount != null ? fmtInt(n.txCount) + ' on chain, ' + plural(rows.length, 'transaction') + ' listed' : 'its history may not be fully loaded' })]));
      }
      syncTicks();
    }
    draw();
    return box;
  }

  function connectedTxSections(n) {
    var g = state.graph, out = [];
    function txTime(txid) { var t = g.nodes.get(ID.tx(txid)); return t ? t.time : null; }
    if (n.type === 'tx') {
      var funded = [], spent = [];
      g.edgesOf(n.id).forEach(function (e) {
        if (e.kind === 'in' && e.target === n.id && e.prev) funded.push({ id: ID.tx(e.prev.txid), label: '← ' + S.shortId(e.prev.txid, 6), amount: e.amount, time: txTime(e.prev.txid) });
        else if (e.kind === 'out' && e.source === n.id) {
          if (e.spentBy) spent.push({ id: ID.tx(e.spentBy.txid), label: '→ ' + S.shortId(e.spentBy.txid, 6), amount: e.amount, time: e.spentBy.time != null ? e.spentBy.time : txTime(e.spentBy.txid) });
          else spent.push({ id: null, label: e.spent === false ? '→ unspent' : '→ spender unknown', amount: e.amount, time: null });
        }
      });
      if (funded.length) out.push(linkRows('Funded by', funded, 'funding transactions'));
      if (spent.length) out.push(linkRows('Spent by', spent, 'spending transactions'));
      var sbk = sameBlockOf(n);
      if (sbk) {
        var same = sbk.others.map(function (id) { var t = g.nodes.get(id); return { id: id, label: '↔ ' + S.shortId(t.txid, 6), amount: t.valueOut, time: t.time }; });
        out.push(linkRows('Common block', same, 'transactions in the same block'));
        out.push(el('p', { 'class': 'hint', text: 'Confirmed in block ' + fmtInt(sbk.height) + ' with no wallet in common. ' + sameBlockWords(sameBlock()) }));
      }
      if (!funded.length && !spent.length && n.loaded && !n.outspendsLoaded) out.push(el('p', { 'class': 'hint', text: 'Focus here to load what spent its outputs.' }));
    } else if (n.type === 'addr') {
      var sec = walletTxSection(n); if (sec) out.push(sec);
    }
    return out;
  }

  function removeBtn(ids) {
    if (traceOn()) return el('button', { type: 'button', 'class': 'danger', text: ids.length > 1 ? 'Hide ' + ids.length + ' from the trace' : 'Hide from the trace', disabled: state.trace.shown.size <= ids.length ? 'disabled' : null,
                                        title: 'They stay loaded; Ctrl+Z brings them back', onclick: function () { traceHideIds(ids); } });
    return el('button', { type: 'button', 'class': 'danger', text: ids.length > 1 ? 'Delete ' + ids.length + ' from workspace' : 'Delete from workspace',
                          title: ids.length > 1 ? 'Deletes them from the workspace (Hide only takes them off the screen); Undo load in the top bar brings them back' : 'Deletes it from the workspace (Hide only takes it off the screen); Undo load in the top bar brings it back', onclick: function () { deleteIds(ids); } });
  }
  /** In a trace the button above only hides; this one deletes (in the other layouts removeBtn already does). */
  function deleteBtn(ids) {
    if (!traceOn()) return null;
    return el('button', { type: 'button', 'class': 'danger', text: ids.length > 1 ? 'Delete ' + ids.length + ' from workspace' : 'Delete from workspace',
                          title: ids.length > 1 ? 'Deletes them from the workspace (Hide only takes them off the screen); Undo load in the top bar brings them back' : 'Deletes it from the workspace (Hide only takes it off the screen); Undo load in the top bar brings it back', onclick: function () { deleteIds(ids); } });
  }

  /** The details of a selected group vertex: what it stands for, and how to show some or all of it. */
  /** Your label, tag, colour and notes for a group vertex: kept with the group in the trace (and the saved session), never written into the graph. */
  function groupAnnotateBox(gid) {
    function spec() { return groupSpec(gid); }
    var lab = el('input', { type: 'text', id: 'fLabel', maxlength: '120', placeholder: 'Your label (shown on the graph)' });
    var note = el('textarea', { id: 'fNote', maxlength: '4000', placeholder: 'Notes' });
    lab.value = spec().label || ''; note.value = spec().note || '';
    function apply() {
      var g = spec(); if (!g) return;
      var l = LB.cleanText(lab.value, 120), nt = String(note.value).slice(0, 4000);
      if (l) g.label = l; else delete g.label;
      if (nt) g.note = nt; else delete g.note;
      refresh(); scheduleSave();
    }
    lab.addEventListener('input', apply); note.addEventListener('input', apply);
    return el('div', { 'class': 'insp-section' }, [el('label', { 'for': 'fLabel', 'class': 'lbl', text: 'Label' }), lab, tagControls([gid], function (id) { return groupSpec(id); }),
                                                  el('label', { 'for': 'fNote', 'class': 'lbl', text: 'Notes' }), note]);
  }

  function showGroup(gid, box) {
    var trace = traceOn(), grp = groupSpec(gid), gn = groupNodeOf(gid), g = state.graph;
    if (!grp || !gn) { $('inspector').hidden = true; return; }
    var anchor = g.nodes.get(grp.anchor), rows = groupRows(grp), st = GR.stats(rows), N = state.stepSize;
    var noun = anchor.type === 'addr' ? 'transaction' : grp.dir === 'next' ? 'output' : 'input';
    box.appendChild(el('h3', {}, [el('span', { 'class': 'kind', text: 'Group' }), el('span', { text: gn.groupText })]));
    box.appendChild(groupAnnotateBox(gid));
    var dl = el('dl', { 'class': 'kv' });
    kv(dl, 'Stands for', plural(st.count, noun) + ', not shown yet');
    kv(dl, 'Total', S.fmtBtc(st.total) + ' BTC');
    kv(dl, 'Each', S.fmtBtc(st.min) + ' to ' + S.fmtBtc(st.max) + ' BTC');
    kv(dl, 'Dates', dateRange(st.first, st.last));
    kv(dl, grp.dir === 'next' ? (anchor.type === 'addr' ? 'Spent from' : 'Outputs of') : (anchor.type === 'addr' ? 'Paid' : 'Inputs of'), focusLabel(grp.anchor));
    if (grp.kind === 'party' && grp.party) kv(dl, grp.dir === 'prev' ? 'Paid by' : 'Paid to', focusLabel(grp.party));
    if (grp.kind === 'time' && grp.bucket) kv(dl, 'Period', GR.bucketLabel(grp.bucket) + ' (UTC)');
    box.appendChild(dl);
    var acts = [];
    if (!trace) {
      acts.push(el('button', { type: 'button', text: 'Show all ' + rows.length + ' on the graph', title: 'Show them on the graph; if the Focus view is what keeps them off, it is switched off', onclick: function () { viewExpandGroup(gid); } }));
    } else {
    if (rows.length > N) acts.push(el('button', { type: 'button', text: 'Show the largest ' + N, title: 'Put the largest ' + N + ' on the trace; the rest stay in the group', onclick: function () { traceExpandGroup(gid, { limit: N }); } }));
    acts.push(el('button', { type: 'button', text: 'Show all ' + rows.length, title: 'Put every one of them on the trace', onclick: function () { traceExpandGroup(gid, {}); } }));
    if (rows.length > 2) acts.push(el('button', { type: 'button', text: 'Choose which…', onclick: function (ev) { var r = ev.currentTarget.getBoundingClientRect(); traceChoose(grp.anchor, grp.dir, { x: r.left, y: r.bottom + 4 }, { group: gid }); } }));
    }
    box.appendChild(el('div', { 'class': 'insp-actions' }, acts));
    box.appendChild(el('div', { 'class': 'insp-actions' }, [
      el('button', { type: 'button', text: 'Copy ' + plural(rows.length, anchor.type === 'addr' ? 'transaction id' : 'address', anchor.type === 'addr' ? undefined : 'addresses'), title: 'One per line', onclick: function () { copy(rows.map(function (r) { return plainId(r.id); }).join(NL), plural(rows.length, anchor.type === 'addr' ? 'transaction id' : 'address', anchor.type === 'addr' ? undefined : 'addresses')); } }),
      el('button', { type: 'button', text: trace ? 'Hide group' : 'Remove group', title: trace ? 'Take the group off the screen; what is in it stays hidden (Ctrl+Z brings it back)' : 'Take the group away; what is in it stays off the screen, as the Focus view keeps it', onclick: function () { if (trace) traceHideIds([gid]); else viewDropGroup(gid); } })]));
    var cap = (state.groupCap && state.groupCap[gid]) || 40, list = el('div', { 'class': 'linkrows' });
    rows.slice(0, cap).forEach(function (r) {
      var kids = [el('span', { 'class': 'who' }, [focusLabel(r.id)])];
      if (r.time != null) kids.push(el('span', { 'class': 'when', text: S.fmtTime(r.time), title: S.fmtTimeFull(r.time) }));
      kids.push(el('span', { 'class': 'amt', text: S.fmtBtc(r.amount) + ' BTC' }));
      list.appendChild(el('div', { 'class': 'rowcopy' }, [el('div', { 'class': 'linkrow plain', title: r.id }, kids),
        trace ? el('button', { type: 'button', 'class': 'showbtn', text: '+ show', title: 'Put just this one on the trace', onclick: function () { traceExpandGroup(gid, { ids: [r.id] }); } }) : null,
        copyBtn(plainId(r.id), r.type === 'tx' ? 'transaction id' : 'address')]));
    });
    if (rows.length > cap) list.appendChild(el('button', { type: 'button', 'class': 'moreRows', text: 'Show ' + Math.min(40, rows.length - cap) + ' more (' + (rows.length - cap) + ' not listed)',
      onclick: function () { state.groupCap = state.groupCap || {}; state.groupCap[gid] = cap + 40; showInspector(); } }));
    box.appendChild(el('div', { 'class': 'insp-section walletsec groupmembers' }, [el('span', { 'class': 'lbl', text: 'In this group (' + rows.length + ')' }), list]));
  }

  function renderInspector(soft) {
    var box = $('inspBody'), insp = $('inspector'), g = state.graph, view = syncRightPanel();
    if (view === 'none') { insp.hidden = true; return; }
    if (view === 'findings') { insp.hidden = false; return; }
    if (soft && box.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && state.selected.size === 1) return;   // user is typing
    box.textContent = ''; previewGuard();
    var gsel = Array.from(state.selected).filter(isGroupVertex);
    if (gsel.length === 1 && state.selected.size === 1) { insp.hidden = false; return showGroup(gsel[0], box); }
    var ids = Array.from(state.selected).filter(function (id) { return g.nodes.has(id); });
    if (!ids.length && state.selectedEdge && g.edges.has(state.selectedEdge)) { insp.hidden = false; return showEdge(g.edges.get(state.selectedEdge)); }
    if (!ids.length) { insp.hidden = true; return; }
    insp.hidden = false;
    if (ids.length > 1) {
      box.appendChild(el('h3', { text: ids.length + ' selected' }));
      box.appendChild(selectionButtons(ids));
      var tot = 0; ids.forEach(function (id) { var n = g.nodes.get(id); tot += (n.type === 'tx' ? n.valueOut : n.received) || 0; });
      var dl0 = el('dl', { 'class': 'kv' }); kv(dl0, 'Total value', S.fmtBtc(tot) + ' BTC'); box.appendChild(dl0);
      var kinds = { addr: 0, tx: 0 }; ids.forEach(function (id) { var t = g.nodes.get(id).type; if (t in kinds) kinds[t]++; });
      if (kinds.addr) box.appendChild(balanceList(ids.filter(function (id) { return g.nodes.get(id).type === 'addr'; })));
      if (kinds.tx) {
        var txs = ids.filter(function (id) { return g.nodes.get(id).type === 'tx'; }), tl = timeList(txs), nl = networkList(txs);
        if (tl) box.appendChild(tl);
        if (nl) box.appendChild(nl);
      }
      var total = traceOn() ? state.trace.shown.size : visibleIds().length;
      var cps = copyButtons(ids); if (cps.length) box.appendChild(el('div', { 'class': 'insp-actions' }, cps));
      box.appendChild(el('div', { 'class': 'insp-actions' }, [hideBtn(ids), removeBtn(ids), deleteBtn(ids),
        el('button', { type: 'button', text: 'Keep only these ' + ids.length, disabled: ids.length >= total ? 'disabled' : null, title: 'Hide everything else on screen', onclick: function () { keepOnly(ids); } })]));
      var narrow = [];
      if (kinds.addr && kinds.addr < ids.length) narrow.push(el('button', { type: 'button', text: 'Wallets only (' + kinds.addr + ')', title: 'Narrow the selection to its wallets', onclick: function () { narrowSelection('addr'); } }));
      if (kinds.tx && kinds.tx < ids.length) narrow.push(el('button', { type: 'button', text: 'Transactions only (' + kinds.tx + ')', title: 'Narrow the selection to its transactions', onclick: function () { narrowSelection('tx'); } }));
      if (narrow.length) box.appendChild(el('div', { 'class': 'insp-actions' }, narrow));
      var cmpSec = compareSection(ids); if (cmpSec) box.appendChild(cmpSec);
      box.appendChild(el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Tag all ' + ids.length }), tagControls(ids)]));
      return;
    }
    var n = g.nodes.get(ids[0]), dl = el('dl', { 'class': 'kv' });
    var kind = { tx: 'Transaction', addr: 'Address', coinbase: 'Coinbase', data: 'OP_RETURN', nonstd: 'Non-standard' }[n.type];
    box.appendChild(el('h3', {}, [el('span', { 'class': 'kind', text: kind }), n.label ? el('span', { text: n.label }) : null]));

    if (n.type === 'tx') {
      box.appendChild(idRow(n.txid, 'transaction id'));
      kv(dl, 'Status', n.loaded === false ? 'not loaded yet' : n.confirmed ? 'confirmed' : n.confirmed === false ? 'unconfirmed' : 'unknown');
      kv(dl, 'Block time', n.time != null ? S.fmtTimeFull(n.time) : null);
      var sbk = sameBlockOf(n);
      kv(dl, 'Block', sbk && n.height != null ? n.height + ' · common block with ' + plural(sbk.others.length, 'other transaction') : n.height);
      if (n.loaded) {
        kv(dl, 'Inputs', n.nIn); kv(dl, 'Outputs', n.nOut);
        var part = M.txPartial(state.graph, n);
        if (part) kv(dl, 'On this canvas', part.inHave + ' of ' + part.nIn + ' inputs and ' + part.outHave + ' of ' + part.nOut + ' outputs, so no pattern is checked for it. '
                                         + (traceOn() ? 'Show backward or Show forward loads the rest.' : 'Add its id in the box at the top to load the rest.'));
        kvf(dl, 'Value out', S.fmtBtc(n.valueOut) + ' BTC', fiatOf(n.valueOut, n.time));
        if (!n.coinbase) kvf(dl, 'Value in', S.fmtBtc(n.valueIn) + ' BTC', fiatOf(n.valueIn, n.time));
        if (n.fee != null) kvf(dl, 'Fee', fmtInt(n.fee) + ' sat' + (n.vsize ? ' (' + (n.fee / n.vsize).toFixed(1) + ' sat/vB)' : ''), fiatOf(n.fee, n.time));
        if (n.coinbase) kv(dl, 'Note', 'Coinbase: creates new coins');
        var fpr = AN.fingerprint(n); if (fpr) kv(dl, 'Wallet habits', fpr.text + habitShareText(fpr));
        if (fpr && !n.coinbase) {                                                         // against the chain as well: a sample of blocks at the time of this transaction
          var chainKey = HoplineTiming.comboKey('v' + fpr.version, fpr.lock, fpr.seqs || 'none');
          dl.appendChild(el('dt', { text: 'On the chain' }));
          dl.appendChild(el('dd', {}, [habitChainControls(n.confirmed === false ? [] : [n.height], function (res) { var t = HB.shareText(res, 'combo', chainKey); return t ? 'The same combination: ' + t + '.' : ''; })]));
        }
        if (n.fetchedAt != null) kv(dl, 'Fetched', S.fmtTimeFull(n.fetchedAt) + (n.source ? ' from ' + n.source.replace(/^https?:\/\//i, '').replace(/\/api\/?$/, '') : ''));
      }
      box.appendChild(dl);
      if (lockedToTime(n.id)) box.appendChild(el('p', { 'class': 'hint movehint', text: MOVE_HINT }));
      box.appendChild(externalCard(n));                                                 // when it was first seen: next to the time of its block
      box.appendChild(el('div', { 'class': 'insp-actions' }, [focusBtn(n), refBtn(n)]));
      var ta = traceActions(n); if (ta) box.appendChild(ta);
      box.appendChild(el('div', { 'class': 'insp-actions' }, [
        el('button', { type: 'button', text: 'Spenders →', title: 'Load the transactions that spent its outputs', onclick: function () { expandNode(n.id, 'forward'); } }),
        el('button', { type: 'button', text: '← Funding', title: 'Load the transactions it spends from', onclick: function () { expandNode(n.id, 'backward'); } }),
        el('button', { type: 'button', text: '↔ Both', onclick: function () { expandNode(n.id, 'both'); } }),
        n.loaded && n.confirmed === false ? el('button', { type: 'button', text: 'Check for confirmation', title: 'Ask the server again whether it is in a block now', onclick: function () { updateFromChain({ ids: [n.id], title: 'Check ' + S.shortId(n.txid, 6) }); } }) : null
      ]));
      box.appendChild(el('div', { 'class': 'insp-actions' }, [
        el('button', { type: 'button', text: 'Copy txid', onclick: function () { copy(n.txid); } }), extLink('/tx/' + n.txid, 'Open in explorer ↗'), arkhamLink(n), relayLink(n)
      ].concat(memoButtons(n), [hideBtn([n.id]), removeBtn([n.id]), deleteBtn([n.id])])));
      box.appendChild(autoButtons(n));
      (txAnalysisSection(n) || []).forEach(function (s) { box.appendChild(s); });
      var rt1 = routeDetails(n); if (rt1) box.appendChild(rt1);
      connectedTxSections(n).forEach(function (s) { box.appendChild(s); });
    } else if (n.type === 'addr') {
      box.appendChild(idRow(n.address, 'address'));
      var known = KNOWN[n.address];
      if (known) {
        var tags = el('div', {}, [el('span', { 'class': 'tag known', text: 'known: ' + known.label + (known.pack ? ' (' + known.pack + ')' : '') })]);
        if (known.category) tags.appendChild(el('span', { 'class': 'tag', text: known.category }));
        (known.alt || []).forEach(function (a) { tags.appendChild(el('span', { 'class': 'tag', text: 'also listed as: ' + a })); });
        if (known.sanctions) tags.appendChild(el('span', { 'class': 'tag danger', text: 'on a sanctions list: ' + LB.claimsOf(known).filter(function (c) { return c.sanctions; }).map(function (c) { return c.pack; }).join(', ') }));
        if (known.note) tags.appendChild(el('p', { 'class': 'hint', text: known.note }));
        if (known.url && LB.cleanUrl(known.url)) tags.appendChild(el('a', { href: known.url, target: '_blank', rel: 'noopener noreferrer', text: 'source ↗' }));
        box.appendChild(tags);
        var nb = IO.nameBasis(n, exportSources());                                      // what the name rests on, said apart from the name
        if (nb.lists) box.appendChild(el('p', { 'class': 'hint namebasis' + (nb.gap ? ' gap' : ''), text: 'Basis of the list name: ' + nb.lists }));
        var claims = LB.claimsOf(known);
        if (claims.length > 1) {                                                         // a wallet on two lists: every claim, with its own source, category and note
          var cl = el('div', { 'class': 'insp-section claims' }, [el('span', { 'class': 'lbl', text: 'Listed by ' + claims.length + ' sources' })]);
          var dis = TG.disagreement(claims);                                             // the lists do not agree on what it is or what it is called: say so above the claims
          if (dis) cl.appendChild(el('p', { 'class': 'hint conflict', text: dis.text }));
          claims.forEach(function (c) {
            var row = el('p', { 'class': 'hint' }, [el('b', { text: c.label }), ' · ' + (c.pack || 'built-in list') + (c.category ? ' · ' + c.category : '') + (c.sanctions ? ' · sanctions list' : '')]);
            if (c.note) row.appendChild(el('span', { 'class': 'claimnote', text: ' ' + c.note }));
            if (c.url && LB.cleanUrl(c.url)) { row.appendChild(document.createTextNode(' ')); row.appendChild(el('a', { href: c.url, target: '_blank', rel: 'noopener noreferrer', text: 'source ↗' })); }
            cl.appendChild(row);
          });
          box.appendChild(cl);
        }
      }
      kv(dl, 'Script type', n.scriptType);
      kvf(dl, 'Received here', S.fmtBtc(n.received) + ' BTC (in this graph)', fiatSum(n, true));
      kvf(dl, 'Sent from here', S.fmtBtc(n.sent) + ' BTC (in this graph)', fiatSum(n, false));
      var flow = state.graph.flowOf(n.id);
      if (flow.own > 0) {                                                                // it paid itself change: the totals above count that money both ways
        var ff = fiatFlow(flow);
        kvf(dl, 'From others', S.fmtBtc(flow.fromOthers) + ' BTC', ff.from);
        kvf(dl, 'To others', S.fmtBtc(flow.toOthers) + ' BTC', ff.to);
      }
      var balButton = balanceRows(dl, n, box);
      kv(dl, 'First on chain', n.firstSeen != null ? S.fmtTime(n.firstSeen) : null);
      kv(dl, 'Last on chain', n.lastSeen != null ? S.fmtTime(n.lastSeen) : null);
      if (n.txCount != null) kv(dl, 'Transactions', fmtInt(n.txCount) + ' on chain' + (M.historyRead(n) ? (n.histNext || !n.histDone ? '' : ' (all loaded)') : M.historyOpen(n) ? ', history not loaded: press Load history' : ' (all of them are in the graph)'));
      box.appendChild(dl);
      if (flow.own > 0) box.appendChild(el('p', { 'class': 'hint flowhint', text: S.fmtBtc(flow.own) + ' BTC of what this wallet received and of what it sent is its own change: it was spent in ' + plural(flow.ownTxs, 'transaction')
                                                                           + ' that paid it back to the same wallet, so the totals count it both ways. From others and To others leave it out: what other wallets paid it, and what it paid out, fees included (in this graph).' }));
      box.appendChild(el('div', { 'class': 'insp-actions' }, [focusBtn(n), balButton]));
      var ta2 = traceActions(n); if (ta2) box.appendChild(ta2);
      var acts = [el('button', { type: 'button', text: n.histNext ? 'Load more history' : 'Load history', disabled: n.histDone ? 'disabled' : null, onclick: function () { expandNode(n.id); } }),
                  n.txCount != null ? el('button', { type: 'button', text: 'Check for new transactions', title: 'Ask the server again about this wallet (one request): when it has new payments they are loaded, newest first, until one already held is met', onclick: function () { updateFromChain({ ids: [n.id], title: 'Check ' + S.shortId(n.address, 6) }); } }) : null,
                  el('button', { type: 'button', text: 'Copy address', onclick: function () { copy(n.address); } }), extLink('/address/' + n.address, 'Open in explorer ↗'), arkhamLink(n),
                  el('a', { href: 'wallet.html?q=' + encodeURIComponent(n.address), target: '_blank', rel: 'noopener', title: 'This wallet as a ledger: every transaction with its inputs and outputs', text: 'Wallet overview ↗' }), hideBtn([n.id]), removeBtn([n.id]), deleteBtn([n.id])];
      box.appendChild(el('div', { 'class': 'insp-actions' }, acts));
      box.appendChild(autoButtons(n));
      var hg = hugeNote(n.id, false); if (hg) box.appendChild(el('p', { 'class': 'hint warn' }, [el('b', { text: 'Large wallet. ' }), hg]));
      var cs = addrClusterSection(n); if (cs) box.appendChild(cs);
      var ps = periodSection(n); if (ps) box.appendChild(ps);
      var rt2 = routeDetails(n); if (rt2) box.appendChild(rt2);
      connectedTxSections(n).forEach(function (s) { box.appendChild(s); });
      box.appendChild(externalCard(n));
    } else {
      if (n.type === 'data') {
        kv(dl, 'Output', S.shortId(n.txid, 8) + ':' + n.vout);
        kv(dl, 'Text', n.dataText);
        var opData = M.dataOf(n), opProto = M.protocolInfo(opData.protocol);
        if (opProto) kv(dl, 'Protocol', opProto.name + '. ' + opProto.what);
        if (opData.parts) kv(dl, 'Readable parts', opData.parts.map(function (p) { return '“' + p + '”'; }).join(', ') + '. Readable characters in data that is not text: a tag or a name, or a run that turns up by chance in a hash.');
        kv(dl, 'Hex', n.dataHex ? (n.dataHex.length > 160 ? n.dataHex.slice(0, 160) + '…' : n.dataHex) : '(empty)');
        var omni = n.dataHex ? M.decodeOmni(n.dataHex) : null;
        if (omni) kv(dl, 'Omni Layer', omni.text + '. The tokens move on the Omni ledger, not on Bitcoin, so the bitcoin amounts of this transaction are not the value moved; Hopline cannot check that the ledger carried it out.');
      } else if (n.type === 'nonstd') {
        kv(dl, 'Output', S.shortId(n.txid, 8) + ':' + n.vout); kv(dl, 'Script type', n.scriptType);
      } else kv(dl, 'Note', 'Newly created coins paid to the miner of the block');
      box.appendChild(dl);
      box.appendChild(el('div', { 'class': 'insp-actions' }, [hideBtn([n.id]), removeBtn([n.id]), deleteBtn([n.id])]));
    }
    box.appendChild(annotateBox(n));
  }

  function showInspector(soft) { renderInspector(soft); updateInspTab(); }

  // ---- collapsible panels ---------------------------------------------------------------------
  function setSideCollapsed(c) {
    state.sideCollapsed = !!c;
    document.body.classList.toggle('side-collapsed', state.sideCollapsed);
    updateSideTab(); $('sideCollapse').setAttribute('aria-expanded', String(!state.sideCollapsed));
    savePrefs();
  }
  /** The Controls tab on the left edge: there while the panel is folded away, and in full screen while the drawer is closed (there it is the way to the panel). */
  function updateSideTab() { $('sideTab').hidden = fullScr.on ? fullSideOpen() : !state.sideCollapsed; }
  function setInspCollapsed(c) {
    state.inspCollapsed = !!c;
    document.body.classList.toggle('insp-collapsed', state.inspCollapsed);
    $('inspCollapse').setAttribute('aria-expanded', String(!state.inspCollapsed));
    updateInspTab(); savePrefs();
  }
  // ---- full screen: the graph alone ----------------------------------------------------------
  var fullScr = { on: false };
  /**
   * Hide everything but the graph (the top bar, the left panel, the trail, the activity log) and ask the browser for real full screen.
   * Where the browser refuses (some embedded views) the page is still cleared, and Esc or the same button brings everything back.
   * The details panel is left alone: it only shows while something is selected, and D folds it away.
   */
  function setFullScreen(on) {
    on = !!on; if (on === fullScr.on) return;
    fullScr.on = on;
    document.body.classList.toggle('canvas-full', on);
    if (!on) setFullSide(false);
    updateSideTab();
    var b = $('fullBtn'); b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
    b.title = on ? 'Leave full screen (M or Esc)' : 'Full screen (M): the graph alone. Its Controls tab (or C) opens the left panel over it. Esc or this button leaves it.';
    var de = document.documentElement;
    try {
      if (on) { var rq = de.requestFullscreen || de.webkitRequestFullscreen; var p = rq && rq.call(de); if (p && p.catch) p.catch(function () { /* the page is cleared anyway */ }); }
      else if (document.fullscreenElement || document.webkitFullscreenElement) { var ex = document.exitFullscreen || document.webkitExitFullscreen; var q = ex && ex.call(document); if (q && q.catch) q.catch(function () { /* already out */ }); }
    } catch (e) { /* no full screen API: the cleared page is what there is */ }
    renderer.resize(); if (renderer.autoFit) renderer.fit(); drawHistogram();
  }
  /** In full screen the left panel (Controls) is a drawer over the graph: it opens from its button or C, and Esc closes it before it leaves full screen. */
  function fullSideOpen() { return document.body.classList.contains('full-side-open'); }
  function setFullSide(open) {
    open = !!open && fullScr.on;
    if (open === fullSideOpen()) return;
    var hadFocus = $('side').contains(document.activeElement);
    document.body.classList.toggle('full-side-open', open);
    $('sideTab').setAttribute('aria-expanded', String(open)); updateSideTab();
    if (open) { var first = $('side').querySelector('summary, button, input, select'); if (first) first.focus(); }
    else if (hadFocus) $('sideTab').focus();
  }
  function wireFullScreen() {
    $('fullBtn').addEventListener('click', function () { setFullScreen(!fullScr.on); });
    $('side').addEventListener('keydown', function (e) { if (e.key === 'Escape' && fullSideOpen()) { e.preventDefault(); e.stopPropagation(); setFullSide(false); } });       // also from inside a field of the drawer
    function left() { if (fullScr.on && !document.fullscreenElement && !document.webkitFullscreenElement) setFullScreen(false); }       // the browser's own Esc or F11 ended it
    document.addEventListener('fullscreenchange', left); document.addEventListener('webkitfullscreenchange', left);
  }

  /**
   * The tab that brings the details back: only while they are collapsed and something is selected. It is an icon (a flag for the findings, an i for details); what its text used to
   * say ("Findings (3)", "2 selected", the name of the vertex) is in its name and its tooltip. The body class tells the toolbar to keep clear of it.
   */
  function updateInspTab() {
    var has = !$('inspector').hidden, tab = $('inspTab'), was = document.body.classList.contains('insp-tab');
    tab.hidden = !(state.inspCollapsed && has);
    if (!tab.hidden) {
      var id = Array.from(state.selected)[0], n = id && state.graph.nodes.get(id), fv = rightView() === 'findings';
      var text = fv ? 'Findings (' + state.findTotal + ')' : state.selected.size > 1 ? state.selected.size + ' selected' : n ? focusLabel(id) : 'Details';
      $('inspTabText').textContent = text; tab.setAttribute('aria-label', text); tab.dataset.view = fv ? 'findings' : 'details';
      tab.title = (fv ? 'Show the findings (D): ' + state.findTotal : 'Show details (D): ' + text);
    }
    document.body.classList.toggle('insp-tab', !tab.hidden);
    if (!tab.hidden !== was) fitBar();                                                        // the toolbar's room changed
  }

  function showEdge(e) {
    var box = $('inspBody'), g = state.graph, dl = el('dl', { 'class': 'kv' });
    var txn = g.nodes.get(e.kind === 'out' ? e.source : e.target);
    box.appendChild(el('h3', {}, [el('span', { 'class': 'kind', text: e.kind === 'out' ? 'Output' : 'Input' })]));
    var par = parallelEdges(e);
    if (par.length > 1) { var tot = par.reduce(function (s, x) { return s + (x.amount || 0); }, 0); kv(dl, e.kind === 'out' ? 'Outputs on this arrow' : 'Inputs on this arrow', par.length + ' · ' + S.fmtBtc(tot) + ' BTC in all'); }
    kvf(dl, par.length > 1 ? 'This coin' : 'Amount', S.fmtBtc(e.amount) + ' BTC (' + fmtInt(e.amount) + ' sat)', fiatOfEdge(e));
    kv(dl, 'Time', F.edgeTime(g, e) != null ? S.fmtTime(F.edgeTime(g, e)) : null);
    kv(dl, 'Transaction', S.shortId(e.txid, 8));
    if (e.kind === 'out') {
      kv(dl, 'Spent', e.spent === true ? 'yes' : e.spent === false ? 'no (unspent so far)' : 'unknown');
      if (e.spentBy) kv(dl, 'Spent by', S.shortId(e.spentBy.txid, 8));
    }
    box.appendChild(dl);
    if (par.length > 1) box.appendChild(parallelList(e, par));
    var acts = [];
    if (txn) acts.push(el('button', { type: 'button', text: 'Select transaction', onclick: function () { selectOnly(txn.id); } }));
    acts.push(el('button', { type: 'button', text: 'Copy txid', onclick: function () { copy(e.txid, 'the transaction id'); } }));
    if (e.spentBy) acts.push(el('button', { type: 'button', text: 'Copy spender txid', onclick: function () { copy(e.spentBy.txid, 'the spender\'s transaction id'); } }));
    if (e.spentBy && g.nodes.has(ID.tx(e.spentBy.txid))) acts.push(el('button', { type: 'button', text: 'Select spender', onclick: function () { selectOnly(ID.tx(e.spentBy.txid)); } }));
    box.appendChild(el('div', { 'class': 'insp-actions' }, acts));
  }

  /** Delete vertices from the workspace (Hide only takes them off the screen). One step in Undo load, offered in the message. */
  function deleteIds(ids) {
    var real = ids.filter(function (id) { return state.graph.nodes.has(id); });
    if (!real.length) { toast('Select a wallet or a transaction to delete.', true); return; }
    removeIds(real);
    toast('Deleted ' + plural(real.length, 'vertex', 'vertices') + ' from the workspace.', false, { text: 'Undo', fn: undoLoad });
  }
  function removeIds(ids) {
    pushUndoLoad(snapshotGraph('Remove ' + plural(ids.length, 'vertex', 'vertices')), 'removed ' + ids.length);
    ids.forEach(function (id) {
      state.graph.removeNode(id); state.keep.delete(id); state.pinned.delete(id); state.hidden.delete(id); if (state.focus === id) state.focus = null;
    });
    traceForget(ids);
    state.selected = new Set(); state.selectedEdge = null;
    state.graph.refreshDerived(); afterGraphChange(); syncSelection(); updateTraceUi(); scheduleSave();
  }

  // ---- tooltip --------------------------------------------------------------------------------
  function onHover(nodeId, edgeId, at) {
    var tip = $('tooltip');
    markFindingsFor(at && nodeId ? nodeId : null);
    if (!at || (!nodeId && !edgeId)) { tip.hidden = true; return; }
    var g = state.graph; tip.textContent = '';
    function line(k, v) { if (v === null || v === undefined || v === '') return; tip.appendChild(el('div', {}, [el('b', { text: k + ' ' }), String(v)])); }
    function fline() { /* amounts follow the display choice through mixText now */ }
    if (nodeId) {
      var n = g.nodes.get(nodeId) || groupNodeOf(nodeId); if (!n) { tip.hidden = true; return; }
      if (n.type === 'tx') {
        line('Transaction', S.shortId(n.txid, 10)); line('Time', n.time != null ? S.fmtTimeFull(n.time) : (n.confirmed === false ? 'unconfirmed' : 'unknown'));
        if (n.loaded) { line('Value', mixText(S.fmtBtc(n.valueOut) + ' BTC', fiatOf(n.valueOut, n.time)) + ' · ' + n.nIn + ' in / ' + n.nOut + ' out'); } else line('', 'Not loaded: double-click to load');
        var ar = n.loaded ? analysis().tx.get(n.id) : null;
        if (ar && ar.flags.length) line('Pattern', ar.flags.map(function (f) { return f.short; }).join(', '));
        var cfl = n.loaded && analysis().carried ? analysis().carried.get(n.id) : null;
        if (cfl && cfl.length) line('Pattern (sender)', cfl.map(function (f) { return f.short; }).join(', '));
        if (ar && ar.change && AN.rank(ar.change.confidence) >= 2) line(AN.changeTitle(ar.change.confidence), 'output ' + ar.change.vout + ' (' + ar.change.confidence + ' confidence)');
      } else if (n.type === 'addr') {
        line('Address', S.shortId(n.address, 12)); if (KNOWN[n.address]) line('Known', KNOWN[n.address].label);
        line('Type', n.scriptType); line('Received', mixText(S.fmtBtc(n.received) + ' BTC', fiatSum(n, true)));
        var fl = g.flowOf(n.id); if (fl.own > 0) line('From others', mixText(S.fmtBtc(fl.fromOthers) + ' BTC', fiatFlow(fl).from) + ' · the rest, ' + S.fmtBtc(fl.own) + ' BTC, is its own change');
        line('First on chain', n.firstSeen != null ? S.fmtTime(n.firstSeen) : null);
        var cl = analysis().clusters.byAddr.get(n.id); if (cl) line('Cluster', cl.label + ' · ' + cl.size + ' addresses spent together');
      } else if (n.type === 'data') {
        line('OP_RETURN', n.dataText || (function () {
          var lb = M.dataLabel(M.dataOf(n)), hx = n.dataHex ? n.dataHex.slice(0, 48) + (n.dataHex.length > 48 ? '…' : '') : '';
          return lb && hx ? lb + ' · ' + hx : lb || hx || 'empty';
        }()));
      }
      else if (n.type === 'coinbase') line('Coinbase', 'newly created coins');
      else if (n.type === 'group') {
        line('Group', n.groupText); line('Total', S.fmtBtc(n.received) + ' BTC'); line('Each', S.fmtBtc(n.min) + ' to ' + S.fmtBtc(n.max) + ' BTC'); line('Dates', dateRange(n.firstSeen, n.lastSeen));
        line('', 'Double-click: show the largest ' + state.stepSize + '. Click for the details.');
      }
      else line('Non-standard output', n.scriptType);
      if (n.label) line('Label', n.label);
      if (n.note) line('Note', n.note.length > 140 ? n.note.slice(0, 140) + '…' : n.note);
    } else {
      var e = g.edges.get(edgeId); if (!e) { tip.hidden = true; return; }
      var par = parallelEdges(e);
      if (par.length > 1) { var tot = par.reduce(function (s, x) { return s + (x.amount || 0); }, 0); line(e.kind === 'out' ? 'Outputs' : 'Inputs', par.length + ' coins · ' + mixText(S.fmtBtc(tot) + ' BTC', fiatOfEdge(Object.assign({}, e, { amount: tot }))) + ' in all (click for the list)'); }
      else line(e.kind === 'out' ? 'Output' : 'Input', mixText(S.fmtBtc(e.amount) + ' BTC', fiatOfEdge(e))); line('Time', F.edgeTime(g, e) != null ? S.fmtTime(F.edgeTime(g, e)) : null);
      if (e.kind === 'out') line('Spent', e.spent === true ? 'yes' : e.spent === false ? 'no' : 'unknown');
    }
    tip.hidden = false;
    var w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.min(at.x + 14, window.innerWidth - w - 8) + 'px';
    tip.style.top = Math.min(at.y + 14, window.innerHeight - h - 8) + 'px';
  }

  // ---- label packs: other people's lists of wallets and names ----------------------------------------
  var PACK_STORE_LIMIT = 2500000;                                          // characters kept in this browser; a bigger pack works until the page is closed
  function rebuildKnown() {
    Object.keys(KNOWN).forEach(function (k) { delete KNOWN[k]; });
    Object.assign(KNOWN, LB.buildKnown(KNOWN_BASE, state.packs.concat(PK.active(state.shipped, state.packs))));
    state.knownVersion++;
  }
  function savePacks() {
    var text = JSON.stringify(state.packs.map(function (p) { return { id: p.id, name: p.name, source: p.source, enabled: p.enabled, sanctions: p.sanctions === true ? true : undefined, licence: p.licence || undefined, attribution: p.attribution || undefined, asOf: p.asOf || undefined, sourceUrl: p.sourceUrl || undefined, entries: p.entries.map(function (e) { return [e.address, e.label, e.category, e.url, e.note]; }) }; }));
    state.packs.forEach(function (p) { p.stored = true; });
    if (text.length > PACK_STORE_LIMIT || !store.set(PACKS_KEY, text)) {
      store.del(PACKS_KEY); state.packs.forEach(function (p) { p.stored = false; });
      if (state.packs.length) log('The label packs are too large to keep in this browser: they stay until the page is closed.', true);
    }
  }
  function loadPacks() {
    var raw = store.get(PACKS_KEY); if (!raw) return;
    state.packs = LB.parseStored(raw);
    rebuildKnown();
  }
  function packMatches(p) {
    var k = 0;
    state.graph.nodes.forEach(function (n) { if (n.type === 'addr' && p.entries.length && p.index && p.index.has(n.address)) k++; });
    return k;
  }
  // The packs that come with the site (packs/index.js): switched on or off here, the choice kept with the other preferences. The OFAC list ships switched on.
  function initShipped() {
    state.shipped = PK.cleanIndex(window.HOPLINE_PACK_INDEX).map(function (e) {
      return Object.assign({}, e, { count: e.entries, entries: [], enabled: PK.isOn(e, state.shippedChoices), loaded: false, loading: false, failed: '', index: null });
    });
    state.shipped.forEach(function (p) { if (p.enabled) loadShipped(p); });
  }
  function loadShipped(p) {
    if (p.loaded || p.loading) return;
    p.loading = true; p.failed = '';
    PK.load(p, window).then(function (r) {
      p.entries = r.entries; p.index = new Set(r.entries.map(function (e) { return e.address; }));
      p.sanctions = r.sanctions === true; p.asOf = r.asOf || p.asOf; p.loaded = true; p.loading = false;
      rebuildKnown(); renderShipped(); refresh(); showInspector(true);
    }, function (e) {
      p.loading = false; p.failed = 'could not be loaded';
      renderShipped();
      toast('The built-in list "' + p.name + '" could not be loaded (' + (e && e.message ? e.message : 'error') + ')' + (p.sanctions ? ', so a wallet on it is not marked as sanctioned.' : '.'), true);
    });
  }
  function setShipped(p, on) {
    p.enabled = on; state.shippedChoices[p.id] = on; savePrefs();
    if (on) loadShipped(p);
    rebuildKnown(); renderShipped(); refresh(); showInspector(true);
  }
  // The rows of both lists are made once and then only updated, never replaced: a row that is redrawn takes away the checkbox someone is pointing at or has the keyboard focus on, and a row that
  // changes size moves what is under it.
  function packRow(box, id) { return box.querySelector('[data-id="' + id + '"]'); }
  function shippedNote(p) {
    var bits = [fmtInt(p.loaded ? p.entries.length : p.count) + ' wallets'], hits = p.loaded ? packMatches(p) : 0, stale = PK.staleness(p.asOf, Date.now());
    if (p.sanctions) bits.push('sanctions list');
    if (p.asOf) bits.push('as of ' + p.asOf);
    if (stale) bits.push(stale);
    if (p.licence) bits.push(p.licence);
    if (hits) bits.push(hits + ' on screen or loaded');
    if (p.failed) bits.push(p.failed + (p.sanctions ? ': a wallet on it is not marked' : ''));
    if (PK.shadowed(p, state.packs)) bits.push('your imported pack of the same name is used instead');
    return bits.join(' · ');
  }
  function renderShipped() {
    var box = $('shippedList');
    $('shippedSec').hidden = !state.shipped.length;
    state.shipped.forEach(function (p) {
      var row = packRow(box, p.id);
      if (!row) {
        var cb = el('input', { type: 'checkbox', 'aria-label': 'Use ' + p.name });
        cb.addEventListener('change', function () { setShipped(p, cb.checked); });
        row = el('div', { 'class': 'packrow', 'data-id': p.id }, [cb, el('span', { 'class': 'packname' }, [p.name, el('small')]),
          p.sourceUrl ? el('a', { href: p.sourceUrl, target: '_blank', rel: 'noopener noreferrer', title: 'Where this list comes from', text: 'source ↗' }) : null]);
        box.appendChild(row);
      }
      var cb2 = row.querySelector('input');
      if (cb2.checked !== p.enabled) cb2.checked = p.enabled;
      row.className = 'packrow' + (p.loading ? ' loading' : '');
      if (p.loading) row.setAttribute('aria-busy', 'true'); else row.removeAttribute('aria-busy');
      row.querySelector('.packname').title = [p.source, p.attribution ? 'Credit: ' + p.attribution : '', p.licence ? 'Licence: ' + p.licence : ''].filter(Boolean).join(NL);
      var note = shippedNote(p), small = row.querySelector('small');
      if (small.textContent !== note) small.textContent = note;
    });
  }
  function packNote(p) {
    var hits = packMatches(p);
    return fmtInt(p.entries.length) + ' wallets' + (p.sanctions ? ' · sanctions list' : '') + (hits ? ' · ' + hits + ' on screen or loaded' : '') + (p.stored === false ? ' · not kept in this browser' : '');
  }
  function renderPacks() {
    renderShipped();
    var box = $('packList'), ids = state.packs.map(function (p) { return p.id; });
    Array.prototype.slice.call(box.children).forEach(function (r) { if (ids.indexOf(r.getAttribute('data-id')) < 0) box.removeChild(r); });         // a pack that was removed or replaced
    state.packs.forEach(function (p) {
      if (!p.index) p.index = new Set(p.entries.map(function (e) { return e.address; }));
      var row = packRow(box, p.id);
      if (!row) {
        var cb = el('input', { type: 'checkbox', 'aria-label': 'Use ' + p.name });
        cb.addEventListener('change', function () { p.enabled = cb.checked; rebuildKnown(); savePacks(); renderPacks(); refresh(); showInspector(true); });
        row = el('div', { 'class': 'packrow', 'data-id': p.id }, [cb, el('span', { 'class': 'packname', title: p.source || p.name }, [p.name, el('small')]),
          el('button', { type: 'button', title: 'Remove this pack', 'aria-label': 'Remove ' + p.name, onclick: function () { removePack(p.id); }, text: '×' })]);
        box.appendChild(row);                                          // a new pack goes last, as it does in the list in memory
      }
      var cb2 = row.querySelector('input');
      if (cb2.checked !== p.enabled) cb2.checked = p.enabled;
      var note = packNote(p), small = row.querySelector('small');
      if (small.textContent !== note) small.textContent = note;
    });
    $('packHint').textContent = state.packs.length ? '' : 'No packs imported yet.';
  }
  function removePack(id) {
    state.packs = state.packs.filter(function (p) { return p.id !== id; });
    rebuildKnown(); savePacks(); renderPacks(); refresh(); showInspector(true);
  }
  function importPack(text, filename, note) {
    var r;
    try { r = LB.parse(text, String(filename || 'Imported labels').replace(/\.(csv|json|txt)$/i, '')); } catch (e) { toast('Import failed: ' + e.message, true); return; }
    var replaced = state.packs.filter(function (p) { return p.name === r.name; }).length;
    state.packs = state.packs.filter(function (p) { return p.name !== r.name; }).slice(0, 19);
    var pack = { id: 'p' + Date.now().toString(36), name: r.name, source: r.source, enabled: true, sanctions: r.sanctions === true, licence: r.licence, attribution: r.attribution, asOf: r.asOf, sourceUrl: r.sourceUrl, entries: r.entries, stored: true, index: new Set(r.entries.map(function (e) { return e.address; })) };
    state.packs.push(pack);
    rebuildKnown(); savePacks(); renderPacks(); refresh(); showInspector(true);
    var s = r.skipped, left = [];
    if (s.invalid) left.push(s.invalid + ' failed the address checksum');
    if (s.otherChain) left.push(s.otherChain + ' were not Bitcoin addresses');
    if (s.duplicate) left.push(s.duplicate + ' repeated');
    if (s.empty) left.push(s.empty + ' had no label');
    toast((replaced ? 'Replaced the pack "' + r.name + '": ' : 'Imported ') + fmtInt(r.entries.length) + ' labelled wallets' + (packMatches(pack) ? ', ' + packMatches(pack) + ' of them already in the workspace' : '') + '.'
      + (left.length ? ' Left out: ' + left.join(', ') + '.' : '') + (r.truncated ? ' Stopped at ' + fmtInt(LB.MAX_ENTRIES) + ' entries.' : '') + (note && note.text ? ' ' + note.text : ''), (!!left.length && !r.entries.length) || !!(note && note.warn));
    if (note && note.text) log(note.text);
  }
  /** OFAC's SDN list (SDN_XML.ZIP or SDN.XML): read here, in the browser, into a pack, then imported like any other. */
  function importOfac(f) {
    toast('Reading the OFAC list…');
    f.arrayBuffer().then(function (buf) { return OF.convertFile(buf); }).then(function (r) {
      var i = r.info, txt = 'OFAC list dated ' + (i.date || 'unknown') + ': ' + fmtInt(r.pack.labels.length) + (r.pack.labels.length === 1 ? ' Bitcoin address' : ' Bitcoin addresses') + ' from ' + fmtInt(i.withAddress) + ' of its ' + fmtInt(i.entries) + ' entries.' + (i.warning ? ' Warning: ' + i.warning : '');
      importPack(JSON.stringify(r.pack), r.pack.name, { text: txt, warn: !!i.warning });
    }).catch(function (e) { toast('Import failed: ' + (e && e.message ? e.message : 'the file could not be read') + '', true); });
  }
  function exportOwnLabels(kind) {
    var entries = LB.fromGraph(state.graph, ownTag);
    if (!entries.length) { toast('Nothing to export: label or tag a wallet first (its details panel).', true); return; }
    var name = 'hopline-labels-' + stamp();
    if (kind === 'json') download(name + '.json', LB.toJson(entries, { name: 'Hopline labels ' + stamp(), source: 'exported from Hopline' }), 'application/json');
    else download(name + '.csv', '\ufeff' + LB.toCsv(entries), 'text/csv;charset=utf-8');
    log('Exported ' + entries.length + ' labelled wallets (' + kind + ')');
  }

  // ---- analysis: patterns, likely change, clusters ----------------------------------------------
  // All of it is a guess from what is loaded; every result carries its reasons (see hopline-analysis.js).
  var CLUSTER_COLORS = ['#00d1b2', '#ff7aa2', '#ffd23f', '#7aa2ff', '#b58cff', '#ff9f43', '#6be675', '#e0e0e0'];
  var FLAG_NAME = { consolidation: 'CONSOL', batch: 'BATCH', coinjoin: 'COINJOIN?', peel: 'PEEL', round: 'ROUND', swap: 'SWAP', omni: 'OMNI' };

  /** What marks a wallet as already known: your label, your tag, or the known list. null when nothing does. */
  function markOf(address) {
    var n = state.graph.nodes.get(ID.addr(address));
    if (n && n.label) return n.label;
    if (n && ownTag(n)) return n.tag;
    return KNOWN[address] ? KNOWN[address].label : null;
  }

  /** What the analysis found in everything loaded. Recomputed only when something it depends on has changed. */
  function analysis() {
    var g = state.graph, loaded = 0, outs = 0, marked = 0, excluded = 0, counted = 0;
    g.nodes.forEach(function (n) {
      if (n.type === 'tx') { if (n.loaded) loaded++; if (n.outspendsLoaded) outs++; if (n.noCluster) excluded++; }
      else { if (n.label || n.tag) marked++; if (n.txCount != null) counted++; }                      // a wallet's transaction count tells a sweep of deposit addresses from a consolidation
    });
    var rd = state.analysis.round, sig = g.nodes.size + '/' + g.edges.size + '/' + loaded + '/' + outs + '/' + marked + '/' + excluded + '/' + counted + '/' + state.knownVersion + '/' + rd.minZeros + '/' + rd.minSats;
    if (!state.an || state.anSig !== sig || state.anGraph !== g) {
      state.an = AN.analyse(g, { known: function (a) { return !!markOf(a); }, service: function (a) { return routeHub(ID.addr(a)); }, round: { minZeros: rd.minZeros, minSats: rd.minSats } }); state.anSig = sig; state.anGraph = g;
    }
    return state.an;
  }
  /**
   * Transactions confirmed in the same block that have no wallet in common (hopline-sameblock.js): a coincidence to weigh, not a finding. Worked out again only when the graph changed.
   * The key holds what the analysis keys on, and the heights (a transaction that confirmed has a new height with the same size of graph).
   */
  function sameBlock() {
    analysis();
    var g = state.graph, h = 0;
    g.nodes.forEach(function (n) { if (n.type === 'tx' && n.height != null) h += n.height; });
    var sig = state.anSig + '/' + h;
    if (!state.sb || state.sbSig !== sig || state.sbGraph !== g) { state.sb = g.nodes.size ? HoplineSameBlock.find(g) : null; state.sbSig = sig; state.sbGraph = g; }
    return state.sb;
  }
  /** How many such pairs to expect by chance. */
  function sameBlockWords(r) {
    return 'Among the ' + plural(r.eligible, 'transaction') + ' compared here (over ' + plural(r.span, 'block') + '), ' + HoplineSameBlock.chanceText(r.expected)
         + ' such pairs would be expected by chance; bursts of activity make it likelier. A coincidence to weigh, not a finding.';
  }
  /** What could not be compared, or nothing. */
  function sameBlockLeft(r) {
    var left = r.left.notLoaded + r.left.unconfirmed + r.left.partial + r.left.crowded;
    return left ? ' ' + plural(left, 'transaction') + ' not compared (not loaded, unconfirmed or incomplete).' : '';
  }
  /** In a transaction's details: the others of its block on this canvas that it has no wallet in common with, or null. */
  function sameBlockOf(n) {
    var r = n && n.type === 'tx' ? sameBlock() : null;
    return r ? r.byTx.get(n.id) || null : null;
  }

  // ---- two groups side by side (hopline-timing.js compareGroups): a similarity or a coincidence to weigh, never a finding ------------------------------------------------------
  var cmps = [];                                                                       // the comparisons asked for in this session: [{ ids: [a, b] }]; the result is worked out again from what is loaded and is never saved
  function cmpKey(ids) { return ids.slice().sort().join('|'); }
  function cmpSig() { return cmps.map(function (c) { return cmpKey(c.ids); }).join(','); }
  function cmpResult(c) {
    var an = analysis(), ka = HoplineTiming.groupOf(state.graph, an, c.ids[0]), kb = HoplineTiming.groupOf(state.graph, an, c.ids[1]);
    if (!ka || !kb) return { error: 'A vertex of this comparison is not loaded any more.' };
    return HoplineTiming.compareGroups(state.graph, an, ka, kb, { label: timingLabel, trails: timingTrails() });
  }
  function groupShort(k) { return /^addr:/.test(k) ? S.shortId(k.slice(5), 6) : /^tx:/.test(k) ? 'tx ' + S.shortId(k.slice(3), 6) : k; }
  function cmpStartsText(a) { return a.slice(0, 3).map(groupShort).join(', ') + (a.length > 3 ? ' and ' + (a.length - 3) + ' more' : ''); }
  function groupName(g) { return g.label ? g.label + ' (' + groupShort(g.key) + ')' : groupShort(g.key); }
  // ---- how common a habit is on the chain: a sample of a few public blocks around the dates of the transactions ----------------------------------------------
  var habitChain = { done: new Map(), busy: new Set(), err: new Map() };            // by the blocks that are sampled; kept for this session, like a comparison card
  /** Ask the data source for the blocks (HoplineHabitBase.measure) and show the result. Only block heights and page numbers leave the page. */
  function habitChainAsk(heights) {
    var key = HB.keyOf(heights); if (!key || habitChain.busy.has(key)) return;
    habitChain.busy.add(key); habitChain.err.delete(key); showInspector(true);
    HB.measure(state.client, heights, { host: hostOf(state.client.base) }).then(function (res) { habitChain.done.set(key, res); },
      function (e) { if (!e || e.kind !== 'aborted') habitChain.err.set(key, e && e.message ? e.message : String(e)); })
      .then(function () { habitChain.busy.delete(key); showInspector(true); });
  }
  function habitChainResult(heights) { return habitChain.done.get(HB.keyOf(heights)) || null; }
  /** What to add to a habit line once the chain has been sampled: " · 412 of 1,180 sampled transactions on the chain do the same (35%)", or nothing. */
  function chainBit(res, feature, value, minBase) { var t = res ? HB.shareText(res, feature, value, minBase) : ''; return t ? ' \u00B7 ' + t : ''; }
  /**
   * The ask, in the details of a habit: a button (with what it would ask for), then while it reads a line saying so, then what the sample was, or why it could not be read.
   * `headline(res)` is the line for the result, for places that have no habit line of their own to add it to.
   */
  function habitChainControls(heights, headline) {
    var key = HB.keyOf(heights), plan = HB.plan(heights), host = hostOf(state.client.base), box = el('div', { 'class': 'habitchain' });
    if (!plan.blocks.length) { box.appendChild(el('p', { 'class': 'hint', text: 'Not measured on the chain: no transaction here is in a block yet.' })); return box; }
    var res = habitChain.done.get(key), err = habitChain.err.get(key);
    if (habitChain.busy.has(key)) { box.appendChild(el('p', { 'class': 'hint', role: 'status', text: 'Reading ' + plural(plan.blocks.length, 'block') + ' from ' + host + ' (' + plural(plan.requests, 'request') + ')\u2026' })); return box; }
    if (res) {
      var head = headline ? headline(res) : ''; if (head) box.appendChild(el('p', { 'class': 'hint', text: head }));
      box.appendChild(el('p', { 'class': 'hint', text: HB.sampleText(res) + ' ' + CHAIN_SAMPLE_NOTE }));
      return box;
    }
    if (err) box.appendChild(el('p', { 'class': 'hint bad', role: 'alert', text: err }));
    box.appendChild(el('div', { 'class': 'insp-actions' }, [el('button', { type: 'button', text: err ? 'Try again on the chain' : 'How common on the chain?',
      title: 'Ask ' + host + ' for a few public blocks (heights ' + plan.blocks.join(', ') + ') and count the same habits over a sample of their transactions: ' + plural(plan.requests, 'request') + '. No transaction id and no address from this workspace is sent.',
      onclick: function () { habitChainAsk(heights); } })]));
    box.appendChild(el('p', { 'class': 'hint', text: 'Asks ' + host + ' for ' + plural(plan.blocks.length, 'public block') + ' (' + plan.blocks.join(', ') + '), about ' + plural(plan.requests, 'request') + '. Only block heights and page numbers are sent: no transaction id and no address from this workspace.' }));
    return box;
  }
  /** The words of a comparison, from the one function the report uses as well (HoplineTiming.describe); `chainRes` is the sample of the chain, or null. */
  function cmpWords(r, chainRes) {
    return HoplineTiming.describe(r, { time: S.fmtTime, name: groupName, short: function (t) { return S.shortId(t, 6); }, starts: cmpStartsText,
                                       chainBit: function (feature, value) { return chainBit(chainRes, feature, value, r.habits.minBase); },
                                       chainNote: chainRes ? HB.sampleText(chainRes) + ' ' + CHAIN_SAMPLE_NOTE : '' });
  }
  var CHAIN_SAMPLE_NOTE = 'A sample of whole blocks, a measurement and not a score: it says what ordinary traffic did around then, not what these wallets did.';
  /** The card of one comparison: who, where each group came from, the pairs close in time between them, how many such pairs chance gives, the habits side by side, and what limits it. */
  function cmpCard(c, r) {
    var box = el('div', { 'class': 'cmpcard' });
    if (r.error) { box.appendChild(el('p', { 'class': 'hint', text: r.error })); box.appendChild(el('div', { 'class': 'insp-actions' }, [el('button', { type: 'button', text: 'Remove', onclick: function () { cmpRemove(c); } })])); return box; }
    var A = r.groups[0], B = r.groups[1], dl = el('dl', { 'class': 'kv' }), cardHeights = A.heights.concat(B.heights), chainRes = habitChainResult(cardHeights), w = cmpWords(r, chainRes);
    box.appendChild(el('h4', { text: w.title }));
    box.appendChild(el('p', { 'class': 'hint', text: w.intro }));
    w.facts.forEach(function (f) { kv(dl, f[0], f[1]); });
    box.appendChild(dl);
    w.pairs.forEach(function (p) {
      var ids = p.txids.map(function (t) { return ID.tx(t); }).filter(function (id) { return state.graph.nodes.has(id); });
      var line = el('button', { type: 'button', 'class': 'linkrow', title: 'Select the two transactions', onclick: function () { selectIds(ids, 'transactions of the pair'); } },
                    [el('span', { text: p.text }), el('span', { 'class': 'amt', text: p.gap })]);
      if (ids.length) lit(line, ids, null);
      box.appendChild(line);
      p.considerations.forEach(function (t) { box.appendChild(el('p', { 'class': 'hint', text: t })); });
    });
    if (w.pairsMore) box.appendChild(el('div', { 'class': 'hint', text: '\u2026 and ' + w.pairsMore + ' more' }));
    box.appendChild(el('span', { 'class': 'lbl', text: 'Habits' }));
    w.habits.forEach(function (t) { box.appendChild(el('div', { 'class': 'hint', text: t })); });
    var cb = r.habits.combination;
    if (w.combination) box.appendChild(el('div', { 'class': 'hint', text: w.combination }));
    if (r.habits.rows.some(function (x) { return x.same && x.feature !== 'shape'; }) || (cb && cb.same)) box.appendChild(habitChainControls(cardHeights));
    w.changes.forEach(function (t) { box.appendChild(el('div', { 'class': 'hint', text: t })); });
    w.considerations.forEach(function (t) { box.appendChild(el('p', { 'class': 'hint', text: t })); });
    var acts = [];
    var allIds = []; r.pairs.forEach(function (p) { p.txids.forEach(function (t) { var id = ID.tx(t); if (state.graph.nodes.has(id) && allIds.indexOf(id) < 0) allIds.push(id); }); });
    if (allIds.length) acts.push(el('button', { type: 'button', text: 'Select the ' + allIds.length + ' transactions of the pairs', onclick: function () { selectIds(allIds, 'transactions of the pairs'); } }));
    acts.push(el('button', { type: 'button', text: 'Remove', title: 'Take this comparison out of the list (nothing is deleted from the workspace)', onclick: function () { cmpRemove(c); } }));
    box.appendChild(el('div', { 'class': 'insp-actions' }, acts));
    return box;
  }
  function cmpRemove(c) { var i = cmps.indexOf(c); if (i >= 0) cmps.splice(i, 1); showInspector(); updateFindings(); aiActionsNow(); }
  /** In the details of two selected vertices: the button, and the card once it was pressed (kept for this session). null unless exactly two vertices of two groups are selected. */
  function compareSection(ids) {
    if (ids.length !== 2) return null;
    var an = analysis(), keys = ids.map(function (id) { return HoplineTiming.groupOf(state.graph, an, id); });
    if (!keys[0] || !keys[1]) return null;
    var k = cmpKey(ids), have = cmps.filter(function (c) { return cmpKey(c.ids) === k; })[0], one = keys[0] === keys[1];
    var btn = el('button', { type: 'button', text: 'Compare these two groups', disabled: one ? 'disabled' : null,
                             title: one ? 'Both belong to one group (one owner): pick wallets or transactions of two groups' : 'Put the two groups side by side: the pairs of transactions close in time between them and their habits. A similarity or a coincidence to weigh, not a finding.',
                             onclick: function () { if (!have) cmps.push({ ids: ids.slice() }); showInspector(); updateFindings(); } });
    var sec = el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Groups' }), el('div', { 'class': 'insp-actions' }, [btn])]);
    if (have) sec.appendChild(cmpCard(have, cmpResult(have)));
    return sec;
  }
  /** The comparisons of this session, in the Findings, each folded open to its card. */
  function compareBlock(box, h) {
    if (!cmps.length) return;
    box.appendChild(h.head('Group comparisons', 'compare'));
    cmps.forEach(function (c) {
      var r = cmpResult(c);
      box.appendChild(el('details', { 'class': 'cmpdet' }, [el('summary', { text: r.error ? 'unavailable' : groupName(r.groups[0]) + ' vs ' + groupName(r.groups[1]) + ' \u00B7 ' + plural(r.pairs.length, 'pair') }), cmpCard(c, r)]));
    });
    box.appendChild(el('p', { 'class': 'hint', text: 'Comparisons made in this session, worked out again from what is loaded: a similarity or a coincidence to weigh, not a finding, and not saved in the file.' }));
  }

  // the three hooks the canvas calls for every vertex it draws: they only read what refresh() computed
  function nodeFlags(n) {
    var r = n.type === 'tx' && state.an ? state.an.tx.get(n.id) : null, cr = n.type === 'tx' && state.an && state.an.carried ? state.an.carried.get(n.id) : null;
    if ((!r || !r.flags.length) && !cr) return null;
    var out = [];
    (r ? r.flags : []).forEach(function (f) { if (state.analysis.kinds[f.kind] !== false) out.push({ text: f.short, color: f.color, kind: f.kind, chain: f.kind === 'peel' && r.chain ? r.chain.label : '' }); });
    (cr || []).forEach(function (f) { if (state.analysis.kinds[f.kind] !== false) out.push({ text: f.short + ' (sender)', color: f.color, kind: f.kind, chain: '', carried: true }); });         // the sender's marks: dashed, and not checked here
    return out.length ? out : null;
  }
  /** The patterns this analysis shows on transactions (the kinds that are switched on, as on screen), as Map(vertex id -> short names), for a link to carry for the transactions it cuts. */
  function carryMarks() {
    var out = new Map(), an = state.analysis.flags ? analysis() : null;
    if (!an) return out;
    an.tx.forEach(function (r, id) {
      var names = r.flags.filter(function (f) { return state.analysis.kinds[f.kind] !== false; }).map(function (f) { return f.short; });
      if (names.length) out.set(id, names);
    });
    return out;
  }
  function clusterColorOf(cl) { return CLUSTER_COLORS[(parseInt(cl.label.slice(1), 10) - 1) % CLUSTER_COLORS.length]; }
  function clusterColor(id) { var cl = state.an ? state.an.clusters.byAddr.get(id) : null; return cl ? clusterColorOf(cl) : null; }
  function changeEdgeMark(e) { return e.kind === 'out' && state.an && state.an.changeEdges.has(e.id) ? AN.COLORS.change : null; }

  /**
   * Select the given vertices that are on screen, and say so when some are not. `from` (optional) is the vertex the list belonged to, a transaction's Funded by or Spent by: while exactly these are
   * selected the details offer a way back to it (see backTarget).
   */
  function selectIds(ids, what, from) {
    var vis = renderer.data ? renderer.data.visible.nodes : null;
    var show = vis ? ids.filter(function (id) { return vis.has(id); }) : ids.slice();
    if (!show.length) { toast('None of the ' + what + ' is on screen (the layout or a filter hides them).'); return; }
    state.selected = new Set(show); state.selectedEdge = null;
    state.selectedFrom = from && show.indexOf(from) < 0 ? { id: from, ids: show.slice() } : null;
    holdRight++; syncSelection(); holdRight--; renderer.ensureVisible(show); renderer.pulse(show);
    if (show.length < ids.length) toast(show.length + ' of ' + ids.length + ' ' + what + ' are on screen; the rest are hidden by the layout or a filter.');
  }
  function setNoCluster(txId, on) {
    var n = state.graph.nodes.get(txId); if (!n) return;
    if (on) n.noCluster = true; else delete n.noCluster;
    showInspector(); refresh(); scheduleSave();
  }

  // ---- detections: every pattern found, oldest first ------------------------------------------------
  var DET_ROWS = 400;                                                                   // rows drawn at once; Select these and Copy list still take all of them
  var DET_KINDS = [['all', 'All'], ['peel', 'PEEL'], ['consolidation', 'CONSOL'], ['batch', 'BATCH'], ['coinjoin', 'COINJOIN?'], ['round', 'ROUND'], ['swap', 'SWAP'], ['omni', 'OMNI']];
  var det = { kind: 'all', chain: '', data: null, an: null, graph: null, rows: [] };
  function detOpenNow() { return $('detSection').open; }
  /** The detections of the current analysis; built again only when the analysis was. */
  function detData() {
    var an = analysis();
    if (det.an !== an || det.graph !== state.graph) { det.data = DT.build(state.graph, an, { fmt: function (s) { return S.fmtBtc(s) + ' BTC'; } }); det.an = an; det.graph = state.graph; }
    return det.data;
  }
  function detRefresh() {
    var d = state.graph.nodes.size ? detData() : { rows: [], chains: [], counts: { total: 0 } };
    $('detCount').textContent = d.counts.total ? '(' + d.counts.total + ')' : '';
    if (detOpenNow()) detRender(d);
  }
  function detRender(d) {
    d = d || (state.graph.nodes.size ? detData() : { rows: [], chains: [], counts: { total: 0 } });
    if (det.kind !== 'all' && !d.counts[det.kind]) det.kind = 'all';
    if (det.chain && !d.chains.some(function (c) { return c.label === det.chain; })) det.chain = '';
    var kinds = $('detKinds'), sel = $('detChain'), list = $('detList');
    kinds.textContent = '';
    DET_KINDS.forEach(function (k) {
      var n = k[0] === 'all' ? d.counts.total : d.counts[k[0]] || 0;
      if (k[0] !== 'all' && !n) return;
      kinds.appendChild(el('button', { type: 'button', 'aria-pressed': det.kind === k[0] ? 'true' : 'false', text: k[1] + ' ' + n, title: k[0] === 'all' ? 'Every pattern' : 'Only ' + k[1],
                                       onclick: function () { det.kind = k[0]; if (k[0] !== 'all' && k[0] !== 'peel') det.chain = ''; detRender(); } }));
    });
    sel.textContent = '';
    sel.appendChild(el('option', { value: '', text: d.chains.length ? 'All peel chains (' + d.chains.length + ')' : 'No peel chains' }));
    d.chains.forEach(function (c) { sel.appendChild(el('option', { value: c.label, text: c.label + ' · ' + plural(c.n, 'transaction') + ' · from ' + S.fmtTime(c.firstTime, false) })); });
    sel.value = det.chain; sel.disabled = !d.chains.length;
    var rows = DT.pick(d.rows, { kind: det.kind, chain: det.chain }), ids = [];
    det.rows = rows; rows.forEach(function (r) { if (ids.indexOf(r.id) < 0) ids.push(r.id); });
    previewOff(); list.textContent = '';
    rows.slice(0, DET_ROWS).forEach(function (r) {
      var tag = el('span', { 'class': 'flagtag', text: r.short + (r.chain ? ' · ' + r.chain : '') }); tag.style.color = r.color;
      var b = el('button', { type: 'button', 'class': 'detrow' + (state.selected.has(r.id) ? ' on' : ''), 'data-id': r.id, title: 'Select it and bring it into view', onclick: function () { findKeep(r.id); } }, [
        el('span', { 'class': 'dethead' }, [el('span', { 'class': 'dettime', text: S.fmtTime(r.time) }), el('span', { 'class': 'dettx mono', text: S.shortId(r.txid, 5) })]),
        el('span', { 'class': 'detwhy' }, [tag, r.reason])
      ]);
      lit(b, [r.id], r.color);
      list.appendChild(withCopy(b, r.txid, 'transaction id'));
    });
    $('detSelectAll').textContent = 'Select these' + (ids.length ? ' ' + ids.length : ''); $('detSelectAll').disabled = !ids.length;
    $('detCopy').disabled = !rows.length; syncChainButtons();
    $('detFoot').textContent = !d.counts.total ? (state.graph.nodes.size ? 'Nothing notable in what is loaded.' : 'Load transactions to look for patterns.')
      : rows.length > DET_ROWS ? 'The first ' + DET_ROWS + ' of ' + rows.length + ' are listed: narrow the list with the buttons above, or copy it to get them all.'
      : plural(rows.length, 'detection') + '. These are shapes ordinary wallets also produce; none of them proves anything.';
  }
  /** Mark the rows of the vertices that are selected. */
  function detMarkSel() {
    if (!detOpenNow()) return;
    Array.prototype.forEach.call($('detList').querySelectorAll('.detrow'), function (b) { b.classList.toggle('on', state.selected.has(b.getAttribute('data-id'))); });
  }
  /** Open the list (optionally already narrowed to one kind) and bring it into view. */
  function detShow(kind) {
    if (kind) { det.kind = kind; if (kind !== 'peel') det.chain = ''; }
    $('detSection').open = true; detRender();
    $('detSection').scrollIntoView({ block: 'nearest' });
  }
  function wireDetections() {
    $('detSection').addEventListener('toggle', function () { if (this.open) detRender(); });
    $('detShowChain').addEventListener('click', function () { if (det.chain) toggleChain(det.chain); });
    $('detTraceChain').addEventListener('click', function () { if (det.chain) traceChain(det.chain); });
    $('chainChipClear').addEventListener('click', clearChain);
    $('detChain').addEventListener('change', function () { det.chain = this.value; if (det.chain) det.kind = 'peel'; detRender(); });
    $('detSelectAll').addEventListener('click', function () { var ids = []; det.rows.forEach(function (r) { if (ids.indexOf(r.id) < 0) ids.push(r.id); }); selectIds(ids, 'detections'); });
    $('detCopy').addEventListener('click', function () { copy(DT.toText(det.rows, function (t) { return t == null ? '' : S.fmtTime(t); }), 'the list of ' + plural(det.rows.length, 'detection')); });
    $('detList').addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      var rows = Array.prototype.slice.call(this.querySelectorAll('.detrow')), i = rows.indexOf(document.activeElement);
      if (i < 0) return; e.preventDefault();
      var t = rows[i + (e.key === 'ArrowDown' ? 1 : -1)]; if (t) t.focus();
    });
  }

  // ---- a peel chain on the canvas ----------------------------------------------------------------
  function chainByLabel(label) {
    var cs = analysis().chains;
    for (var i = 0; i < cs.length; i++) if (cs[i].label === label) return cs[i];
    return null;
  }
  function chainView(ch) {
    var index = new Map(); ch.ids.forEach(function (id, i) { index.set(id, i + 1); });
    return { label: ch.label, color: ch.color, ids: ch.ids.slice(), index: index, path: new Set(ch.path), pay: new Set(ch.pay) };
  }
  /** Give the canvas the chain or the route that is lit (or none). One that is gone (deleted, another workspace) clears itself. */
  function applyChain() {
    var rf = routeLit(), ch = !rf && state.chainFocus ? chainByLabel(state.chainFocus) : null;
    if (state.chainFocus && !ch) state.chainFocus = null;
    renderer.setChain(rf ? routeView(rf) : ch ? chainView(ch) : null);
    var chip = $('chainChip'); chip.hidden = !(rf || ch);
    if (rf) {
      $('chainChipName').textContent = 'Route'; $('chainChipName').style.color = ROUTE_COLOR;
      $('chainChipText').textContent = plural(rf.route.hops, 'transaction') + ' · ' + routeName(rf.route.from) + ' → ' + routeName(rf.route.to);
    } else if (ch) {
      $('chainChipName').textContent = ch.label; $('chainChipName').style.color = ch.color;
      $('chainChipText').textContent = plural(ch.ids.length, 'transaction') + ' · peeled ' + S.fmtBtc(ch.totalPeeled) + ' BTC';
    }
    syncChainButtons();
  }
  function syncChainButtons() {
    var acts = $('detChainActs'), on = !!state.chainFocus && det.chain === state.chainFocus;
    acts.hidden = !det.chain;
    $('detShowChain').setAttribute('aria-pressed', on ? 'true' : 'false'); $('detShowChain').textContent = on ? 'Clear the highlight' : 'Show on graph';
  }
  function showChain(label) {
    var ch = chainByLabel(label); if (!ch) return;
    state.routeFocus = null; state.chainFocus = label; applyChain();
    var vis = renderer.data ? renderer.data.visible.nodes : null, on = vis ? ch.ids.filter(function (id) { return vis.has(id); }) : ch.ids;
    if (on.length) renderer.frame(on);
    if (on.length < ch.ids.length) toast((on.length ? 'Only ' + on.length + ' of the ' + ch.ids.length + ' steps are on screen' : 'None of its ' + ch.ids.length + ' steps is on screen')
      + (traceOn() ? ': Trace this chain shows them all.' : ': the Focus view, a filter or the time bar hides the others.'), !on.length);
  }
  function clearChain() { var had = !!state.routeFocus; state.chainFocus = null; state.routeFocus = null; applyChain(); if (had) { findingsFor = null; updateFindings(); } }
  function toggleChain(label) { if (state.chainFocus === label) clearChain(); else showChain(label); }
  /** The Trace layout with just this chain: its first step is the starting point and the other steps are revealed in order (Undo takes it back in two steps: the reveal, then the restart). */
  function traceChain(label) {
    var ch = chainByLabel(label); if (!ch) return Promise.resolve(false);
    var first = ch.ids[0];
    if (state.trace.seed) traceRestart(first); else traceStart(first);
    if (!traceOn()) setLayout('trace');
    state.chainFocus = label; state.selected = new Set([first]); syncSelection(); traceChanged(null, true);
    return autoExpand(first, { dir: 'next', follow: 'peel', hops: ch.ids.length }).then(function (ok) {            // one more than the steps after the first: the last step's own outputs show too
      applyChain(); var vis = renderer.data ? renderer.data.visible.nodes : null;
      renderer.frame(vis ? ch.ids.filter(function (id) { return vis.has(id); }) : ch.ids);
      return ok;
    });
  }
  /** In the details of a step: the steps either side, the chain on the graph, the chain as a trace, and carrying on. */
  function chainActions(id, c) {
    var ch = chainByLabel(c.label); if (!ch) return null;
    var on = state.chainFocus === c.label, row = [];
    if (c.step > 1) row.push(el('button', { type: 'button', text: '◀ Step ' + (c.step - 1), title: 'Go to the previous step of ' + c.label, onclick: function () { findGo(ch.ids[c.step - 2]); } }));
    if (c.step < c.of) row.push(el('button', { type: 'button', text: 'Step ' + (c.step + 1) + ' ▶', title: 'Go to the next step of ' + c.label, onclick: function () { findGo(ch.ids[c.step]); } }));
    row.push(el('button', { type: 'button', text: on ? 'Clear the highlight' : 'Show the chain', title: 'Light up ' + c.label + ' on the graph, number its steps and fade the rest',
                            onclick: function () { toggleChain(c.label); showInspector(); } }));
    row.push(el('button', { type: 'button', text: 'Trace this chain', title: 'Show only this chain in the Trace layout, step by step', onclick: function () { traceChain(c.label); } }));
    row.push(el('button', { type: 'button', text: 'Follow ▶▶', title: 'Auto-expand forward from this step along the large output only (the peel rule)', onclick: function () { autoExpand(id, { dir: 'next', follow: 'peel' }); } }));
    return el('div', { 'class': 'insp-actions' }, row);
  }

  // ---- routes: how the money got from one vertex to another, and where the trail is still open ----------------------------------------------
  // HoplineRoute follows coins (what spent what), never addresses; see public/js/hopline-route.js for what a route does and does not say.
  var ROUTE_COLOR = '#f2c94c';
  var rd = { an: null, graph: null, idx: null, key: '', ref: null, ends: {}, handoffs: null };         // the coin index of what is loaded and what was worked out from the reference: rebuilt only when the analysis was

  /** A service wallet (an exchange, a mixer, a market, a pool): many people's coins pass through it, so a route is not carried across one. Ransomware and sanctions entries are not services. */
  function knownEntry(a) { return Object.prototype.hasOwnProperty.call(KNOWN, a) ? KNOWN[a] : null; }
  function routeHub(id) { return RT.isHub(state.graph, knownEntry, id); }
  /** The name a list gives a wallet that is not a service (a sanctions or ransomware entry): the hand-offs report it on the way. */
  function routeListed(id) { return RT.listedName(state.graph, knownEntry, id); }
  /** What a vertex is called in a sentence: your label, tag or the known name, else the start of the address. */
  function routeName(id) {
    var n = state.graph.nodes.get(id);
    if (!n) return '';
    if (n.type === 'tx') return 'tx ' + S.shortId(n.txid, 5);
    if (n.type !== 'addr') return id;
    var m = markOf(n.address);
    return m ? (m.length > 28 ? m.slice(0, 27) + '…' : m) : S.shortId(n.address, 6);
  }
  function stopName(id) { var n = state.graph.nodes.get(id); return n && n.type === 'addr' ? markOf(n.address) : null; }

  /** What the other wallets are related to: the one chosen in the Findings, else the first starting point of the trace, else a wallet tagged THREAT, else the one vertex selected. */
  function routeRefId() { return RT.referenceOf(state.graph, { routeRef: state.routeRef, trace: { seeds: state.trace.seeds } }, Array.from(state.selected)); }
  /** The starting points the hand-offs run from: the one chosen in the Findings, else every starting point of the trace, else the reference (HoplineRoute.startsOf). */
  function routeStarts() { return RT.startsOf(state.graph, { routeRef: state.routeRef, trace: { seeds: state.trace.seeds } }, Array.from(state.selected)); }
  /** The vertices offered as the reference: the starting points, the tagged ones, the wallets with a name (your label or a list's), the selected one. */
  function routeCandidates(ref) {
    var g = state.graph, out = [], seen = new Set();
    function add(id, role) {                                                           // role: START, Selected or Reference, or none
      if (seen.has(id) || !g.nodes.has(id) || !/^(tx|addr):/.test(id)) return;
      seen.add(id); var n = g.nodes.get(id);
      var name = n.type === 'addr' ? markOf(n.address) : (n.label || n.tag || null);                // your label, else the tag, else a list's name
      if (name && name.length > 28) name = name.slice(0, 27) + '…';
      out.push({ id: id, text: [role, name, n.type === 'tx' ? 'tx ' + S.shortId(n.txid, 6) : S.shortId(n.address, 8)].filter(Boolean).join(' · ') + (n.tag && name !== n.tag ? ' (' + n.tag + ')' : '') });
    }
    (state.trace.seeds || []).forEach(function (id) { add(id, 'START'); });
    g.nodes.forEach(function (n) { if (out.length < 24 && n.tag && (n.type === 'addr' || n.type === 'tx')) add(n.id); });
    g.nodes.forEach(function (n) { if (out.length < 40 && n.type === 'addr' && markOf(n.address)) add(n.id); });
    Array.from(state.selected).forEach(function (id) { if (state.selected.size === 1) add(id, 'Selected'); });
    if (ref) add(ref, 'Reference');
    return out;
  }
  function routeData() {
    var an = analysis(), ref = routeRefId(), starts = routeStarts(), key = ref + '|' + state.auto.stopLabel + '|' + starts.join(',');
    if (rd.an !== an || rd.graph !== state.graph) { rd.an = an; rd.graph = state.graph; rd.idx = state.graph.nodes.size ? RT.index(state.graph) : null; rd.key = ''; }
    if (rd.key !== key) { rd.key = key; rd.ref = ref; rd.starts = starts; rd.ends = {}; rd.handoffs = null; }
    return rd;
  }
  /** What the route part of the Findings depends on besides the analysis: the reference, the stop rule, the direction of the open ends, the route that is lit. */
  function routeStamp() { var rf = routeLit(); return routeData().key + '|' + state.openDir + '|' + (rf ? rf.route.from + '>' + rf.route.to + '#' + rf.at : '') + '|' + offscreenKey(); }
  /** Where the trail from the reference is still open, forward ('next') or backward ('prev'). null without a reference. */
  function routeEnds(dir) {
    var d = routeData();
    if (!d.ref || !d.idx) return null;
    dir = dir === 'prev' ? 'prev' : 'next';
    if (!d.ends[dir]) d.ends[dir] = RT.openEnds(d.idx, d.ref, dir, { stop: state.auto.stopLabel ? stopName : null });
    return d.ends[dir];
  }

  var routeSeq = 0;
  /** The route that is lit, or null; one whose vertices are gone (deleted, another workspace) clears itself. */
  function routeLit() {
    var rf = state.routeFocus;
    if (rf && !rf.route.vertices.every(function (id) { return state.graph.nodes.has(id); })) rf = state.routeFocus = null;
    return rf;
  }
  function routeView(rf) {
    var r = rf.route, index = new Map();
    r.txs.forEach(function (id, i) { index.set(id, i + 1); });
    return { label: 'Route', color: ROUTE_COLOR, ids: r.vertices.slice(), index: index, path: new Set(r.edges), pay: new Set() };
  }
  function routeText(r) {
    var lines = ['Route from ' + routeName(r.from) + ' to ' + routeName(r.to) + ': ' + plural(r.hops, 'transaction') + ', following each coin to the transaction that spent it'];
    r.steps.forEach(function (s, i) {
      lines.push((i + 1) + '. ' + s.txid + (s.time != null ? ' ' + S.fmtTimeFull(s.time) : '') + ' · ' + (s.nIn == null ? '?' : s.nIn) + ' in, ' + (s.nOut == null ? '?' : s.nOut) + ' out'
        + (s.coinOut != null ? ' · coin ' + S.fmtBtc(s.coinOut) + ' BTC' : '') + (s.merges ? ' · merges many inputs' : '') + (s.loaded ? '' : ' · not loaded'));
    });
    if (r.viaHub.length) lines.push('Only found across ' + r.viaHub.map(routeName).join(', ') + ' (a service wallet).');
    return lines.join(NL);
  }

  /**
   * Show these routes in the trace: what is not on screen is added next to what is, in the direction the money moves, in one step that
   * Ctrl+Z takes back. A route with nothing on screen yet starts from its first vertex as another starting point. Returns how many vertices were added.
   */
  function traceRevealRoutes(routes) {
    var T = state.trace, revealed = [], seeded = false;
    unfoldLog = [];
    routes.forEach(function (r) {
      var ids = r.vertices.filter(function (id) { return state.graph.nodes.has(id); }), first = -1, i;
      for (i = 0; i < ids.length && first < 0; i++) if (T.shown.has(ids[i])) first = i;
      if (first < 0) {
        if (!ids.length) return;
        var keep = unfoldLog; unfoldLog = null; traceAddSeed(ids[0], true); unfoldLog = keep; seeded = true; first = 0;
      }
      for (i = first + 1; i < ids.length; i++) tracePut(ids[i - 1], [ids[i]], 'next', revealed);
      for (i = first - 1; i >= 0; i--) tracePut(ids[i + 1], [ids[i]], 'prev', revealed);
    });
    revealed.unfolded = unfoldLog; unfoldLog = null;
    if (revealed.length) traceRecord({ type: 'reveal', ids: revealed.slice(), unfolded: revealed.unfolded });
    if (revealed.length || seeded) traceChanged(revealed, false);
    return revealed.length;
  }

  /** Light up the route from one vertex to another, show it in the trace, and list its steps in the Findings. */
  function showRoute(fromId, toId) {
    var d = routeData(), r = d.idx ? RT.find(d.idx, fromId, toId, { hub: routeHub }) : null;
    if (!r) {
      toast('No route from ' + routeName(fromId) + ' to ' + routeName(toId) + ' in what is loaded. Open ends (Findings) show where the trail could go on.', true);
      return false;
    }
    state.chainFocus = null; state.routeFocus = { route: r, alts: null, at: ++routeSeq };
    var added = traceOn() ? traceRevealRoutes([r]) : 0;
    applyChain(); findingsFor = null; updateFindings(); openFindings('route');
    var vis = renderer.data ? renderer.data.visible.nodes : null, on = vis ? r.vertices.filter(function (id) { return vis.has(id); }) : r.vertices;
    if (on.length) renderer.frame(on);
    var note = [];
    if (r.viaHub.length) note.push('only across ' + r.viaHub.map(routeName).join(', ') + ', a service wallet');
    if (r.mixing.length) note.push(plural(r.mixing.length, 'step') + ' merge' + (r.mixing.length === 1 ? 's' : '') + ' many inputs');
    toast('Route: ' + plural(r.hops, 'transaction') + (note.length ? ' (' + note.join('; ') + ')' : '') + '.' + (added ? ' ' + plural(added, 'vertex', 'vertices') + ' shown (Ctrl+Z takes them back).' : '')
      + (on.length < r.vertices.length && !traceOn() ? ' Some of it is hidden by the Focus view, a filter or the time bar.' : ''), !!r.viaHub.length);
    return true;
  }

  /** A sentence and a button for a vertex that was just added, when money ran between it and the reference. null when there is no route. */
  function routeOffer(id) {
    var d = routeData(), ref = d.ref;
    if (!ref || id === ref || !d.idx) return null;
    var rel = RT.relations(d.idx, ref, [id], { hub: routeHub }).get(id);
    if (!rel || (!rel.up && !rel.down)) return null;
    var up = !!rel.up && (!rel.down || rel.up.hops <= rel.down.hops), h = up ? rel.up : rel.down;
    return { text: (up ? 'Money from it reached ' : 'Money from ') + routeName(ref) + (up ? '' : ' reached it') + ' in ' + plural(h.hops, 'transaction') + (h.viaHub ? ', but only across a service wallet' : '') + '.',
             action: { text: 'Show route', fn: function () { if (up) showRoute(id, ref); else showRoute(ref, id); } } };
  }

  /** One wallet's relation to the reference, as buttons that light the route (or a line saying there is none). `short`: the reference is named just above (the details), so the line need not name it. */
  function relLine(id, rel, ref, short) {
    if (!rel) return null;
    if (rel.same) return el('p', { 'class': 'rel hint', text: 'This is the reference.' });
    var kids = [];
    [['up', rel.up], ['down', rel.down]].forEach(function (x) {
      var h = x[1], up = x[0] === 'up';
      if (!h) return;
      kids.push(el('button', { type: 'button', 'class': 'relbtn', 'data-rel': x[0],
        title: (up ? 'Money this wallet spent reached ' + routeName(ref) : 'Money from ' + routeName(ref) + ' reached this wallet') + ' after ' + plural(h.hops, 'transaction') + (h.viaHub ? ', but only across a service wallet' : '') + '. Click to show the route.',
        onclick: function () { if (up) showRoute(id, ref); else showRoute(ref, id); },
        text: (up ? '◀ upstream' : '▶ downstream') + ' · ' + h.hops + ' tx' + (h.viaHub ? ' · via a service wallet' : '') + ' · show route' }));
    });
    if (!kids.length) {
      return el('div', { 'class': 'rel', 'data-rel': 'none' }, [el('span', { 'class': 'hint', text: short ? 'No route in what is loaded.' : 'No route to or from ' + routeName(ref) + ' in what is loaded.' }),
        searchBtn('up', 'Look for a route from this wallet to ' + routeName(ref), function () { searchRoute(id, ref); }),
        searchBtn('down', 'Look for a route from ' + routeName(ref) + ' to this wallet', function () { searchRoute(ref, id); })]);
    }
    return el('div', { 'class': 'rel' }, kids);
  }
  /** The choice of what routes are measured from. In the details of a vertex (`self` = its id) that vertex is left out of the list, and with nothing else to choose there is no list. */
  function refPicker(ref, self) {
    var sel = el('select', { 'aria-label': 'Relate these wallets to', 'class': 'refsel' }), list = routeCandidates(ref).filter(function (o) { return o.id !== self || o.id === ref; });
    if (self && list.length < 2) return null;
    list.forEach(function (o) { sel.appendChild(el('option', { value: o.id, text: o.text })); });
    sel.value = ref;
    sel.addEventListener('change', function () { state.routeRef = sel.value; findingsFor = null; updateFindings(); updateFindStrip(); showInspector(true); scheduleSave(); });
    return el('div', { 'class': 'refpick' }, [el('span', { 'class': 'lbl', text: 'Relative to' }), sel]);
  }
  /** The button that makes a vertex the reference the routes are measured from: the choice under Relative to, in one click. */
  function useRefBtn(id) {
    return el('button', { type: 'button', 'class': 'relbtn', 'data-use-ref': '1', text: 'Use as reference',
                          title: 'Measure routes from this vertex: every other wallet and transaction then shows its route to or from it (the same choice as Relative to).',
                          onclick: function () { state.routeRef = id; findingsFor = null; updateFindings(); updateFindStrip(); showInspector(true); scheduleSave(); } });
  }
  /**
   * In the details of a wallet or transaction, as long as there is a reference: its route to or from it, or a line saying there is none in what is loaded with the two
   * buttons that look for one, and a button that makes it the reference. The reference itself says so; with no start, no pick and no THREAT wallet it is the reference only while it is
   * the one selected, and the button keeps it.
   */
  function routeDetails(n) {
    var d = routeData();
    if (!d.idx) return null;
    if (!d.ref) return el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Route' }), el('div', { 'class': 'rel' }, [el('span', { 'class': 'hint', text: 'Nothing to measure routes from yet.' }), useRefBtn(n.id)])]);
    if (n.id === d.ref) {
      var fixed = RT.referenceOf(state.graph, { routeRef: state.routeRef, trace: { seeds: state.trace.seeds } }, []) === d.ref, pick = refPicker(d.ref, n.id);
      return el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Route' }),
        el('p', { 'class': 'rel hint', text: fixed ? 'This is the reference.' : 'This is the reference, while it is the vertex selected.' }), fixed ? null : el('div', { 'class': 'rel' }, [useRefBtn(n.id)]), pick]);
    }
    var rel = RT.relations(d.idx, d.ref, [n.id], { hub: routeHub }).get(n.id) || { same: false, up: null, down: null }, line = relLine(n.id, rel, d.ref, true);
    line.appendChild(useRefBtn(n.id));
    return el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Route to ' + routeName(d.ref) }), line, refPicker(d.ref, n.id)]);
  }

  /** The route that is lit, as steps in the Findings: the transactions in order, what to be careful of, copy and clear. */
  function routeBlock(box, h) {
    var rf = routeLit();
    if (!rf) return;
    var r = rf.route, when = r.first == null ? '' : ' · ' + S.fmtTime(r.first) + (r.last !== r.first ? ' → ' + S.fmtTime(r.last) : '');
    box.appendChild(h.head('Route', 'route'));
    box.appendChild(el('p', { 'class': 'hint' }, [el('b', { text: routeName(r.from) }), ' → ', el('b', { text: routeName(r.to) }), ' · ' + plural(r.hops, 'transaction') + when]));
    r.steps.forEach(function (s, i) {
      var left = el('span', { 'class': 'rowtext' }, [(i + 1) + '. tx ', el('span', { 'class': 'mono', text: S.shortId(s.txid, 5) }),
        el('small', { text: (s.nIn == null ? '?' : s.nIn) + ' in → ' + (s.nOut == null ? '?' : s.nOut) + ' out' + (s.time != null ? ' · ' + S.fmtTime(s.time) : '') + (s.loaded ? '' : ' · not loaded') + (s.merges ? ' · merges inputs' : '') })]);
      box.appendChild(h.row(left, s.coinOut == null ? '' : S.fmtBtc(s.coinOut) + ' BTC', 'Select this transaction and bring it into view', function () { findKeep(s.id); }, s.txid, 'transaction id', [s.id], ROUTE_COLOR));
    });
    if (r.viaHub.length) box.appendChild(el('p', { 'class': 'hint warn' }, [el('b', { text: 'Only found across ' + r.viaHub.map(routeName).join(', ') + '. ' }), 'A service wallet mixes everyone\'s coins, so this is not evidence of a link.']));
    if (r.mixing.length) box.appendChild(el('p', { 'class': 'hint', text: 'Step ' + r.steps.map(function (s, i) { return s.merges ? i + 1 : 0; }).filter(Boolean).join(', ') + ' merge' + (r.mixing.length === 1 ? 's' : '') + ' many inputs: coins of other origins join the route there, so it shows where these coins could have gone, not that all of that money did.' }));
    box.appendChild(el('p', { 'class': 'hint', text: 'Each step is the transaction that spent the coin before it, so the money could have travelled this way. It does not say who controls the wallets in between.' }));
    if (rf.alts && rf.alts.sig !== state.anSig) rf.alts = null;                       // something was loaded or changed since: the list may be out of date
    box.appendChild(el('div', { 'class': 'insp-actions' }, [
      el('button', { type: 'button', text: 'Copy route', onclick: function () { copy(routeText(r), 'the route'); } }),
      el('button', { type: 'button', 'data-more-routes': 'find', text: rf.alts ? 'Search again' : 'Find other routes', title: 'Look in what is loaded for up to four more routes between the same two vertices, each avoiding a transaction of the ones found before',
                     onclick: findOtherRoutes }),
      el('button', { type: 'button', text: 'Clear', title: 'Take the highlight off', onclick: clearChain })]));
    if (rf.alts) {
      var list = rf.alts.routes, key = r.txs.join('>');
      box.appendChild(h.head(list.length > 1 ? 'Routes found (' + list.length + ')' : 'Other routes', 'routes'));
      if (list.length > 1) list.forEach(function (alt, i) {
        var notes = [];
        if (alt.viaHub.length) notes.push('only across a service wallet');
        if (alt.mixing.length) notes.push(plural(alt.mixing.length, 'step') + ' merge' + (alt.mixing.length === 1 ? 's' : '') + ' many inputs');
        var lit = alt.txs.join('>') === key;
        var left = el('span', { 'class': 'rowtext' }, ['Route ' + (i + 1) + ' · ' + plural(alt.hops, 'transaction') + (alt.first == null ? '' : ' · ' + S.fmtTime(alt.first) + (alt.last !== alt.first ? ' → ' + S.fmtTime(alt.last) : '')),
          notes.length ? el('small', { text: notes.join(' · ') }) : null]);
        var row = h.row(left, lit ? 'shown' : '', lit ? 'The route that is lit now' : 'Light this route', function () { if (!lit) lightRoute(alt); }, undefined, undefined, alt.vertices, ROUTE_COLOR);
        row.setAttribute('data-route', String(i + 1)); if (lit) row.setAttribute('aria-current', 'true');
        box.appendChild(row);
      });
      box.appendChild(el('p', { 'class': 'hint', text: list.length > 1
        ? 'Shortest first, a route across a service wallet after the others. Each differs from the rest in at least one transaction. ' + (rf.alts.more ? 'More exist than the ' + list.length + ' listed; ' : 'These are the routes found in what is loaded: ') + 'a route that needs something not loaded yet is not in the list (Open ends show where the trail could go on).'
        : 'No other route in what is loaded: every other way round was tried by leaving out one transaction of this one at a time. Open ends show where the trail could go on.' }));
    }
  }

  /** Look for more routes between the two ends of the lit one and list them under it. */
  function findOtherRoutes() {
    var rf = routeLit(), d = routeData();
    if (!rf || !d.idx) return;
    var many = RT.findMany(d.idx, rf.route.from, rf.route.to, { hub: routeHub, count: 5 });
    rf.alts = { routes: many.routes, more: many.more, sig: state.anSig }; rf.at = ++routeSeq;
    findingsFor = null; updateFindings(); openFindings('routes');
    toast(many.routes.length > 1 ? plural(many.routes.length, 'route') + ' between ' + routeName(rf.route.from) + ' and ' + routeName(rf.route.to) + (many.more ? ', and more exist' : '') + '. Click one in the Findings to light it.'
                                  : 'No other route in what is loaded.', false);
  }

  /** Light another of the routes found: it replaces the one that is lit, and in the Trace layout what is not on screen is added (Ctrl+Z takes it back). */
  function lightRoute(r) {
    var rf = routeLit();
    if (!rf) return;
    state.routeFocus = { route: r, alts: rf.alts, at: ++routeSeq };
    var added = traceOn() ? traceRevealRoutes([r]) : 0;
    applyChain(); findingsFor = null; updateFindings(); openFindings('routes');
    var vis = renderer.data ? renderer.data.visible.nodes : null, on = vis ? r.vertices.filter(function (id) { return vis.has(id); }) : r.vertices;
    if (on.length) renderer.frame(on);
    toast('Route: ' + plural(r.hops, 'transaction') + (r.viaHub.length ? ', only across ' + r.viaHub.map(routeName).join(', ') + ', a service wallet' : '') + '.' + (added ? ' ' + plural(added, 'vertex', 'vertices') + ' shown (Ctrl+Z takes them back).' : '')
      + (on.length < r.vertices.length && !traceOn() ? ' Some of it is hidden by the Focus view, a filter or the time bar.' : ''), !!r.viaHub.length);
  }

  // ---- service hand-offs, suggested names, searching for a route, large wallets ---------------------------------------------------------------
  var HUGE_TX = 1000, hugeSeen = new Set();

  /** Where the money from the reference met a service wallet, or a service's money came into the trail (HoplineRoute.handoffs). Not tied to the stop-at-labelled setting. */
  function routeHandoffs() {
    var d = routeData();
    if (!d.ref || !d.idx) return [];
    if (!d.handoffs) d.handoffs = RT.handoffs(d.idx, d.starts && d.starts.length ? d.starts : d.ref, { hub: routeHub, stop: stopName, listed: routeListed });
    return d.handoffs;
  }
  /** Whether a hand-off row is a wallet a list names that is not a service (a sanctions or ransomware entry). */
  function handoffNamed(r) { return r.kind === 'named'; }
  /** What the hand-offs are called: "service hand-off" while they are all services, "hand-off" once a named wallet is among them. */
  function handoffWord(rows) { return rows.some(handoffNamed) || rows.some(handoffSwap) ? 'hand-off' : 'service hand-off'; }
  /** The money's direction in words: a deposit or a withdrawal for a service, going into or coming out of the wallet for a named one. */
  function handoffSwap(r) { return r.kind === 'swap'; }
  /** Where the trails of the hand-offs start, in words: one name, or the number of starting points. */
  function startsText(d) { return d.starts && d.starts.length > 1 ? 'the ' + d.starts.length + ' starting points (' + d.starts.map(routeName).join(', ') + ')' : routeName(d.ref); }
  function handoffDir(r, short) {
    if (handoffSwap(r)) return short ? 'swap memo' : 'into a swap to another chain';
    if (handoffNamed(r)) return r.dir === 'deposit' ? (short ? 'went into it' : 'into the wallet') : (short ? 'came out of it' : 'out of the wallet');
    return short ? (r.dir === 'deposit' ? 'deposit' : 'withdrawal') : (r.dir === 'deposit' ? 'into the service' : 'out of the service');
  }
  function handoffText(rows) {
    var named = rows.some(handoffNamed);
    var head = ['direction', named ? 'name' : 'service', named ? 'wallet' : 'service wallet', 'transaction', 'time (UTC)', 'amount (BTC)', 'wallet before a deposit / after a withdrawal', 'transactions from the reference', 'swap memo', 'start'];
    if (named) head.splice(1, 0, 'kind');
    return [head.join('\t')].concat(rows.map(function (r) {
      var cells = [handoffDir(r), r.service, r.address || '', r.txid, r.time != null ? S.fmtTimeFull(r.time) : '', S.fmtBtc(r.amount), r.walletAddress || '', r.depth, r.memoText || '', r.from ? r.from.replace(/^(addr|tx):/, '') : ''];
      if (named) cells.splice(1, 0, handoffNamed(r) ? 'named by a list' : handoffSwap(r) ? 'swap memo' : 'service');
      return cells.join('\t');
    })).join(NL);
  }
  /** The hand-offs in the Findings: a table to hand to a service, to copy or to download as CSV. */
  function handoffBlock(box, h) {
    var rows = routeHandoffs(), d = routeData();
    if (!rows.length) return;
    var swaps = rows.some(handoffSwap), named = rows.some(handoffNamed);
    box.appendChild(h.head(named || swaps ? 'Hand-offs' : 'Service hand-offs', 'handoff'));
    box.appendChild(el('p', { 'class': 'hint', text: 'Where the trail from ' + startsText(d) + ' meets ' + (named ? 'a wallet that a list names, oldest first: a service wallet (money going into it is a deposit, coming out of it a withdrawal), or a wallet on a sanctions or ransomware list that the trail passes through.'
      : 'a service wallet, oldest first: money going into one (a deposit) or coming out of one (a withdrawal).') + (swaps ? ' A row marked swap memo is a transaction whose OP_RETURN asks for a swap into another chain or carries a cross-chain request ID: money went into a swap or a transfer there, and a swap memo says where it is to be paid out (a lead to follow on that chain).' : '') }));
    rows.slice(0, 12).forEach(function (r) {
      var deposit = r.dir === 'deposit', nm = handoffNamed(r), sw = handoffSwap(r), many = d.starts && d.starts.length > 1, from = r.from || d.ref;
      var left = el('span', { 'class': 'rowtext' }, [(deposit ? '▶ ' : '◀ ') + r.service,
        el('small', { text: (nm ? 'named wallet · ' : '') + handoffDir(r, true) + ' · tx ' + S.shortId(r.txid, 5) + (r.time != null ? ' · ' + S.fmtTime(r.time) : '') + (r.walletAddress ? ' · ' + (deposit ? 'from ' : 'to ') + S.shortId(r.walletAddress, 8) : '') + (r.merges ? ' · merges inputs' : '') + (r.memoText && !sw ? ' · ' + r.memoText : '') + (many ? ' · start ' + routeName(r.from) : '') })]);
      var b = h.row(left, sw ? '' : S.fmtBtc(r.amount) + ' BTC', 'Show the route ' + (deposit ? 'from the reference to this ' : 'from this ') + (sw ? 'transaction' : nm ? 'wallet' : 'service wallet') + (deposit ? '' : ' to the reference'), function () {
        if (deposit) showRoute(from, r.id); else showRoute(r.id, from);
      }, r.txid, 'transaction id', [r.id, ID.tx(r.txid)], '#f2c94c');
      b.setAttribute('data-handoff', r.dir);
      if (nm) b.setAttribute('data-named', '1');
      if (sw) b.setAttribute('data-swap', '1');
      box.appendChild(b);
    });
    if (rows.length > 12) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (rows.length - 12) + ' more in the copy and the CSV' }));
    box.appendChild(el('div', { 'class': 'insp-actions' }, [
      el('button', { type: 'button', text: 'Copy table', onclick: function () { copy(handoffText(rows), 'the hand-off table'); } }),
      el('button', { type: 'button', text: 'Download CSV', onclick: function () { download('hopline-handoffs-' + new Date().toISOString().slice(0, 10) + '.csv', '﻿' + IO.handoffsCsv(rows, { sources: exportSources(), graph: state.graph }), 'text/csv;charset=utf-8'); } })]));
    box.appendChild(el('p', { 'class': 'hint', text: 'The wallet just before a deposit (or just after a withdrawal) is a candidate for the customer\'s or the service\'s deposit address. A request to the service names the transaction, the time and the amount. The name is a list\'s claim, and only the loaded transactions are followed.' }));
  }

  var sg = { an: null, graph: null, labels: '', data: null };
  var CO_SPEND = ' (by co-spending)';                                                   // what Name them adds to a label: it marks the label as a guess
  /** The label you gave a wallet, or null: none, or one that Name them wrote (a guess is not a name to spread to the next wallet). */
  function ownName(n) {
    var t = (n.label || '').trim();
    return t && t.slice(-CO_SPEND.length) !== CO_SPEND ? t : null;
  }
  /** A short fingerprint of the labels on wallets: the analysis does not change when a label's text does, and the suggestions depend on it. */
  function labelsSig() {
    var h = 0, k = 0;
    state.graph.nodes.forEach(function (n) {
      if (n.type !== 'addr' || !n.label) return;
      var t = n.id + '=' + n.label;
      for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0;
      k++;
    });
    return k + ':' + h;
  }
  /** Names the common-input rule suggests (HoplineAnalysis.suggestNames): a name from a list, else a label you gave. */
  function routeSuggestions() {
    var an = analysis(), ls = labelsSig();
    if (sg.an !== an || sg.graph !== state.graph || sg.labels !== ls) {
      sg.an = an; sg.graph = state.graph; sg.labels = ls;
      sg.data = AN.suggestNames(state.graph, an.clusters, function (id) {
        var n = state.graph.nodes.get(id);
        if (!n || n.type !== 'addr') return null;
        var k = knownEntry(n.address), own = ownName(n);
        return k ? k.label : own ? { name: own, by: 'you' } : null;
      });
    }
    return sg.data;
  }
  /** Whose claim a suggested name is, for a note: a list's, a label you gave, or both. */
  function suggestClaim(s) {
    var you = s.by.indexOf('you') >= 0, list = s.by.indexOf('list') >= 0;
    return you && list ? 'a name from a list and a label you gave' : you ? 'a label you gave that wallet' : 'a name from a list';
  }
  /** The suggestion's addresses that have no label of yours yet. */
  function suggestTodo(s) { return s.addrs.filter(function (id) { var n = state.graph.nodes.get(id); return n && !n.label; }); }
  var BULK_NAMES = 25;                                                                // naming more than this many wallets at once asks for a second click
  function applySuggestion(s) {
    var g = state.graph, todo = suggestTodo(s), via = s.from[0] ? g.nodes.get(s.from[0]) : null, tx = s.txids[0] || '', label = LB.cleanText(s.name.slice(0, 120 - CO_SPEND.length) + CO_SPEND, 120), before = [];
    if (!todo.length) { toast('Nothing to name: they all have a label already.'); return; }
    todo.forEach(function (id) {
      var n = g.nodes.get(id);
      before.push([id, n.label || '', n.note || '']);
      g.annotate(id, label, n.note || 'Spent together with ' + (via ? via.address : 'a wallet named ' + s.name) + (tx ? ' in tx ' + tx : '') + ' (the common-input rule, a guess; "' + s.name + '" is ' + suggestClaim(s) + ', not proof).');
    });
    findingsFor = null; refresh(); scheduleSave();
    toast('Named ' + plural(todo.length, 'address', 'addresses') + ' “' + label + '”. Each note says why.', false, { text: 'Undo', fn: function () {
      before.forEach(function (b) { if (g.nodes.has(b[0])) g.annotate(b[0], b[1], b[2]); });
      findingsFor = null; refresh(); scheduleSave(); toast('Took the names back.');
    } });
  }
  function suggestBlock(box, h) {
    var data = routeSuggestions(), list = data.suggestions.filter(function (s) { return suggestTodo(s).length; });
    if (!list.length && !data.conflicts.length) return;
    box.appendChild(h.head('Suggested names', 'suggest'));
    if (list.length) box.appendChild(el('p', { 'class': 'hint', text: 'Wallets spent in the same transaction as a named wallet (a name from a list or a label you gave) probably have the same owner (an exchange sweeping its deposit addresses into its own wallet, for example). A guess from the common-input rule: nothing is named until you choose Name them.' }));
    list.slice(0, 6).forEach(function (s) {
      var todo = suggestTodo(s), short = s.name.length > 24 ? s.name.slice(0, 23) + '…' : s.name;
      var left = el('span', { 'class': 'rowtext' }, [s.name, el('small', { text: plural(todo.length, 'address', 'addresses') + ' in ' + s.cluster + (s.direct.length ? ' · ' + s.direct.length + ' spent with it directly' : ' · linked through other addresses') + (s.txids[0] ? ' · tx ' + S.shortId(s.txids[0], 5) : '') + ' · ' + (s.by.length > 1 ? 'a list and your label' : s.by[0] === 'you' ? 'your label' : 'a list') })]);
      var main = h.row(left, '+' + todo.length, 'Select these addresses', function () { selectIds(todo, 'addresses of ' + s.cluster); }, undefined, undefined, todo, '#8fd3ff');
      box.appendChild(el('div', { 'class': 'relrow', 'data-suggest': s.cluster }, [main, el('div', { 'class': 'rel' }, [
        el('button', { type: 'button', 'class': 'relbtn', title: 'Give each a label “' + s.name + ' (by co-spending)” with a note saying why. Nothing else changes.', onclick: function (ev) {
          var b = ev.currentTarget, n = suggestTodo(s).length;
          if (n > BULK_NAMES && !b.getAttribute('data-armed')) {                                    // a lot of wallets: ask again before writing on all of them
            b.setAttribute('data-armed', '1'); b.textContent = 'Click again to name ' + n + ' addresses';
            setTimeout(function () { if (b.isConnected) { b.removeAttribute('data-armed'); b.textContent = 'Name them “' + short + ' (by co-spending)”'; } }, 4000);
            return;
          }
          applySuggestion(s);
        }, text: 'Name them “' + short + ' (by co-spending)”' })])]));
    });
    if (list.length > 6) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (list.length - 6) + ' more' }));
    data.conflicts.slice(0, 3).forEach(function (c) {
      box.appendChild(el('p', { 'class': 'hint warn', text: c.cluster + ' holds wallets with different names (' + c.names.slice(0, 4).join(', ') + '): the common-input rule links them, so check before relying on either.' }));
    });
  }

  /** Load from both ends until a route from one vertex to another appears or a limit is reached; the limits of Auto-expand apply. */
  function searchRoute(fromId, toId) {
    var o = Object.assign({}, state.auto), info = null;
    return run('Search for a route', function () {
      return RT.connect(state.explorer, state.graph, fromId, toId, { hub: routeHub, stop: stopName, sopts: successorOpts(o), rounds: 8, width: 8, maxTx: o.maxTx,
        progress: function (n) { showProgress('Search for a route: round ' + n); } }).then(function (r) {
        info = r;
        return { added: r.loaded, addedEdges: 0, requests: r.requests, truncated: false, errors: (r.errors || []).concat(r.reason === 'cap-requests' ? ['request cap'] : []), failed: false };
      });
    }, { maxRequests: o.maxReq }).then(function (r) {
      if (!r || !info) return false;
      findingsFor = null;
      if (info.route) return showRoute(fromId, toId);
      var open = ' ' + plural(info.open.next, 'branch', 'branches') + ' are still open from ' + routeName(fromId) + ' and ' + info.open.prev + ' behind ' + routeName(toId) + '.';
      var why = { exhausted: 'Nothing is left to load from either end: they are not connected by money that can be followed (a named wallet or a CoinJoin-like transaction ends a branch).',
                  rounds: 'Still no route after ' + info.rounds + ' rounds.' + open + ' Search again to go further, or raise the limits under Auto-expand.',
                  stalled: 'Nothing more could be loaded: the data source did not return what it was asked for.' + open,
                  'cap-requests': 'Stopped at the request limit.' + open, 'cap-tx': 'Stopped at the limit of transactions per step.' + open, cancelled: 'Cancelled: what was loaded is kept.' }[info.reason];
      toast('No route from ' + routeName(fromId) + ' to ' + routeName(toId) + ': ' + plural(info.loaded, 'transaction') + ' loaded in ' + plural(info.rounds, 'round') + '. ' + (why || ''), false);
      updateFindings();
      return false;
    });
  }
  function searchBtn(dir, title, fn) {
    return el('button', { type: 'button', 'class': 'relbtn', 'data-search': dir, title: title + ' by loading from both ends (up to ' + state.auto.maxReq + ' requests).', onclick: fn, text: dir === 'up' ? '◀ search upstream' : '▶ search downstream' });
  }

  /** HoplineRoute.trace for the reference with this page's rules: the hand-offs and how each side of the trail ends. null without a reference. `has(vertexId)` cuts it to what is on screen (the report). */
  function routeTraceData(has) {
    var d = routeData();
    if (!d.ref || !d.idx) return null;
    var t = RT.trace(d.idx, d.ref, { starts: d.starts, hub: routeHub, name: stopName, listed: routeListed, stop: state.auto.stopLabel ? stopName : null, has: has });
    t.referenceName = routeName(d.ref); t.starts = d.starts || [];
    return t;
  }

  // ---- what is loaded but not on screen ------------------------------------------------------------------------------------------------------
  var osc = { vis: null, an: null, key: '', n: -1, data: null };
  /** What the workspace holds that the canvas does not show, and what the findings, the known wallets, the hand-offs and the open ends hold among it. null before anything is drawn. */
  function offscreenInfo() {
    var vis = renderer && renderer.data ? renderer.data.visible : null, an = analysis(), d = routeData();
    if (!vis) return null;
    if (osc.vis === vis && osc.an === an && osc.key === d.key && osc.n === state.graph.nodes.size) return osc.data;
    var data = RT.offscreen(state.graph, vis.nodes, an, knownEntry);
    data.handoffs = []; data.ends = [];
    if (data.left && d.ref && d.idx) {
      var off = function (txid, id) { return !vis.nodes.has(ID.tx(txid)) || (id && !vis.nodes.has(id)); };
      data.handoffs = routeHandoffs().filter(function (r) { return off(r.txid, r.id); });
      ['next', 'prev'].forEach(function (dir) { var oe = routeEnds(dir); if (oe) oe.ends.forEach(function (e) { if (off(e.txid, e.id)) data.ends.push(e); }); });
    }
    osc = { vis: vis, an: an, key: d.key, n: state.graph.nodes.size, data: data };
    return data;
  }
  function patternTotal(oc) { return Object.keys(oc.patterns).reduce(function (t, k) { return t + oc.patterns[k]; }, 0); }
  /** Whether anything worth looking at is among what is not on screen (a finding, a named wallet, a hand-off, an open end); the chip and the section only appear then. */
  function offscreenSignificant(oc) { return !!(oc && oc.left && (patternTotal(oc) || oc.clusters || oc.change || oc.known.length || oc.handoffs.length || oc.ends.length)); }
  function offscreenKey() { var oc = offscreenInfo(); return oc ? oc.left + '/' + oc.known.length + '/' + oc.handoffs.length + '/' + oc.ends.length + '/' + patternTotal(oc) + '/' + oc.clusters + '/' + oc.change : ''; }
  /** In words, what is among the vertices that are not on screen. */
  function offscreenParts(oc) {
    var kinds = Object.keys(oc.patterns).filter(function (k) { return oc.patterns[k]; }).map(function (k) { return fmtInt(oc.patterns[k]) + ' ' + (FLAG_NAME[k] || k); });
    return [kinds.length ? kinds.join(', ') + ' flags' : '', oc.clusters ? plural(oc.clusters, 'address cluster') : '', oc.change ? plural(oc.change, 'change guess', 'change guesses') : '',
            oc.known.length ? plural(oc.known.length, 'known wallet') : '', oc.handoffs.length ? plural(oc.handoffs.length, handoffWord(oc.handoffs)) : '', oc.ends.length ? plural(oc.ends.length, 'open end') : ''].filter(Boolean);
  }
  /** In the Findings: how much is loaded but not on screen, and the named wallets, hand-offs and open ends among it, each one click from being shown. */
  function offscreenBlock(box, h) {
    var oc = offscreenInfo(), d = routeData();
    if (!offscreenSignificant(oc)) return;
    box.appendChild(h.head('Loaded but not on screen', 'offscreen'));
    box.appendChild(el('p', { 'class': 'hint', text: fmtInt(oc.left) + ' of the ' + fmtInt(oc.total) + ' vertices loaded are not on screen (' + fmtInt(oc.transactions) + (oc.transactions === 1 ? ' transaction' : ' transactions') + ', ' + fmtInt(oc.wallets) + (oc.wallets === 1 ? ' wallet' : ' wallets') + '). The findings below are over everything loaded, so they include these. Click a row to bring it into view (Ctrl+Z takes it back).' }));
    var kinds = offscreenParts(oc).filter(function (x) { return !/known wallet|hand-off|open end/.test(x); });
    if (kinds.length) {
      box.appendChild(h.row(el('span', { 'class': 'rowtext' }, ['Patterns, clusters and guesses', el('small', { text: kinds.join(' · ') })]), '', 'Open the Detections list: every pattern, and a click on a row brings its transaction into view', function () { detShow(); }));
    }
    oc.known.slice(0, 5).forEach(function (id) {
      var n = state.graph.nodes.get(id), k = n && knownEntry(n.address);
      if (!k) return;
      var b = h.row(el('span', { 'class': 'rowtext' }, [k.label, el('small', { 'class': 'mono', text: S.shortId(n.address, 6) })]), 'known wallet', 'Bring it into view: in a trace it is added as another starting point', function () { findKeep(id); });
      b.setAttribute('data-offscreen', 'known'); box.appendChild(b);
    });
    if (oc.known.length > 5) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (oc.known.length - 5) + ' more known wallets under Known wallets' }));
    oc.handoffs.slice(0, 5).forEach(function (r) {
      var deposit = r.dir === 'deposit';
      var b = h.row(el('span', { 'class': 'rowtext' }, [(deposit ? '▶ ' : '◀ ') + r.service, el('small', { text: handoffDir(r, true) + ' · tx ' + S.shortId(r.txid, 5) + (r.time != null ? ' · ' + S.fmtTime(r.time) : '') })]),
        S.fmtBtc(r.amount) + ' BTC', 'Show the route to it: what is not on screen is added', function () { var from = r.from || d.ref; if (deposit) showRoute(from, r.id); else showRoute(r.id, from); });
      b.setAttribute('data-offscreen', 'handoff'); box.appendChild(b);
    });
    if (oc.handoffs.length > 5) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (oc.handoffs.length - 5) + ' more under ' + (oc.handoffs.some(handoffNamed) ? 'Hand-offs' : 'Service hand-offs') }));
    oc.ends.slice(0, 5).forEach(function (e) {
      var fwd = e.dir !== 'prev';
      var b = h.row(el('span', { 'class': 'rowtext' }, [e.address ? el('span', { 'class': 'mono', text: S.shortId(e.address, 8) }) : 'spender not loaded', el('small', { text: (fwd ? 'open end going forward' : 'open end going back') + ' · ' + plural(e.depth, 'transaction') + ' from the reference' })]),
        e.amount == null ? '' : S.fmtBtc(e.amount) + ' BTC', 'Show the route to it: what is not on screen is added', function () { if (fwd) showRoute(d.ref, e.id || ID.tx(e.next)); else showRoute(e.id, d.ref); });
      b.setAttribute('data-offscreen', 'end'); box.appendChild(b);
    });
    if (oc.ends.length > 5) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (oc.ends.length - 5) + ' more under Open ends' }));
    box.appendChild(el('p', { 'class': 'hint', text: 'To see everything at once, switch to the Flow layout and the Focus view off (slow with thousands of vertices).' }));
  }

  /** A sentence when a wallet has a very long history of which only the newest transactions can be loaded; once per wallet when `once`. '' otherwise. */
  function hugeNote(id, once) {
    var n = state.graph.nodes.get(id);
    if (!n || n.type !== 'addr' || !(n.txCount >= HUGE_TX)) return '';
    if (once) { if (hugeSeen.has(id)) return ''; hugeSeen.add(id); }
    return fmtInt(n.txCount) + ' transactions, and only the newest are loaded, so an older payment will not show here. To reach it, follow the money to it from your starting point instead.';
  }
  /** What to tell when a vertex was just added: the route to the reference (when `offerRoute`) and a warning about a very long history. null when there is nothing to say. */
  var lastNote = { id: null, at: 0, note: null };
  function addedNote(id, offerRoute) {
    var now = Date.now();
    if (lastNote.id === id && now - lastNote.at < 3000) return lastNote.note;                    // navigate and the caller that asked for it both ask: one answer, not a warning that the second never sees
    var off = offerRoute ? routeOffer(id) : null, huge = hugeNote(id, true), note = off || huge ? { text: [off && off.text, huge].filter(Boolean).join(' '), action: off ? off.action : null } : null;
    lastNote = { id: id, at: now, note: note };
    return note;
  }

  /** Where the trail from the reference is still open: outputs never followed, spenders not loaded, the named wallets it ended at, and what sits unspent. */
  function endsBlock(box, h) {
    var d = routeData();
    if (!d.ref) return;
    var dir = state.openDir === 'prev' ? 'prev' : 'next', od = routeEnds(dir), other = routeEnds(dir === 'next' ? 'prev' : 'next'), fwd = dir === 'next';
    function has(o) { return !!o && !!(o.ends.length || o.named.length || o.resting.count); }
    if (!has(od) && !has(other)) return;
    box.appendChild(h.head('Open ends', 'open'));
    box.appendChild(el('div', { 'class': 'row wrap', role: 'group', 'aria-label': 'Which way to look from ' + routeName(d.ref) }, [['next', 'Where it went ▶'], ['prev', '◀ Where it came from']].map(function (x) {
      return el('button', { type: 'button', 'data-dir': x[0], 'aria-pressed': dir === x[0] ? 'true' : 'false', text: x[1], onclick: function () { state.openDir = x[0]; findingsFor = null; updateFindings(); } });
    })));
    var total = od.ends.reduce(function (s, e) { return s + (e.amount || 0); }, 0), unchecked = od.ends.filter(function (e) { return e.kind === 'unchecked'; }).length;
    if (od.ends.length) {
      box.appendChild(el('p', { 'class': 'hint', text: fwd
        ? plural(od.ends.length, 'branch', 'branches') + ' from ' + routeName(d.ref) + ' could be followed further' + (total ? ' (' + S.fmtBtc(total) + ' BTC in the outputs)' : '') + ': ' + (unchecked ? plural(unchecked, 'output') + ' never looked up to see whether it was spent' : '')
          + (unchecked && od.ends.length > unchecked ? ', ' : '') + (od.ends.length > unchecked ? plural(od.ends.length - unchecked, 'spender') + ' not loaded' : '') + '.'
        : plural(od.ends.length, 'input') + ' behind ' + routeName(d.ref) + ' whose funding transaction is not loaded' + (total ? ' (' + S.fmtBtc(total) + ' BTC)' : '') + '.' }));
      od.ends.slice(0, 8).forEach(function (e) {
        var left = el('span', { 'class': 'rowtext' }, [e.address ? el('span', { 'class': 'mono', text: S.shortId(e.address, 8) }) : 'spender not loaded',
          el('small', { text: (fwd ? (e.kind === 'unchecked' ? 'output of tx ' : 'a spender of tx ') : 'funded by tx ') + S.shortId(e.next, 5) + ' · ' + plural(e.depth, 'transaction') + ' from the reference' })]);
        box.appendChild(h.row(left, e.amount == null ? '' : S.fmtBtc(e.amount) + ' BTC', fwd ? 'Show the route from the reference to this output' : 'Show the route from this wallet to the reference', function () {
          if (fwd) showRoute(d.ref, e.id || ID.tx(e.next)); else showRoute(e.id, d.ref);
        }, undefined, undefined, [e.id || ID.tx(e.next)], '#8fd3ff'));
      });
      if (od.ends.length > 8) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (od.ends.length - 8) + ' more' }));
      box.appendChild(el('div', { 'class': 'insp-actions' }, [el('button', { type: 'button', 'class': 'primary', 'data-act': 'continue', text: 'Continue from these ' + od.ends.length + (fwd ? ' ▶▶' : ' ◀◀'),
        title: 'Auto-expand from them with the settings under Auto-expand (hops, limits, stop at labelled wallets). What it finds is shown in the trace.', onclick: function () { expandOpenEnds(od); } })]));
    } else box.appendChild(el('p', { 'class': 'hint', text: 'Nothing is left open ' + (fwd ? 'after ' : 'behind ') + routeName(d.ref) + ' in what is loaded.' }));
    var names = new Map();
    od.named.forEach(function (n) { var x = names.get(n.label) || { count: 0, sats: 0 }; x.count++; x.sats += n.amount || 0; names.set(n.label, x); });
    if (names.size) box.appendChild(el('p', { 'class': 'hint', text: 'Branches that ended at a named wallet: ' + Array.from(names.keys()).slice(0, 6).map(function (k) { return k + ' (' + S.fmtBtc(names.get(k).sats) + ' BTC)'; }).join(', ') + (names.size > 6 ? ', …' : '') + '.' }));
    if (fwd && od.resting.count) box.appendChild(el('p', { 'class': 'hint', text: S.fmtBtc(od.resting.sats) + ' BTC sits unspent in ' + plural(od.resting.count, 'output') + '.' }));
    box.appendChild(el('p', { 'class': 'hint', text: 'Only what is loaded is followed: a wallet with no route may still be connected beyond these.' }));
  }

  /**
   * Follow the open ends further with Auto-expand's settings. In the trace the way from the reference to each is shown first and then what it loads
   * (Ctrl+Z takes each back); the first level only goes along the outputs that were open, not every output of those transactions.
   */
  function expandOpenEnds(od) {
    var g = state.graph, o = Object.assign({}, state.auto), dir = od.dir, sopts = successorOpts(o), d = routeData(), starts = [], seen = {};
    od.ends.forEach(function (e) { if (e.next && !seen[e.next]) { seen[e.next] = true; starts.push(e.next); } });
    if (!starts.length || !d.ref) { toast('Nothing to continue from.'); return Promise.resolve(false); }
    var stepsFor = RT.endsSuccessors(g, od.ends, dir, sopts);
    var walk = null, routes = [];
    if (traceOn()) {
      od.ends.forEach(function (e) {
        var r = dir === 'next' ? RT.find(d.idx, d.ref, e.id || ID.tx(e.next), { hub: routeHub }) : RT.find(d.idx, e.id || ID.tx(e.next), d.ref, { hub: routeHub });
        if (r) routes.push(r);
      });
    }
    return run('Continue from ' + plural(od.ends.length, 'open end'), function () {
      var ex = state.explorer;
      return ex.walk(starts, { dir: dir, hops: o.hops, maxTx: o.maxTx, successors: function (txid, level) { return stepsFor(txid, level); } }).then(function (w) {
        walk = w;
        return { added: w.added || 0, addedEdges: 0, requests: w.requests || 0, truncated: !!w.truncated, errors: w.errors || [], failed: w.failed };
      });
    }, { maxRequests: o.maxReq }).then(function (r) {
      if (!r || !walk) return false;
      var steps = (walk.asked || []).map(function (a) { return { txid: a.txid, level: a.level, res: stepsFor(a.txid, a.level) }; }), msg = autoMessage(walk, steps, dir, o), shownNow = 0;
      if (traceOn()) {
        var before = state.trace.shown.size;
        traceRevealRoutes(routes);                                                  // the way from the reference to each start, so what it loaded has a parent on screen
        var rev = traceRevealWalk(ID.tx(starts[0]), dir, walk, steps);
        if (rev.length) { traceRecord({ type: 'reveal', ids: rev.slice(), unfolded: rev.unfolded }); traceChanged(rev, false); }
        shownNow = state.trace.shown.size - before;
        msg += ' ' + plural(shownNow, 'vertex', 'vertices') + ' shown (Ctrl+Z takes them back).';
      } else if (state.focusOn && walk.loadedNew) {
        state.focusOn = false; $('focusOn').checked = false; savePrefs(); afterGraphChange({ fit: true });
        msg += ' The Focus view was switched off so the whole path shows.';
      }
      findingsFor = null; updateFindings();
      toast(msg, !!(r.errors || []).filter(function (e) { return !/request cap/.test(e); }).length);
      return walk.loadedNew > 0 || shownNow > 0;
    });
  }

  // ---- assistant: the evidence for an AI assistant, an optional model on this computer, and a check of what it answers ----------------------
  var DEFAULT_ENDPOINT = 'http://127.0.0.1:11434/v1';
  function cleanAssist(a) {
    a = a && typeof a === 'object' ? a : {};
    return { endpoint: typeof a.endpoint === 'string' && a.endpoint ? a.endpoint.slice(0, 300) : DEFAULT_ENDPOINT,
             model: typeof a.model === 'string' ? a.model.replace(/[^\w.:\/@+\-]/g, '').slice(0, 100) : '', rows: num(a.rows, 5, 400, 60), actions: a.actions === true };
  }
  var ai = { busy: null, focus: null, log: [], models: [] };                                         // busy: the controller of a question in flight; log: the questions asked since the page opened (memory only)
  function assistKnown(a) {
    var k = KNOWN[a]; if (!k) return null;
    var c = LB.claimsOf(k)[0] || {}, m = packMeta()[k.pack] || {};                          // the first claim, and what its list says about itself
    return { label: k.label, category: k.category, source: k.pack || k.source || 'built-in list', sanctions: k.sanctions === true, alsoListedAs: k.alt || [], listsDisagree: (TG.disagreement(LB.claimsOf(k)) || {}).text || '',
             licence: m.licence || '', attribution: m.attribution || '', asOf: c.asOf || m.asOf || '', url: k.url || m.sourceUrl || '' };
  }
  /** What to call a signing group in the timing block: the tags and labels of its wallets (the relay peers are left out of it). */
  function timingLabelIn(graph) {
    return function (key, g) {
      var names = [];
      (g.cluster ? g.cluster.addrs : [key]).forEach(function (id) { var n = graph.nodes.get(id); if (n && (n.label || n.tag)) names.push(((n.tag || '') + ' ' + (n.label || '')).trim()); });
      return names.slice(0, 2).join(' / ');
    };
  }
  function timingLabel(key, g) { return timingLabelIn(state.graph)(key, g); }
  /** The tags of a group's wallets: a group of VICTIM only is not an actor, and the timing block leaves it out. */
  function timingRole(key, g) {
    var tags = [];
    (g.cluster ? g.cluster.addrs : [key]).forEach(function (id) { var n = state.graph.nodes.get(id); if (n && n.tag && tags.indexOf(n.tag) < 0) tags.push(n.tag); });
    return tags.join(' ');
  }
  /** For each transaction, the starting points of the trail whose coins reached it (stopping at service wallets): the cases of a canvas that holds several. null with no starting point. */
  function timingTrails() {
    var d = routeData(), m = new Map();
    if (!d.idx || !d.starts || !d.starts.length) return null;
    d.starts.forEach(function (s) { RT.reach(d.idx, s, routeHub, RT.MAX_TXS).forEach(function (t) { var l = m.get(t); if (!l) m.set(t, l = []); if (l.indexOf(s) < 0) l.push(s); }); });
    return m;
  }
  function assistSummary() { return AS.summary(state.graph, analysis(), { generated: new Date().toISOString(), title: LB.cleanText($('reportTitle').value, 120), known: assistKnown, trace: routeTraceData(),
                                                                            timing: HoplineTiming.build(state.graph, analysis(), { label: timingLabel, role: timingRole, trails: timingTrails() }) }); }

  /** The prompt for the chosen task, or null (with a message) when it cannot be made. */
  function assistPrompt() {
    if (!state.graph.nodes.size) { toast('Nothing is loaded yet.', true); return null; }
    var task = $('aiTask').value, focus = null, question = '', more = '';
    if (task === 'ask') {
      question = AS.cleanQuestion($('aiQuestion').value);
      if (!question) { toast('Type your question first.', true); $('aiQuestion').focus(); return null; }
      var chosen = Array.from(state.selected).map(plainId);                                  // the first few selected, then whatever the question names that is loaded
      focus = AS.focusMany(state.graph, analysis(), chosen.slice(0, ASK_SELECTED).concat(AS.questionRefs(question)), { known: assistKnown });
      if (chosen.length > ASK_SELECTED) more = ' Only the first ' + ASK_SELECTED + ' of the ' + chosen.length + ' selected are described in full.';
    }
    if (task === 'explain') {
      var sel = Array.from(state.selected)[0];
      if (!sel) { toast('Select a transaction or a wallet first: that is what the assistant is asked to explain.', true); return null; }
      focus = AS.focus(state.graph, analysis(), plainId(sel), { known: assistKnown });
      if (!focus) { toast('Select a transaction or a wallet: that is what the assistant can be asked to explain.', true); return null; }
    }
    var p;
    try { p = AS.prompt(assistSummary(), task, { maxRows: state.assist.rows, focus: focus, question: question, actions: state.assist.actions }); } catch (e) { toast(e.message, true); return null; }
    ai.focus = focus;
    $('aiSize').textContent = 'About ' + p.tokens.toLocaleString() + ' tokens: ' + plural(p.shown.patterns, 'pattern row') + ', ' + plural(p.shown.peelChains, 'peel chain') + ', ' + plural(p.shown.clusters, 'cluster') + ', ' + plural(p.shown.wallets, 'noted wallet')
      + (p.shown.focus != null ? ', ' + plural(p.shown.focus, 'item') + ' described in full' : '') + (p.shown.timing != null ? ', ' + plural(p.shown.timing, 'timing row') + ' (first-seen times, pairs, habits)' : '') + '.' + more
      + (p.tokens > 3500 ? ' That is more than many local models read by default: lower the pattern rows, or raise the context window of the model.' : '');
    return p;
  }

  function aiNoteSet(text, bad) { var n = $('aiNote'); n.textContent = text; n.className = 'hint' + (bad ? ' bad' : ''); }
  function syncAssistUi() {
    var ep = AS.localEndpoint(state.assist.endpoint);
    $('aiActions').checked = !!state.assist.actions;                                    // the next-steps task exists only while the model may propose actions
    $('aiTaskNext').hidden = !state.assist.actions; $('aiTaskNext').disabled = !state.assist.actions;
    if (!state.assist.actions && $('aiTask').value === 'next') $('aiTask').value = 'triage';
    $('aiAskBox').hidden = $('aiTask').value !== 'ask'; syncQuestion(); syncModelPick();
    if (document.activeElement !== $('aiEndpoint')) $('aiEndpoint').value = state.assist.endpoint;
    if (document.activeElement !== $('aiModel')) $('aiModel').value = state.assist.model;
    if (document.activeElement !== $('aiRows')) $('aiRows').value = state.assist.rows;
    $('aiRowsOut').textContent = state.assist.rows;
    $('aiEndpoint').setAttribute('aria-invalid', ep.ok ? 'false' : 'true'); $('aiEndpoint').title = ep.ok ? '' : ep.error;
    $('aiAsk').textContent = ai.busy ? 'Cancel' : 'Ask the local model';
    $('aiAsk').disabled = !ai.busy && (!ep.ok || !state.assist.model);
    $('aiAsk').title = ai.busy ? 'Stop waiting for the model' : !ep.ok ? ep.error : !state.assist.model ? 'Name the model under Local model first' : 'Send the instructions and the evidence to the model on this computer';
    $('aiTest').disabled = !ep.ok;
  }

  function aiCopyPrompt() {
    var p = assistPrompt(); if (!p) return;
    copy(p.text, 'the prompt for an assistant (about ' + p.tokens.toLocaleString() + ' tokens)');
  }

  /** A failed request to the model, in words: it was stopped, it could not be reached, or the server said no. */
  function aiErrorText(e, base) {
    if (e && e.name === 'AbortError') return 'Stopped: no answer was received.';
    if (e && e.name === 'TypeError') return 'Could not reach the model at ' + base + '. Is the server running? If it is, the browser may have blocked the request: allow this page\'s address in the server (for Ollama, set OLLAMA_ORIGINS).';
    return e && e.message ? e.message : 'The question failed.';
  }

  function aiAsk() {
    if (ai.busy) { ai.busy.abort(); return; }                                              // while a question is out the button says Cancel
    var ep = AS.localEndpoint(state.assist.endpoint);
    if (!ep.ok) { toast(ep.error, true); return; }
    if (!state.assist.model) { toast('Name the model to ask (for example llama3.1).', true); return; }
    var p = assistPrompt(); if (!p) return;
    var refs = focusRefs(ai.focus);
    var req; try { req = AS.chatRequest({ base: state.assist.endpoint, model: state.assist.model, system: p.system, user: p.user }); } catch (e) { toast(e.message, true); return; }
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 10 * 60 * 1000), model = state.assist.model;
    req.init.signal = ctl.signal; ai.busy = ctl; syncAssistUi();
    aiNoteSet('Asking ' + model + '… (about ' + p.tokens.toLocaleString() + ' tokens; a local model can take a few minutes)');
    log('Asked the local model ' + model + ' (' + p.task + ', about ' + p.tokens + ' tokens). It stayed on this computer.');
    fetch(req.url, req.init).then(function (r) {
      return r.text().then(function (body) {
        if (!r.ok) throw new Error('The model server answered ' + r.status + ': ' + AS.plainText(body, 200));
        return { text: AS.parseChat(body), cut: AS.chatFinish(body).truncated };
      });
    }).then(function (a) {
      $('aiText').value = a.cut ? a.text + '\n\n[Cut off: the model stopped before it finished.]' : a.text;                  // the marker travels with the text if it is copied
      ai.answerBy = model;                                                                    // the model that wrote what is in the box: a note it suggests carries its name
      aiNoteSet('Written by ' + model + ' at ' + new Date().toISOString().slice(11, 16) + ' UTC. It is a draft by a model, not evidence.' + (a.cut ? ' ' + AS.CUT_OFF : ''), a.cut);
      aiCheckNow(); aiRemember(p, model, $('aiText').value, refs);
    }, function (e) {
      aiNoteSet(aiErrorText(e, ep.base), !(e && e.name === 'AbortError'));
    }).then(function () { clearTimeout(timer); ai.busy = null; syncAssistUi(); });
  }

  function aiTest() {
    var ep = AS.localEndpoint(state.assist.endpoint);
    if (!ep.ok) { toast(ep.error, true); return; }
    aiNoteSet('Asking ' + ep.base + ' which models it has…');
    fetch(ep.base + '/models').then(function (r) {
      return r.text().then(function (body) {
        if (!r.ok) throw new Error('The server answered ' + r.status + '.');
        var d; try { d = JSON.parse(body); } catch (e) { throw new Error('The server did not send a list of models.'); }
        var names = (Array.isArray(d.data) ? d.data : Array.isArray(d.models) ? d.models : []).map(function (m) { return m && (m.id || m.name); }).filter(function (x) { return typeof x === 'string'; }).map(function (x) { return AS.plainText(x, 80); });
        aiModelOffer(names);
        if (!names.length) return aiNoteSet('Connected to ' + ep.base + ', but it lists no models.', true);
        var filled = !state.assist.model && ai.models.length === 1;                      // an empty box and one model to choose: no need to ask
        if (filled) { state.assist.model = ai.models[0]; savePrefs(); syncAssistUi(); }
        var has = state.assist.model && names.indexOf(state.assist.model) >= 0;
        aiNoteSet('Connected. Models: ' + names.slice(0, 12).join(', ') + (names.length > 12 ? ' and ' + (names.length - 12) + ' more' : '') + '.' + (filled ? ' It is the only one, so it was filled in.' : '') + (state.assist.model && !has ? ' "' + state.assist.model + '" is not among them.' : ''), !!state.assist.model && !has);
      });
    }).catch(function (e) { aiModelOffer([]); aiNoteSet(aiErrorText(e, ep.base), true); });
  }

  /**
   * The models a server listed, as a drop-down under the Model box (which stays a text box: the server may be down, and a name may be one the list does not show). Offered only after a
   * successful Test connection, and taken away when a test fails or the address changes, since the list belongs to one server. A name Hopline could not send as it is is not offered.
   */
  function aiModelOffer(names) {
    ai.models = (names || []).filter(function (n) { return n && cleanAssist({ model: n }).model === n; });
    var sel = $('aiModelPick'); sel.textContent = '';
    $('aiModelPickBox').hidden = !ai.models.length;
    if (!ai.models.length) return;
    sel.appendChild(el('option', { value: '', text: ai.models.length === 1 ? 'Pick the model…' : 'Pick one of the ' + ai.models.length + ' models…' }));
    ai.models.forEach(function (n) { sel.appendChild(el('option', { value: n, text: n })); });
    syncModelPick();
  }
  /** The drop-down shows the model in the box when the server has it, and nothing chosen when the box holds something else. */
  function syncModelPick() { var sel = $('aiModelPick'); if (sel && ai.models.length) sel.value = ai.models.indexOf(state.assist.model) >= 0 ? state.assist.model : ''; }

  /** Compare every id in the answer box with the evidence and say which ones are not there. The text is shown as text only. */
  function aiCheckNow() {
    aiActionsNow(true);
    var text = $('aiText').value, box = $('aiResult'); box.textContent = '';
    if (!text.trim()) { box.appendChild(el('p', { 'class': 'hint', text: 'Paste an answer, or ask the model, then check the ids it cites.' })); return; }
    var r = AS.checkCitations(text, AS.idSets(assistSummary(), state.graph, ai.focus));
    var nTx = r.cited.txids.length, nAd = r.cited.addresses.length, bad = r.unknown.txids.length + r.unknown.addresses.length;
    if (bad) box.appendChild(el('p', { 'class': 'hint bad', text: plural(bad, 'id') + (bad === 1 ? ' is' : ' are') + ' NOT in this workspace: a model made up or garbled ' + (bad === 1 ? 'it' : 'them') + '. Do not use what is said about ' + (bad === 1 ? 'it' : 'them') + '.'
                                                                      + (r.near.length ? ' ' + (r.near.length === bad ? (bad === 1 ? 'It looks' : 'They look') + ' like a copy slip, not an invented id' : r.near.length + ' of them look like a copy slip') + ': the id in the workspace that each is closest to is listed under it. Check what the answer says against that id before using it.' : '') }));
    else if (r.ok && nTx + nAd + r.abbreviated.length) box.appendChild(el('p', { 'class': 'hint ok', text: 'Every id it cites is in the workspace: ' + plural(nTx, 'transaction id') + ', ' + plural(nAd, 'address', 'addresses') + '.' }));
    else if (r.ok) box.appendChild(el('p', { 'class': 'hint bad', text: 'It cites no transaction id or address, so there is nothing here to check: treat it as unsupported.' }));
    r.unknown.txids.concat(r.unknown.addresses).slice(0, 20).forEach(function (id) {
      box.appendChild(idRow(id, 'the id that is not in the workspace'));
      var nr = r.near.filter(function (x) { return x.id === id; })[0];
      if (!nr) return;
      box.appendChild(el('p', { 'class': 'hint', 'data-near': '1', text: 'It is ' + nr.how + ' this id, which is ' + (nr.where === 'evidence' ? 'in the evidence' : 'loaded in the workspace') + ':' }));
      box.appendChild(idRow(nr.suggestion, 'the id it probably meant'));
    });
    r.abbreviated.forEach(function (x) {
      if (x.id) box.appendChild(el('p', { 'class': 'hint', text: 'Shortened id ' + x.text + ' matches one transaction.' }));
      else box.appendChild(el('p', { 'class': 'hint bad', text: 'Shortened id ' + x.text + ' matches no single transaction.' }));
    });
    r.uncited.slice(0, 5).forEach(function (u) { box.appendChild(el('p', { 'class': 'hint', text: 'States an amount without citing an id: "' + u + '"' })); });
    var shown = r.cited.txids.map(function (c) { return { id: 'tx:' + c.id, where: c.where, text: S.shortId(c.id, 8) }; }).concat(r.cited.addresses.map(function (c) { return { id: 'addr:' + c.id, where: c.where, text: S.shortId(c.id, 8) }; }));
    if (shown.length) box.appendChild(el('span', { 'class': 'lbl', text: 'Cited (click to find it)' }));
    shown.slice(0, 30).forEach(function (c) {
      box.appendChild(el('button', { type: 'button', 'class': 'linkrow', title: 'Select it and bring it into view', onclick: function () { findGo(c.id); } },
                         [el('span', { 'class': 'mono', text: c.text }), el('span', { 'class': 'amt', text: c.where === 'evidence' ? 'in the evidence' : 'loaded, not in the evidence' })]));
    });
    box.appendChild(el('p', { 'class': 'hint', text: 'A model\'s text is not evidence. Check each claim against the transactions before it goes into a report.' }));
  }

  // ---- text to read: the addresses and transaction ids in any pasted text ---------------------------------------------------------------
  // A ransom note, an e-mail or a log is pasted, and every address and transaction id in it is listed with its checksum result and what the canvas says about it. Nothing is looked up until
  // a row is pressed, and the text is never kept: not in the session, an export, a link or the report.
  var textScan = null;                                                                       // what the last reading found, in memory only
  /** The transactions that are selected (at most 5): a payment you are looking at is checked against the addresses in the text as well. */
  function textSelectedTxids() {
    var out = [];
    state.selected.forEach(function (id) { var n = state.graph.nodes.get(id); if (n && n.type === 'tx' && out.length < 5) out.push(n.txid); });
    return out;
  }
  function textRead() {
    var text = $('textIn').value;
    if (!text.trim()) { textScan = null; textRender(); toast('Paste some text first.', true); return; }
    textScan = TXT.scan(text); textRender();
  }
  function textClear() { $('textIn').value = ''; textScan = null; textRender(); }
  /** The graph or the selection changed: say again what is on the canvas, if there is something to say it about. */
  function textRefresh() { if (textScan && $('textSection') && $('textSection').open) textRender(); }
  /** One listed id or address: press it to bring it into view, or to add it when it is not on the canvas. */
  function textRow(i, rel) {
    var id = i.kind === 'tx' ? ID.tx(i.value) : ID.addr(i.value), here = rel.here[id], what = i.kind === 'tx' ? 'the transaction ID' : 'the address';
    if (!i.valid) {
      return el('div', { 'class': 'rowcopy' }, [el('p', { 'class': 'hint bad', text: S.shortId(i.as, 14) + ' does not check out (line ' + i.line + (i.count > 1 ? ', ' + i.count + ' times' : '') + '). ' + i.message }), copyBtn(i.as, 'what the text has')]);
    }
    var shown = !!here && findIsShown(id), status = shown ? 'on the canvas' : !here ? 'not loaded' : i.kind === 'tx' && !here.loaded ? 'known, not loaded' : 'loaded, not shown';
    var main = el('button', { type: 'button', 'class': 'linkrow', title: shown ? 'Select it and bring it into view' : here ? 'Bring it onto the canvas' : 'Add it to the canvas: it is looked up in the data source you chose',
                              onclick: function () { if (here) findGo(id); else openQuery(i.value); } },
                  [el('span', { 'class': 'mono', text: S.shortId(i.value, 10) }), el('span', { 'class': 'amt', text: status + ' · line ' + i.line + (i.count > 1 ? ' · ×' + i.count : '') })]);
    return el('div', { 'class': 'rowcopy' }, [main, copyBtn(i.value, what)]);
  }
  /** What a transaction does with the addresses in the text, in words. */
  function textRelation(r) {
    var box = el('div', { 'class': 'textrel' }), id = ID.tx(r.txid);
    box.appendChild(el('button', { type: 'button', 'class': 'linkrow', title: 'Select it and bring it into view', onclick: function () { findGo(id); } },
                       [el('span', { 'class': 'mono', text: S.shortId(r.txid, 10) }), el('span', { 'class': 'amt', text: (r.inText ? 'in the text' : 'selected') + (r.loaded ? '' : ' · not loaded') })]));
    r.pays.forEach(function (p) {
      box.appendChild(el('div', { 'class': 'rowcopy' }, [el('p', { 'class': 'hint ok', text: 'Pays ' + S.fmtBtc(p.sats) + ' BTC to ' + S.shortId(p.address, 8) + ' (output ' + p.outputs.join(', ') + ')' }), copyBtn(p.address, 'the address')]));
    });
    r.spends.forEach(function (p) {
      box.appendChild(el('div', { 'class': 'rowcopy' }, [el('p', { 'class': 'hint ok', text: 'Spends ' + S.fmtBtc(p.sats) + ' BTC from ' + S.shortId(p.address, 8) + ' (input ' + p.inputs.join(', ') + ')' }), copyBtn(p.address, 'the address')]));
    });
    if (!r.pays.length && !r.spends.length)
      box.appendChild(el('p', { 'class': 'hint' + (r.partial ? '' : ' bad'), text: r.partial
        ? 'None of the addresses in the text is among the inputs and outputs that are loaded here' + (r.loaded ? ' (only some of them are)' : ' (the transaction is not loaded: only what other transactions say of it is known)') + ', so this does not say that none of them is there.'
        : 'None of the addresses in the text is an input or an output of this transaction.' }));
    return box;
  }
  function textRender() {
    var box = $('textOut'), count = $('textCount'); box.textContent = '';
    if (!textScan) { count.textContent = ''; return; }
    var items = textScan.items, c = TXT.counts(items), parts = [];
    count.textContent = items.length ? '(' + items.length + ')' : '';
    if (c.addresses) parts.push(plural(c.addresses, 'address', 'addresses'));
    if (c.transactions) parts.push(plural(c.transactions, 'transaction ID'));
    var say = parts.length ? 'Found ' + parts.join(' and ') + '.' : 'No Bitcoin address or transaction ID in the text.';
    if (c.invalid) say += ' ' + plural(c.invalid, 'string') + (c.invalid === 1 ? ' looks' : ' look') + ' like an address but ' + (c.invalid === 1 ? 'does' : 'do') + ' not check out.';
    say += ' Read ' + fmtInt(textScan.chars) + ' characters' + (textScan.cutText ? ' (the text is longer than that: the rest was not read)' : '') + '.' + (textScan.cutItems ? ' ' + fmtInt(textScan.cutItems) + ' more were found than the list holds.' : '');
    box.appendChild(el('p', { 'class': 'hint', text: say }));
    if (!items.length) return;
    var rel = TXT.against(state.graph, items, textSelectedTxids()), shown = 0, LIMIT = TXT.MAX_SHOWN;
    function group(title, list) {
      if (!list.length) return;
      box.appendChild(el('span', { 'class': 'lbl', text: title + ' (' + list.length + ')' }));
      list.slice(0, LIMIT).forEach(function (i) { box.appendChild(textRow(i, rel)); shown++; });
      if (list.length > LIMIT) box.appendChild(el('p', { 'class': 'hint', text: (list.length - LIMIT) + ' more, not shown: copy the list to read them all.' }));
    }
    group('Addresses', items.filter(function (i) { return i.kind === 'addr' && i.valid; }));
    group('Transaction IDs', items.filter(function (i) { return i.kind === 'tx'; }));
    group('Look like addresses but do not check out', items.filter(function (i) { return i.kind === 'addr' && !i.valid; }));
    var todo = items.filter(function (i) { return i.valid && !rel.here[i.kind === 'tx' ? ID.tx(i.value) : ID.addr(i.value)]; }), row = el('div', { 'class': 'row wrap' });
    if (todo.length) row.appendChild(el('button', { type: 'button', id: 'btnTextAdd', title: 'Add them to the workspace, at most ' + ADD_MAX + ' at a time: each is looked up in the data source you chose',
                                                    onclick: function () { openQuery(todo.slice(0, ADD_MAX).map(function (i) { return i.value; }).join(' ')); } },
                                       [todo.length > ADD_MAX ? 'Add the first ' + ADD_MAX + ' of the ' + todo.length + ' that are not loaded' : todo.length === 1 ? 'Add the one that is not loaded' : 'Add the ' + todo.length + ' that are not loaded']));
    var addrs = items.filter(function (i) { return i.kind === 'addr' && i.valid; }).map(function (i) { return i.value; }), txs = items.filter(function (i) { return i.kind === 'tx'; }).map(function (i) { return i.value; });
    if (addrs.length) row.appendChild(el('button', { type: 'button', onclick: function () { copy(addrs.join(NL), 'the addresses'); } }, ['Copy the addresses']));
    if (txs.length) row.appendChild(el('button', { type: 'button', onclick: function () { copy(txs.join(NL), 'the transaction IDs'); } }, ['Copy the transaction IDs']));
    if (row.childNodes.length) box.appendChild(row);
    if (rel.relations.length) {
      box.appendChild(el('span', { 'class': 'lbl', text: 'Transactions against the addresses in the text' }));
      rel.relations.slice(0, 10).forEach(function (r) { box.appendChild(textRelation(r)); });
      box.appendChild(el('p', { 'class': 'hint', text: 'An address in a text is what its writer says. That a transaction pays it shows that money went there, not who wrote the text or who controls the address. Select a transaction on the canvas to see it here too.' }));
    }
  }

  // ---- actions the model proposes: a checklist under its answer. The model only proposes; nothing runs until a person presses Apply -------------------
  var AI_RING_MS = 8000, aiRingTimer = null;
  ai.acts = []; ai.appliedFor = ''; ai.applied = new Set(); ai.res = null; ai.answerBy = '';                   // the rows now shown, which (by place in the block) were applied for this answer, and what the check of that answer found
  function aiVid(x) { return /^[0-9a-f]{64}$/i.test(x) ? ID.tx(String(x).toLowerCase()) : ID.addr(x); }
  /** What the validator needs: the ids the evidence names and the workspace holds, what is loaded, and the signing group of a vertex. */
  function aiActionsCtx() {
    var sets = AS.idSets(assistSummary(), state.graph, ai.focus), an = analysis();
    return { evidence: sets.evidence, workspace: sets.workspace, loaded: function (id) { return state.graph.nodes.has(aiVid(id)); }, needsLoad: function (id) { return needsLoad(aiVid(id)); },
             groupOf: function (id) { return HoplineTiming.groupOf(state.graph, an, aiVid(id)); } };
  }
  /** A vertex is hidden when the canvas does not draw it: in a trace it is not among the vertices shown, elsewhere it is in the hidden set. */
  function aiIsHidden(id) { return traceOn() ? !state.trace.shown.has(id) : state.hidden.has(id); }
  /** After a hide, an Undo or a Redo: the rows that hide vertices say what the canvas says now. */
  function aiHideRowsNow() { if (ai.acts && ai.acts.some(function (e) { return e.a.action === 'hide'; })) aiActionsNow(); }
  function aiCompareOf(a) { var k = cmpKey(a.groups.map(aiVid)); return cmps.filter(function (c) { return cmpKey(c.ids) === k; })[0] || null; }
  /** A comparison counts as applied while it is in the list; a load or a follow once it ran; a selection and a ring can be pressed again. */
  function aiIsApplied(e) {
    if (e.a.action === 'compare') return !!aiCompareOf(e.a);
    if (e.a.action === 'hide') return e.a.ids.map(aiVid).filter(function (id) { return state.graph.nodes.has(id); }).every(aiIsHidden);
    return (e.a.action === 'load' || e.a.action === 'follow' || e.a.action === 'suggest') && ai.applied.has(e.a.n);
  }
  /** Run one proposed action as an ordinary canvas action; resolves to true when it ran. A load or a follow is a load like any other: the data source you chose, the request limit, Undo load. */
  function aiRunAction(a) {
    var gone = function () { toast('That is not on the canvas any more.', true); return Promise.resolve(false); };
    if (a.action === 'select' || a.action === 'ring') {
      var ids = a.ids.map(aiVid).filter(function (id) { return state.graph.nodes.has(id); });
      if (!ids.length) return gone();
      if (a.action === 'select') { selectIds(ids, 'vertices the assistant named'); return Promise.resolve(true); }
      renderer.ensureVisible(ids); clearTimeout(aiRingTimer); renderer.setPreview(ids, null);
      aiRingTimer = setTimeout(function () { if (renderer) renderer.setPreview(null); }, AI_RING_MS);
      toast(hlOnScreen(ids) + ' of ' + ids.length + ' ringed on the canvas for a few seconds.');
      return Promise.resolve(true);
    }
    if (a.action === 'load') {
      var lid = aiVid(a.id);
      if (!needsLoad(lid)) { toast('Already loaded.'); return Promise.resolve(true); }
      return navigate(lid).then(function (ok) { return ok !== false && state.graph.nodes.has(lid); });
    }
    if (a.action === 'follow') {
      var fid = aiVid(a.id);
      if (!state.graph.nodes.has(fid)) return gone();
      if (a.hops > 1) return Promise.resolve(autoExpand(fid, { dir: a.direction === 'forward' ? 'next' : 'prev', hops: a.hops })).then(function (r) { return !!r; });          // several steps: the same walk as Follow further, under its limits
      return Promise.resolve(expandNode(fid, a.direction)).then(function (r) { return !!r; });
    }
    if (a.action === 'hide') {
      var hids = a.ids.map(aiVid).filter(function (id) { return state.graph.nodes.has(id); });
      if (!hids.length) return gone();
      var k = hideIds(hids);
      if (!k) { toast('Nothing was hidden: they are already hidden or not on screen, they are the focused vertex, or they are all that is left on screen.', true); return Promise.resolve(false); }
      toast('Hid ' + plural(k, 'vertex', 'vertices') + '. They stay loaded and are not in a report; Undo (Ctrl+Z, or the arrow in the selection bar) brings them back.');
      return Promise.resolve(true);
    }
    if (a.action === 'suggest') {
      var sid = aiVid(a.id);
      if (!state.graph.nodes.has(sid)) return gone();
      if (!state.graph.suggestNote(sid, a.proposed, M.llmMark(ai.answerBy), Math.floor(Date.now() / 1000))) return gone();
      refresh(); scheduleSave(); if (state.selected.has(sid)) showInspector();
      toast('A note the model proposed is on ' + (/^tx:/.test(sid) ? 'the transaction' : 'the wallet') + ', marked as the model\'s. Keep it or discard it in the details or here.');
      return Promise.resolve(true);
    }
    if (a.action === 'compare') {
      var two = a.groups.map(aiVid), an = analysis(), k0 = HoplineTiming.groupOf(state.graph, an, two[0]), k1 = HoplineTiming.groupOf(state.graph, an, two[1]);
      if (!k0 || !k1 || k0 === k1) { toast('Those two are not in two different signing groups any more.', true); return Promise.resolve(false); }
      if (!aiCompareOf(a)) cmps.push({ ids: two });
      updateFindings();
      return Promise.resolve(true);
    }
    return Promise.resolve(false);
  }
  function aiApplyRow(e) {
    if (aiIsApplied(e)) return Promise.resolve(true);
    if (state.busy) { toast('Busy: wait for the current action or cancel it.', true); return Promise.resolve(false); }
    log('Assistant suggested: ' + e.a.text + ' (you applied it).');
    return aiRunAction(e.a).then(function (ok) {
      if (ok) { ai.applied.add(e.a.n); aiActionsNow(); return true; }
      log('Assistant suggested: ' + e.a.text + ' (it could not run).', true);          // the row stays, with its reason in the message above and a note here, so it can be pressed again
      if (e.row) { var old = e.row.querySelector('[data-failed]'); if (old) old.remove(); e.row.appendChild(el('p', { 'class': 'hint bad', 'data-failed': '1', text: 'It could not run: the message above says why. The row stays, so you can press it again.' })); }
      return false;
    });
  }
  /** Every row not yet applied, one after the other; it stops at the first that cannot run. */
  function aiApplyAll() {
    var todo = ai.acts.filter(function (e) { return !aiIsApplied(e); }), done = 0;
    (function next(i) {
      if (i >= todo.length) return;                                                          // each load said what it did, with its own Undo; a last message here would hide that
      aiApplyRow(todo[i]).then(function (ok) {
        if (ok) { done++; next(i + 1); } else toast('Stopped at: ' + todo[i].a.text + '. ' + done + ' of ' + todo.length + ' applied.', true);
      });
    })(0);
  }
  /** The note a model proposed, apart from Hopline's words, and (once applied) what became of it: still a suggestion on the vertex, kept as your note, or discarded. */
  function aiSuggestRow(row, a, done) {
    row.appendChild(el('div', { 'class': 'hint' }, ['The model\'s proposed note:']));
    row.appendChild(el('div', { 'class': 'sugtext', 'data-proposed': '1', text: a.proposed }));
    var n = state.graph.nodes.get(aiVid(a.id));
    if (!done) { row.appendChild(el('div', { 'class': 'hint', text: 'Apply puts it on the vertex as a suggestion marked as the model\'s. It is not your note until you keep it.' })); return; }
    if (n && n.suggestion && n.suggestion.text === a.proposed) {
      row.appendChild(el('div', { 'class': 'hint', 'data-state': 'suggested', text: 'On the vertex as a suggestion, apart from your note.' }));
      row.appendChild(el('div', { 'class': 'insp-actions' }, [el('button', { type: 'button', 'data-keep': '1', text: 'Keep as my note', onclick: function () { keepSuggestion(n.id); } }),
                                                              el('button', { type: 'button', 'data-drop': '1', text: 'Discard', onclick: function () { dropSuggestion(n.id); } })]));
    } else row.appendChild(el('div', { 'class': 'hint', 'data-state': n && n.note && n.note.indexOf(a.proposed) >= 0 ? 'kept' : 'dropped', text: n && n.note && n.note.indexOf(a.proposed) >= 0 ? 'Kept as your note, with the mark of the model beside it.' : 'No longer a suggestion: it was discarded or replaced.' }));
  }
  function aiActionRow(e) {
    var a = e.a, done = aiIsApplied(e), row = el('div', { 'class': 'actrow', 'data-n': String(a.n) });
    row.appendChild(el('div', { 'class': 'acttext', text: a.text + (a.idsLeftOut ? ' — ' + (a.idsLeftOut === 1 ? '1 id was' : a.idsLeftOut + ' ids were') + ' left out (not loaded, or not in the workspace)' : '') }));
    if (a.note) row.appendChild(el('div', { 'class': 'hint', 'data-note': '1', text: a.note }));                // Hopline's own words, e.g. that a load asked for something already loaded
    row.appendChild(el('div', { 'class': 'hint', text: 'The model says: ' + a.why }));
    if (a.action === 'follow' && a.hops > 1) row.appendChild(el('div', { 'class': 'hint', 'data-deep': '1', text: 'Asks ' + (state.client ? hostOf(state.client.base) : 'the data source') + ' at each of up to ' + a.hops + ' steps, the same walk as Follow further: it stops at ' + plural(state.auto.maxReq, 'request') + ' (the limit set there) and, as set there, at a named wallet or a mix; Undo load takes it back. It can switch the Focus view off so the whole path shows.' }));
    else if (a.action === 'load' || a.action === 'follow') row.appendChild(el('div', { 'class': 'hint', text: 'Asks ' + (state.client ? hostOf(state.client.base) : 'the data source') + ', like any load; it counts against the request limit and Undo load takes it back.' }));
    if (a.action === 'hide') row.appendChild(el('div', { 'class': 'hint', 'data-hide': '1', text: 'Hidden vertices are not drawn and are not in a report; they stay loaded and nothing is deleted. Undo (Ctrl+Z, or the arrow in the selection bar) brings them back.' }));
    row.appendChild(el('div', { 'class': 'insp-actions' }, [el('button', { type: 'button', text: done ? 'Applied' : 'Apply', disabled: done ? 'disabled' : null, onclick: function () { aiApplyRow(e); } })]));
    if (a.action === 'suggest') aiSuggestRow(row, a, done);
    if (a.action === 'compare' && done) { var c = aiCompareOf(a); if (c) row.appendChild(cmpCard(c, cmpResult(c))); }
    e.row = row;
    return row;
  }
  /**
   * The checklist for the answer in the box: one row per action, with the sentence Hopline made, the model's reason apart, and Apply. Only with the setting on.
   * The answer is checked when it changes or when Check ids is pressed (fresh); after an action ran the same result is drawn again, so a load that is now loaded shows "Applied" instead of dropping out as "already loaded".
   */
  function aiActionsNow(fresh) {
    var box = $('aiActionsBox'), text = $('aiText').value;
    box.textContent = ''; ai.acts = [];
    if (!state.assist.actions || !text.trim()) { box.hidden = true; return; }
    if (ai.appliedFor !== text) { ai.appliedFor = text; ai.applied = new Set(); fresh = true; }
    if (fresh || !ai.res) ai.res = AS.validateActions(AS.parseActions(text), aiActionsCtx());
    var res = ai.res;
    box.hidden = false;
    if (!res.found) { box.appendChild(el('p', { 'class': 'hint', text: 'No block of actions in this answer.' })); return; }
    box.appendChild(el('span', { 'class': 'lbl', text: 'Proposed actions' + (res.actions.length ? ' (' + res.actions.length + ')' : '') }));
    box.appendChild(el('p', { 'class': 'hint', text: 'The model only proposes. Nothing runs until you press Apply. Each line is written by Hopline from the action; the reason is the model\'s own words, not evidence.' }));
    if (res.error) box.appendChild(el('p', { 'class': 'hint bad', text: res.error }));
    res.actions.forEach(function (a) { ai.acts.push({ a: a }); });
    var pending = ai.acts.filter(function (e) { return !aiIsApplied(e); }), asks = pending.filter(function (e) { return e.a.action === 'load' || e.a.action === 'follow'; }).length;
    var deep = pending.filter(function (e) { return e.a.action === 'follow' && e.a.hops > 1; }).length;
    if (pending.length > 1) {
      box.appendChild(el('div', { 'class': 'insp-actions' }, [el('button', { type: 'button', 'data-all': '1', text: 'Apply all ' + pending.length, title: 'Run the rows one after the other; it stops at the first that cannot run', onclick: aiApplyAll })]));
      box.appendChild(el('p', { 'class': 'hint', 'data-cost': '1', text: asks ? asks + (asks === 1 ? ' of them asks ' : ' of them ask ') + (state.client ? hostOf(state.client.base) : 'the data source') + ': at least ' + plural(asks, 'request') + ' in all (each load has its own limit of ' + state.capReq + ' requests and its own Undo load)' + (deep ? '; ' + (deep === 1 ? 'the one that follows' : 'the ' + deep + ' that follow') + ' several steps may use up to ' + plural(state.auto.maxReq, 'request') + ' each (the limit under Follow further)' : '') + '.'
                                                              : 'None of them asks the network.' }));
    }
    ai.acts.forEach(function (e) { box.appendChild(aiActionRow(e)); });
    if (res.dropped.length) {
      box.appendChild(el('p', { 'class': 'hint', text: plural(res.dropped.length, 'proposal') + ' left out:' }));
      res.dropped.slice(0, 8).forEach(function (d) { box.appendChild(el('p', { 'class': 'hint', 'data-dropped': String(d.n), text: '#' + d.n + ': ' + d.reason })); });
    }
  }

  // ---- your own question: suggestions, a short memory of what was asked, and the way back to an earlier answer ----------------------------------------
  var ASK_SELECTED = 3, AI_LOG_MAX = 10;                                                  // selected vertices described in full, and questions remembered
  var ASK_SUGGEST = ['Which findings should I look at first, and why?', 'Which wallets in the evidence are named as a service or on a sanctions list?',
                     'What would make the strongest finding wrong?', 'Where do the open ends of the trace lead, and what is still missing?'];
  var suggestKey = '';
  function syncQuestion() { $('aiQuestionCount').textContent = $('aiQuestion').value.length + ' / ' + AS.MAX_QUESTION; }
  /** Questions to start from; the first ones are about what is selected. Drawn again only when the list changed, so a button being clicked is not replaced under the pointer. */
  function drawSuggestions() {
    var first = Array.from(state.selected)[0] || '', list = [];
    if (/^tx:/.test(first)) list.push('Where did the money in the selected transaction go next?', 'Explain the selected transaction, input by input and output by output.');
    else if (/^addr:/.test(first)) list.push('What does the selected wallet do, according to the evidence?', 'Which transactions connect the selected wallet to the rest of the evidence?');
    list = list.concat(ASK_SUGGEST).slice(0, 6);
    if (list.join('|') === suggestKey) return;
    suggestKey = list.join('|');
    var box = $('aiSuggest'); box.textContent = '';
    list.forEach(function (q) { box.appendChild(el('button', { type: 'button', text: q, onclick: function () { $('aiQuestion').value = q; syncQuestion(); $('aiQuestion').focus(); } })); });
  }
  function focusRefs(f) { return (Array.isArray(f) ? f : f ? [f] : []).map(function (x) { return x.id; }); }
  /** A question and its answer are kept in memory only (not in the saved session, an export or a report), so that an earlier answer can be brought back and checked again. */
  function aiRemember(p, who, text, refs) {
    if (p.task !== 'ask' || !p.question) return;
    ai.log.unshift({ q: p.question, a: text, who: who, at: new Date().toISOString().slice(11, 16), refs: refs || [] });
    if (ai.log.length > AI_LOG_MAX) ai.log.length = AI_LOG_MAX;
    aiDrawLog();
  }
  function aiDrawLog() {
    var box = $('aiHistoryList'); box.textContent = ''; $('aiHistory').hidden = !ai.log.length;
    ai.log.forEach(function (e, i) {
      box.appendChild(el('button', { type: 'button', 'class': 'linkrow', title: 'Bring this question and its answer back, and check its ids again', onclick: function () { aiRestore(i); } },
                         [el('span', { 'class': 'who', text: e.q.length > 80 ? e.q.slice(0, 79) + '…' : e.q }), el('span', { 'class': 'when', text: e.who + ' ' + e.at + ' UTC' })]));
    });
  }
  function aiRestore(i) {
    var e = ai.log[i]; if (!e) return;
    $('aiTask').value = 'ask'; $('aiQuestion').value = e.q; $('aiText').value = e.a; ai.answerBy = e.who;
    ai.focus = AS.focusMany(state.graph, analysis(), e.refs, { known: assistKnown });
    syncAssistUi(); drawSuggestions();
    aiNoteSet('Brought back: written by ' + e.who + ' at ' + e.at + ' UTC. It is a draft by a model, not evidence.');
    aiCheckNow();
  }

  function wireAssistant() {
    $('aiTask').addEventListener('change', function () { syncAssistUi(); if ($('aiTask').value === 'ask') drawSuggestions(); });
    $('aiQuestion').addEventListener('input', syncQuestion);
    $('aiQuestion').addEventListener('focus', drawSuggestions);
    $('aiQuestion').addEventListener('keydown', function (e) { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); if (!$('aiAsk').disabled) aiAsk(); } });
    $('aiSection').addEventListener('toggle', function () { if ($('aiSection').open && $('aiTask').value === 'ask') drawSuggestions(); });
    $('aiCopy').addEventListener('click', aiCopyPrompt);
    $('aiAsk').addEventListener('click', aiAsk);
    $('aiTest').addEventListener('click', aiTest);
    $('aiCheck').addEventListener('click', aiCheckNow);
    $('aiText').addEventListener('input', function () { ai.answerBy = ''; });                // words typed or pasted into the box are not known to be a model's: a suggestion from them says only LLM
    $('btnTextRead').addEventListener('click', textRead); $('btnTextClear').addEventListener('click', textClear);
    $('textSection').addEventListener('toggle', textRefresh);
    $('btnPeriodAdd').addEventListener('click', addPeriod); $('expandChipMark').addEventListener('click', markFromRange);
    ['periodLabel', 'periodFrom', 'periodTo'].forEach(function (id) { $(id).addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addPeriod(); } }); });
    $('aiActions').addEventListener('change', function () { state.assist.actions = this.checked; savePrefs(); syncAssistUi(); aiActionsNow(true); });
    $('aiCopyAnswer').addEventListener('click', function () { var t = $('aiText').value; if (t.trim()) copy(t, 'the answer'); else toast('There is no answer to copy.', true); });
    $('aiEndpoint').addEventListener('input', function () { state.assist.endpoint = this.value.slice(0, 300); savePrefs(); aiModelOffer([]); syncAssistUi(); });
    $('aiModelPick').addEventListener('change', function () { if (!this.value) return; state.assist.model = cleanAssist({ model: this.value }).model; savePrefs(); syncAssistUi(); });
    $('aiModel').addEventListener('input', function () { state.assist.model = cleanAssist({ model: this.value }).model; savePrefs(); syncAssistUi(); });
    $('aiRows').addEventListener('change', function () { state.assist.rows = num(this.value, 5, 400, 60); this.value = state.assist.rows; savePrefs(); syncAssistUi(); });
    $('aiRows').addEventListener('input', function () { $('aiRowsOut').textContent = this.value; });
    $('aiEndpoint').addEventListener('blur', function () { this.value = state.assist.endpoint; });
    $('aiModel').addEventListener('blur', function () { this.value = state.assist.model; });
  }

  /** The Analysis panel: what was found, as lists that select the vertices involved. */
  var findingsFor = null, findingsStamp = '';
  // ---- what was found, in one strip over the graph ----------------------------------------------------------------------
  var FIND_NAME = { coinjoin: 'COINJOIN?', consolidation: 'CONSOL', batch: 'BATCH', peel: 'PEEL', round: 'ROUND', swap: 'SWAP', omni: 'OMNI' };

  // ---- a finding under the pointer shows where it is, and a vertex under the pointer shows its findings -------------------------------------------------
  // Pointing at (or focusing) a chip or a row that stands for vertices rings them in the finding's colour and fades the rest of the graph until the pointer leaves, after a
  // moment so that sweeping across the chips does not flicker. Pointing at a vertex marks the chips and rows that count it. Both only look: nothing is selected, loaded,
  // shown or moved, and the tooltip says how many of the vertices are on screen. (Members folded into a group are not on screen one by one, so they are not counted.)
  var hlList = [], hlTimer = null, hlMarked = [], hlMarkedFor = null, lastChips = [];
  function hlOnScreen(ids) { var vis = renderer && renderer.data ? renderer.data.visible.nodes : null, k = 0; if (vis) ids.forEach(function (id) { if (vis.has(id)) k++; }); return k; }
  var previewNode = null;                                                              // the chip or row the preview on the graph stands for
  function previewOff() { clearTimeout(hlTimer); previewNode = null; if (renderer) renderer.setPreview(null); }
  /**
   * The element a preview stands for can leave the page while the pointer is on it (a list drawn again, as when a button in it selects things): its mouseleave never comes and the
   * ring and the fade would stay, looking like a selection that cannot be cleared. So the preview is taken off as soon as that element is gone, or neither under the pointer nor focused:
   * on every pointer move and key press, and whenever the details are drawn again.
   */
  function previewGuard() {
    if (previewNode && (!previewNode.isConnected || (!previewNode.matches(':hover') && document.activeElement !== previewNode))) previewOff();
  }
  document.addEventListener('mousemove', previewGuard, true);
  document.addEventListener('keydown', previewGuard, true);
  /** A chip or a row stands for vertices: `get()` says which ({ ids, color }), asked when the pointer arrives, so what it says is never out of date. */
  function previewFor(node, get) {
    var base = node.title || '';
    function enter() {
      if (!state.hoverPreview) return;
      var c = get(); if (!c || !c.ids || !c.ids.length) return;
      previewNode = node;
      var shown = hlOnScreen(c.ids);
      node.title = (base ? base + ' ' : '') + '(' + shown + ' of ' + c.ids.length + ' on screen)';
      clearTimeout(hlTimer);
      if (shown) hlTimer = setTimeout(function () { if (renderer) renderer.setPreview(c.ids, c.color); }, 90);
    }
    node.addEventListener('mouseenter', enter); node.addEventListener('focus', enter);
    node.addEventListener('mouseleave', previewOff); node.addEventListener('blur', previewOff);
  }
  /** A row (a button) that stands for `ids`: pointing at it previews them, and it is marked while one of them is under the pointer on the graph. */
  function lit(button, ids, color) {
    previewFor(button, function () { return { ids: ids, color: color }; });
    hlList.push({ el: button, ids: new Set(ids) });
  }
  /** The vertices a chip counts (some chips carry none of their own). */
  function chipIds(c) {
    if (c.ids && c.ids.length) return c.ids;
    var out = [];
    if (c.key === 'open') { var oe = routeEnds('next'); if (oe) oe.ends.forEach(function (e) { var id = e.id || (e.next ? ID.tx(e.next) : null); if (id && state.graph.nodes.has(id)) out.push(id); }); }
    else if (c.key === 'handoff') routeHandoffs().forEach(function (r) { if (r.id) out.push(r.id); if (r.txid) out.push(ID.tx(r.txid)); });
    return out;
  }
  /** The vertex under the pointer on the graph (or none): mark the chips and rows that count it, and unmark the ones marked before. */
  function markFindingsFor(id) {
    if (!state.hoverPreview) id = null;
    if (id === hlMarkedFor) return;
    hlMarkedFor = id;
    hlMarked.forEach(function (e) { e.classList.remove('hl'); }); hlMarked = [];
    if (!id) return;
    hlList = hlList.filter(function (r) { return r.el.isConnected; });
    hlList.forEach(function (r) { if (r.ids.has(id)) { r.el.classList.add('hl'); hlMarked.push(r.el); } });
    lastChips.forEach(function (c) {
      if (!c.set) c.set = new Set(chipIds(c));
      if (c.set.has(id)) { var b = $('findStrip').querySelector('[data-key="' + c.key + '"]'); if (b) { b.classList.add('hl'); hlMarked.push(b); } }
    });
  }
  // ---- where the money is now: the Findings group, and the check that settles the coins nobody asked about -------------------------------------------------
  var moneyMemo = { an: null, key: '', w: null };
  var tallyMemo = { an: null, t: null };
  /** How many of the loaded transactions on the canvas have the same combination of habits (version, locktime, sequence), in words, for the details of one transaction: " · the same on 12 of 120 loaded transactions". */
  function habitShareText(fpr) {
    var an = analysis(); if (!an) return '';
    if (tallyMemo.an !== an) { tallyMemo.an = an; tallyMemo.t = HoplineTiming.canvasTally(state.graph); }
    var t = tallyMemo.t; if (!t || t.n < 2) return '';
    var k = t.combo['v' + fpr.version + '|' + fpr.lock + '|seq:' + fpr.seqs] || 0;
    return ' \u00B7 the same combination on ' + k + ' of ' + t.n + ' loaded transactions on this canvas (' + Math.round(100 * k / t.n) + '%)';
  }
  /** For the money ledger: whether a transaction looks like a CoinJoin (several owners' coins mixed on purpose) or a service sweeping its deposit addresses (everyone's coins into one), so that no bracket is carried through it. */
  /** `an` is one analysis, or a list of them: the report asks the one of its own on-screen graph (where a big transaction can be only partly drawn, and then says nothing) and the full one. */
  function coinjoinTx(an) {
    var list = Array.isArray(an) ? an : [an];
    return function (txid) { return list.some(function (x) { var r = x && x.tx ? x.tx.get(ID.tx(txid)) : null; return !!(r && Array.isArray(r.flags) && r.flags.some(function (f) { return f.kind === 'coinjoin' || f.sweep === true; })); }); };
  }
  function flaggedSweep(an, txid) { return (Array.isArray(an) ? an : [an]).some(function (x) { var r = x && x.tx ? x.tx.get(ID.tx(txid)) : null; return !!(r && Array.isArray(r.flags) && r.flags.some(function (f) { return f.sweep === true; })); }); }
  function isSweepTx(txid) { return flaggedSweep(analysis(), txid); }
  function stoppedWords(count, sweeps) { return RP.stoppedWords(count, sweeps); }
  /** Where the money that reached the reference (the starting points of the trace, a THREAT wallet, the one chosen) is now (HoplineMoney.where), or null without a reference or without any money. Kept until the graph, the reference or the stop rule changes. */
  function moneyNow() {
    var an = analysis(), starts = routeStarts(), key = starts.join(',') + '|' + state.auto.stopLabel + '|' + (state.moneyRev || 0);
    if (moneyMemo.an !== an || moneyMemo.key !== key) { moneyMemo.an = an; moneyMemo.key = key; moneyMemo.w = starts.length && state.graph.nodes.size ? HoplineMoney.where(state.graph, starts, { stop: state.auto.stopLabel ? stopName : null, through: true, mix: coinjoinTx(an) }) : null; }
    var w = moneyMemo.w;
    return w && (w.received > 0 || w.coins > 0) ? w : null;
  }
  /** Changes when anything the group shows does. */
  function moneySig() {
    var w = moneyNow(); if (!w) return '';
    var read = 0; w.resting.rows.concat(w.unchecked.rows, w.beyond ? w.beyond.resting.rows.concat(w.beyond.unchecked.rows) : []).forEach(function (r) { if (r.readAt != null && r.readAt > read) read = r.readAt; });         // asking again changes when it was read, and nothing else
    var b = w.beyond, past = b ? [b.trail, b.txs, b.resting.lo, b.resting.hi, b.resting.count, b.unchecked.lo, b.unchecked.hi, b.unchecked.count, b.movedOn.lo, b.movedOn.hi, b.named.lo, b.named.hi, b.stopped.count, b.fees.lo, b.fees.hi].join(';') : '';
    return [w.received, w.resting.sats, w.resting.count, w.unchecked.sats, w.unchecked.count, w.movedOn.sats, w.named.sats, w.mixed.sats, w.gap.sats, w.fees, w.off, read, past].join(',');
  }
  /** What reading the spends changed, in words. */
  function moneyChange(a, b) {
    if (!a || !b) return '';
    return 'Resting now: ' + S.fmtBtc(b.resting.sats) + ' BTC (' + S.fmtBtc(a.resting.sats) + ' BTC before); not checked: ' + S.fmtBtc(b.unchecked.sats) + ' BTC; moved on: ' + S.fmtBtc(b.movedOn.sats) + ' BTC.';
  }
  /** Ask the server which outputs of these transactions are spent now (one request each) and show what that settles. */
  function readOpenEnds(txids, title) {
    if (!txids.length) return Promise.resolve(null);
    var before = moneyNow(), said = '';
    return run(title, function () {
      return state.explorer.readSpends(txids).then(function (r) { state.moneyRev = (state.moneyRev || 0) + 1; said = moneyChange(before, moneyNow()); return { added: 0, requests: r.read, errors: r.errors }; });
    }, { noUndo: true, note: function () { return said; } }).then(function (r) { updateFindings(); showInspector(); return r; });
  }
  function moneyBlock(box, u) {
    var w = moneyNow(); if (!w) return;
    var MN = HoplineMoney, names = w.refs.map(routeName).join(', ');
    function idsOf(rows) { var seen = {}, out = []; rows.forEach(function (r) { if (r.id && !seen[r.id]) { seen[r.id] = 1; out.push(r.id); } }); return out; }
    function btc(sats) { return S.fmtBtc(sats) + ' BTC'; }
    function readText(t) { return t != null ? ' · read ' + S.fmtTimeFull(t) : ''; }
    box.appendChild(u.head('Where the money is now', 'money'));
    box.appendChild(el('p', { 'class': 'hint', text: 'The money that reached ' + names + ' (' + btc(w.received) + ' in this graph), followed coin by coin through the loaded transactions to where each coin is now. Not a finding: it is what the server said when it was asked, and it changes.' }));
    function group(label, bucket, color, tip, wallets) {
      if (!bucket.count) return;
      var by = MN.byWallet(bucket.rows), chosen = idsOf(bucket.rows), dot = el('span', { text: '● ' }); dot.style.color = color;
      box.appendChild(u.row(el('span', { 'class': 'rowtext' }, [dot, label + ' · ' + plural(bucket.count, 'coin') + ' in ' + plural(by.length, 'wallet')]), btc(bucket.sats), tip, function () { selectIds(chosen, label.toLowerCase()); }, undefined, undefined, chosen, color));
      if (wallets !== false) by.slice(0, 8).forEach(function (x) {
        var n = state.graph.nodes.get(x.id), nm = (n && n.label) || (KNOWN[x.address] && KNOWN[x.address].label) || x.label || '', left = [nm || S.shortId(x.address, 8)];
        if (nm) left.push(el('small', { 'class': 'mono', text: S.shortId(x.address, 6) }));
        box.appendChild(u.row(el('span', { 'class': 'rowtext' }, left), btc(x.amount), x.address + readText(x.readAt) + ' · select it and bring it into view', function () { findKeep(x.id); }, x.address, 'address', [x.id], color));
      });
      if (by.length > 8) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (by.length - 8) + ' more wallets' }));
    }
    group('Resting', w.resting, '#3ddc97', 'Unspent outputs, as of the time the spends of their transaction were read. Select these wallets', true);
    group('Not checked', w.unchecked, '#9aa3ad', 'Outputs nobody asked the server about. Not checked is not the same as still there. Select these wallets', true);
    group('Moved on, not followed', w.movedOn, '#ffa94d', 'Spent by a transaction that is not loaded: the trail is open here. Select these wallets', true);
    group('Named wallets', w.named, '#4da3ff', 'Paid to a wallet with a name that ends a trail (an exchange, a service). Select these wallets', true);
    if (w.mixed.count) box.appendChild(el('p', { 'class': 'hint', text: 'Mixed with other money: ' + plural(w.mixed.count, 'transaction') + ' spent ' + btc(w.mixed.sats) + ' of these coins together with ' + btc(w.mixed.foreign) + ' from others. Nothing is guessed about what came out of it, so the trail stops there: '
                                                                     + w.mixed.rows.slice(0, 3).map(function (m) { return S.shortId(m.txid, 6); }).join(', ') + (w.mixed.count > 3 ? ' …' : '') + '.' }));
    if (w.gap.count) box.appendChild(el('p', { 'class': 'hint', text: 'Not in this graph: ' + btc(w.gap.sats) + ' paid out by ' + plural(w.gap.count, 'transaction') + ' that is only partly loaded.' }));
    box.appendChild(el('p', { 'class': 'hint', text: 'Fees on the way: ' + fmtInt(w.fees) + ' sat in ' + plural(w.txs, 'transaction') + '.' }));
    box.appendChild(el('p', { 'class': 'hint moneyclose', text: w.closes ? 'Received ' + btc(w.received) + ' = the places above + fees: everything that was received is accounted for.'
      : w.truncated ? 'Stopped after ' + fmtInt(w.coins) + ' coins: the numbers do not add up because the trail was cut short.' : 'Does not add up: received ' + btc(w.received) + ', accounted for ' + btc(w.sum) + ' (' + fmtInt(Math.abs(w.off)) + ' sat ' + (w.off > 0 ? 'unaccounted' : 'too many') + '). The data of a transaction disagrees with itself.' }));
    var bw = w.beyond;
    if (bw && (bw.txs || bw.stopped.count)) {                                                               // past the mixed spends: only a bracket, from what went in on each side
      function range(lo, hi) { return lo === hi ? btc(hi) : S.fmtBtc(lo) + ' to ' + btc(hi); }
      box.appendChild(u.head('Past the mixed spends', 'moneybeyond'));
      box.appendChild(el('p', { 'class': 'hint', text: btc(bw.trail) + ' of these coins went into the mixed spends above. What came out of them is not known to be theirs, so each coin below shows the least and the most of it that can be this money: '
                                                       + 'at the least what is left when every satoshi that came in from others sits in that coin, at the most all of it. A wide range means much came in from others. It is a range, not a share: nothing here says how the coins were split.' }));
      var bgroup = function (label, bucket, color, tip) {
        if (!bucket.count) return;
        var by = MN.byWallet(bucket.rows, bw.trail, bw.hiTotal), chosen = idsOf(bucket.rows), dot = el('span', { text: '● ' }); dot.style.color = color;
        box.appendChild(u.row(el('span', { 'class': 'rowtext' }, [dot, label + ' · ' + plural(bucket.count, 'coin') + ' in ' + plural(by.length, 'wallet')]), range(bucket.lo, bucket.hi), tip, function () { selectIds(chosen, label.toLowerCase()); }, undefined, undefined, chosen, color));
        by.slice(0, 8).forEach(function (x) {
          var n = state.graph.nodes.get(x.id), nm = (n && n.label) || (KNOWN[x.address] && KNOWN[x.address].label) || x.label || '', left = [nm || S.shortId(x.address, 8)];
          if (nm) left.push(el('small', { 'class': 'mono', text: S.shortId(x.address, 6) }));
          box.appendChild(u.row(el('span', { 'class': 'rowtext' }, left), range(x.lo, x.hi), x.address + readText(x.readAt) + ' · holds ' + btc(x.amount) + ' in all · select it and bring it into view', function () { findKeep(x.id); }, x.address, 'address', [x.id], color));
        });
        if (by.length > 8) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (by.length - 8) + ' more wallets' }));
      };
      bgroup('Could be resting', bw.resting, '#3ddc97', 'Unspent outputs past a mixed spend, with the least and the most that can be this money. Select these wallets');
      bgroup('Could be not checked', bw.unchecked, '#9aa3ad', 'Outputs past a mixed spend that nobody asked the server about. Select these wallets');
      bgroup('Could have moved on', bw.movedOn, '#ffa94d', 'Spent by a transaction that is not loaded: the trail is open here. Select these wallets');
      bgroup('Could be in named wallets', bw.named, '#4da3ff', 'Paid to a wallet with a name that ends a trail. Select these wallets');
      if (bw.gap.count) box.appendChild(el('p', { 'class': 'hint', text: 'Not in this graph: ' + range(bw.gap.lo, bw.gap.hi) + ' paid out by transactions that are only partly loaded.' }));
      if (bw.stopped.count) {
        var sw = stoppedWords(bw.stopped.count, bw.stopped.rows.filter(function (m) { return isSweepTx(m.txid); }).length);
        box.appendChild(el('p', { 'class': 'hint', text: 'Not carried through ' + sw.noun + ' (' + bw.stopped.rows.slice(0, 3).map(function (m) { return S.shortId(m.txid, 6); }).join(', ') + (bw.stopped.count > 3 ? ' …' : '') + '): ' + sw.why + ', so a range there would say nothing.' }));
      }
      box.appendChild(el('p', { 'class': 'hint', text: 'Past the mixed spends the fees are ' + range(bw.fees.lo, bw.fees.hi).replace(/ BTC$/, '') + ' BTC (' + plural(bw.txs, 'transaction') + ' followed).' + (bw.truncated ? ' Stopped early: the trail was cut short.' : '') }));
    }
    var acts = [];
    var unRows = w.unchecked.rows.concat(bw ? bw.unchecked.rows : []), restRows = w.resting.rows.concat(bw ? bw.resting.rows : []);
    if (unRows.length) { var ut = MN.txidsOf(unRows); acts.push(el('button', { type: 'button', id: 'btnMoneyCheck', text: 'Check ' + plural(unRows.length, 'coin') + ' (' + plural(ut.length, 'request') + ')', title: 'Ask the server which outputs of ' + plural(ut.length, 'transaction') + ' are spent now',
                                                                                         onclick: function () { readOpenEnds(ut, 'Check ' + plural(unRows.length, 'coin')); } })); }
    if (restRows.length) { var rt = MN.txidsOf(restRows); acts.push(el('button', { type: 'button', id: 'btnMoneyRecheck', text: 'Check the resting coins again (' + plural(rt.length, 'request') + ')', title: 'A resting coin rests as of the time it was read: ask again whether it is still unspent',
                                                                                          onclick: function () { readOpenEnds(rt, 'Check the resting coins'); } })); }
    if (acts.length) box.appendChild(el('div', { 'class': 'insp-actions' }, acts));
  }

  // ---- payments from victims: the loss table --------------------------------------------------------------------------------------------------------------
  /** The wallets tagged VICTIM, and those tagged THREAT or chosen as the reference (a wallet that is both is the victim's). */
  function lossSides() {
    var g = state.graph, victims = [], threats = [];
    g.nodes.forEach(function (n) { if (n.type !== 'addr') return; if (n.tag === 'VICTIM') victims.push(n.id); else if (n.tag === 'THREAT') threats.push(n.id); });
    routeStarts().forEach(function (id) { if (/^addr:/.test(id) && g.nodes.has(id) && threats.indexOf(id) < 0 && victims.indexOf(id) < 0) threats.push(id); });
    return { victims: victims, threats: threats };
  }
  var lossMemo = { an: null, key: '', r: null };
  /** HoplineLosses.find over the tagged wallets, kept until the analysis or the wallets change; null without both sides or without a payment. */
  function lossesNow() {
    var an = analysis(), sd = lossSides(); if (!sd.victims.length || !sd.threats.length) return null;
    var key = sd.victims.join(',') + '|' + sd.threats.join(',');
    if (lossMemo.an !== an || lossMemo.key !== key) { lossMemo.an = an; lossMemo.key = key; lossMemo.r = HoplineLosses.find(state.graph, an, sd); }
    return lossMemo.r.paid.length || lossMemo.r.returned.length ? lossMemo.r : null;
  }
  function lossFiat(sats, time) { if (!fiatOn()) return null; return time == null ? fiatToday(sats) : fiatOf(sats, time); }
  function lossSig() {
    var r = lossesNow(); if (!r) return '';
    var f = r.paid.length ? lossFiat(r.paid[0].amount, r.paid[0].time) : null, n = lossFiat(r.net, null);
    return [r.totalPaid, r.totalReturned, r.paid.length, r.returned.length, r.mixed, state.fiat.currency, f ? f.text : '', n ? n.text : ''].join(',');
  }
  /** The loss table as CSV: with the fiat values when a currency is chosen, and when a service first saw each transaction where that was asked. */
  function lossCsv(r) {
    var on = fiatOn();
    return HoplineLosses.toCsv(r, { currency: on ? state.fiat.currency : '',
      fiat: on ? function (sats, time) { var f = time == null ? null : fiatOf(sats, time); return f ? f.value : null; } : null,
      today: on ? function (sats) { var f = fiatToday(sats); return f ? f.value : null; } : null,
      firstSeen: function (txid) { var n = state.graph.nodes.get('tx:' + txid), f = n && XT.firstSeen(n.ext); return f ? f.time : null; } });
  }
  function lossRoles(p) { return p.roles.length ? ' · ' + p.roles.map(function (x) { return x === 'test' ? 'test payment' : 'main payment'; }).join(' and ') : ''; }
  function lossesBlock(box, u) {
    var r = lossesNow(); if (!r) return;
    function btc(sats) { return S.fmtBtc(sats) + ' BTC'; }
    function withFiat(sats, time) { var f = lossFiat(sats, time); return btc(sats) + (f ? ' · ' + f.text : ''); }
    box.appendChild(u.head('Payments from victims', 'losses'));
    box.appendChild(el('p', { 'class': 'hint', text: 'What wallets tagged VICTIM (and the wallets spent together with them) paid to the wallets tagged THREAT or chosen as the reference. The tags are yours. Each amount is what the transaction paid to that wallet, not what the victim\'s wallet spent.' }));
    r.paid.slice(0, 30).forEach(function (p) {
      var ids = ['tx:' + p.txid];
      box.appendChild(u.row(el('span', { 'class': 'rowtext' }, [(p.time != null ? S.fmtTime(p.time) : 'not in a block') + lossRoles(p)]), withFiat(p.amount, p.time), p.txid + ' · paid to ' + p.to, function () { selectIds(ids, 'the payment'); }, p.txid, 'transaction id', ids, '#4da3ff'));
    });
    if (r.paid.length > 30) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (r.paid.length - 30) + ' more payments' }));
    r.returned.slice(0, 10).forEach(function (p) {
      var ids = ['tx:' + p.txid];
      box.appendChild(u.row(el('span', { 'class': 'rowtext' }, ['Returned · ' + (p.time != null ? S.fmtTime(p.time) : 'not in a block')]), '−' + withFiat(p.amount, p.time), p.txid + ' · paid back to ' + p.to, function () { selectIds(ids, 'the return'); }, p.txid, 'transaction id', ids, '#3ddc97'));
    });
    function sum(list, today) { var v = 0, any = false; list.forEach(function (p) { var f = today ? fiatToday(p.amount) : (p.time == null ? null : fiatOf(p.amount, p.time)); if (f && f.value != null) { v += f.value; any = true; } }); return any ? v : null; }
    var cur = state.fiat.currency, at = fiatOn() ? sum(r.paid, false) : null, back = fiatOn() ? sum(r.returned, false) : null, today = fiatOn() ? lossFiat(r.net, null) : null;
    box.appendChild(el('p', { 'class': 'hint', text: 'Paid: ' + plural(r.paid.length, 'payment') + ', ' + btc(r.totalPaid) + (at != null ? ' (' + PR.format(at, cur) + ' at the time of each)' : '') + '. '
                                                    + (r.returned.length ? 'Returned: ' + btc(r.totalReturned) + (back != null ? ' (' + PR.format(back, cur) + ')' : '') + '. ' : '')
                                                    + 'Net ' + btc(r.net) + (at != null ? ' (' + PR.format(at - (back || 0), cur) + ' at the time' + (today ? ', ' + today.text + ' today' : '') + ')' : '') + '.'
                                                    + (r.mixed ? ' ' + plural(r.mixed, 'transaction') + ' that spent coins of both sides ' + (r.mixed === 1 ? 'was' : 'were') + ' left out.' : '') }));
    box.appendChild(el('div', { 'class': 'insp-actions' }, [
      el('button', { type: 'button', id: 'btnLossCopy', text: 'Copy CSV', title: 'Copy the table, with a TOTAL row, as CSV', onclick: function () { copy(lossCsv(r), 'the payments as CSV'); } }),
      el('button', { type: 'button', id: 'btnLossSave', text: 'Save CSV', title: 'Save the table, with a TOTAL row, as a CSV file', onclick: function () { download('hopline-payments-' + stamp() + '.csv', lossCsv(r), 'text/csv;charset=utf-8'); } })]));
  }
  /** The loss table for the report, as plain data (what is on screen): the numbers, and each payment with its value then. */
  function reportLosses(r) {
    function row(p) { var f = lossFiat(p.amount, p.time); return { time: p.time, txid: p.txid, to: p.to, amount: p.amount, roles: p.roles, height: p.height, fiat: f ? f.text : '' }; }
    var on = fiatOn(), cur = state.fiat.currency;
    function total(list) { var v = 0, any = false; list.forEach(function (p) { var f = p.time == null ? null : fiatOf(p.amount, p.time); if (f && f.value != null) { v += f.value; any = true; } }); return any ? v : null; }
    var at = on ? total(r.paid) : null, back = on ? total(r.returned) : null, today = on ? lossFiat(r.net, null) : null;
    return { paid: r.paid.slice(0, 500).map(row), returned: r.returned.slice(0, 200).map(row), paidCount: r.paid.length, totalPaid: r.totalPaid, totalReturned: r.totalReturned, net: r.net, mixed: r.mixed,
             recipients: r.recipients.slice(0, 10).map(function (x) { return { address: x.address, paid: x.paid, count: x.count }; }), first: r.first, last: r.last,
             fiat: on && at != null ? { currency: cur, paid: PR.format(at, cur), returned: back != null ? PR.format(back, cur) : '', net: PR.format(at - (back || 0), cur), today: today ? today.text : '' } : null };
  }

  // ---- patterns that are context, and the time of day of the trail ---------------------------------------------------------------------------------------------
  var PATTERN_COLORS = { test: '#4da3ff', handoff: '#ffa94d', split: '#b36bff' };
  var patMemo = { an: null, r: null };
  /** HoplinePatterns.find over the graph, kept until the analysis changes; null when nothing was found. */
  function patternsNow() {
    var an = analysis();
    if (patMemo.an !== an) { patMemo.an = an; patMemo.r = state.graph.nodes.size ? HoplinePatterns.find(state.graph, an) : null; }
    return patMemo.r && patMemo.r.counts.total ? patMemo.r : null;
  }
  function patternsSig() { var r = patternsNow(); return r ? [r.counts.test, r.counts.handoff, r.counts.links, r.counts.split].join(',') : ''; }
  /** One pattern in words: { left, amt, text }. */
  function patternWords(kind, p) {
    var gap = HoplineTimeWindow.gapText;
    if (kind === 'test') {
      return { left: S.fmtBtc(p.test.amount) + ' BTC, then ' + S.fmtBtc(p.main.amount) + ' BTC', amt: '×' + fmtInt(p.ratio),
               text: 'Paid ' + S.fmtBtc(p.test.amount) + ' BTC to ' + p.test.address + ' and, ' + (p.gap === 0 ? 'in the same block' : gap(p.gap) + ' later') + ', ' + S.fmtBtc(p.main.amount) + ' BTC (' + fmtInt(p.ratio) + ' times as much) from the same sender to the same wallet.' };
    }
    if (kind === 'handoff') {
      var rates = p.parentRate != null && p.childRate != null ? (Math.round(p.parentRate * 10) / 10) + ' → ' + (Math.round(p.childRate * 10) / 10) + ' sat/vB' : '';
      return { left: plural(p.hops, 'hand-off') + ' in block ' + fmtInt(p.height), amt: rates || plural(p.ids.length, 'transaction'),
               text: plural(p.ids.length, 'transaction') + ' confirmed together in block ' + fmtInt(p.height) + ', each spending coins that the one before had just paid to another owner (' + plural(p.hops, 'hand-off') + ')' + (rates ? '; the fee rate went from ' + rates : '') + '.' };
    }
    return { left: plural(p.steps, 'step') + ' paying ' + S.shortId(p.address, 8), amt: S.fmtBtc(p.total) + ' BTC',
             text: 'A run of ' + p.steps + ' transactions with one input and two outputs, each paying ' + p.paid.map(function (a) { return S.fmtBtc(a); }).join(', ') + ' BTC to ' + p.address + (p.round ? ' (round amounts)' : '') + ' and passing the rest on'
                   + (p.collected ? '; ' + plural(p.collected.pieces, 'piece') + ' were later spent together in ' + S.shortId(p.collected.txid, 8) : '') + '.' };
  }
  function patternsBlock(box, u) {
    var r = patternsNow(); if (!r) return;
    box.appendChild(u.head('Patterns that are context', 'patterns'));
    box.appendChild(el('p', { 'class': 'hint', text: 'Shapes that are common in ordinary use and say nothing about who is behind them. Not findings, and not counted with them: each is a thing to look at, not a lead.' }));
    [['test', 'Test payment', r.test], ['handoff', 'Hand-off before confirming', r.handoff], ['split', 'Split and collect', r.split]].forEach(function (g) {
      var kind = g[0], items = g[2]; if (!items.length) return;
      var all = []; items.forEach(function (p) { HoplinePatterns.idsOf(kind, p).forEach(function (id) { if (all.indexOf(id) < 0) all.push(id); }); });
      var dot = el('span', { text: '● ' }); dot.style.color = PATTERN_COLORS[kind];
      box.appendChild(u.row(el('span', { 'class': 'rowtext' }, [dot, g[1]]), String(items.length), 'Select the ' + all.length + ' transactions of these', function () { selectIds(all, g[1].toLowerCase()); }, undefined, undefined, all, PATTERN_COLORS[kind]));
      items.slice(0, 6).forEach(function (p) {
        var w = patternWords(kind, p), ids = HoplinePatterns.idsOf(kind, p);
        box.appendChild(u.row(el('span', { 'class': 'rowtext' }, [w.left]), w.amt, w.text, function () { selectIds(ids, g[1].toLowerCase()); }, undefined, undefined, ids, PATTERN_COLORS[kind]));
      });
      if (items.length > 6) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (items.length - 6) + ' more' }));
    });
  }

  /** The transactions that spent the money as events for HoplineTimezone: the time a service first saw them when that was asked, else the time of their block. */
  function trailItems(w, graph) {
    var out = [];
    (w.followed || []).forEach(function (txid) {
      var n = graph.nodes.get('tx:' + txid), f = n && XT.firstSeen(n.ext);                // the earliest time any service recorded
      if (f) out.push({ txid: txid, time: f.time, basis: 'first seen' });
      else if (n && n.time != null) out.push({ txid: txid, time: n.time, basis: 'block time' });
    });
    return out;
  }
  var zoneMemo = { key: '', z: null };
  function trailZone() {
    var w = moneyNow(); if (!w || !w.followed.length) return null;
    var items = trailItems(w, state.graph), key = items.map(function (x) { return x.txid + '@' + x.time + x.basis; }).join(',');
    if (zoneMemo.key !== key) { zoneMemo.key = key; zoneMemo.z = items.length ? HoplineTimezone.fit(items) : null; }
    return zoneMemo.z;
  }
  function zoneSig() { var z = trailZone(); return z ? z.n + '/' + z.fitting.join(',') + '/' + z.basis + '/' + z.events.map(function (e) { return e.time; }).join(',') : ''; }       // the times too: a service that says an earlier time changes the panel and nothing else
  function zoneTable(z) {
    var few = z.events.length <= 8;
    return z.offsets.map(function (o) {
      return (o.text + '      ').slice(0, 7) + (few ? o.hours.map(function (h) { return HoplineTimezone.hourText(h); }).join(' ') + '   ' : '') + o.waking + '/' + z.n + ' waking, ' + o.night + ' at night' + (o.all ? '  ← all in waking hours' : '');
    }).join('\n');
  }
  function trailBlock(box, u) {
    var z = trailZone(); if (!z) return;
    box.appendChild(u.head('When the trail moved', 'trailtime'));
    box.appendChild(el('p', { 'class': 'hint', text: 'The time of day of the transactions that spent the money (' + plural(z.n, 'event') + ': those within half an hour of each other count as one), as a hypothesis about the local time of whoever sent them. Not a finding. '
                                                    + (z.basis === 'first seen' ? 'The times are when a service first saw them.' : z.basis === 'mixed' ? 'Some times are when a service first saw the transaction, the others the time of its block.' : 'The times are those of the blocks: a transaction may have been sent minutes or hours before its block.') }));
    box.appendChild(el('p', { 'class': 'hint tznote' + (z.enough ? '' : ' weak'), text: z.text }));
    z.events.slice(0, 12).forEach(function (e) {
      var d = new Date(e.time * 1000);
      box.appendChild(el('div', { 'class': 'hint mono', text: S.fmtTimeFull(Math.floor(e.time)) + ' · ' + ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()] + ' · ' + e.basis + (e.txids.length > 1 ? ' · ' + e.txids.length + ' transactions' : '') }));
    });
    if (z.events.length > 12) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (z.events.length - 12) + ' more events' }));
    box.appendChild(el('details', { 'class': 'tztable' }, [el('summary', { text: 'All ' + z.offsets.length + ' offsets' }), el('pre', { text: zoneTable(z) })]));
  }

  /** The time of day of the trail for the report, as plain data (what is on screen). */
  function reportZone(mw, graph) {
    var items = trailItems(mw, graph); if (!items.length) return null;
    var z = HoplineTimezone.fit(items);
    return { n: z.n, spanDays: z.spanDays, enough: z.enough, text: z.text, basis: z.basis, need: z.need,
             events: z.events.map(function (e) { return { time: e.time, basis: e.basis, txids: e.txids.slice(0, 5), count: e.txids.length }; }),
             offsets: z.offsets.map(function (o) { return { text: o.text, hours: o.hours.map(function (h) { return HoplineTimezone.hourText(h); }), waking: o.waking, night: o.night, all: o.all }; }) };
  }
  /** The patterns for the report, as plain data: { test, handoff, split } each a list of { time, txids, text }, at most 200 of each. */
  function reportPatterns(r) {
    function rows(kind, list, when) { return list.slice(0, 200).map(function (p) { return { time: when(p), txids: HoplinePatterns.idsOf(kind, p).map(function (id) { return id.slice(3); }), text: patternWords(kind, p).text }; }); }
    var out = { test: rows('test', r.test, function (p) { return p.main.time; }), handoff: rows('handoff', r.handoff, function (p) { return p.time; }), split: rows('split', r.split, function (p) { return p.time; }) };
    return out.test.length + out.handoff.length + out.split.length ? out : null;
  }

  // ---- what the wallets on the canvas hold: Colour by Balance, the Holding funds chip and its group in the Findings ---------------------------------------
  /**
   * The wallets in the graph by what they hold, from the balances that were read: { holds, small, empty, unknown } (arrays of vertices; holds largest first), `read` (how many have a
   * balance), `oldest` (the earliest read time, unix seconds), `min` (the limit under which a balance is small) and `sig` (changes when anything shown from it does).
   * A wallet whose balance was never read is `unknown`, never counted as empty.
   */
  function holdings() {
    var h = { holds: [], small: [], empty: [], unknown: [], read: 0, oldest: null, min: state.dustSats };
    state.graph.nodes.forEach(function (n) {
      if (n.type !== 'addr') return;
      var st = M.balanceState(n, h.min); h[st].push(n);
      if (st !== 'unknown') { h.read++; if (n.statsAt != null && (h.oldest == null || n.statsAt < h.oldest)) h.oldest = n.statsAt; }
    });
    h.holds.sort(function (a, b) { return M.balanceOf(b).confirmed - M.balanceOf(a).confirmed; });
    h.sig = h.holds.map(function (n) { return n.id + '=' + M.balanceOf(n).confirmed; }).join(',') + '|' + h.small.length + '|' + h.empty.length + '|' + h.unknown.length + '|' + h.oldest + '|' + h.min;
    return h;
  }
  /** The Holding funds group of the Findings: the four states with their counts (a click selects them, pointing at one rings them), the wallets that hold funds, largest first, and what to do about the ones not read. */
  function holdingBlock(box, u) {
    var h = holdings(); if (!h.read) return;
    var HC = S.BALANCE_COLORS, minText = h.min > 0 ? S.fmtBtc(h.min) + ' BTC' : '';
    function idsOf(list) { return list.map(function (n) { return n.id; }); }
    box.appendChild(u.head('Holding funds', 'holding'));
    box.appendChild(el('p', { 'class': 'hint', text: 'What the server said each wallet holds, from the balances that were read (' + h.read + ' of ' + plural(h.read + h.unknown.length, 'wallet') + '). Not a finding: a balance changes. The oldest was read '
                                                    + (h.oldest != null ? S.fmtTimeFull(h.oldest) : 'at an unknown time') + '; ↻ reads them again, one request for each wallet.' }));
    function group(text, list, color, what, title) {
      if (!list.length) return;
      var dot = el('span', { text: '● ' }); dot.style.color = color;
      var chosen = idsOf(list);
      box.appendChild(u.row(el('span', { 'class': 'rowtext' }, [dot, text]), String(list.length), title, function () { holdRight++; selectIds(chosen, what); holdRight--; }, undefined, undefined, chosen, color));
    }
    group('Holding funds' + (minText ? ' (' + minText + ' or more)' : ''), h.holds, HC.holds, 'wallets holding funds', 'Select these ' + h.holds.length + ' wallets');
    group('Small balance' + (minText ? ' (under ' + minText + ')' : ''), h.small, HC.small, 'wallets with a small balance', 'Select these ' + h.small.length + ' wallets: they hold something, but under the limit set as "Small means under"');
    group('Empty (nothing confirmed)', h.empty, HC.empty, 'empty wallets', 'Select these ' + h.empty.length + ' wallets');
    group('Balance not read', h.unknown, HC.unknown, 'wallets whose balance was not read', 'Select these ' + h.unknown.length + ' wallets. Not read is not the same as empty: nobody asked the server yet');
    h.holds.slice(0, 30).forEach(function (n) {
      var b = M.balanceOf(n), k = KNOWN[n.address], nm = n.label || (k && k.label) || '', left = [nm || S.shortId(n.address, 8)];
      if (nm) left.push(el('small', { 'class': 'mono', text: S.shortId(n.address, 6) }));
      var title = n.address + (b.pending ? ' · ' + (b.pending > 0 ? '+' : '') + S.fmtBtc(b.pending) + ' BTC unconfirmed (not in the balance)' : '') + ' · select it and bring it into view';
      box.appendChild(u.row(el('span', { 'class': 'rowtext' }, left), S.fmtBtc(b.confirmed) + ' BTC', title, function () { findKeep(n.id); }, n.address, 'address', [n.id], HC.holds));
    });
    if (h.holds.length > 30) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (h.holds.length - 30) + ' more' }));
    if (h.unknown.length) box.appendChild(el('div', { 'class': 'insp-actions' }, [el('button', { type: 'button', text: 'Load ' + plural(h.unknown.length, 'balance'), title: 'Ask the server what these wallets hold now: one request each, no history',
                                                                                                  onclick: function () { loadBalances(idsOf(h.unknown)); } })]));
    box.appendChild(el('p', { 'class': 'hint', text: 'Unconfirmed amounts are not counted. A balance is for one address: the same owner may hold funds in others.' + (minText ? ' Small means under ' + minText + ' (set under Expansion limits in the Controls).' : '') }));
  }
  /**
   * The findings as chips, most important first: [{ key, text, count, ids, color, bad, what, title }]. They count what is loaded and found (the switches under Analysis only
   * decide what is drawn on the graph), and a click selects the vertices they count. Wallets on a sanctions list come first; known wallets are listed last and are not a finding.
   */
  function findingChips() {
    var an = analysis(), out = [], sanc = [], known = [], byKind = {};
    state.graph.nodes.forEach(function (n) {
      if (n.type !== 'addr' || !KNOWN[n.address]) return;
      known.push(n.id); if (KNOWN[n.address].sanctions) sanc.push(n.id);
    });
    function add(key, text, ids, color, what, title, bad) { if (ids.length) out.push({ key: key, text: text, count: ids.length, ids: ids, color: color, bad: !!bad, what: what, title: title }); }
    add('sanctions', 'Sanctions', sanc, '#ff4d4f', 'wallets on a sanctions list', 'Wallets on a sanctions list (a list\'s claim: open its source before relying on it). Click to select them.', true);
    {
      an.tx.forEach(function (r, id) { r.flags.forEach(function (f) { (byKind[f.kind] = byKind[f.kind] || { f: f, ids: [] }).ids.push(id); }); });
      ['coinjoin', 'consolidation', 'batch', 'round', 'swap'].forEach(function (k) {
        if (byKind[k]) add(k, FIND_NAME[k], byKind[k].ids, byKind[k].f.color, k === 'swap' ? 'transactions with a swap memo or a cross-chain request ID' : FIND_NAME[k] + ' transactions',
                           k === 'swap' ? plural(byKind[k].ids.length, 'transaction') + ' with a swap or bridge memo: a swap in THORChain\'s format (an OP_RETURN asking for the payment to be swapped into an asset on another chain, and the address it is to be paid out to), a payout or refund memo THORChain writes on a payment it makes (OUT: or REFUND: and a hash), a cross-chain request ID (the text a service such as Relay writes so that its request can be found) or a Rootstock peg-in. What the sender wrote, not proof that anything was carried out. Click to select them.'
                                        : plural(byKind[k].ids.length, 'transaction') + ' flagged ' + FIND_NAME[k] + '. Click to select them.');
      });
      if (byKind.omni) {                                                                        // an Omni Layer instruction: a chip like the others, but what the sender wrote, not a pattern to weigh, so it is not counted in the findings
        var no = byKind.omni.ids.length;
        out.push({ key: 'omni', text: FIND_NAME.omni, count: no, ids: byKind.omni.ids, color: byKind.omni.f.color, bad: false, what: 'transactions with an Omni Layer instruction',
                   title: plural(no, 'transaction') + ' with an Omni Layer instruction in an OP_RETURN (tokens such as Tether\'s USDT move on the Omni ledger, not on Bitcoin: the bitcoin amounts of such a transaction are not the value moved). '
                          + 'Not a finding: it is what the sender wrote, and Hopline cannot check that the Omni ledger carried it out. Click to select them.' });
      }
      if (byKind.peel && an.chains.length) {
        var pids = []; an.chains.forEach(function (c) { c.ids.forEach(function (id) { if (pids.indexOf(id) < 0) pids.push(id); }); });
        var chainCount = an.chains.length;
        out.push({ key: 'peel', text: 'PEEL', count: chainCount, ids: pids, color: byKind.peel.f.color, bad: false, what: 'transactions of the possible peel chains',
                   title: plural(chainCount, 'possible peel chain') + ' (' + plural(pids.length, 'transaction') + '). Click to select them.' });
      }
    }
    {
      var caddrs = []; an.clusters.list.forEach(function (c) { c.addrs.forEach(function (a) { if (caddrs.indexOf(a) < 0) caddrs.push(a); }); });
      if (an.clusters.list.length) out.push({ key: 'clusters', text: 'Clusters', count: an.clusters.list.length, ids: caddrs, color: '#8fd3ff', bad: false, what: 'addresses spent together',
                                             title: plural(an.clusters.list.length, 'address cluster') + ' (wallets spent together, so probably one owner). Click to select their addresses.' });
    }
    {
      var chg = []; an.tx.forEach(function (r) { if (r.change && r.change.id) chg.push(r.change.id); });
      add('change', 'Change guesses', chg, AN.COLORS.change, 'outputs guessed to be change', plural(chg.length, 'output') + ' guessed to be change. These are guesses, not findings: follow both outputs. Click to select them.');
    }
    add('known', 'Known wallets', known, '#f2c94c', 'known wallets', plural(known.length, 'wallet') + ' on the built-in list or a label list (a name is a claim, not proof). Click to select them.');
    var hd = holdings();                                                                    // not a finding and not counted in them: what the server said each wallet holds, when it was read
    if (hd.read) out.push({ key: 'holding', text: 'Holding funds', count: hd.holds.length, ids: hd.holds.map(function (n) { return n.id; }), color: S.BALANCE_COLORS.holds, bad: false, what: 'wallets holding funds', sig: hd.read + '/' + hd.unknown.length,
                            title: 'Holding funds: ' + hd.holds.length + ' of the ' + plural(hd.read, 'wallet') + ' whose balance was read' + (hd.min > 0 ? ' (' + S.fmtBtc(hd.min) + ' BTC or more)' : '') + (hd.unknown.length ? '; ' + hd.unknown.length + ' not read yet, which is not the same as empty' : '')
                                   + '. Not a finding: a balance is what the server said when it was read. Click to select them.' });
    var sr = sinceResult();                                                                 // not a finding: what changed in what is loaded since an earlier state
    if (sr && !sr.empty) out.push({ key: 'since', text: 'What\'s new', count: sr.ids.length || sr.counts.spentOut + sr.counts.confirmed + sr.counts.times + sr.counts.named, ids: sr.ids, color: '#c792ea', bad: false, what: 'new vertices', sig: state.since.rev + ':' + sinceSig(),
                                   title: plural(sr.counts.tx, 'new transaction') + ' and ' + plural(sr.counts.wallets, 'new wallet') + ' since ' + sr.baseline.label + '. Not a finding: what changed in what is loaded. Click to select them.' });
    var ho = routeHandoffs();
    if (ho.length) out.push({ key: 'handoff', text: ho.some(handoffNamed) ? 'Hand-offs' : 'Service hand-offs', count: ho.length, ids: [], color: '#f2c94c', bad: false, what: 'hand-offs',
                              title: plural(ho.length, 'place') + ' where the trail from ' + startsText(routeData()) + ' meets ' + (ho.some(handoffNamed) ? 'a service wallet (an exchange, for example) or a wallet a sanctions or ransomware list names' : 'a service wallet (an exchange, for example)') + '. Click to list them.' });
    var oe = routeEnds('next');
    var oc = offscreenInfo();
    if (offscreenSignificant(oc)) out.push({ key: 'offscreen', text: 'Not on screen', count: oc.left, ids: [], color: '#9aa3ad', bad: false, what: 'vertices not on screen',
                                              title: fmtInt(oc.left) + ' of the ' + fmtInt(oc.total) + ' vertices loaded are not on screen. Among them: ' + offscreenParts(oc).join(', ') + '. Click to list them.' });
    if (oe && oe.ends.length) out.push({ key: 'open', text: 'Open ends', count: oe.ends.length, ids: [], color: '#8fd3ff', bad: false, what: 'open ends',
                                          title: plural(oe.ends.length, 'branch', 'branches') + ' from ' + routeName(routeRefId()) + ' could be followed further (outputs never looked up, spenders not loaded). Click to list them.' });
    return out;
  }
  var findSig = null;
  function updateFindStrip() {
    var box = $('findStrip'), chips = state.graph.nodes.size ? findingChips() : [];
    lastChips = chips;
    var sig = chips.map(function (c) { return c.key + ':' + c.count + (c.sig ? ':' + c.sig : ''); }).join('|') + '#' + routeData().key;                // a chip's title names the starting points: another start, the same count, is a new title
    var total = 0; chips.forEach(function (c) { if (c.key !== 'known' && c.key !== 'open' && c.key !== 'handoff' && c.key !== 'offscreen' && c.key !== 'holding' && c.key !== 'omni' && c.key !== 'since') total += c.count; });
    $('anCount').textContent = total ? '(' + total + ')' : ''; $('findCount').textContent = total ? '(' + total + ')' : '';
    var was = state.findTotal, forced = state.findForce; state.findTotal = total; if (!chips.length) state.findForce = false;
    if (was !== total || forced !== state.findForce) showInspector(true);                // the panel appears when there is something to show in it, and goes when there is not
    if (sig === findSig) return;
    findSig = sig; previewOff(); box.textContent = '';
    box.hidden = !chips.length;
    chips.forEach(function (c) {
      var dot = el('span', { 'class': 'dot' }); dot.style.background = c.color;
      var chipBtn = el('button', { type: 'button', 'class': 'findchip' + (c.bad ? ' bad' : ''), 'data-key': c.key, title: c.title, 'aria-label': c.count + ' ' + c.text + ': ' + c.title,
                                     onclick: function () { var now = findingChips().filter(function (x) { return x.key === c.key; })[0]; if (now) { if (now.ids.length) selectIds(now.ids, now.what); openFindings(now.key); } } }, [dot, c.text, el('b', { text: String(c.count) })]);
      previewFor(chipBtn, function () { var now = findingChips().filter(function (x) { return x.key === c.key; })[0]; return now ? { ids: chipIds(now), color: now.color } : null; });
      box.appendChild(chipBtn);
    });
    if (chips.length) box.appendChild(el('button', { type: 'button', 'class': 'findchip more', 'data-key': 'details', title: 'Open the Findings panel on the right: every finding listed, and the Detections list', onclick: function () { openFindings(); }, text: 'Findings ▸' }));
  }
  // ---- the right-hand panel: Details of what is selected, and Findings --------------------------------------------------------------------
  var holdRight = 0;                                                                     // while the Findings act on the graph (select, go to), a selection does not switch the panel to Details
  function detailsAvailable() {
    var g = state.graph;
    if (state.selected.size === 1 && isGroupVertex(Array.from(state.selected)[0])) return true;
    if (Array.from(state.selected).some(function (id) { return g.nodes.has(id); })) return true;
    return !!(state.selectedEdge && g.edges.has(state.selectedEdge));
  }
  function findingsAvailable() { return state.findTotal > 0 || state.findForce; }
  /** What the panel shows: 'details', 'findings' or 'none'. With both available it shows the tab last chosen. */
  function rightView() {
    var d = detailsAvailable(), f = findingsAvailable();
    if (d && f) return state.rightTab === 'findings' ? 'findings' : 'details';
    return d ? 'details' : f ? 'findings' : 'none';
  }
  function syncRightPanel() {
    var view = rightView(), both = detailsAvailable() && findingsAvailable();
    if (view !== 'none') state.rightTab = view;
    $('rpTabs').hidden = !both; $('findTitle').hidden = both;
    $('inspBody').hidden = view !== 'details'; $('findPane').hidden = view !== 'findings';
    ['Details', 'Findings'].forEach(function (name) {
      var on = (name === 'Details') === (view === 'details'), b = $('tab' + name);
      b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
    });
    var n = state.selected.size; $('tabDetails').textContent = n > 1 ? 'Details · ' + n : 'Details';
    return view;
  }
  function setRightTab(tab) { state.rightTab = tab === 'findings' ? 'findings' : 'details'; showInspector(); }
  /** Show the Findings (from a chip, the left panel or a key): open the panel if it was folded, and bring one group of findings into view. */
  function openFindings(key) {
    state.findForce = true; state.rightTab = 'findings';
    if (state.inspCollapsed) setInspCollapsed(false);
    showInspector(true);
    var g = key ? $('anFindings').querySelector('[data-group="' + String(key).replace(/[^a-z]/g, '') + '"]') : null;      // the key is one of our own words
    if (g) { g.scrollIntoView({ block: 'start' }); g.classList.add('flash'); setTimeout(function () { g.classList.remove('flash'); }, 1600); }
    else $('inspector').scrollTop = 0;
  }
  /** Go to a vertex from the Findings: select it and bring it into view without the panel turning to Details. */
  function findKeep(id) { findGo(id, true); }

  function updateFindings() {
    updateFindStrip();
    var box = $('anFindings');
    if (!state.graph.nodes.size) { box.textContent = ''; findingsFor = null; detRefresh(); return; }
    var an = analysis(), byKind = {}, kinds, loaded = 0, stamp = routeStamp() + '|' + holdings().sig + '|' + moneySig() + '|' + zoneSig() + '|' + patternsSig() + '|' + lossSig() + '|' + cmpSig() + '|' + sinceSig();
    if (findingsFor === an && findingsStamp === stamp && box.firstChild) return;      // nothing it shows has changed: leave the buttons alone (a replay refreshes many times a second)
    findingsFor = an; findingsStamp = stamp; previewOff(); box.textContent = ''; detRefresh();
    state.graph.nodes.forEach(function (n) { if (n.type === 'tx' && n.loaded) loaded++; });
    an.tx.forEach(function (r, id) { r.flags.forEach(function (f) { (byKind[f.kind] = byKind[f.kind] || { f: f, ids: [] }).ids.push(id); }); });
    kinds = Object.keys(byKind);
    function row(left, amt, title, fn, copyText, copyWhat, ids, color) {                            // ids and color: the vertices the row stands for, ringed while the pointer is on it
      var b = el('button', { type: 'button', 'class': 'linkrow', title: title, onclick: fn }, [left, el('span', { 'class': 'amt', text: amt })]);
      if (ids && ids.length) lit(b, ids, color);
      return copyText ? withCopy(b, copyText, copyWhat) : b;
    }
    function more(list, shown) { if (list.length > shown) box.appendChild(el('div', { 'class': 'hint', text: '… and ' + (list.length - shown) + ' more' })); }
    function head(text, key) { return el('span', { 'class': 'lbl', text: text, 'data-group': key }); }
    var rdata = routeData(), ref = rdata.ref, relMap = null;
    function walletRow(n) {
      var k = KNOWN[n.address];
      var main = row(el('span', { 'class': 'rowtext' }, [k.label, el('small', { 'class': 'mono', text: S.shortId(n.address, 6) })]), k.pack || 'built-in list', 'Select it and bring it into view', function () { findKeep(n.id); }, undefined, undefined, [n.id], k.sanctions ? '#ff4d4f' : '#f2c94c');
      var rel = relMap ? relLine(n.id, relMap.get(n.id), ref) : null;
      return rel ? el('div', { 'class': 'relrow' }, [main, rel]) : main;
    }
    var sanc = [], known = [];
    state.graph.nodes.forEach(function (n) { if (n.type === 'addr' && KNOWN[n.address]) { known.push(n); if (KNOWN[n.address].sanctions) sanc.push(n); } });
    if (ref && rdata.idx && known.length) relMap = RT.relations(rdata.idx, ref, known.map(function (n) { return n.id; }), { hub: routeHub });
    if (relMap) {                                                                    // the ones with a route to the reference first, the nearest first
      var near = function (n) { var r = relMap.get(n.id) || {}, a = r.up ? r.up.hops : 1e9, b = r.down ? r.down.hops : 1e9; return Math.min(a, b); };
      known.sort(function (a, b) { return near(a) - near(b); }); sanc.sort(function (a, b) { return near(a) - near(b); });
    }
    sinceBlock(box, { row: row, head: head });
    routeBlock(box, { row: row, head: head });
    offscreenBlock(box, { row: row, head: head });
    compareBlock(box, { row: row, head: head });
    if (sanc.length) {
      box.appendChild(head('Sanctions', 'sanctions'));
      sanc.slice(0, 30).forEach(function (n) { box.appendChild(walletRow(n)); }); more(sanc, 30);
      box.appendChild(el('p', { 'class': 'hint', text: 'A listing is that list\'s claim: select the wallet and open its source before relying on it.' }));
    }
    if (kinds.length) {
      box.appendChild(head('Patterns', 'patterns'));
      kinds.forEach(function (k) {
        var e = byKind[k], tag = el('span', { 'class': 'flagtag', text: FLAG_NAME[k] }); tag.style.color = e.f.color;
        var pr = row(tag, String(e.ids.length), 'Select these ' + e.ids.length + ' transactions', function () { holdRight++; selectIds(e.ids, FLAG_NAME[k] + ' transactions'); holdRight--; }, undefined, undefined, e.ids, e.f.color);
        pr.setAttribute('data-group', k); box.appendChild(pr);
      });
    }
    if (an.chains.length) {
      box.appendChild(head('Possible peel chains', 'peel'));
      an.chains.slice(0, 6).forEach(function (ch) {
        box.appendChild(row(el('span', { text: ch.label + ' · ' + ch.ids.length + ' transactions' }), 'peeled ' + S.fmtBtc(ch.totalPeeled), 'Select the ' + ch.ids.length + ' transactions of this chain', function () { selectIds(ch.ids, 'transactions of ' + ch.label); }, ch.ids.map(plainId).join(NL), plural(ch.ids.length, 'transaction id'), ch.ids, ch.color));
      });
      if (an.chains.length > 6) box.appendChild(el('button', { type: 'button', 'class': 'linkrow', title: 'List every chain, oldest first, with the reason for each step',
                                                              onclick: function () { detShow('peel'); } }, [el('span', { text: 'All ' + an.chains.length + ' chains in the Detections list ▾' })]));
    }
    var cl = an.clusters.list;
    if (cl.length) {
      box.appendChild(head('Address clusters', 'clusters'));
      cl.slice(0, 6).forEach(function (c) {
        var sw = el('span', { 'class': 'sw' }); sw.style.color = clusterColorOf(c);
        box.appendChild(row(el('span', { 'class': 'rowtext' }, [sw, ' ' + c.label + ' · ' + c.size + ' addresses' + (c.service ? ' · service sweep' : '')]), c.txs.length + ' tx', 'Select the addresses of this cluster (they were spent together in ' + c.txs.length + ' transaction' + (c.txs.length === 1 ? '' : 's') + ')', function () { selectIds(c.addrs, 'addresses of ' + c.label); }, c.addrs.map(plainId).join(NL), plural(c.addrs.length, 'address', 'addresses'), c.addrs, clusterColorOf(c)));
      });
      more(cl, 6);
    }
    {
      var chg = []; an.tx.forEach(function (r, id) { if (r.change) chg.push({ id: id, c: r.change }); });
      if (chg.length) {
        box.appendChild(head('Change guesses', 'change'));
        chg.slice(0, 30).forEach(function (x) {
          box.appendChild(row(el('span', { 'class': 'rowtext' }, ['tx ', el('span', { 'class': 'mono', text: S.shortId(x.id.slice(3), 5) }), ' → output ' + x.c.vout]), x.c.confidence, 'Select the transaction and bring it into view: its details give the reasons', function () { findKeep(x.id); }, undefined, undefined, [x.id, x.c.id].filter(Boolean), AN.COLORS.change));
        });
        more(chg, 30);
        box.appendChild(el('p', { 'class': 'hint', text: 'Guesses from the shape of each transaction, not findings: follow both outputs before relying on one.' }));
      }
    }
    if (known.length) {
      box.appendChild(head('Known wallets', 'known'));
      box.appendChild(ref ? refPicker(ref) : el('p', { 'class': 'hint', text: 'Start a trace or select a wallet to see how these wallets relate to it.' }));
      known.slice(0, 30).forEach(function (n) { box.appendChild(walletRow(n)); }); more(known, 30);
      box.appendChild(el('p', { 'class': 'hint', text: 'On the built-in list or a label list you loaded. A name is somebody\'s claim, not proof.' + (ref ? ' A route follows the coins that were spent, in order; it is a lead, not proof of who owns what.' : '') }));
    }
    moneyBlock(box, { row: row, head: head });
    lossesBlock(box, { row: row, head: head });
    trailBlock(box, { row: row, head: head });
    patternsBlock(box, { row: row, head: head });
    holdingBlock(box, { row: row, head: head });
    handoffBlock(box, { row: row, head: head });
    suggestBlock(box, { row: row, head: head });
    endsBlock(box, { row: row, head: head });
    var sk = an.clusters.skipped;
    if (sk.coinjoin || sk.excluded) box.appendChild(el('p', { 'class': 'hint', text: (sk.coinjoin ? sk.coinjoin + ' CoinJoin-like transaction' + (sk.coinjoin === 1 ? '' : 's') : '') + (sk.coinjoin && sk.excluded ? ' and ' : '') + (sk.excluded ? sk.excluded + ' you excluded' : '') + ' not used to link addresses.' }));
    if (!kinds.length && !cl.length) box.appendChild(el('p', { 'class': 'hint', text: loaded ? 'Nothing notable in the ' + loaded + ' transaction' + (loaded === 1 ? '' : 's') + ' loaded.' : 'Load transactions to look for patterns.' }));
  }

  /** Patterns, the change guess and the common-input link for one transaction, in the details panel. */
  // ---- where the money that went into one transaction came from (HoplineSources) -------------------
  var SRC = HoplineSources, sourcesMemo = { w: null, key: '', res: null };
  /** The inputs of one transaction sorted by what the loaded transactions say about the coin each spends (HoplineSources.of), or null without a reference that has money or for a transaction that is not loaded. */
  function sourcesOf(txid) {
    var w = moneyNow(); if (!w) return null;
    var key = txid + '|' + labelsSig() + '|' + state.knownVersion;
    if (sourcesMemo.w !== w || sourcesMemo.key !== key) { sourcesMemo.w = w; sourcesMemo.key = key; sourcesMemo.res = SRC.of(state.graph, txid, { share: w.shareOf, name: function (id) { return stopName(id) || ''; } }); }
    return sourcesMemo.res;
  }
  /** What looking further changed, in words. */
  function sourcesChange(a, b) {
    if (!a || !b) return '';
    return 'From the starting point: ' + plural(b.trail.count, 'input') + ' (' + a.trail.count + ' before); may include it: ' + b.mixed.count + ' (' + a.mixed.count + '); not looked at yet: ' + b.open.count + ' (' + a.open.count + ').';
  }
  /** Load the transactions that made the coins nobody has looked at, the biggest first, within the request limit of the Auto-expand settings. They are loaded, not shown on the canvas. */
  function sourcesLookUp(txid, fr) {
    var cap = Math.min(fr.txids.length, state.auto.maxReq), ids = fr.txids.slice(0, cap), before = sourcesOf(txid), said = '';
    return run('Look up what funded ' + S.shortId(txid, 6), function () {
      return state.explorer.loadMany(ids, cap, false).then(function (r) {
        state.moneyRev = (state.moneyRev || 0) + 1; said = sourcesChange(before, sourcesOf(txid));
        return r;
      });
    }, { maxRequests: state.auto.maxReq, note: function () { return said; } }).then(function (r) { updateFindings(); showInspector(); return r; });
  }
  function sourcesSection(n) {
    var starts = routeStarts(), r = starts.length === 1 && starts[0] === n.id ? null : sourcesOf(n.txid);       // measured from the transaction itself it would say nothing; null too for one that is not loaded or is a coinbase
    if (!r || !r.shown) return null;
    var names = starts.map(routeName).join(', '), box = el('div', { 'class': 'insp-section', 'data-sources': '1' }, [el('span', { 'class': 'lbl', text: 'Where its money came from' })]);
    function btc(sats) { return S.fmtBtc(sats) + ' BTC'; }
    box.appendChild(el('p', { 'class': 'hint', text: plural(r.nIn, 'input') + ' put ' + btc(r.total) + ' into this transaction. Each input is sorted by what the loaded transactions say about the coin it spends, measured from ' + names + '. Not a finding: it is what is loaded, and "not looked at" is not "not from there".' }));
    var list = el('div', { 'class': 'linkrows' });
    function group(key, label, color, tip, amountText) {
      var g = r[key]; if (!g.count) return;
      var ids = [], seen = {}; r.inputs.forEach(function (x) { if (x.status === key && !seen[x.id]) { seen[x.id] = 1; ids.push(x.id); } });
      var dot = el('span', { text: '● ' }); dot.style.color = color;
      var b = el('button', { type: 'button', 'class': 'linkrow', 'data-sources-group': key, title: tip + ' Select these ' + plural(ids.length, 'wallet') + '.', onclick: function () { selectIds(ids, 'input wallets (' + label.toLowerCase() + ')'); } },
        [el('span', { text: '' }, [dot, label + ' · ' + plural(g.count, 'input') + ' · ' + (amountText || btc(g.sats))])]);
      list.appendChild(b);
    }
    group('trail', 'From the starting point', '#3ddc97', 'The ledger followed all of each of these coins from the starting point.');
    group('mixed', 'May include it', '#f2c94c', 'Its money was mixed with others\' on the way, or lies behind a spend that gave no range: part of the coin can be the starting point\'s.',
          r.mixed.count ? btc(r.mixed.sats) + ', of which ' + (r.mixed.lo === r.mixed.hi ? btc(r.mixed.hi) : S.fmtBtc(r.mixed.lo) + ' to ' + btc(r.mixed.hi)) + ' can be the starting point\'s' : '');
    group('looked', 'Looked at, none found', '#4da3ff', 'The transaction that made each coin is loaded and no coin of the starting point was found within ' + plural(r.depth, 'step') + ' back.');
    group('open', 'Not looked at yet', '#9aa3ad', 'The transaction that made each coin is not loaded: nothing is known about where it came from.');
    box.appendChild(list);
    if (r.looked.deeper) box.appendChild(el('p', { 'class': 'hint', 'data-sources-deeper': '1', text: plural(r.looked.deeper, 'input') + ' of those looked at ' + (r.looked.deeper === 1 ? 'has' : 'have') + ' loaded transactions further back than the ' + plural(r.depth, 'step') + ' searched: the search stopped there, not at the end of what is loaded.' }));
    if (r.missing.count || r.missing.sats) box.appendChild(el('p', { 'class': 'hint', text: plural(r.missing.count, 'input') + (r.missing.sats ? ' (' + btc(r.missing.sats) + ')' : '') + ' of this transaction are not in the graph: it is only partly loaded.' }));
    if (r.names.length) box.appendChild(el('p', { 'class': 'hint', text: 'Wallets with a name: ' + r.names.slice(0, 4).map(function (x) { return x.label + ' × ' + x.count + ' (' + btc(x.sats) + ')'; }).join(', ') + (r.names.length > 4 ? ' …' : '') + '.' }));
    var fr = r.frontier, acts = [];
    if (fr) {
      var cap = Math.min(fr.txids.length, state.auto.maxReq), host = state.client ? hostOf(state.client.base) : 'the data source';
      acts.push(el('button', { type: 'button', 'data-sources-lookup': '1', text: (fr.level ? 'Look one step further back: ' : 'Look up ') + plural(cap, 'transaction') + (cap < fr.txids.length ? ' of ' + fr.txids.length : ''),
        title: 'Asks ' + host + ' for ' + plural(cap, 'transaction') + ', one request each (at most ' + state.auto.maxReq + ': the request limit under Auto-expand), the biggest coins first. They are loaded, not drawn.', onclick: function () { sourcesLookUp(n.txid, fr); } }));
    }
    acts.push(el('button', { type: 'button', text: 'Copy table', title: 'Every input with its group, tab separated', onclick: function () { copy(SRC.text(r), 'the table of inputs'); } }));
    acts.push(el('button', { type: 'button', text: 'Download CSV', onclick: function () { download('hopline-sources-' + S.shortId(n.txid, 6) + '-' + new Date().toISOString().slice(0, 10) + '.csv', '\ufeff' + SRC.csv(r), 'text/csv;charset=utf-8'); } }));
    box.appendChild(el('div', { 'class': 'insp-actions' }, acts));
    if (fr && r.further) box.appendChild(el('p', { 'class': 'hint', text: plural(r.further, 'more transaction') + (r.further === 1 ? ' lies' : ' lie') + ' further back, beyond the ones above.' }));
    return box;
  }

  function txAnalysisSection(n) {
    if (!n.loaded) return null;
    var r = analysis().tx.get(n.id), v = AN.txView(state.graph, n.id), parts = [], ch = r && r.change;
    if (r && r.flags.length) {
      var s = el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Patterns' })]);
      r.flags.forEach(function (f) { var t = el('span', { 'class': 'flagtag', text: f.short }); t.style.color = f.color; s.appendChild(el('p', { 'class': 'hint' }, [t, f.title])); });
      if (r.chain) s.appendChild(chainActions(n.id, r.chain));
      parts.push(s);
    }
    var carried = analysis().carried ? analysis().carried.get(n.id) : null;
    if (carried && carried.length) {                                                          // what the sender's Hopline marked on a transaction that arrived only partly: said apart, unchecked
      var cs = el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Patterns the sender saw' })]);
      carried.forEach(function (f) { var t = el('span', { 'class': 'flagtag', text: f.short }); t.style.color = f.color; cs.appendChild(el('p', { 'class': 'hint' }, [t, f.title])); });
      parts.push(cs);
    }
    if (ch) {
      var s2 = el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: AN.changeTitle(ch.confidence) })]);
      s2.appendChild(el('p', { 'class': 'hint' }, [el('b', { text: 'Output ' + ch.vout + (ch.address ? ' → ' + S.shortId(ch.address, 8) : '') }), ' · ' + amountText(ch.amount, n.time) + ' · ' + ch.confidence + ' confidence']));
      var ul = el('ul', { 'class': 'reasons' }); ch.reasons.forEach(function (x) { ul.appendChild(el('li', { text: x })); }); s2.appendChild(ul);
      s2.appendChild(el('div', { 'class': 'insp-actions' }, [
        el('button', { type: 'button', text: 'Select that output', onclick: function () { selectIds([ch.id], 'outputs'); } }),
        el('button', { type: 'button', text: 'Follow the change ▶▶', title: 'Auto-expand forward along this output only', onclick: function () { autoExpand(n.id, { dir: 'next', follow: 'change' }); } })]));
      s2.appendChild(el('p', { 'class': 'hint', text: AN.changeCaution(ch) }));
      parts.push(s2);
    } else if (v && v.complete && !v.coinbase && AN.payOuts(v).length >= 2) {
      parts.push(el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Likely change' }), el('p', { 'class': 'hint', text: 'None named: the evidence does not single out one output.' })]));
    }
    if (v && v.complete && !v.coinbase) {
      var owners = new Set(v.inputs.filter(function (i) { return i.address; }).map(function (i) { return i.address; })).size;
      if (owners >= 2) {
        var mix = AN.coinjoinLike(v), btn = null, text;
        if (n.noCluster) { text = 'Its ' + owners + ' input addresses are NOT linked: you excluded this transaction.'; btn = el('button', { type: 'button', text: 'Link them again', onclick: function () { setNoCluster(n.id, false); } }); }
        else if (mix) text = 'Its input addresses are not linked: it looks like a CoinJoin, so they are probably different owners.';
        else { text = 'Its ' + owners + ' input addresses are treated as one owner (they were spent together).' + (r && r.flags.some(function (f) { return f.sweep; }) ? ' This looks like a service sweeping its deposit addresses, so that owner is probably the service, and the people who paid into those addresses are not linked to each other by it.' : ''); btn = el('button', { type: 'button', text: 'Not the same owner: exclude', title: 'Leave this transaction out of address clusters (a CoinJoin, a PayJoin, a shared wallet)', onclick: function () { setNoCluster(n.id, true); } }); }
        parts.push(el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Address link' }), el('p', { 'class': 'hint', text: text }), btn ? el('div', { 'class': 'insp-actions' }, [btn]) : null]));
      }
    }
    var from = sourcesSection(n); if (from) parts.push(from);
    return parts;
  }

  /** The cluster an address belongs to, in the details panel. */
  function addrClusterSection(n) {
    var cl = analysis().clusters.byAddr.get(n.id); if (!cl) return null;
    var s = el('div', { 'class': 'insp-section' }, [el('span', { 'class': 'lbl', text: 'Cluster ' + cl.label })]), g = state.graph;
    s.appendChild(el('p', { 'class': 'hint', text: cl.size + ' addresses were spent together in ' + cl.txs.length + ' transaction' + (cl.txs.length === 1 ? '' : 's') + ', which usually means one owner. It is a guess: a CoinJoin or a service sharing a wallet can break it.' }));
    if (cl.service) s.appendChild(el('p', { 'class': 'hint', text: (cl.sweeps.length === cl.txs.length ? (cl.txs.length === 1 ? 'The transaction that linked them looks' : 'All ' + cl.txs.length + ' transactions that linked them look') : cl.sweeps.length + ' of the ' + cl.txs.length + ' transactions that linked them look') + ' like a service sweeping its deposit addresses. Then the owner is probably the service, not the people who paid into the addresses: two payers whose coins were swept together are not linked by it, and tagging the whole cluster would tag the service and every one of them.' }));
    s.appendChild(el('div', { 'class': 'insp-actions' }, [
      el('button', { type: 'button', text: 'Select the cluster', onclick: function () { selectIds(cl.addrs, 'addresses of ' + cl.label); } }),
      el('button', { type: 'button', text: 'Copy ' + plural(cl.addrs.length, 'address', 'addresses'), title: 'One per line', onclick: function () { copy(cl.addrs.map(plainId).join(NL), plural(cl.addrs.length, 'address', 'addresses')); } }),
      el('button', { type: 'button', text: 'Tag the cluster…', title: 'Tag every address of the cluster at once', onclick: function () { openTagEditor(cl.addrs.filter(function (id) { return g.nodes.has(id); })); } })]));
    var list = el('div', { 'class': 'linkrows' });
    cl.addrs.slice(0, 8).forEach(function (id) {
      var a = g.nodes.get(id), who = a ? (a.label || (KNOWN[a.address] && KNOWN[a.address].label) || S.shortId(a.address, 8)) : id;
      list.appendChild(withCopy(el('button', { type: 'button', 'class': 'linkrow', title: id, onclick: function () { navigate(id, { light: true }); } }, [el('span', { text: (id === n.id ? '● ' : '') + who })]), a ? a.address : plainId(id), 'address'));
    });
    if (cl.addrs.length > 8) list.appendChild(el('div', { 'class': 'hint', text: '… and ' + (cl.addrs.length - 8) + ' more' }));
    s.appendChild(list);
    return s;
  }

  function autoButtons(n) {
    var hops = state.auto.hops;
    return el('div', { 'class': 'insp-actions' }, [
      el('button', { type: 'button', text: 'Auto-expand ▶▶', title: 'Follow the money forward, ' + hops + ' transactions deep (settings under Auto-expand)', onclick: function () { autoExpand(n.id, { dir: 'next' }); } }),
      el('button', { type: 'button', text: '◀◀ Auto-expand', title: 'Follow the money backward, ' + hops + ' transactions deep', onclick: function () { autoExpand(n.id, { dir: 'prev' }); } })]);
  }

  // ---- auto-expand: follow the money several transactions deep -------------------------------------
  var FOLLOW_HINT = {
    all: 'Follows every spent output, the largest first, up to the limit per transaction. The wallets it does not follow stay on screen so you can expand them by hand.',
    largest: 'Follows only the largest output of each transaction.',
    change: 'Follows the output that most likely returns to the sender, and stops where the evidence is not clear enough to name one.',
    peel: 'Follows the large output of each transaction that has one input and two outputs, the small one at most half the large one and not dust-sized (under 1,000 satoshis), and stops at anything else. Forward only.'
  };
  function autoTarget() {
    var sel = Array.from(state.selected).filter(walletOrTx);
    if (sel.length === 1) return sel[0];
    return !sel.length && state.focus && walletOrTx(state.focus) ? state.focus : null;
  }
  function syncAutoUi() {
    var a = state.auto;
    setSeg('autoDirSeg', 'data-dir', a.dir);
    $('autoHops').value = a.hops; $('autoFollow').value = a.follow; $('autoMaxTx').value = a.maxTx; $('autoMaxReq').value = a.maxReq; $('autoPerTx').value = a.perTx; $('autoMin').value = a.minSats;
    $('autoStopLabel').checked = a.stopLabel; $('autoStopMix').checked = a.stopMix;
    $('anFlags').checked = state.analysis.flags; $('anChange').checked = state.analysis.change; $('anClusters').checked = state.analysis.clusters;
    $('anKPeel').checked = state.analysis.kinds.peel; $('anKConsol').checked = state.analysis.kinds.consolidation; $('anKBatch').checked = state.analysis.kinds.batch; $('anKCoinjoin').checked = state.analysis.kinds.coinjoin; $('anKRound').checked = state.analysis.kinds.round; $('anKSwap').checked = state.analysis.kinds.swap; $('anKOmni').checked = state.analysis.kinds.omni;
    $('anRoundMin').value = String(state.analysis.round.minSats / 1e8); $('anRoundZeros').value = String(state.analysis.round.minZeros); syncAssistUi();
    updateAutoUi();
  }
  function updateAutoUi() {
    var a = state.auto, id = autoTarget(), btn = $('autoGo');
    $('autoFollowHint').textContent = FOLLOW_HINT[a.follow] + (a.dir === 'prev' && (a.follow === 'change' || a.follow === 'peel') ? ' Backward this follows the largest input instead.' : '');
    btn.disabled = !id;
    btn.textContent = id ? 'Auto-expand from ' + focusLabel(id).replace(/^tx /, '') : 'Auto-expand from selected';
    $('autoHint').textContent = id ? '' : 'Select a transaction or a wallet first.';
  }
  function readAuto() {
    state.auto = cleanAuto({ dir: state.auto.dir, hops: $('autoHops').value, follow: $('autoFollow').value, maxTx: $('autoMaxTx').value, maxReq: $('autoMaxReq').value, perTx: $('autoPerTx').value, minSats: $('autoMin').value,
                             stopLabel: $('autoStopLabel').checked, stopMix: $('autoStopMix').checked });
    syncAutoUi(); savePrefs();
  }

  function successorOpts(o) {
    return { follow: o.follow, perTx: o.perTx, minSats: o.minSats, stopAtMix: o.stopMix, mark: o.stopLabel ? markOf : null, known: function (a) { return !!markOf(a); } };
  }
  /** The transactions a wallet's money went through (forward) or came from (backward), largest first. */
  function txNeighbourIds(id, dir, limit) {
    var g = state.graph, rows = Array.from(TR.neighbours(g, id, dir).values()).filter(function (r) { return r.type === 'tx'; });
    rows.sort(function (a, b) { return b.amount - a.amount; });
    return rows.slice(0, limit).map(function (r) { return g.nodes.get(r.id).txid; });
  }
  /** Where the walk went, transaction by transaction, as the rules see it now (the same call the walk made). */
  function walkSteps(w, dir, sopts) {
    return (w.asked || []).map(function (a) { return { txid: a.txid, level: a.level, res: AN.successors(state.graph, ID.tx(a.txid), dir, sopts) }; });
  }

  /** In the Trace layout: show what the walk loaded, placed in columns beside the vertex it came from. Returns the ids shown. */
  /** Show these vertices (the ones not already shown) next to the one that led to them, in the direction the money moves; what is shown is added to `revealed`. */
  function tracePut(parentId, ids, dir, revealed) {
    var g = state.graph, T = state.trace, fresh = [];
    ids.forEach(function (id) { if (g.nodes.has(id) && !T.shown.has(id) && fresh.indexOf(id) < 0) fresh.push(id); });
    if (!fresh.length) return;
    TR.place(T.pos, parentId, dir, { primary: fresh.map(function (id) { return { id: id }; }), secondary: [] }).forEach(function (p, id) { T.pos.set(id, p); });
    fresh.forEach(function (id) { traceUnfold(id); T.shown.add(id); T.prov.set(id, { via: parentId, dir: dir }); revealed.push(id); });
  }
  function traceRevealWalk(startId, dir, w, steps) {
    var g = state.graph, T = state.trace, revealed = [], loadedAt = new Set();
    unfoldLog = [];
    w.levels.forEach(function (l) { l.forEach(function (t) { loadedAt.add(t); }); });
    function put(parentId, ids) { tracePut(parentId, ids, dir, revealed); }
    if (g.nodes.get(startId).type === 'addr') put(startId, (w.levels[0] || []).map(ID.tx));
    steps.forEach(function (st) {
      var tx = ID.tx(st.txid);
      if (!T.shown.has(tx)) return;
      put(tx, st.res.items.map(function (it) { return it.id; }));
      st.res.items.forEach(function (it) { if (it.followed && it.spender && loadedAt.has(it.spender)) put(it.id, [ID.tx(it.spender)]); });
    });
    revealed.unfolded = unfoldLog; unfoldLog = null;
    return revealed;
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }
  /** The line under the canvas: how many vertices are loaded and how many of them are on screen. The difference is what the "Not on screen" chip counts. */
  function loadedAndShown(loaded, shown) { return fmtInt(loaded) + (loaded === 1 ? ' vertex' : ' vertices') + ' loaded · ' + fmtInt(shown) + ' shown'; }

  /** One sentence on what happened, one on why it stopped, and the details of how each branch ended. */
  function autoMessage(w, steps, dir, o) {
    var hops = Math.max(0, w.levels.length - 1);
    var msg = 'Followed ' + (dir === 'next' ? 'forward' : 'backward') + ' ' + plural(hops, 'hop') + ': ' + plural(w.loadedNew, 'new transaction') + ' loaded, ' + plural(w.requests, 'request') + '.';
    var ends = { unspent: 0, labelled: 0, mix: 0, change: 0, peel: 0, unknown: 0, coinbase: 0 }, names = [];
    steps.forEach(function (st) {
      var s = st.res.stop;
      if (s) { if (/CoinJoin/.test(s)) ends.mix++; else if (/clear change/.test(s)) ends.change++; else if (/peel step/.test(s)) ends.peel++; else if (/coinbase/.test(s)) ends.coinbase++; }
      st.res.items.forEach(function (it) {
        if (!it.why) return;
        if (/^labelled/.test(it.why)) { ends.labelled++; var nm = it.why.slice(10); if (names.indexOf(nm) < 0 && names.length < 3) names.push(nm); }
        else if (it.why === 'unspent') ends.unspent++;
        else if (/not known/.test(it.why)) ends.unknown++;
      });
    });
    var bits = [];
    if (ends.labelled) bits.push(plural(ends.labelled, 'output') + ' reached a labelled wallet (' + names.join(', ') + ')');
    if (ends.mix) bits.push(plural(ends.mix, 'transaction') + ' looked like a CoinJoin');
    if (ends.change) bits.push(plural(ends.change, 'transaction') + ' had no clear change output');
    if (ends.peel) bits.push(plural(ends.peel, 'transaction') + ' was not a peel step');
    if (ends.unspent) bits.push(plural(ends.unspent, 'output') + ' unspent');
    if (ends.unknown) bits.push(plural(ends.unknown, 'output') + ' with no known spender');
    if (bits.length) msg += ' Ended at: ' + bits.join(', ') + '.';
    if (w.reason === 'cap-tx') msg += ' Stopped at the limit of ' + plural(o.maxTx, 'transaction') + (w.left ? ' (' + w.left + ' more known, not loaded)' : '') + '.';
    else if (w.reason === 'cap-requests') msg += ' Stopped at the limit of ' + plural(o.maxReq, 'request') + '.';
    else if (w.reason === 'cancelled') msg += ' Cancelled: what was loaded is kept.';
    else if (hops < o.hops && !bits.length) msg += ' Nothing further to follow.';
    return msg;
  }

  /**
   * Follow the money several transactions deep from a transaction or a wallet. `over` overrides the panel's settings
   * ({dir, follow, hops, ...}). The load is one cancellable action under the request limit; in the Trace layout what it
   * loaded is shown, in one step that Ctrl+Z takes back.
   */
  function autoExpand(id, over) {
    var o = Object.assign({}, state.auto, over || {}), g = state.graph, n = g.nodes.get(id);
    if (!n || (n.type !== 'tx' && n.type !== 'addr')) { toast('Select a transaction or a wallet to expand from.'); return Promise.resolve(false); }
    if (traceOn() && !state.trace.shown.has(id)) { toast('That vertex is not on screen: show it first.'); return Promise.resolve(false); }
    var dir = o.dir === 'prev' ? 'prev' : 'next', sopts = successorOpts(o), walk = null;
    var title = 'Auto-expand ' + (dir === 'next' ? 'forward' : 'backward') + ' from ' + S.shortId(n.type === 'tx' ? n.txid : n.address, 6);
    return run(title, function () {
      var ex = state.explorer, total = { added: 0, addedEdges: 0, requests: 0, truncated: false, errors: [] };
      function add(r) {
        if (!r) return;
        total.added += r.added || 0; total.requests += r.requests || 0; total.truncated = total.truncated || !!r.truncated; total.errors = total.errors.concat(r.errors || []);
        if (r.failed) total.failed = true;
      }
      return Promise.resolve().then(function () {
        var nd = g.nodes.get(id);
        if (nd.type === 'addr' && !txNeighbourIds(id, dir, 1).length && M.historyOpen(nd, dir)) {            // nothing known on this side yet: ask for the wallet's history
          return ex.expandAddress(nd.address, { pages: state.capPages, cap: state.capPages * 25, after: nd.histNext || undefined }).then(function (r) {
            nd.histNext = r.last || null; nd.histDone = !r.last && !r.truncated && !(r.errors && r.errors.length); add(r);
          });
        }
      }).then(function () {
        var nd = g.nodes.get(id), starts = nd.type === 'tx' ? [nd.txid] : txNeighbourIds(id, dir, o.perTx);
        if (!starts.length) return;
        return ex.walk(starts, { dir: dir, hops: o.hops, maxTx: o.maxTx, successors: function (txid) { return AN.successors(g, ID.tx(txid), dir, sopts); } }).then(function (w) { walk = w; add(w); });
      }).then(function () { return total; });
    }, { maxRequests: o.maxReq }).then(function (r) {
      if (!r) return false;
      if (!walk) { if (!r.failed) toast(n.type === 'addr' ? 'No transactions known ' + (dir === 'next' ? 'spending from' : 'paying') + ' this wallet.' : 'Nothing to follow from here.'); return false; }
      var steps = walkSteps(walk, dir, sopts), msg = autoMessage(walk, steps, dir, o), shownNow = 0;
      if (traceOn()) {
        var T = state.trace, rev = traceRevealWalk(id, dir, walk, steps);
        if (rev.length) { traceRecord({ type: 'reveal', ids: rev.slice(), unfolded: rev.unfolded }); traceChanged(rev, false); shownNow = rev.length; msg += ' ' + plural(rev.length, 'vertex', 'vertices') + ' shown (Ctrl+Z takes them back).'; }
      } else if (state.focusOn && walk.loadedNew) {
        state.focusOn = false; $('focusOn').checked = false; savePrefs(); afterGraphChange({ fit: true });                // a focus view shows at most 3 steps: show the whole path
        msg += ' The Focus view was switched off so the whole path shows.';
      }
      toast(msg, !!(r.errors || []).filter(function (e) { return !/request cap/.test(e); }).length);
      return walk.loadedNew > 0 || shownNow > 0;
    });
  }

  // ---- refresh --------------------------------------------------------------------------------
  function seedPositions(structural) {
    var start = new Map(), rnd = L.rng(5);
    structural.nodes.forEach(function (id) { var p = renderer.positionOf(id); if (p) start.set(id, { x: p.x, y: p.y }); });
    var drawn = viewGraph();
    structural.nodes.forEach(function (id) {
      if (start.has(id)) return;
      var near = drawn.edgesOf(id).map(function (e) { return start.get(e.source === id ? e.target : e.source); }).filter(Boolean)[0];
      if (near) start.set(id, { x: near.x + (rnd() - 0.5) * 80, y: near.y + (rnd() - 0.5) * 80 });
    });
    return start;
  }

  /** o: { relayout, fit, instant } */
  function refresh(o) {
    o = o || {};
    autoTagNew();
    cleanViewGroups();
    var rg = state.graph, g = viewGraph(), f = state.filter;                  // g: the real graph plus the group vertices of a trace or of the other layouts; rg: only what is on the chain
    edgeLabelCache.clear();
    renderer.fitPad = traceOn() ? 120 : 60;                                  // a trace needs room for the expand handles beside the outer vertices
    renderer.insets.bottom = state.focus && g.nodes.has(state.focus) && !traceOn() ? Math.max(84, $('stepbar').offsetHeight + 22) : 0;       // keep the graph clear of the step bar
    analysis();                                                              // the canvas hooks below read the cached result
    applyChain(); redoStillValid();
    var structural = scope();
    var style = S.makeStyle(g, structural, { colorBy: state.colorBy, sizeBy: effectiveSizeBy(), direction: state.arrowDir ? state.dirPalette : null, balanceState: function (n) { return M.balanceState(n, state.dustSats); } });
    function radiusOf(id) { var nd = g.nodes.get(id); return nd ? style.nodeRadius(nd) : 0; }       // how big a shape is drawn: the force layout leaves room for it
    if (traceOn() && state.arrange !== 'columns') {                          // a trace spread over time, by force, or by time and amount: the same layouts as the other views, over what is shown
      if (o.relayout || o.traceChanged || !state.layoutRes || state.layoutRes.arr !== state.arrange) {
        var aopts = state.arrange === 'force' ? { start: seedPositions(structural), seed: 1, radius: radiusOf }
                   : state.arrange === 'timeforce' ? { width: 1600, scale: state.timeScale, start: seedPositions(structural), seed: 1, radius: radiusOf } : { width: 1600, scale: state.timeScale };
        state.layoutRes = L.layout(state.arrange, g, structural, aopts); state.layoutRes.arr = state.arrange;
        state.pinned.forEach(function (p, id) { if (state.layoutRes.pos.has(id)) state.layoutRes.pos.set(id, { x: p.x, y: p.y }); });
        renderer.setPositions(state.layoutRes.pos, !!o.instant || !renderer.cur.size);
      }
    } else if (traceOn()) {
      var T = state.trace, tpos = new Map();
      T.shown.forEach(function (id) { if (g.nodes.has(id) && T.pos.has(id)) tpos.set(id, { x: T.pos.get(id).x, y: T.pos.get(id).y }); });
      T.groups.forEach(function (grp, gid) { if (g.nodes.has(gid) && T.pos.has(gid)) tpos.set(gid, { x: T.pos.get(gid).x, y: T.pos.get(gid).y }); });
      if (o.relayout || o.traceChanged || !state.layoutRes || !state.layoutRes.trace) {
        tpos.forEach(function (p, id) {                                    // new vertices grow out of the one that revealed them
          if (renderer.cur.has(id)) return;
          var via = T.prov.get(id), a = via && renderer.positionOf(via.via);
          if (a) renderer.cur.set(id, { x: a.x, y: a.y });
        });
        state.layoutRes = { pos: tpos, axis: null, trace: true };
        renderer.setPositions(tpos, !!o.instant || !renderer.cur.size);
      }
    } else if (o.relayout || !state.layoutRes || state.layoutRes.trace || state.layoutRes.arr) {
      var opts = state.layout === 'force' ? { start: seedPositions(structural), seed: 1, radius: radiusOf } : state.layout === 'timeline' ? { width: 1600, scale: state.timeScale } : {};
      state.layoutRes = L.layout(state.layout, g, structural, opts);
      state.pinned.forEach(function (p, id) { if (state.layoutRes.pos.has(id)) state.layoutRes.pos.set(id, { x: p.x, y: p.y }); });
      renderer.setPositions(state.layoutRes.pos, !!o.instant || !renderer.cur.size);
    }
    var visible = computeView(f, state.keep, focusOpt(), traceOnly(), hiddenOpt());
    renderer.setData({ graph: g, visible: visible, style: style, known: KNOWN, lockX: lockedToTime, axis: timeScaleOn() && state.layoutRes ? state.layoutRes.axis : marksOn() ? { mode: 'marks' } : null,
                       range: { from: f.timeFrom, to: f.timeTo }, showLabels: state.showLabels, focusId: focusOpt() ? state.focus : null,
                       edgeLabel: state.edgeLabels ? edgeLabelFor : null, bundle: state.bundleEdges,
                       handles: traceOn() ? handlesFor : null, handleMore: traceOn() ? handleSummary : null, seedIds: traceOn() ? new Set(state.trace.seeds) : null, noDim: traceOn(), labelAll: traceOn(), nodeNote: traceOn() ? traceNote : null,
                       nodeFlags: state.analysis.flags ? nodeFlags : null, clusterColor: state.analysis.clusters ? clusterColor : null, edgeMark: state.analysis.change ? changeEdgeMark : null });
    document.body.classList.toggle('axis-on', usesAxis());
    syncBarInset();
    if (o.fit) renderer.fit();
    var fo = focusOpt();
    if (traceOn() && state.trace.seed) {                                      // the group vertices of a trace are drawn but are not loaded vertices: they are counted beside, not in, the shown
      var tGroups = state.trace.groups.size;
      setCounts('Trace from ' + focusLabel(state.trace.seed) + ' · ', loadedAndShown(rg.nodes.size, Math.max(0, visible.nodes.size - tGroups)) + (tGroups ? ' (+' + plural(tGroups, 'group') + ')' : ''));
    } else setCounts(rg.nodes.size && fo ? 'Focus: ' + focusLabel(fo.id) + ' · depth ' + fo.hops + ' · ' : '', rg.nodes.size ? loadedAndShown(rg.nodes.size, visible.nodes.size) + ' · ' + visible.edges.size + ' of ' + rg.edges.size + ' edges' : '');
    $('empty').hidden = rg.nodes.size > 0;
    updateLegend(); updateFindings(); updateAutoUi(); updateTraceUi();
  }

  function afterGraphChange(o) {
    o = o || {};
    state.graph.refreshDerived();
    updateTimebar(); updateAmount(); updateScriptChips();
    refresh({ relayout: true, fit: !!o.fit });
    showInspector(true); textRefresh();
    renderStepBar();
    syncUpdateBtn();
  }

  // ---- legend / filters -----------------------------------------------------------------------
  function updateLegend() {
    var box = $('legend'); box.textContent = '';
    var types = Object.keys(F.scriptTypeCounts(state.graph));
    var lg = S.legend(state.colorBy, types, { minSats: state.dustSats });
    if (lg.gradient) {
      var grad = el('div', { 'class': 'grad' });
      grad.style.background = 'linear-gradient(to right,' + lg.gradient.map(function (s) { return s[1] + ' ' + Math.round(s[0] * 100) + '%'; }).join(',') + ')';
      box.appendChild(grad);
      box.appendChild(el('div', { 'class': 'grad-labels' }, [el('span', { text: 'older' }), el('span', { text: 'newer' })]));
      box.appendChild(legendItem(lg.unknown, 'time unknown'));
    } else lg.items.forEach(function (i) { box.appendChild(legendItem(i.color, i.label, i.hollow)); });
    box.appendChild(el('div', { 'class': 'item', text: 'Edge width = amount · dashed = unspent output' }));
    var dirPal = state.arrowDir ? S.directionPalette(state.dirPalette) : null;
    if (dirPal) { box.appendChild(legendItem(dirPal['in'], 'input arrow: a coin that is spent (wallet into transaction)')); box.appendChild(legendItem(dirPal.out, 'output arrow: a coin that is created (transaction to wallet)')); }
    box.appendChild(el('div', { 'class': 'item', text: effectiveSizeBy() === 'area' ? 'Shape size = value (area proportional to the amount)' : 'Shape size = value (compact scale: sizes differ little)' }));
    if (state.analysis.change && state.an && state.an.changeEdges.size) box.appendChild(legendItem(AN.COLORS.change, 'amber edge = possible or likely change (a guess)'));
    if (state.analysis.flags && state.an && Array.from(state.an.tx.values()).some(function (r) { return r.flags.some(function (f) { return state.analysis.kinds[f.kind] !== false; }); })) {
      box.appendChild(el('div', { 'class': 'item', text: 'rings round a transaction = what the analysis found (one ring each, in the finding’s colour, the first innermost: point at it for the names)' }));
    }
    if (state.analysis.flags && state.analysis.kinds.swap !== false && state.an && Array.from(state.an.tx.values()).some(function (r) { return r.flags.some(function (f) { return f.kind === 'swap'; }); })) {
      box.appendChild(legendItem(AN.COLORS.swap, 'orange ring = a swap memo or a cross-chain request ID: the trail leaves Bitcoin here (what the sender wrote)'));
    }
    if (state.analysis.flags && state.analysis.kinds.omni !== false && state.an && Array.from(state.an.tx.values()).some(function (r) { return r.flags.some(function (f) { return f.kind === 'omni'; }); })) {
      box.appendChild(legendItem(AN.COLORS.omni, 'yellow ring = an Omni Layer instruction (tokens such as USDT): the value moves on the Omni ledger, not in the bitcoin amounts'));
    }
    if (traceOn() && state.trace.groups.size) box.appendChild(el('div', { 'class': 'item groupitem' }, [el('span', { 'class': 'tagsw', text: '▤' }), el('span', { text: 'Stack = several vertices folded into one group (click it to open them)' })]));
    var tags = TG.summarise(Array.from(state.graph.nodes.values()).concat(traceOn() ? Array.from(state.trace.groups.values()) : []));
    if (tags.length) {
      box.appendChild(el('div', { 'class': 'item', style: 'margin-top:6px;color:var(--text)', text: 'Tags (click to select them)' }));
      tags.forEach(function (t) {
        var glyph = el('span', { 'class': 'tagsw', text: SHAPE_GLYPH[t.shape] || '●' }); if (t.color) glyph.style.color = t.color;
        box.appendChild(el('div', { 'class': 'item tagitem', role: 'button', tabindex: '0', title: t.name,
                                    onclick: function () { selectTag(t.tag); }, onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectTag(t.tag); } } },
                           [glyph, el('span', { text: t.tag + ' ' + t.count })]));
      });
    }
  }
  function selectTag(tag) {
    var ids = Array.from(state.graph.nodes.values()).filter(function (n) { return n.tag === tag; }).map(function (n) { return n.id; });
    if (traceOn()) state.trace.groups.forEach(function (gr, gid) { if (gr.tag === tag) ids.push(gid); });
    state.selected = new Set(ids); state.selectedEdge = null; syncSelection();
    toast(ids.length + ' vertices tagged ' + tag + ' selected.');
  }
  function legendItem(color, text, hollow) {
    var sw = el('span', { 'class': 'sw' }); sw.style.background = color;
    if (hollow) { sw.style.background = 'transparent'; sw.style.border = '2px dashed ' + color; sw.style.boxSizing = 'border-box'; }                // a wallet whose balance was not read is drawn this way
    return el('div', { 'class': 'item' }, [sw, el('span', { text: text })]);
  }

  function updateScriptChips() {
    var box = $('scriptTypes'); box.textContent = '';
    var counts = F.scriptTypeCounts(state.graph), hidden = new Set(state.filter.hiddenScriptTypes);
    var names = Object.keys(counts).sort();
    if (!names.length) { box.appendChild(el('span', { 'class': 'hint', text: 'none yet' })); return; }
    names.forEach(function (t) {
      var cb = el('input', { type: 'checkbox', 'aria-label': t }); cb.checked = !hidden.has(t);
      cb.addEventListener('change', function () {
        var set = new Set(state.filter.hiddenScriptTypes); if (cb.checked) set.delete(t); else set.add(t);
        state.filter.hiddenScriptTypes = Array.from(set); refresh({ relayout: true }); scheduleSave();
      });
      var sw = el('span', { 'class': 'sw' }); sw.style.background = S.SCRIPT_COLORS[t] || S.SCRIPT_COLORS.unknown;
      box.appendChild(el('label', { 'class': 'chip' }, [cb, sw, el('span', { text: t + ' ' + counts[t] })]));
    });
  }

  // amount slider: log scale between 0 and the largest edge
  function amountFromSlider(p) { p = Number(p); if (p <= 0 || state.amountMax < 1) return 0; return Math.max(1, Math.round(Math.pow(10, p / 1000 * Math.log10(state.amountMax + 1)) - 1)); }
  function sliderFromAmount(a) { if (!a || state.amountMax < 1) return 0; return Math.min(1000, Math.round(Math.log10(a + 1) / Math.log10(state.amountMax + 1) * 1000)); }
  function updateAmount() {
    state.amountMax = F.amountRange(state.graph, scope({ minAmount: 0, maxAmount: null }).edges).max;
    $('minAmount').disabled = state.amountMax < 1;
    $('minAmount').value = sliderFromAmount(state.filter.minAmount);
    var a = state.filter.minAmount;
    $('minAmountOut').textContent = a ? '≥ ' + fmtInt(a) + ' sat (' + S.fmtBtc(a) + ' BTC)' : 'off';
  }
  function setMinAmount(a, fromSlider) {
    state.filter.minAmount = a;
    if (!fromSlider) $('minAmount').value = sliderFromAmount(a);
    $('minAmountOut').textContent = a ? '≥ ' + fmtInt(a) + ' sat (' + S.fmtBtc(a) + ' BTC)' : 'off';
    refresh({ relayout: true }); scheduleSave();
  }

  // ---- marked periods: a stretch of time the analyst names, drawn on the time line and counted against a wallet's deposits ----------------------------------------------
  /** The Marked periods list under Controls, and the count in its title. */
  function renderPeriods() {
    var box = $('periodList'), out = $('periodCount'); if (!box) return;
    box.textContent = ''; out.textContent = state.periods.length ? '(' + state.periods.length + ')' : '';
    state.periods.forEach(function (p) {
      box.appendChild(el('div', { 'class': 'rowcopy' }, [
        el('p', { 'class': 'hint' }, [el('b', { text: p.label || 'Unnamed period' }), ' · ' + PD.formatTime(p.from) + ' to ' + PD.formatTime(p.to) + ' UTC']),
        el('button', { type: 'button', 'class': 'icon-only', title: 'Remove this period', 'aria-label': 'Remove the period ' + (p.label || 'unnamed'), text: '×', onclick: function () { removePeriod(p.id); } })]));
    });
    drawHistogram(); showInspector(true);
  }
  function periodError(text) { var e = $('periodErr'); e.textContent = text || ''; e.hidden = !text; }
  function addPeriod() {
    var r = PD.add(state.periods, $('periodLabel').value, $('periodFrom').value, $('periodTo').value);
    if (!r.ok) { periodError(r.error); return; }
    periodError(''); state.periods = r.list; $('periodLabel').value = ''; $('periodFrom').value = ''; $('periodTo').value = '';
    renderPeriods(); scheduleSave(); toast('Marked. It is on the time line, and a wallet\'s details count its deposits against it.');
  }
  function removePeriod(id) { state.periods = state.periods.filter(function (p) { return p.id !== id; }); renderPeriods(); scheduleSave(); }
  /** The range drawn on the time line becomes the start and the end of a new period: only the name is left to type. */
  function markFromRange() {
    var r = state.expandRange; if (!r) return;
    if (state.sideCollapsed && !$('sideTab').hidden) $('sideTab').click();
    $('periodSection').open = true;
    $('periodFrom').value = PD.formatTime(r.from); $('periodTo').value = PD.formatTime(Math.ceil(r.to / 60) * 60);
    periodError(''); $('periodLabel').focus();
  }
  /** The transactions of one wallet in a graph, each with what it brought the wallet net: [{ time, net, loaded }]. A deposit is one that brought more than it took out, the same test the wallet's own list uses for its in arrow. */
  function periodRows(g, id) {
    var by = new Map(), rows = [];
    g.edgesOf(id).forEach(function (e) {
      var key = e.kind === 'out' && e.target === id ? 'recv' : e.kind === 'in' && e.source === id ? 'sent' : null;
      if (!key) return;
      var o = by.get(e.txid) || { recv: 0, sent: 0 }; o[key] += e.amount; by.set(e.txid, o);
    });
    by.forEach(function (o, txid) { var t = g.nodes.get(ID.tx(txid)); rows.push({ time: t && t.time != null ? t.time : null, net: o.recv - o.sent, loaded: !!t && t.loaded !== false }); });
    return rows;
  }
  function depositsOf(rows) { return rows.filter(function (r) { return r.net > 0; }).map(function (r) { return { time: r.time, sats: r.net }; }); }
  function periodBtc(x) { return S.fmtBtc(x) + ' BTC'; }
  /** For the report: each marked period with, for the wallets that matter (those tagged THREAT or VICTIM and the ones the trace starts from; at most 10), what the period says about their deposits in this graph. */
  function reportPeriods(sub, ids) {
    if (!state.periods.length) return [];
    var wallets = ids.filter(function (id) { var n = sub.nodes.get(id); return n && n.type === 'addr'; }).slice(0, 10);
    return state.periods.map(function (p) {
      return { label: p.label, from: p.from, to: p.to, wallets: wallets.map(function (id) {
        var n = sub.nodes.get(id), rows = periodRows(sub, id);
        return { address: n.address, tag: n.tag || '', loaded: rows.filter(function (r) { return r.loaded; }).length, text: PD.sentence(PD.stats(depositsOf(rows), p), p, { btc: periodBtc }) };
      }) };
    });
  }
  /**
   * For the report: the group comparisons of this session, with exactly the numbers of the card on screen, in its words (HoplineTiming.describe), the numbers behind them, and the sample of the chain if one
   * was read for the same blocks. Only a comparison whose two groups are wholly in the report goes in: no wallet of either hidden, every transaction of either on screen. The others are counted as left
   * out, so that nothing hidden or off screen is named or counted. A starting point that is hidden is not named. Never more than 10.
   */
  function reportComparisons(vis, hid) {
    if (!cmps.length) return { items: [], off: 0 };
    var g = state.graph, full = analysis(), shown = HoplineTiming.trailsWithout(timingTrails(), hid);
    function groupHidden(key) {
      if (!hid) return false;
      if (hid.has(key)) return true;
      var cl = full.clusters.list.filter(function (c) { return c.label === key; })[0];
      return !!cl && cl.addrs.some(function (a) { return hid.has(a); });
    }
    function allShown(key) { var ok = true; g.nodes.forEach(function (n, id) { if (ok && n.type === 'tx' && !vis.nodes.has(id) && HoplineTiming.groupOf(g, full, id) === key) ok = false; }); return ok; }
    var items = [], off = 0;
    cmps.forEach(function (c) {
      var ka = HoplineTiming.groupOf(g, full, c.ids[0]), kb = HoplineTiming.groupOf(g, full, c.ids[1]);
      if (!ka || !kb || items.length >= 10 || c.ids.some(function (id) { return hid && hid.has(id); }) || groupHidden(ka) || groupHidden(kb) || !allShown(ka) || !allShown(kb)) { off++; return; }
      var r = HoplineTiming.compareGroups(g, full, ka, kb, { label: timingLabel, trails: shown });
      if (r.error) { off++; return; }
      var res = habitChainResult(r.groups[0].heights.concat(r.groups[1].heights)), words = cmpWords(r, res);
      items.push({ words: words, groups: r.groups.map(function (x) { return { key: x.key, label: x.label, signed: x.signed, first: x.first, last: x.last, wallets: x.wallets, trails: x.trails }; }),
                   pairs: r.pairs.slice(0, 200).map(function (p) { return { txids: p.txids, why: p.why, gapSeconds: p.gapSeconds, height: p.height }; }), pairCount: r.pairs.length, expected: r.expected,
                   habits: { rows: r.habits.rows, combination: r.habits.combination, changeMatches: r.habits.changeMatches, canvasTransactions: r.habits.canvasTransactions, minBase: r.habits.minBase },
                   startingPoints: r.startingPoints, considerations: r.considerations,
                   chain: res ? { n: res.n, blocks: res.blocks.map(function (b) { return { height: b.height, time: b.time, failed: !!b.failed }; }), source: res.source, at: res.at, requests: res.requests, tally: res.tally } : null });
    });
    return { items: items, off: off };
  }
  /** What a marked period says about a wallet: its deposits before, inside and after, among the transactions of the wallet that are loaded. Null with no period or nothing loaded. */
  function periodSection(n) {
    if (!state.periods.length) return null;
    var rows = periodRows(state.graph, n.id); if (!rows.length) return null;
    var deps = depositsOf(rows);
    var box = el('div', { 'class': 'insp-section periods' }, [el('span', { 'class': 'lbl', text: 'Marked periods' })]);
    state.periods.forEach(function (p) {
      box.appendChild(el('p', { 'class': 'hint' }, [el('b', { text: (p.label || 'Unnamed period') + ' ' }), '(' + PD.formatTime(p.from) + ' to ' + PD.formatTime(p.to) + ' UTC): ' + PD.sentence(PD.stats(deps, p), p, { btc: periodBtc })]));
    });
    var unloaded = rows.filter(function (r) { return !r.loaded; }).length;
    box.appendChild(el('p', { 'class': 'hint', text: 'Counts the ' + plural(rows.length, 'transaction') + ' of this wallet that ' + (rows.length === 1 ? 'is' : 'are') + ' in the graph' + (unloaded ? ' (' + unloaded + ' of them not loaded, so ' + (unloaded === 1 ? 'its' : 'their') + ' time is unknown and ' + (unloaded === 1 ? 'it is' : 'they are') + ' in none of the counts)' : '') + (n.txCount != null && rows.length < n.txCount ? ' (it has ' + fmtInt(n.txCount) + ' on chain, so the counts can grow)' : '')
                                        + '. A deposit is a transaction that brought the wallet more than it took out. A period is your own mark: a deposit inside it says when the money came, not why.' }));
    return box;
  }

  // ---- time bar -------------------------------------------------------------------------------
  function timeOfSlider(v) { var b = state.tb; return Math.round(b.min + (Number(v) / 1000) * (b.max - b.min)); }
  function sliderOfTime(t) { var b = state.tb; return Math.round((t - b.min) / (b.max - b.min) * 1000); }
  function timebarEnabled() { return state.tb.min != null && state.tb.max > state.tb.min; }

  function updateTimebar() {
    var sc = scope(); state.scopeNodes = sc.nodes;
    var b = state.graph.timeBounds(sc.nodes); state.tb = b;
    var dots = [];
    state.graph.nodes.forEach(function (n) { if (n.type === 'tx' && n.time != null && sc.nodes.has(n.id)) dots.push({ id: n.id, time: n.time, value: n.valueOut, loaded: n.loaded !== false }); });
    dots.sort(function (a, c) { return a.time - c.time; }); state.tbTxs = dots;
    var sbr = sameBlock();                                                         // blocks with transactions that have nothing in common: marked on the time line
    state.tbBlocks = sbr ? sbr.blocks.map(function (bl) { var ids = bl.ids.filter(function (id) { return sc.nodes.has(id); }); return ids.length > 1 ? { height: bl.height, time: bl.time, ids: ids } : null; }).filter(Boolean) : [];
    var on = timebarEnabled(), f = state.filter;
    $('tFrom').disabled = $('tTo').disabled = !on; $('tbPlay').disabled = $('tbReset').disabled = !on;
    if (on) {
      $('tFrom').value = f.timeFrom == null ? 0 : sliderOfTime(f.timeFrom);
      $('tTo').value = f.timeTo == null ? 1000 : sliderOfTime(f.timeTo);
    }
    syncTimeLabels(); drawHistogram();
    var txs = 0, stubs = 0;
    state.graph.nodes.forEach(function (n) { if (n.type === 'tx' && sc.nodes.has(n.id)) { if (n.loaded) txs++; else stubs++; } });
    var info = txs + ' transaction' + (txs === 1 ? '' : 's') + ' loaded';
    if (stubs) info += ' · ' + stubs + ' more known, not loaded';
    if (b.pending) info += ' · ' + b.pending + ' unconfirmed';
    if (b.min != null && b.min === b.max) info += ' · all in one moment, nothing to slide';
    $('tbInfo').textContent = info;
  }
  /** The counts on the time bar's header row: the numbers stay whole, and the lead ("Focus: ..." or "Trace from ...") is cut first when the row is short of room. */
  function setCounts(lead, rest) {
    var c = $('counts'); c.textContent = '';
    if (lead) { var l = document.createElement('span'); l.className = 'lead'; l.textContent = lead; c.appendChild(l); }
    if (rest) { var r = document.createElement('span'); r.className = 'rest'; r.textContent = rest; c.appendChild(r); }
  }
  function syncTimeLabels() {
    var b = state.tb, f = state.filter, on = timebarEnabled();
    $('tbFrom').textContent = b.min == null ? '—' : S.fmtTime(f.timeFrom != null ? f.timeFrom : b.min);
    $('tbTo').textContent = b.max == null ? '—' : S.fmtTime(f.timeTo != null ? f.timeTo : b.max);
    var a = on ? Number($('tFrom').value) / 10 : 0, z = on ? Number($('tTo').value) / 10 : 100;
    var fill = $('dualFill'); fill.style.left = a + '%'; fill.style.width = Math.max(0, z - a) + '%';
  }
  // ---- a range for the arrows alone --------------------------------------------------------------
  // In the Trace layout, dragging across the time line chooses the stretch of time the arrows (and their lists) reach. It hides nothing:
  // the time bar's own window is the one that filters (the chip's "Show only this range" copies the drawn range into that window).
  // A click without a drag still selects the transactions under it.
  var tbDrag = null;                                                                       // { x0, x1, moved } while the pointer is down on the time line
  function timeFromX(x, w) { var b = state.tb; return Math.round(b.min + Math.max(0, Math.min(1, (x - TB_PAD) / (w - 2 * TB_PAD))) * (b.max - b.min)); }
  function cleanRange(r) {
    if (!r || typeof r !== 'object' || typeof r.from !== 'number' || typeof r.to !== 'number' || !isFinite(r.from) || !isFinite(r.to) || r.from >= r.to) return null;
    return { from: Math.round(r.from), to: Math.round(r.to) };
  }
  function syncExpandChip() {
    var r = state.expandRange, chip = $('expandChip');
    chip.hidden = !r;
    if (r) $('expandChipText').textContent = 'Arrows reach ' + S.fmtTime(r.from, false) + ' → ' + S.fmtTime(r.to, false);
  }
  function setExpandRange(from, to) {
    var b = state.tb, span = b && b.max != null ? b.max - b.min : 0;
    if (!span || to - from < Math.max(1, span / 150)) return;                                // a wobble of the hand, not a range
    state.expandRange = cleanRange({ from: Math.max(b.min, from), to: Math.min(b.max, to) });
    syncExpandChip(); drawHistogram(); refresh(); showInspector(true); scheduleSave();
  }
  function clearExpandRange() {
    if (!state.expandRange) return;
    state.expandRange = null; syncExpandChip(); drawHistogram(); refresh(); showInspector(true); scheduleSave();
  }
  /** Makes the drawn range the time bar's window: the sliders move to it and what lies outside is hidden, exactly as if the sliders had been dragged there.
   *  The range for the arrows is cleared; with the arrows tied to the time bar (the default) they reach the same stretch of time as before. */
  function filterToExpandRange() {
    var r = state.expandRange, b = state.tb, f = state.filter;
    if (!r || !timebarEnabled()) return;
    stopPlay();
    f.timeFrom = r.from <= b.min ? null : r.from;                                          // a range that starts at the very beginning (or ends at the very end) leaves that end open
    f.timeTo = r.to >= b.max ? null : r.to;
    state.expandRange = null; syncExpandChip();
    $('tFrom').value = f.timeFrom == null ? 0 : sliderOfTime(f.timeFrom);
    $('tTo').value = f.timeTo == null ? 1000 : sliderOfTime(f.timeTo);
    syncTimeLabels(); drawHistogram(); refresh(); showInspector(true); scheduleSave();
    toast('Showing only ' + S.fmtTime(r.from, false) + ' → ' + S.fmtTime(r.to, false) + '. Reset on the time bar brings everything back.');
  }
  /** The words for the window the arrows are held to: the time bar's, or the stretch you dragged. */
  function rangeWhat() { return state.expandRange ? 'the range you drew on the time line' : 'the time bar\'s range'; }
  function onTimeDown(e) {
    if (e.button !== 0 || !traceOn() || !timebarEnabled() || !state.tbGeom) return;
    var r = $('hist').getBoundingClientRect();
    tbDrag = { x0: e.clientX - r.left, x1: e.clientX - r.left, moved: false };
    try { $('hist').setPointerCapture(e.pointerId); } catch (x) { /* the drag still works while the pointer stays over the line */ }
  }
  function onTimeUp(e) {
    if (!tbDrag) return;
    var d = tbDrag, w = state.tbGeom ? state.tbGeom.w : 0; tbDrag = null;
    try { $('hist').releasePointerCapture(e.pointerId); } catch (x) { /* not held */ }
    if (!d.moved) { drawHistogram(); return; }
    state.tbSuppress = true; setTimeout(function () { state.tbSuppress = false; }, 0);      // the click that follows a drag is not a selection
    if (w) setExpandRange(timeFromX(Math.min(d.x0, d.x1), w), timeFromX(Math.max(d.x0, d.x1), w));
    else drawHistogram();
  }

  function onTimeSlider(which) {
    if (!timebarEnabled()) return;
    var a = Number($('tFrom').value), z = Number($('tTo').value);
    if (a > z) { if (which === 'from') { a = z; $('tFrom').value = a; } else { z = a; $('tTo').value = z; } }
    state.filter.timeFrom = a <= 0 ? null : timeOfSlider(a);
    state.filter.timeTo = z >= 1000 ? null : timeOfSlider(z);
    syncTimeLabels(); drawHistogram(); refresh(); scheduleSave();
  }
  var TB_PAD = 8;                                       // room at each end of the time line for the slider handles
  function timeX(t, w) { var b = state.tb; return TB_PAD + (t - b.min) / (b.max - b.min) * (w - 2 * TB_PAD); }

  /** A small block (a square with a cross in it) at the top of the time line, over the dots of a block whose transactions have nothing in common; dimmer outside the time bar's window. */
  function drawBlockIcon(ctx, x, live) {
    var s = 11, x0 = Math.round(x - s / 2) + 0.5, y0 = 2.5;
    ctx.save(); ctx.globalAlpha = live ? 1 : 0.45;
    ctx.fillStyle = '#120c13'; ctx.fillRect(x0, y0, s, s);
    ctx.strokeStyle = '#c9a0ff'; ctx.lineWidth = 1.5; ctx.strokeRect(x0, y0, s, s);
    ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x0 + s / 2, y0 + 1); ctx.lineTo(x0 + s / 2, y0 + s - 1); ctx.moveTo(x0 + 1, y0 + s / 2); ctx.lineTo(x0 + s - 1, y0 + s / 2); ctx.stroke();
    ctx.restore();
  }

  /** The time line: a time scale, a bar per slice of time, and one dot per transaction at its exact time. */
  function drawHistogram() {
    var cv = $('hist'), dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    var ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    var b = state.tb; state.tbGeom = null;
    if (!timebarEnabled()) return;
    var barsH = h - 18, f = state.filter, from = f.timeFrom == null ? b.min : f.timeFrom, to = f.timeTo == null ? b.max : f.timeTo, span = b.max - b.min, inner = w - 2 * TB_PAD;
    var bins = Math.max(10, Math.floor(inner / 6)), bw = inner / bins, counts = new Array(bins).fill(0), max = 1, txs = state.tbTxs || [];
    txs.forEach(function (t) { var i = Math.min(bins - 1, Math.floor((t.time - b.min) / span * bins)); counts[i]++; if (counts[i] > max) max = counts[i]; });

    // time scale: calendar-aligned ticks with labels along the bottom
    ctx.font = '10px Calibri, Arial, sans-serif'; ctx.textBaseline = 'alphabetic'; ctx.lineWidth = 1;
    var ticks = R.niceTicks(b.min, b.max, inner / span, 90);
    ticks.forEach(function (tk) {
      var x = Math.round(timeX(tk.t, w)) + 0.5, tw = ctx.measureText(tk.label).width;
      ctx.strokeStyle = 'rgba(242,242,242,0.10)'; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, barsH + 4); ctx.stroke();
      ctx.fillStyle = '#9d8f9d'; ctx.textAlign = 'left'; ctx.fillText(tk.label, x + tw + 6 > w ? x - tw - 3 : x + 3, h - 3);
    });
    if (!ticks.length) {                                                          // too short a span for round dates: label the two ends
      ctx.fillStyle = '#9d8f9d'; ctx.textAlign = 'left'; ctx.fillText(S.fmtTime(b.min), TB_PAD, h - 3);
      ctx.textAlign = 'right'; ctx.fillText(S.fmtTime(b.max), w - TB_PAD, h - 3);
    }
    counts.forEach(function (c, i) {
      if (!c) return;
      var t0 = b.min + i / bins * span, t1 = b.min + (i + 1) / bins * span, inside = t1 >= from && t0 <= to;
      ctx.fillStyle = inside ? '#aee7f8' : '#5a4a5a';
      var bh = Math.max(3, (c / max) * (barsH - 6)); ctx.fillRect(TB_PAD + i * bw, barsH - bh, Math.max(1, bw - 1), bh);
    });
    (state.periods || []).forEach(function (p) {                                  // the periods the analyst marked: pale gold, dashed
      if (p.to < b.min || p.from > b.max) return;
      var px0 = timeX(Math.max(p.from, b.min), w), px1 = timeX(Math.min(p.to, b.max), w), pw = Math.max(2, px1 - px0);
      ctx.fillStyle = 'rgba(233,211,106,0.12)'; ctx.fillRect(px0, 0, pw, barsH + 4);
      ctx.save(); ctx.setLineDash([4, 3]); ctx.strokeStyle = '#e9d36a'; ctx.lineWidth = 1; ctx.strokeRect(px0 + 0.5, 0.5, pw, barsH + 3); ctx.restore();
    });
    var band = tbDrag && tbDrag.moved ? { from: timeFromX(Math.min(tbDrag.x0, tbDrag.x1), w), to: timeFromX(Math.max(tbDrag.x0, tbDrag.x1), w) } : state.expandRange;
    if (band) {                                                                   // the stretch of time the arrows reach (amber: the time bar's own window is the blue one)
      var bx0 = timeX(band.from, w), bx1 = timeX(band.to, w), bwid = Math.max(2, bx1 - bx0);
      ctx.fillStyle = 'rgba(255,179,71,0.20)'; ctx.fillRect(bx0, 0, bwid, barsH + 4);
      ctx.strokeStyle = '#ffb347'; ctx.lineWidth = 1.5; ctx.strokeRect(bx0 + 0.5, 0.5, bwid, barsH + 3);
    }
    ctx.strokeStyle = 'rgba(242,242,242,0.28)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(TB_PAD, barsH + 0.5); ctx.lineTo(w - TB_PAD, barsH + 0.5); ctx.stroke();
    if (txs.length <= 300) txs.forEach(function (t) {                             // one dot per transaction, at its exact time
      var x = timeX(t.time, w), inside = t.time >= from && t.time <= to;
      ctx.beginPath(); ctx.arc(x, barsH + 0.5, 3, 0, Math.PI * 2); ctx.fillStyle = inside ? '#ffffff' : '#7a6a7a'; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = inside ? '#4a8ca8' : '#3a2c3a'; ctx.stroke();
    });
    var marks = [];
    (state.tbBlocks || []).forEach(function (bl) {                                // blocks whose transactions have nothing in common
      if (bl.time < b.min || bl.time > b.max) return;
      var x = timeX(bl.time, w), live = bl.time >= from && bl.time <= to;
      ctx.save(); ctx.globalAlpha = live ? 0.5 : 0.25; ctx.strokeStyle = '#c9a0ff'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, 14); ctx.lineTo(Math.round(x) + 0.5, barsH - 3); ctx.stroke(); ctx.restore();
      drawBlockIcon(ctx, x, live);
      marks.push({ x: x, height: bl.height, ids: bl.ids });
    });
    (state.periods || []).forEach(function (p) {                                  // and their names, inside the band
      if (p.to < b.min || p.from > b.max || !p.label) return;
      var px0 = timeX(Math.max(p.from, b.min), w), px1 = timeX(Math.min(p.to, b.max), w);
      ctx.save(); ctx.beginPath(); ctx.rect(px0, 0, Math.max(2, px1 - px0), 16); ctx.clip();
      ctx.font = '10px Calibri, Arial, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#e9d36a'; ctx.fillText(p.label, px0 + 3, 12); ctx.restore();
    });
    if (state.tbHover) { ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(Math.round(state.tbHover.x) + 0.5, 0); ctx.lineTo(Math.round(state.tbHover.x) + 0.5, barsH + 6); ctx.stroke(); }
    state.tbGeom = { w: w, h: h, barsH: barsH, bins: bins, bw: bw, blocks: marks };
  }

  /** What is under a point on the time line: the dot within reach, else the slice of time (with the transactions in it). */
  function timeHit(x) {
    var g = state.tbGeom, b = state.tb;
    if (!g || !timebarEnabled()) return null;
    var span = b.max - b.min, txs = state.tbTxs || [], near = null, best = 7;
    txs.forEach(function (t) { var d = Math.abs(timeX(t.time, g.w) - x); if (d < best) { near = t; best = d; } });
    var dots = near ? txs.filter(function (t) { return Math.abs(timeX(t.time, g.w) - timeX(near.time, g.w)) <= 3; }) : [];      // dots drawn on top of each other (e.g. one block) act as one
    var bin = Math.min(g.bins - 1, Math.max(0, Math.floor((x - TB_PAD) / g.bw))), t0 = b.min + bin / g.bins * span, t1 = b.min + (bin + 1) / g.bins * span;
    var inBin = txs.filter(function (t) { return t.time >= t0 && (t.time < t1 || (bin === g.bins - 1 && t.time <= t1)); });
    var at = b.min + Math.max(0, Math.min(1, (x - TB_PAD) / (g.w - 2 * TB_PAD))) * span;
    var blk = null, bd = 7;
    (g.blocks || []).forEach(function (k) { var d = Math.abs(k.x - x); if (d < bd) { blk = k; bd = d; } });
    return { dots: dots, bin: bin, inBin: inBin, at: Math.round(at), block: blk, periods: (state.periods || []).filter(function (p) { return at >= p.from && at <= p.to; }) };
  }

  function showTimeTip(e) {
    var tip = $('tooltip'), r = $('hist').getBoundingClientRect(), hit = timeHit(e.clientX - r.left);
    if (!hit) { tip.hidden = true; return; }
    tip.textContent = '';
    function line(k, v) { tip.appendChild(el('div', {}, k ? [el('b', { text: k + ' ' }), String(v)] : [String(v)])); }
    if (hit.block) {                                                              // the icon: what it says, and how likely it is by chance
      var sbr = sameBlock(), chance = sbr ? HoplineSameBlock.chanceText(sbr.expected) : '';
      tip.appendChild(el('div', {}, [el('b', { text: '\u25A6 Common block ' + fmtInt(hit.block.height) })]));
      line('', plural(hit.block.ids.length, 'transaction') + ' with no wallet in common');
      if (sbr) line('', chance.charAt(0).toUpperCase() + chance.slice(1) + ' such pairs expected by chance here. A coincidence, not a finding.');
      if (sbr && sameBlockLeft(sbr)) line('', sameBlockLeft(sbr).trim());
      line('', 'Click to select them');
    } else if (hit.dots.length === 1) {
      var d = hit.dots[0];
      line('Transaction', S.shortId(d.id.slice(3), 8)); line('Time', S.fmtTimeFull(d.time));
      if (d.loaded) line('Value', amountText(d.value, d.time)); else line('', 'Not loaded yet');
      line('', 'Click to select it');
    } else if (hit.dots.length) {
      line('Time', S.fmtTimeFull(hit.dots[0].time));
      line('', hit.dots.length + ' transactions here');
      hit.dots.slice(0, 4).forEach(function (t) { line('', S.shortId(t.id.slice(3), 6) + (t.loaded ? ' · ' + amountText(t.value, t.time) : ' · not loaded')); });
      if (hit.dots.length > 4) line('', '… and ' + (hit.dots.length - 4) + ' more');
      line('', 'Click to select them');
    } else {
      line('Time', S.fmtTimeFull(hit.at));
      if (!hit.inBin.length) line('', 'No transactions here');
      else {
        line('', hit.inBin.length + (hit.inBin.length === 1 ? ' transaction' : ' transactions') + (hit.inBin.length > 1 ? ', ' + S.fmtTime(hit.inBin[0].time) + ' to ' + S.fmtTime(hit.inBin[hit.inBin.length - 1].time) : ''));
        hit.inBin.slice(0, 4).forEach(function (t) { line('', S.shortId(t.id.slice(3), 6) + ' · ' + S.fmtTimeFull(t.time)); });
        if (hit.inBin.length > 4) line('', '… and ' + (hit.inBin.length - 4) + ' more');
        line('', 'Click to select ' + (hit.inBin.length === 1 ? 'it' : 'them'));
      }
    }
    hit.periods.forEach(function (p) { line('Marked period', (p.label || 'unnamed') + ' · ' + PD.formatTime(p.from) + ' to ' + PD.formatTime(p.to) + ' UTC'); });
    tip.hidden = false;
    var w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.max(4, Math.min(e.clientX + 14, window.innerWidth - w - 8)) + 'px';
    tip.style.top = Math.max(4, e.clientY - h - 14) + 'px';                         // above the pointer: the time line is at the bottom of the window
  }

  function onTimeHover(e) {
    var r = $('hist').getBoundingClientRect(), x = e.clientX - r.left;
    if (tbDrag) {
      tbDrag.x1 = x;
      if (!tbDrag.moved && Math.abs(tbDrag.x1 - tbDrag.x0) > 5) { tbDrag.moved = true; $('tooltip').hidden = true; }
      if (tbDrag.moved) { state.tbHover = null; drawHistogram(); return; }
    }
    state.tbHover = { x: x }; drawHistogram(); showTimeTip(e); ringBlock(x);
  }
  /** Pointing at a block icon rings its transactions on the graph, as pointing at a chip or a row does (and takes the ring off when the pointer moves away). */
  function ringBlock(x) {
    var hit = timeHit(x), blk = hit && hit.block;
    if (blk && state.hoverPreview) { if (state.tbRing !== blk.height) { state.tbRing = blk.height; renderer.setPreview(blk.ids, null); } }
    else if (state.tbRing != null) { state.tbRing = null; previewOff(); }
  }
  function onTimeLeave() { state.tbHover = null; $('tooltip').hidden = true; drawHistogram(); if (state.tbRing != null) { state.tbRing = null; previewOff(); } }
  function onTimeClick(e) {
    if (state.tbSuppress) { state.tbSuppress = false; return; }
    var r = $('hist').getBoundingClientRect(), hit = timeHit(e.clientX - r.left);
    if (!hit) return;
    var ids = hit.block ? hit.block.ids.slice() : (hit.dots.length ? hit.dots : hit.inBin).map(function (t) { return t.id; });
    var on = renderer.data ? renderer.data.visible.nodes : new Set(), vis = ids.filter(function (id) { return on.has(id); });
    if (!ids.length) return;
    if (!vis.length) { toast('Those transactions are not on screen (a filter or the layout is hiding them).'); return; }
    state.selected = new Set(vis); state.selectedEdge = null; syncSelection(); renderer.ensureVisible(vis);
  }

  function setTbCollapsed(c) {
    state.tbCollapsed = !!c;
    document.body.classList.toggle('tb-collapsed', state.tbCollapsed);
    var b = $('tbCollapse');
    b.setAttribute('aria-expanded', String(!state.tbCollapsed)); b.textContent = state.tbCollapsed ? '▴' : '▾';
    b.title = (state.tbCollapsed ? 'Show' : 'Hide') + ' the time line (T)'; b.setAttribute('aria-label', (state.tbCollapsed ? 'Show' : 'Hide') + ' the time line');
    $('tooltip').hidden = true; state.tbHover = null;
    savePrefs();
    if (!state.tbCollapsed) requestAnimationFrame(function () { drawHistogram(); });
  }

  function resetTime() {
    stopPlay(); state.filter.timeFrom = null; state.filter.timeTo = null; state.expandRange = null; syncExpandChip();
    $('tFrom').value = 0; $('tTo').value = 1000; syncTimeLabels(); drawHistogram(); refresh(); scheduleSave();
  }
  function stopPlay() { if (state.playTimer) { clearInterval(state.playTimer); state.playTimer = null; } $('tbPlay').textContent = '▶ Replay'; }
  function togglePlay() {
    if (state.playTimer) { stopPlay(); return; }
    if (!timebarEnabled()) return;
    var steps = 120, i = 0;
    state.filter.timeFrom = null; $('tFrom').value = 0; $('tbPlay').textContent = '⏸ Pause';
    state.playTimer = setInterval(function () {
      i++;
      var done = i >= steps;
      state.filter.timeTo = done ? null : Math.round(state.tb.min + (state.tb.max - state.tb.min) * i / steps);
      $('tTo').value = done ? 1000 : Math.round(i / steps * 1000);
      syncTimeLabels(); drawHistogram(); refresh();
      if (done) stopPlay();
    }, state.playMs);
  }

  // ---- layout / colour controls ---------------------------------------------------------------
  function setSeg(groupId, attr, value) {
    Array.prototype.forEach.call($(groupId).querySelectorAll('button'), function (b) { b.setAttribute('aria-checked', b.getAttribute(attr) === value ? 'true' : 'false'); });
  }
  function setLayout(name, o) {
    if (!LAYOUTS[name]) return;
    if (name === 'trace' && (!state.trace.seed || !state.graph.nodes.has(state.trace.seed))) {
      var c = traceCandidate();
      if (c) traceStart(c);
      else if (state.graph.nodes.size) { toast('Open a transaction or a wallet first, then switch to Trace.', true); return; }       // with nothing loaded the trace simply waits: what you open next starts it
    }
    state.layout = name; document.body.classList.toggle('trace-on', name === 'trace'); setSeg('layoutSeg', 'data-layout', name); updateScaleRow();
    state.pinned.clear(); refresh({ relayout: true, fit: !o || o.fit !== false }); updateTraceUi(); renderStepBar(); scheduleSave();
  }
  function setScale(name) {
    if (!SCALES[name]) return;
    state.timeScale = name; setSeg('scaleSeg', 'data-scale', name);
    state.pinned.clear(); refresh({ relayout: true, fit: true }); scheduleSave();
  }
  /** What 'Auto' means for the shape size: proportional to value in the Force layout (where position says nothing about amounts), compact elsewhere. */
  function effectiveSizeBy() { return state.sizeBy === 'auto' ? (state.layout === 'force' || (traceOn() && (state.arrange === 'force' || state.arrange === 'timeforce')) ? 'area' : 'log') : state.sizeBy; }
  function setSizeBy(name) {
    if (!SIZES[name]) return;
    state.sizeBy = name; setSeg('sizeSeg', 'data-size', name); state.layoutRes = null;
    refresh({ relayout: true }); scheduleSave();                    // the force layout leaves room for the shapes, so it is placed again (from where things are)
  }
  function setColor(name) {
    if (!COLORS[name]) return;
    state.colorBy = name; setSeg('colorSeg', 'data-color', name); refresh(); scheduleSave();
  }
  /** The palette box only matters while the arrows are coloured by direction. */
  function syncDirUi() { $('arrowDir').checked = state.arrowDir; $('dirPalette').value = state.dirPalette; $('dirPalette').disabled = !state.arrowDir; }

  // ---- export / import ------------------------------------------------------------------------
  function viewState() { return { sizeBy: state.sizeBy, periods: state.periods, trace: traceData(), vgroups: viewGroupData(), routeRef: state.routeRef, arrange: state.arrange, hidden: Array.from(state.hidden).filter(function (id) { return state.graph.nodes.has(id); }).slice(0, 5000), layout: state.layout, timeScale: state.timeScale, colorBy: state.colorBy, arrowDir: state.arrowDir, dirPalette: state.dirPalette, focus: state.focus, focusOn: state.focusOn, hops: state.hops, fiat: state.fiat, filter: state.filter, expandRange: state.expandRange, source: state.source === 'custom' ? 'clearnet' : state.source, name: state.wsName || undefined }; }

  /** The workspace name, if one was given, in front of the name Hopline would give a file; it applies to everything this page saves. */
  function fileNamed(name) { return IO.fileName(state.wsName, name); }
  /** Set the workspace name (what the person typed, at most 40 characters) and show the file name it makes. */
  function setWsName(v, typing) {
    state.wsName = LB.cleanText(v, 40); if (!typing) $('wsName').value = state.wsName;                  // while typing the box keeps what is typed, a space at the end included
    var stem = IO.fileStem(state.wsName), example = fileNamed('hopline-' + stamp() + '.json');
    $('wsNameHint').textContent = stem ? 'Files are named like ' + example + (stem !== state.wsName ? ' (what a file name cannot hold was replaced)' : '') + '.' : 'Goes in front of every file name this page saves, like ' + IO.fileName('client', 'hopline-' + stamp() + '.json') + '.';
  }
  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime }), a = el('a', { href: URL.createObjectURL(blob), download: fileNamed(name) });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }
  function stamp() { var d = new Date(); return d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate()) + '-' + pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()); }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  /** What the analysis found, as extra export columns: patterns and cluster per vertex, the likely change per output. */
  function exportAnalysis() {
    var an = analysis();
    return {
      node: function (n) {
        var r = n.type === 'tx' ? an.tx.get(n.id) : null, cl = n.type === 'addr' ? an.clusters.byAddr.get(n.id) : null;
        return { patterns: r ? r.flags.map(function (f) { return f.short; }).join('; ') : '', cluster: cl ? cl.label : '', clusterSize: cl ? cl.size : '' };
      },
      edge: function (e) { var c = an.changeEdges.get(e.id); return c ? c.confidence : ''; }
    };
  }

  /** What each label pack that is switched on says about itself, for the report's list of where names came from. */
  function reportPacks() {
    return PK.active(state.shipped, state.packs).concat(state.packs.filter(function (p) { return p.enabled; })).map(function (p) {
      return { name: p.name, source: p.source || '', licence: p.licence || '', attribution: p.attribution || '', asOf: p.asOf || '' };
    });
  }

  /**
   * What the built-in list and the label packs that are switched on say about a wallet, with where it came from and the date of its data, for the nodes CSV and the GraphML file: the
   * reader of the file can tell a public list's claim from the analyst's own label, tag and note without this browser session. Your own labels are among the claims; the writers leave them out.
   */
  /** What each pack that is switched on says about itself, by name: { source, licence, attribution, asOf, sourceUrl }. */
  function packMeta() {
    var meta = {};
    PK.active(state.shipped, state.packs).concat(state.packs.filter(function (p) { return p.enabled; })).forEach(function (p) {
      meta[p.name] = { source: p.source || '', licence: p.licence || '', attribution: p.attribution || '', asOf: p.asOf || '', sourceUrl: p.sourceUrl || '' };
    });
    return meta;
  }
  /** "Hopline workspace f145b10": this page and the deploy it came from, for every file it writes (a copy run from a folder has no id, and says only "Hopline workspace"). */
  function madeWithText() {
    var v = window.HoplineVersion && window.HoplineVersion.buildOf ? window.HoplineVersion.buildOf(document) : '';
    return 'Hopline workspace' + (v ? ' ' + v : '');
  }
  function exportSources() {
    var meta = packMeta();
    return { claims: function (a) { return LB.claimsOf(KNOWN[a]); }, packs: meta, meta: { generated: Date.now(), generator: madeWithText(), dataSource: sourceBase() } };
  }

  /** How the fiat values in a report were worked out, in words. */
  function fiatNoteText() { return PR.note(state.fiat, S.fmtTimeFull); }

  /** A group of the trace as plain data for the report: what it stands for and every member (none is left out). */
  function reportGroup(grp) {
    var gn = groupNodeOf(grp.id), rows = groupRows(grp); if (!gn || !rows.length) return null;
    var st = GR.stats(rows);
    return { id: grp.id, text: gn.groupText, label: grp.label || '', tag: grp.tag || '', note: grp.note || '', anchor: grp.anchor, dir: grp.dir, kind: grp.kind, party: grp.party, count: st.count, total: st.total, min: st.min, max: st.max, first: st.first, last: st.last,
             members: rows.slice(0, 5000).map(function (r) { return { id: r.id, amount: r.amount, time: r.time }; }) };
  }

  /** Where the money is now as plain data for the report: the numbers, and the wallets of each place (at most 30 each) with their names. */
  function reportMoney(w, refs, an) {
    function wallets(bucket) { return HoplineMoney.byWallet(bucket.rows).slice(0, 30).map(function (x) { var n = state.graph.nodes.get(x.id); return { address: x.address, name: (n && n.label) || (KNOWN[x.address] && KNOWN[x.address].label) || x.label || '', amount: x.amount, count: x.count, readAt: x.readAt }; }); }
    function place(bucket) { return { count: bucket.count, sats: bucket.sats, wallets: wallets(bucket), walletCount: HoplineMoney.byWallet(bucket.rows).length }; }
    function bwallets(bucket, trail) { return HoplineMoney.byWallet(bucket.rows, trail, bw && bw.hiTotal).slice(0, 30).map(function (x) { var n = state.graph.nodes.get(x.id); return { address: x.address, name: (n && n.label) || (KNOWN[x.address] && KNOWN[x.address].label) || x.label || '', amount: x.amount, lo: x.lo, hi: x.hi, count: x.count, readAt: x.readAt }; }); }
    function bplace(bucket, trail) { return { count: bucket.count, lo: bucket.lo, hi: bucket.hi, wallets: bwallets(bucket, trail), walletCount: HoplineMoney.byWallet(bucket.rows).length }; }
    var bw = w.beyond, beyond = bw && (bw.txs || bw.stopped.count) ? { trail: bw.trail, txs: bw.txs, truncated: bw.truncated, fees: bw.fees, resting: bplace(bw.resting, bw.trail), unchecked: bplace(bw.unchecked, bw.trail), movedOn: bplace(bw.movedOn, bw.trail), named: bplace(bw.named, bw.trail),
                                                                      gap: { count: bw.gap.count, lo: bw.gap.lo, hi: bw.gap.hi }, stopped: { count: bw.stopped.count, txids: bw.stopped.rows.slice(0, 20).map(function (m) { return m.txid; }), sweeps: bw.stopped.rows.filter(function (m) { return flaggedSweep(an, m.txid); }).length } } : null;
    return { refs: refs.map(routeName), received: w.received, coins: w.coins, txs: w.txs, fees: w.fees, resting: place(w.resting), unchecked: place(w.unchecked), movedOn: place(w.movedOn), named: place(w.named),
             mixed: { count: w.mixed.count, sats: w.mixed.sats, foreign: w.mixed.foreign, txids: w.mixed.rows.slice(0, 20).map(function (m) { return m.txid; }) }, gap: { count: w.gap.count, sats: w.gap.sats }, beyond: beyond,
             sum: w.sum, off: w.off, closes: w.closes, truncated: w.truncated };
  }

  /** What third-party services said about the wallets in the report (what is on screen): HoplineExternal.entries of each wallet, in the order of the wallets. */
  function reportLookups(nodes) {
    var out = [];
    nodes.forEach(function (n) { if (n.type === 'addr' && n.ext) XT.entries(n).forEach(function (e) { out.push(e); }); });
    return out;
  }

  /** What the workspace holds that the report (what is on screen) leaves out: { total, left, transactions, wallets, other }, counted over the vertices of the whole graph. */
  function reportLeftOut(base) {
    var inReport = new Set(base.nodes.map(function (n) { return n.id; })), r = { total: state.graph.nodes.size, left: 0, transactions: 0, wallets: 0, other: 0 };
    state.graph.nodes.forEach(function (n) {
      if (inReport.has(n.id)) return;
      r.left++;
      if (n.type === 'tx') r.transactions++; else if (n.type === 'addr') r.wallets++; else r.other++;
    });
    return r;
  }

  /**
   * What the report and the facts appendix are both made of: what is on screen, with the money, the losses, the hand-offs, the deposit sources and what is new worked out over that and nothing
   * else. Null when nothing is on screen. `withImage` asks for the picture of the canvas, which only the report has.
   */
  function reportModel(withImage) {
    var g = state.graph; g.refreshDerived();
    var vis = computeView(state.filter, state.keep, focusOpt(), traceOnly(), hiddenOpt());
    if (!vis.nodes.size) return null;
    var an = analysis(), title = LB.cleanText($('reportTitle').value, 120) || 'Hopline investigation report', by = LB.cleanText($('reportBy').value, 80);
    var base = JSON.parse(IO.toJson(g, { only: vis, view: viewState(), source: sourceBase() }));
    var relayOn = !!($('reportRelay') && $('reportRelay').checked);
    var repSub = null, repMw = null, repStarts = [], wnRep = null, srcRep = null;                                  // the graph of the report, its money ledger and its starting points: the sections that need them are made after the trace
    var money = null, zone = null, patterns = null, losses = null, periodsRep = [], comparisonsRep = { items: [], off: 0 };                          // computed over what is on screen: the graph of the report is built from its own data
    try {
      var sub = IO.fromJson(JSON.stringify(base)).graph, subAn = AN.analyse(sub, { service: function (a) { return routeHub(ID.addr(a)); } }), onScreen = routeStarts().filter(function (id) { return vis.nodes.has(id); });
      repSub = sub; repStarts = onScreen;
      if (onScreen.length) {
        var mw = HoplineMoney.where(sub, onScreen, { stop: state.auto.stopLabel ? stopName : null, through: true, mix: coinjoinTx([subAn, an]) });
        repMw = mw;
        if (mw.received > 0 || mw.coins > 0) { money = reportMoney(mw, onScreen, [subAn, an]); zone = reportZone(mw, sub); }
      }
      patterns = reportPatterns(HoplinePatterns.find(sub, subAn));
      var victims = [], threats = [];
      sub.nodes.forEach(function (n) { if (n.type !== 'addr') return; if (n.tag === 'VICTIM') victims.push(n.id); else if (n.tag === 'THREAT') threats.push(n.id); });
      onScreen.forEach(function (id) { if (/^addr:/.test(id) && threats.indexOf(id) < 0 && victims.indexOf(id) < 0) threats.push(id); });
      if (victims.length && threats.length) { var lr = HoplineLosses.find(sub, subAn, { victims: victims, threats: threats }); if (lr.paid.length || lr.returned.length) losses = reportLosses(lr); }
      periodsRep = reportPeriods(sub, threats.concat(victims));
      comparisonsRep = reportComparisons(vis, hiddenOpt());
    } catch (e) { money = zone = patterns = losses = null; periodsRep = []; comparisonsRep = { items: [], off: 0 }; }
    var suggestionsLeft = 0;                                                              // a note a model proposed and nobody kept is not the analyst's: it is not in the report or its embedded data, and the report says how many were left out
    base.nodes.forEach(function (n) { if (n.suggestion) { suggestionsLeft++; delete n.suggestion; } });
    var peersLeft = false;                                                                // whether a peer was recorded and then left out, so that the report can say so
    if (!relayOn) base.nodes.forEach(function (n) {                                // the peer that passed a transaction on is an IP address: out of the report and out of its embedded data, unless asked for
      if (n.type !== 'tx' || !n.ext) return;
      var r = XT.leavePeersOut(n.ext);                                                  // the network of the peer is about the peer: it goes with it
      if (r.had) peersLeft = true;
      if (r.ext) n.ext = r.ext; else delete n.ext;
    });
    if (base.view) { delete base.view.name; }                                  // the workspace name is for the names of files: it is not in the report
    if (base.view) base.view = RP.viewFor(base.view, new Set(base.nodes.map(function (n) { return n.id; })));       // and nothing that is not in the report is named by it (the trace's provenance, the reference, the focus, groups); what you hid is not listed
    // the report describes what is on screen: a chain or cluster is cut to the vertices that are shown, so nothing hidden leaks in through them
    var found = RP.analysisFor(an, function (id) { return vis.nodes.has(id); }), atx = found.tx, chains = found.chains, clusters = found.clusters;
    var trace = routeTraceData(function (id) { return vis.nodes.has(id); }), rf = routeLit();                      // how far the trace got, cut to what is on screen like the rest
    if (trace && rf && rf.route.vertices.every(function (id) { return vis.nodes.has(id); })) {
      trace.route = { fromName: routeName(rf.route.from), toName: routeName(rf.route.to), viaHub: rf.route.viaHub.map(routeName),
                      steps: rf.route.steps.map(function (st) { return { txid: st.txid, time: st.time, nIn: st.nIn, nOut: st.nOut, coinOut: st.coinOut, merges: st.merges, loaded: st.loaded }; }) };
    }
    var basisSrc = exportSources();                                                                  // what each name rests on: the analyst's own basis, or the list with its date
    if (trace && trace.handoffs && trace.handoffs.length) {
      var annotated = IO.annotateHandoffs(trace.handoffs, basisSrc, state.graph);
      trace.handoffs = trace.handoffs.map(function (r, i) { return Object.assign({}, r, { nameBasis: annotated[i].nameBasis || '' }); });
    }
    if (repSub && state.since && (!$('reportSince') || $('reportSince').checked)) { try { wnRep = WN.forReport(WN.compare(state.since.snap, repSub, sinceOpts())); } catch (e) { wnRep = null; } }       // what is new since the earlier state, over what is on screen
    if (repSub && repMw && trace && trace.handoffs && trace.handoffs.length) { try { srcRep = SRC.forDeposits(repSub, repMw, repStarts, trace.handoffs, { name: function (id) { return stopName(id) || ''; }, startName: routeName }); } catch (e) { srcRep = null; } }       // where the money of each deposit came from
    var loadedTx = base.nodes.filter(function (n) { return n.type === 'tx' && n.loaded; }).length;
    var groups = traceOn() ? Array.from(state.trace.groups.values()).map(reportGroup).filter(Boolean) : [];
    if (base.view && base.view.trace) { delete base.view.trace.groups; delete base.view.trace.seq; }              // the members of a group are not among this file's vertices: they are listed under groups instead
    base.evidence = { generatedBy: madeWithText(), title: title, preparedBy: by, generated: new Date().toISOString(), source: sourceBase(), fiat: state.fiat,
                      counts: { nodes: base.nodes.length, edges: base.edges.length, transactionsLoaded: loadedTx },
                      analysis: { transactions: atx, chains: chains, clusters: clusters, skipped: an.clusters.skipped, thresholds: AN.DEFAULTS } };
    if (groups.length) base.evidence.groups = groups;
    if (trace) base.evidence.trace = trace;
    if (comparisonsRep.items.length) base.evidence.comparisons = { items: comparisonsRep.items, leftOut: comparisonsRep.off };
    if (wnRep) base.evidence.whatsNew = wnRep;
    if (srcRep) base.evidence.sources = srcRep;
    var leftOut = reportLeftOut(base);
    base.evidence.coverage = leftOut;
    var image = null; if (withImage) { try { image = renderer.toDataUrl(); } catch (e) { /* a tainted or empty canvas: the report simply has no picture */ } }
    var model = { title: title, preparedBy: by, generated: Date.now(), madeWith: madeWithText(), evidence: base, nodes: base.nodes, edges: base.edges,
                  analysis: { tx: atx, chains: chains, clusters: clusters, skipped: an.clusters.skipped }, groups: groups, trace: trace, leftOut: leftOut, lookups: reportLookups(base.nodes), timeEvidence: XT.timeRows(base.nodes), timeRelay: relayOn, timePeersLeft: peersLeft, suggestionsLeft: suggestionsLeft, starts: repStarts.map(function (id) { return id.replace(/^(addr|tx):/, ''); }), periods: periodsRep, comparisons: comparisonsRep, whatsNew: wnRep, sources: srcRep, windowEvidence: HoplineTimeWindow.reportRows(base.nodes), money: money, zone: zone, patterns: patterns, losses: losses,
                  dustSats: state.dustSats, nameBasis: function (n) { return IO.nameBasis(n, basisSrc); }, known: function (a) { return KNOWN[a] || null; }, disagree: function (a) { var d = KNOWN[a] ? TG.disagreement(LB.claimsOf(KNOWN[a])) : null; return d ? d.text : ''; }, dataLabel: function (n) { return M.dataLabel(M.dataOf(n)); }, packs: reportPacks(), fiat: fiatOn() ? function (s, t) { var f = fiatOf(s, t); return f ? f.text : ''; } : null, fiatNote: fiatNoteText(),
                  image: image, fingerprint: function (n) { var f = AN.fingerprint(n); return f ? f.text : ''; } };
    return { model: model, base: base, loadedTx: loadedTx };
  }

  /** The investigation report: what is on screen, as one file with its evidence embedded. */
  function doReport() {
    var made = reportModel(true);
    if (!made) { toast('Nothing on screen to put in a report.', true); return Promise.resolve(false); }
    var model = made.model, base = made.base, loadedTx = made.loadedTx;
    return RP.build(model).then(function (r) {
      download('hopline-report-' + stamp() + '.html', r.html, 'text/html;charset=utf-8');
      toast('Report written: ' + plural(loadedTx, 'transaction') + ', ' + plural(base.edges.length, 'movement') + '. SHA-256 of its evidence: ' + r.hash.slice(0, 16) + '…', false);
      log('Report SHA-256 ' + r.hash);
      return true;
    }, function (e) { toast('The report could not be made: ' + (e && e.message ? e.message : e), true); return false; });
  }

  /**
   * The facts appendix: only what the data says, as Markdown ending with the SHA-256 of its text, or one of its tables as csv. Made from the same model as the report, so it covers the same
   * vertices. A csv gets the byte-order mark that lets a spreadsheet read the UTF-8; the Markdown stays plain.
   */
  function doFacts(table) {
    var made = reportModel(false);
    if (!made) { toast('Nothing on screen to put in an appendix.', true); return Promise.resolve(false); }
    made.model.title = LB.cleanText($('reportTitle').value, 120) || 'Hopline investigation';                       // the report's own default title is about the report
    var facts = FC.build(made.model), at = stamp();
    if (table) {
      download('hopline-facts-' + table + '-' + at + '.csv', '\ufeff' + FC.csv(facts, table), 'text/csv;charset=utf-8');
      toast('Facts table written: ' + plural(facts.tables[table].rows.length, 'row') + '.', false);
      return Promise.resolve(true);
    }
    return FC.seal(FC.markdown(facts), RP.sha256Hex).then(function (text) {
      download('hopline-facts-' + at + '.md', text, 'text/markdown;charset=utf-8');
      var c = facts.checks;
      toast('Facts appendix written: ' + plural(facts.meta.transactions, 'transaction') + ', ' + plural(facts.meta.movements, 'movement') + '. ' + (c.doesNot ? plural(c.doesNot, 'sum') + ' did not add up: see the table of sums.' : 'Every sum that could be checked adds up.'), !!c.doesNot);
      return true;
    }, function (e) { toast('The appendix could not be made: ' + (e && e.message ? e.message : e), true); return false; });
  }

  /**
   * The visible part of a trace, plus what its group vertices stand for: each group's members and the edges that join them to the vertex the group
   * hangs from. Without them the saved groups would be dropped when the file is opened again (a group needs its members to be a group).
   */
  function withGroupMembers(vis) {
    var out = { nodes: new Set(vis.nodes), edges: new Set(vis.edges) }, g = state.graph;
    state.trace.groups.forEach(function (grp) {
      grp.members.forEach(function (m) {
        if (!g.nodes.has(m)) return;
        out.nodes.add(m);
        g.edgesOf(m).forEach(function (e) { if (e.source === grp.anchor || e.target === grp.anchor) out.edges.add(e.id); });
      });
    });
    return out;
  }

  /**
   * Under the box that leaves the relay peers out of the workspace file: how many transactions of what the file would hold carry one, and what the file will do about it. The file keeps
   * them unless the box is ticked (it has to open again as the analyst left it), so a file that is passed on must not depend on remembering the box.
   */
  function refreshPeerHint() {
    var h = $('exportPeersHint'); if (!h) return;
    var only = $('exportVisible').checked ? computeView(state.filter, state.keep, focusOpt(), traceOnly(), hiddenOpt()) : null, n = 0;
    state.graph.nodes.forEach(function (nd) { if (nd.type === 'tx' && (!only || only.nodes.has(nd.id)) && XT.peerOf(nd)) n++; });
    var off = $('exportNoPeers').checked;
    h.hidden = !n; h.classList.toggle('warn', !!n && !off);
    var one = n === 1, subject = plural(n, 'transaction') + (one ? ' here carries' : ' here carry'), them = one ? 'it' : 'them';
    h.textContent = !n ? '' : off ? subject + ' a relay peer' + (one ? '' : ' each') + '. The workspace file will not.'
      : subject + ' a relay peer (an IP address)' + (one ? '' : ' each') + '; the workspace file keeps ' + them + ' and any network looked up for ' + them + '. Tick the box above before you pass the file on.';
  }

  // ---- the list of files to hand over, with their hashes -----------------------------------------------------------------
  var LIST_MAX_FILES = 40, LIST_MAX_BYTES = 256 * 1048576, LIST_MAX_PURE = 20 * 1048576, LIST_MAX_TEXT = 64 * 1048576;
  /** SHA-256 of a file's bytes as lower-case hex: the browser's own when it has one, else ours (slow, so only for a file up to 20 MB). */
  function hashBytes(buf) {
    function hex(b) { return Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join(''); }
    if (typeof crypto !== 'undefined' && crypto.subtle && crypto.subtle.digest) {
      try { return crypto.subtle.digest('SHA-256', buf).then(function (d) { return hex(new Uint8Array(d)); }); } catch (e) { /* fall through to the slow way */ }
    }
    if (buf.byteLength > LIST_MAX_PURE) return Promise.reject(new Error('this browser has no SHA-256 for a file this large'));
    return Promise.resolve(hex(AD.sha256(Array.from(new Uint8Array(buf)))));
  }
  /** Read the files the person chose, here and nowhere else, and write the list (size, SHA-256, and what a Hopline file says about itself) as one text file. */
  function listFiles(files) {
    files = files.slice(0, LIST_MAX_FILES);
    if (!files.length) return Promise.resolve(false);
    var rows = [], tooBig = 0;
    return files.reduce(function (chain, f) {
      return chain.then(function () {
        if (f.size > LIST_MAX_BYTES) { tooBig++; return null; }
        return f.arrayBuffer().then(function (buf) {
          var text = /\.(json|html?)$/i.test(f.name) && f.size <= LIST_MAX_TEXT ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf) : null;
          return hashBytes(buf).then(function (hash) {
            return MF.inspect(text, { sha256Hex: RP.sha256Hex }).then(function (info) { rows.push({ name: f.name, size: f.size, sha256: hash, info: info }); });
          });
        });
      });
    }, Promise.resolve()).then(function () {
      if (!rows.length) { toast('Nothing was listed: ' + (tooBig ? 'the files are larger than ' + Math.round(LIST_MAX_BYTES / 1048576) + ' MB.' : 'no file was read.'), true); return false; }
      download('hopline-files-' + stamp() + '.txt', MF.build(rows, { now: Date.now(), madeWith: madeWithText() }), 'text/plain;charset=utf-8');
      toast('List written: ' + plural(rows.length, 'file') + (tooBig ? '; ' + plural(tooBig, 'file') + ' too large to hash here and left out' : '') + '.', !!tooBig);
      return true;
    }, function (e) { toast('The list could not be made: ' + (e && e.message ? e.message : e), true); return false; });
  }

  function doExport(kind) {
    var g = state.graph;
    if (kind === 'manifest') { $('fileManifest').value = ''; $('fileManifest').click(); return; }
    if (kind === 'since') { if (!g.nodes.size) { toast('Open the newer workspace first, then choose the earlier file to compare it with.', true); return; } $('fileSince').value = ''; $('fileSince').click(); return; }          // the files it lists are chosen, not the ones on screen: it needs no graph
    if (!g.nodes.size) { toast('Nothing to export yet.', true); return; }
    if (kind === 'report') { $('exportMenu').open = false; doReport(); return; }
    if (kind === 'facts') { $('exportMenu').open = false; doFacts(null); return; }
    if (/^facts-/.test(kind) && FC.TABLES.indexOf(kind.slice(6)) >= 0) { doFacts(kind.slice(6)); return; }             // a csv: the menu stays open for the next table
    if (kind === 'idlink') { doShareIds(); return; }
    if (kind === 'link') { doShare(); return; }                              // the menu stays open: the link and any warning are shown in it
    g.refreshDerived();
    var only = $('exportVisible').checked ? computeView(state.filter, state.keep, focusOpt(), traceOnly(), hiddenOpt()) : null;
    if (only && kind === 'json' && traceOn()) only = withGroupMembers(only);
    var name = 'hopline-' + stamp();
    if (fiatOn() && !fiatLoaded() && (kind === 'csv-edges' || kind === 'graphml')) toast('Prices are not loaded, so the fiat columns are empty.', true);
    if (kind === 'json') {
      var noPeers = !!($('exportNoPeers') && $('exportNoPeers').checked);
      download(name + '.json', IO.toJson(g, { only: only, view: viewState(), source: sourceBase(), sources: exportSources(), leavePeersOut: noPeers }), 'application/json');
      if (noPeers) toast('Workspace file written without the relay peers or their networks.', false);
    }
    else if (kind === 'csv-nodes') download(name + '-nodes.csv', '﻿' + IO.toCsv(g, 'nodes', { only: only, analysis: exportAnalysis(), sources: exportSources() }), 'text/csv;charset=utf-8');
    else if (kind === 'csv-edges') download(name + '-edges.csv', '﻿' + IO.toCsv(g, 'edges', { only: only, fiat: exportFiat(), analysis: exportAnalysis() }), 'text/csv;charset=utf-8');
    else if (kind === 'graphml') download(name + '.graphml', IO.toGraphMl(g, { only: only, fiat: exportFiat(), analysis: exportAnalysis(), sources: exportSources() }), 'application/xml');
    else if (kind === 'png') { var a = el('a', { href: renderer.toDataUrl(), download: fileNamed(name + '.png') }); document.body.appendChild(a); a.click(); a.remove(); }
    $('exportMenu').open = false;
    log('Exported ' + kind + (only ? ' (visible part)' : ''));
  }

  // ---- share link: this canvas as a link --------------------------------------------------------
  // The canvas is packed into the address after the "#" (public/js/hopline-share.js), so nothing is stored anywhere and the browser sends it to no server.
  // Over the limit only the vertices nearest START go in, and the person is told. Opening one is an import with the same checks, and can be undone.
  /** Where a link points: this page, without what follows "?" or "#". */
  function shareBase() { return window.location.href.replace(/[?#].*$/, ''); }
  /** Where the canvas starts: the trace's starting points, else the vertex in focus, else the first of the trail. */
  function shareStarts() {
    if (traceOn() && state.trace.seeds.length) return state.trace.seeds.slice();
    if (state.focus) return [state.focus];
    return state.nav.entries.length ? [state.nav.entries[0]] : [];
  }
  function shareSay(text, warn) {
    var n = $('shareNote'); n.textContent = text; n.hidden = !text; n.classList.toggle('warn', !!warn);          // stays in the menu after the message has gone
  }
  /** What a link is made from: the vertices on screen and how many folded groups are among them. Null, with a message, when there is nothing to share. */
  function shareScope() {
    var g = state.graph;
    if (!g.nodes.size) { toast('Nothing on the canvas to share yet.', true); return null; }
    if (!SH.supported()) { toast('This browser cannot make share links (it has no compression built in). Export the workspace (.json) instead.', true); return null; }
    g.refreshDerived();
    var vis = computeView(state.filter, state.keep, focusOpt(), traceOnly(), hiddenOpt()), groups = 0;
    vis.nodes.forEach(function (id) { if (!g.nodes.has(id)) groups++; });                                       // a folded group is on the canvas but is not a vertex of the graph
    if (groups === vis.nodes.size) { toast('Nothing on the canvas to share yet.', true); return null; }
    return { vis: vis, groups: groups };
  }
  /** What every link says besides what it cut: folded groups are not in it, and a link made from a copy on the disk opens only there. */
  function shareExtraWarnings(groups) {
    var warn = [];
    if (groups) warn.push(plural(groups, 'folded group') + ' on the canvas ' + (groups === 1 ? 'is' : 'are') + ' not in the link: open a group first to share what is in it.');
    if (window.location.protocol === 'file:') warn.push('This copy of Hopline is opened from your disk, so the link opens only on this computer. Publish a copy to share it with others.');
    return warn;
  }
  /** Show the link in the menu with its warnings, and copy it; the message says `said` and then the warnings. */
  function shareFinish(link, warn, said, logText) {
    var out = $('shareOut'); out.value = link; out.hidden = false;
    shareSay(warn.join(' '), !!warn.length);
    log(logText);
    copy(link, 'the link', function () { toast(said + warn.join(' '), !!warn.length, null, warn.length ? 14000 : 6000); });
  }
  function doShare() {
    var sc = shareScope(); if (!sc) return;
    var vis = sc.vis, g = state.graph;
    state.shareMax = SH.limitOf($('shareMax').value); $('shareMax').value = state.shareMax; savePrefs();
    var notes = $('shareNotes').checked;
    SH.build(g, { nodes: vis.nodes, edges: vis.edges, starts: shareStarts(), limit: state.shareMax, notes: notes, view: viewState(), carry: carryMarks() }).then(function (r) {
      var link = shareBase() + r.fragment, warn = [];
      if (r.trimmed) warn.push((r.bySize ? 'The link would be too long for chat and mail, so it holds only the ' : 'Over the limit of ' + state.shareMax + ': the link holds only the ') + r.kept + ' vertices nearest START, not all ' + r.total + '. The rest is not in it. '
                               + (r.bySize ? 'Share fewer vertices, or export the workspace (.json) to share everything.' : 'Raise the limit to share more, or export the workspace (.json) to share everything.'));
      warn = warn.concat(shareExtraWarnings(sc.groups));
      shareFinish(link, warn, r.trimmed ? 'Link copied, but not everything is in it. ' : 'Link copied: ' + plural(r.kept, 'vertex', 'vertices') + ', ' + r.chars.toLocaleString('en-US') + ' characters (labels and tags are in it' + (notes ? ', and your notes' : ', your notes are not') + '). ',
                  'Link made: ' + r.kept + ' of ' + r.total + ' vertices, ' + r.chars + ' characters' + (notes ? ', notes included' : ''));
    }, function (e) { shareSay(e.message, true); toast(e.message, true, null, 12000); });
  }
  /**
   * A link that lists only the IDs of the loaded transactions on screen, nearest START first (public/js/hopline-share.js): no vertices, labels, tags, notes or layout. Whoever opens it loads the
   * transactions from their own data source and gets the picture drawn afresh, so it holds many more transactions than a canvas link.
   */
  function doShareIds() {
    var sc = shareScope(); if (!sc) return;
    var withLabels = $('idsLabels').checked, notes = $('shareNotes').checked, wantTrace = $('idsTrace').checked, trace = wantTrace && traceOn() ? traceData() : null;
    SH.buildIds(state.graph, { nodes: sc.vis.nodes, edges: sc.vis.edges, starts: shareStarts(), view: viewState(), labels: withLabels, notes: notes, trace: trace }).then(function (r) {
      var link = shareBase() + r.fragment, warn = [];
      if (wantTrace && !trace) warn.push('There is no trace on screen (the Trace layout is off), so none is in the link.');
      if (withLabels && !r.labels) warn.push('None of the vertices in the link has a label or a tag' + (notes ? ' or a note' : '') + ', so none is in it.');
      if (r.trimmed) warn.push('The link would be too long for chat and mail, so it lists only the ' + r.kept + ' transactions nearest START, not all ' + r.total + '. The rest is not in it. Share fewer transactions, or export the workspace (.json) to share everything.');
      warn = warn.concat(shareExtraWarnings(sc.groups));
      shareFinish(link, warn, r.trimmed ? 'Link copied, but not every transaction is in it. ' : 'Link copied: ' + plural(r.kept, 'transaction') + ', ' + r.chars.toLocaleString('en-US') + ' characters. Whoever opens it loads them from their own data source (about ' + (2 * r.kept) + ' requests); ' + (r.labels ? plural(r.labels, 'label or tag') + (notes ? ' (and notes)' : '') + ' of yours ' + (r.labels === 1 ? 'is' : 'are') + ' in it' : 'your labels, tags and notes are not in it') + ', ' + (r.trace ? 'and so is the trace with the places of its vertices' : 'and neither is the layout') + '. ',
                  'IDs link made: ' + r.kept + ' of ' + r.total + ' transactions, ' + r.chars + ' characters' + (r.labels ? ', ' + r.labels + ' labels or tags' + (notes ? ' and notes' : '') : '') + (r.trace ? ', with the trace' : ''));
    }, function (e) { shareSay(e.message, true); toast(e.message, true, null, 12000); });
  }
  /** Open the canvas in a share link. It is imported like a workspace file (same checks, merged if something is open, undo offered); the address is cleaned so a reload does not open it again. */
  function openShared(hash) {
    return SH.decode(hash).then(function (r) { cleanShareAddress(); doImport(r.text, { share: r }); }, function (e) { cleanShareAddress(); toast('This link could not be opened: ' + e.message, true, null, 12000); });
  }
  function cleanShareAddress() { try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) { /* not allowed here: the link stays in the address, harmless */ } }

  var ASK_OVER = 25;                                                                    // an IDs link that lists more transactions than this asks before it loads them: that is a few hundred requests to a server
  /**
   * Open a link of transaction IDs: load those transactions from the data source in use (with which of their outputs are spent), merged into what is on screen. On an empty canvas the link's view
   * settings and focus are applied too. A long list asks first, naming the server that will be asked; Cancel stops the load, and Undo load takes it back.
   */
  function openIdLink(hash) {
    return SH.decodeIds(hash).then(function (r) {
      cleanShareAddress();
      var g = state.graph, todo = r.ids.filter(function (t) { var n = g.nodes.get(ID.tx(t)); return !(n && n.loaded && n.outspendsLoaded); });
      if (!todo.length) { toast('All ' + plural(r.ids.length, 'transaction') + ' of this link ' + (r.ids.length === 1 ? 'is' : 'are') + ' on the canvas already.'); return null; }
      if (todo.length > ASK_OVER && !window.confirm('This link lists ' + todo.length + ' transactions. Opening it asks ' + hostOf(state.client.base) + ' for each of them (about ' + 2 * todo.length + ' requests), so that server learns which transactions you look at.\n\nContinue?')) {
        toast('The link was not opened.'); return null;
      }
      var wasEmpty = g.nodes.size === 0;
      var cut = r.of && r.of > r.ids.length ? 'The sender cut the list down to the ' + r.ids.length + ' transactions nearest START (they had ' + r.of + '), so this is not the whole picture.' : '';
      var applied = null;
      return run('Open ' + plural(todo.length, 'transaction') + ' from a link', function () {
        return state.explorer.loadMany(todo, 0, true).then(function (res) { applied = finishIdLink(r, wasEmpty); return res; });
      }, { maxRequests: todo.length * 2 + 20, note: function () { return [cut, applied && applied.text].filter(Boolean).join(' '); } });
    }, function (e) { cleanShareAddress(); toast('This link could not be opened: ' + e.message, true, null, 12000); });
  }
  /**
   * What a link brings besides the transactions, once they are loaded: its labels and tags (a label or tag the reader already has on a vertex stays theirs), and, on a canvas that was empty, the
   * picture settings, the trace if it has one and where it starts; on a canvas that shows something, the link's trace goes below the trace that is there. Returns { text } to add to the message.
   */
  function finishIdLink(r, wasEmpty) {
    var g = state.graph, used = 0, kept = 0, onTrace = 0;
    (r.labels || []).forEach(function (x) {
      var n = g.nodes.get(canonicalId(x.id));
      if (!n) return;
      var did = false, mine = false, tag = x.tag ? (TG.sanitize({ tag: x.tag }).tag || '') : '';
      if (x.label) { if (n.label) mine = true; else { n.label = LB.cleanText(x.label, 120); did = true; } }
      if (tag) { if (n.tag) mine = true; else { n.tag = tag; state.tagSeen.add(n.id); did = true; } }
      if (x.note) { if (n.note) mine = true; else { n.note = x.note.slice(0, 4000); if (x.noteBy) n.noteBy = M.oneLine(x.noteBy, M.BY_MAX); did = true; } }         // the mark of a model travels with its words
      if (did) used++; if (mine) kept++;
    });
    if (wasEmpty) {
      applyView(Object.assign({}, r.view, { focus: r.focus || ID.tx(r.ids[0]), trace: r.trace || undefined }));
      if (state.focus && !g.nodes.has(state.focus)) state.focus = null;
      traceSanitize(); if (traceOn() && !state.trace.seed) { state.layout = 'flow'; setSeg('layoutSeg', 'data-layout', 'flow'); document.body.classList.remove('trace-on'); updateScaleRow(); }
      if (state.focus) { state.keep.add(state.focus); state.nav.reset(); visitNav(state.focus); }
      state.layoutRes = null; updateNavUi(); updateTraceUi();
    } else if (r.trace && traceOn() && state.trace.seed) onTrace = traceMergeImported(r.trace);
    var parts = [];
    if (r.labels && r.labels.length) parts.push(plural(used, 'label or tag') + ' from the link ' + (used === 1 ? 'was' : 'were') + ' put on the canvas' + (kept ? ' (' + kept + ' vertices kept your own)' : '') + '.');
    if (onTrace) parts.push('Its trace (' + plural(onTrace, 'vertex', 'vertices') + ') is shown below the current one.');
    return { text: parts.join(' ') };
  }

  function applyView(v) {
    if (!v || typeof v !== 'object') return;
    if (typeof v.name === 'string' && !state.wsName) setWsName(v.name);                    // a file or a saved session brings its name unless one was typed already
    var traceOk = loadTraceData(v.trace);
    loadViewGroups(v.vgroups);
    if (ARRANGE[v.arrange]) state.arrange = v.arrange;
    if (Array.isArray(v.hidden)) { state.hidden = new Set(v.hidden.filter(function (id) { return typeof id === 'string' && NV.isId(id); }).slice(0, 5000).map(canonicalId)); state.hideUndo = []; state.hideRedo = []; }
    if (v.layout === 'trace' && !traceOk) v = Object.assign({}, v, { layout: 'flow' });
    if (LAYOUTS[v.layout]) { state.layout = v.layout; document.body.classList.toggle('trace-on', v.layout === 'trace'); setSeg('layoutSeg', 'data-layout', v.layout); }
    if (SCALES[v.timeScale]) { state.timeScale = v.timeScale; setSeg('scaleSeg', 'data-scale', v.timeScale); }
    $('traceArrange').value = state.arrange; updateScaleRow();
    if (COLORS[v.colorBy]) { state.colorBy = v.colorBy; setSeg('colorSeg', 'data-color', v.colorBy); }
    if (typeof v.arrowDir === 'boolean') state.arrowDir = v.arrowDir;
    if (S.directionPalette(v.dirPalette)) state.dirPalette = v.dirPalette;
    syncDirUi();
    if (SIZES[v.sizeBy]) { state.sizeBy = v.sizeBy; setSeg('sizeSeg', 'data-size', v.sizeBy); }
    if (typeof v.focusOn === 'boolean') { state.focusOn = v.focusOn; $('focusOn').checked = v.focusOn; }
    if (typeof v.hops === 'number') { state.hops = num(v.hops, 1, 3, 2); $('depth').value = String(state.hops); }
    state.focus = typeof v.focus === 'string' && NV.isId(v.focus) ? canonicalId(v.focus) : null;
    if (v.fiat) { state.fiat = cleanFiat(v.fiat); syncFiatUi(); }
    if (v.filter && typeof v.filter === 'object') {
      var d = F.defaults(), f = v.filter;
      ['timeFrom', 'timeTo', 'maxAmount'].forEach(function (k) { d[k] = typeof f[k] === 'number' && isFinite(f[k]) ? f[k] : null; });
      d.minAmount = typeof f.minAmount === 'number' && f.minAmount > 0 ? Math.floor(f.minAmount) : 0;
      ['includePending', 'includeUnknownTime', 'showData', 'showNonstd'].forEach(function (k) { if (typeof f[k] === 'boolean') d[k] = f[k]; });
      d.hiddenScriptTypes = Array.isArray(f.hiddenScriptTypes) ? f.hiddenScriptTypes.filter(function (s) { return typeof s === 'string'; }).slice(0, 30) : [];
      state.filter = d; syncFilterControls();
    }
    state.expandRange = cleanRange(v.expandRange); syncExpandChip();
    state.periods = PD.clean(v.periods); renderPeriods();
    state.routeRef = typeof v.routeRef === 'string' && NV.isId(v.routeRef) ? canonicalId(v.routeRef) : null; findingsFor = null;
  }
  function syncFilterControls() {
    var f = state.filter;
    $('showData').checked = f.showData; $('showNonstd').checked = f.showNonstd; $('incPending').checked = f.includePending; $('incUnknown').checked = f.includeUnknownTime;
  }

  function doImport(text, o) {
    var r, shared = o && o.share;
    try { r = IO.fromJson(text); } catch (e) { toast('Import failed: ' + e.message, true); return; }
    var wasEmpty = state.graph.nodes.size === 0, g = state.graph, snap = snapshotGraph('Import'), n0 = g.nodes.size, fresh = [], sinceSnap = wasEmpty ? null : sinceTake('the workspace before this import');
    r.graph.nodes.forEach(function (n) { if ((n.type === 'tx' || n.type === 'addr') && !g.nodes.has(n.id)) fresh.push(n.id); });
    r.graph.nodes.forEach(function (n) { g.upsertNode(n); state.tagSeen.add(n.id); });                 // what a file brings is taken as it is: its tags are the ones its author chose
    r.graph.edges.forEach(function (e) { g.upsertEdge(e); });
    r.graph.nodes.forEach(function (n) { if (n.label !== undefined || n.note !== undefined) { var cur = g.nodes.get(n.id); if (n.label) cur.label = n.label; if (n.note) { cur.note = n.note; if (n.noteBy) cur.noteBy = n.noteBy; else delete cur.noteBy; } } });          // the file's note replaces the one here, with its own mark or none
    if (wasEmpty) applyView(r.view);
    if (wasEmpty && fiatOn()) ensurePrices();
    if (state.focus && !g.nodes.has(state.focus)) state.focus = null;
    var onTrace = !wasEmpty && traceOn() && state.trace.seed && r.view ? traceMergeImported(r.view.trace) : 0;       // a trace on screen draws only what was revealed in it: the file's own trace is added to it
    traceSanitize(); if (traceOn() && !state.trace.seed) { state.layout = 'flow'; setSeg('layoutSeg', 'data-layout', 'flow'); document.body.classList.remove('trace-on'); }
    if (wasEmpty && state.focus) { state.keep.add(state.focus); state.nav.reset(); visitNav(state.focus); }
    state.layoutRes = null; state.graph.refreshDerived();
    afterGraphChange({ fit: true }); updateNavUi(); updateTraceUi(); scheduleSave();
    pushUndoLoad(snap, '+' + plural(g.nodes.size - n0, 'vertex', 'vertices'));
    var sinceSaid = sinceAfter(sinceSnap) ? ' What\'s new (in the Findings) lists what it brought in.' : '';
    var where = '';
    if (onTrace) where = ' Its trace (' + plural(onTrace, 'vertex', 'vertices') + ') is shown below the current one.';
    else if (!wasEmpty && traceOn() && state.trace.seed) {
      var T = state.trace, off = fresh.filter(function (id) { return !T.shown.has(id); }).length;
      if (off) where = ' ' + plural(off, 'new vertex', 'new vertices') + (off === 1 ? ' is' : ' are') + ' loaded but not on the trace.';
    }
    var partialTx = 0, markedTx = 0;
    r.graph.nodes.forEach(function (n) { if (n.type === 'tx' && M.txPartial(g, g.nodes.get(n.id))) { partialTx++; if (AN.carriedFlags(g.nodes.get(n.id).carried).length) markedTx++; } });
    var partialNote = partialTx ? ' ' + plural(partialTx, 'transaction', 'transactions') + (partialTx === 1 ? ' is' : ' are') + ' only partly on the canvas (' + (shared ? 'a link keeps only what was on screen' : 'the file holds only some of its inputs and outputs') + '), so no pattern is checked for ' + (partialTx === 1 ? 'it' : 'them')
                                    + (markedTx ? '; ' + (markedTx === partialTx ? (partialTx === 1 ? 'it carries' : 'they carry') : markedTx + ' carry') + ' the patterns the sender saw, drawn dashed with (sender)' : '')
                                    + '. Select ' + (partialTx === 1 ? 'it' : 'one') + ' and use Show backward or Show forward to load the rest and check.' : '';
    var cut = shared && shared.of && shared.of > r.graph.nodes.size ? ' The sender cut it down to the ' + shared.kept + ' vertices nearest START (they had ' + shared.of + '), so this is not the whole picture.' : '';
    toast((shared ? 'Opened a shared canvas: ' : 'Imported ') + r.graph.nodes.size + ' vertices and ' + r.graph.edges.size + ' edges' + (wasEmpty ? '' : ' (merged into the current workspace)') + '.' + cut + partialNote + where + (r.warnings.length ? ' ' + r.warnings.join('; ') + '.' : '') + sinceSaid, !!r.warnings.length, snap && !snap.tooBig ? { text: 'Undo import', fn: undoLoad } : null, 8000);
    if (o && o.file && r.exported != null && Date.now() - r.exported > STALE_MS) {                       // a file from a while ago: what it shows may have moved on
      var theirs = Array.from(r.graph.nodes.keys());
      if (state.autoUpdate) updateFromChain({ ids: theirs, title: 'Update from the chain (file from ' + S.fmtTime(r.exported / 1000, false) + ')' }); else offerUpdate(r.exported, theirs);
    } else hideStale();
  }

  function clearAll() {
    var had = state.graph.nodes.size, snap = had ? snapshotGraph('Clear') : null;
    if (had) pushUndoLoad(snap, 'cleared ' + plural(had, 'vertex', 'vertices'));
    stopPlay(); state.client.abort(); state.client.resume();
    var hadName = state.wsName; if (snap) snap.wsName = hadName; setWsName('');                // the next case is not the name of this one
    setGraph(new M.Graph()); state.keep = new Set(); state.pinned = new Map(); state.selected = new Set(); state.selectedEdge = null;
    state.filter.timeFrom = null; state.filter.timeTo = null; state.expandRange = null; syncExpandChip(); state.periods = []; renderPeriods();
    habitChain.done.clear(); habitChain.err.clear();
    state.focus = null; state.nav.reset(); ai.log = []; aiDrawLog();
    state.trace = emptyTrace(); state.vgroups = new Map(); state.hidden = new Set(); state.hideUndo = []; state.hideRedo = []; state.arrange = DEFAULT_ARRANGE;
    try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) { /* not allowed here: the old hash stays, harmless */ }
    renderer.cur = new Map(); renderer.target = new Map(); renderer.anim = null;
    hideStale(); state.updated = null; state.since = null; refreshReportSince(); syncUpdateChip(); cmps.length = 0;
    afterGraphChange({ fit: true }); syncSelection(); updateNavUi(); updateTraceUi(); store.del(SAVE_KEY); log('Workspace cleared');
    if (had) toast('Cleared the workspace (' + plural(had, 'vertex', 'vertices') + ').' + (hadName ? ' Its name was cleared too.' : ''), false, snap && !snap.tooBig ? { text: 'Undo clear', fn: undoLoad } : null, 8000);
  }

  // ---- autosave -------------------------------------------------------------------------------
  function scheduleSave() {
    clearTimeout(saveTimer); saveTimer = null;
    if (!state.persist) return;
    saveTimer = setTimeout(function () {
      saveTimer = null;
      if (!$('restore').hidden) return;                                  // the saved session is still waiting for a decision
      if (!state.graph.nodes.size) { store.del(SAVE_KEY); return; }
      var text = IO.toJson(state.graph, { view: viewState() });
      if (text.length > 3500000 || !store.set(SAVE_KEY, text)) log('Workspace is too large for browser storage; export it to keep it.', true);
    }, 800);
  }
  /**
   * Offers the saved session. Returns true when the banner is shown. Until the user decides, nothing is autosaved, so a
   * reload (whose URL now names the vertex you were on) cannot overwrite the saved labels and notes with a bare graph.
   * `afterDiscard` runs when the saved session is thrown away (e.g. to open the vertex named in the URL instead).
   * `alongside` says something is being opened already, so Restore merges the saved session into it.
   */
  function offerRestore(afterDiscard, alongside) {
    if (!state.persist) return false;
    var raw = store.get(SAVE_KEY); if (!raw) return false;
    var meta; try { meta = JSON.parse(raw); } catch (e) { store.del(SAVE_KEY); return false; }
    if (!meta || !IO.isFormat(meta.format) || !Array.isArray(meta.nodes) || !meta.nodes.length) return false;
    $('restoreText').textContent = 'A saved session with ' + meta.nodes.length + ' vertices from ' + S.fmtTime(Date.parse(meta.exported) / 1000) + ' is stored in this browser.' + (alongside ? ' Restore adds it to what is open now.' : '');
    $('restore').hidden = false;
    $('restoreYes').onclick = function () { $('restore').hidden = true; doImport(raw); };
    $('restoreNo').onclick = function () { $('restore').hidden = true; store.del(SAVE_KEY); if (afterDiscard) afterDiscard(); };
    renderer.resize();
    return true;
  }

  // ---- wiring ---------------------------------------------------------------------------------
  function init() {
    renderer = new R.Renderer($('cv'), {
      onSelect: function (id, additive) {
        if (!id) { state.selected = new Set(); state.selectedEdge = null; }
        else if (additive) { if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id); state.selectedEdge = null; }
        else { state.selected = new Set([id]); state.selectedEdge = null; moveHint(id); }
        syncSelection();
      },
      onSelectEdge: function (id) {
        if (/^grpe:/.test(id)) { state.selected = new Set([id.slice(5)]); state.selectedEdge = null; }                    // the line to a group stands for the group
        else { state.selected = new Set(); state.selectedEdge = id; }
        syncSelection();
      },
      onHover: onHover,
      onMove: function (id, p) { state.pinned.set(id, { x: p.x, y: p.y }); if (traceOn() && state.arrange === 'columns' && (state.trace.shown.has(id) || state.trace.groups.has(id))) { state.trace.pos.set(id, { x: p.x, y: p.y }); scheduleSave(); } },
      onHandle: function (id, dir, shift, at) { if (shift) traceChoose(id, dir === 'left' ? 'prev' : 'next', at); else traceExpand(id, dir === 'left' ? 'prev' : 'next', { at: at }); },
      onContext: openCtx,
      onBox: function (ids, additive) { setSel(additive ? Array.from(state.selected).concat(ids) : ids); },
      onExpand: function (id) { if (traceOn() && state.trace.groups.has(id)) traceExpandGroup(id, { limit: state.stepSize }); else if (!traceOn() && state.vgroups.has(id)) viewExpandGroup(id); else if (traceOn()) traceExpand(id, 'next'); else if (state.focusOn) navigate(id); else expandNode(id, 'both'); }
    });
    if (!A.PRESETS.tor) { var torOpt = document.querySelector('#source option[value="tor"]'); if (torOpt) torOpt.remove(); }          // a published copy does not offer Tor
    loadPrefs();
    makeClient();
    $('stepMode').value = state.stepMode; $('stepSize').value = state.stepSize; $('shareMax').value = state.shareMax; $('groupRows').checked = state.groupRows; $('autoBalance').checked = state.autoBalance; $('autoHistory').checked = state.autoHistory; $('autoUpdate').checked = state.autoUpdate; $('autoTag').checked = state.autoTag; syncAutoHistN(); $('groupBy').value = state.groupBy; $('dustSats').value = state.dustSats; $('arrowsInRange').checked = state.arrowsInRange;
    $('capTx').value = state.capTx; $('capReq').value = state.capReq; $('capPages').value = state.capPages; $('showLabels').checked = state.showLabels; $('persist').checked = state.persist; $('focusOn').checked = state.focusOn; $('depth').value = String(state.hops);
    applySourceUi(); syncFiatUi(); updateReqStats();
    $('edgeLabels').checked = state.edgeLabels; $('viaWallets').checked = state.viaWallets; $('bundleEdges').checked = state.bundleEdges; $('hoverPreview').checked = state.hoverPreview;
    setSideCollapsed(state.sideCollapsed); setInspCollapsed(state.inspCollapsed); setTbCollapsed(state.tbCollapsed);
    loadPacks(); initShipped(); renderPacks();
    document.body.classList.toggle('trace-on', traceOn()); setSeg('layoutSeg', 'data-layout', state.layout); updateScaleRow();
    $('stepCopy').appendChild(copyIconSvg());
    $('reportBy').value = state.reportBy || ''; $('reportBy').addEventListener('change', savePrefs);
    setWsName(state.wsName); $('wsName').addEventListener('input', function () { setWsName(this.value, true); scheduleSave(); });
    $('packImport').addEventListener('click', function () { $('packFile').click(); });
    $('packFile').addEventListener('change', function () {
      var f = this.files && this.files[0]; this.value = '';
      if (!f) return;
      if (/\.(xml|zip)$/i.test(f.name)) {
        if (f.size > 200 * 1024 * 1024) { toast('That file is too large (limit 200 MB).', true); return; }
        importOfac(f); return;
      }
      if (f.size > 40 * 1024 * 1024) { toast('That file is too large (limit 40 MB).', true); return; }
      var rd = new FileReader();
      rd.onload = function () {
        var txt = String(rd.result);
        if (OF.looksLikeSdnCsv(txt)) { toast('That looks like the OFAC file SDN.CSV, which cannot be used: it cuts long entries and loses addresses. Download SDN_XML.ZIP or SDN.XML from the OFAC SDN list page and choose that.', true); return; }
        importPack(txt, f.name);
      };
      rd.onerror = function () { toast('Could not read the file.', true); }; rd.readAsText(f);
    });
    $('packExportCsv').addEventListener('click', function () { exportOwnLabels('csv'); });
    $('packExportJson').addEventListener('click', function () { exportOwnLabels('json'); });
    syncAutoUi();
    Array.prototype.forEach.call($('autoDirSeg').querySelectorAll('button'), function (b) { b.addEventListener('click', function () { state.auto.dir = b.getAttribute('data-dir'); syncAutoUi(); savePrefs(); }); });
    ['autoHops', 'autoFollow', 'autoMaxTx', 'autoMaxReq', 'autoPerTx', 'autoMin', 'autoStopLabel', 'autoStopMix'].forEach(function (id) { $(id).addEventListener('change', readAuto); });
    $('autoGo').addEventListener('click', function () { var id = autoTarget(); if (id) autoExpand(id); });
    wireDetections(); wireAssistant();
    [['anKPeel', 'peel'], ['anKConsol', 'consolidation'], ['anKBatch', 'batch'], ['anKCoinjoin', 'coinjoin'], ['anKRound', 'round'], ['anKSwap', 'swap'], ['anKOmni', 'omni']].forEach(function (p) {
      $(p[0]).addEventListener('change', function () { state.analysis.kinds[p[1]] = this.checked; savePrefs(); refresh(); });
    });
    ['anRoundMin', 'anRoundZeros'].forEach(function (id) {                                // what counts as a round amount: the smallest one (in BTC) and how round (a multiple of ...)
      $(id).addEventListener('change', function () {
        var btc = parseFloat($('anRoundMin').value);
        state.analysis.round = { minZeros: num($('anRoundZeros').value, 3, 6, 4), minSats: isFinite(btc) && btc > 0 ? Math.max(1, Math.min(2100000000000000, Math.round(btc * 1e8))) : 1000000 };
        syncAutoUi(); savePrefs(); refresh();
      });
    });
    [['anFlags', 'flags'], ['anChange', 'change'], ['anClusters', 'clusters']].forEach(function (p) {
      $(p[0]).addEventListener('change', function () { state.analysis[p[1]] = this.checked; savePrefs(); edgeLabelCache.clear(); refresh(); });
    });

    var openShift = false;
    $('btnOpen').addEventListener('click', function (e) { openShift = !!e.shiftKey; });
    $('q').addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); openQuery($('q').value, { replace: true }); } });
    $('searchForm').addEventListener('submit', function (e) { e.preventDefault(); var again = openShift; openShift = false; openQuery($('q').value, { replace: again }); });
    // the box shows the proper form of whatever was pasted
    function tidyQuery() { var r = A.checkQuery($('q').value); if (r.ok) $('q').value = r.value; }
    $('q').addEventListener('change', tidyQuery);
    $('q').addEventListener('paste', function () { setTimeout(tidyQuery, 0); });
    $('fiatCur').addEventListener('change', function () {
      state.fiat.currency = this.value; savePrefs(); scheduleSave(); syncFiatUi(); ensurePrices();
    });
    Array.prototype.forEach.call(document.querySelectorAll('input[name=fiatBasis]'), function (r) {
      r.addEventListener('change', function () {
        if (!r.checked) return;
        state.fiat.basis = r.value; savePrefs(); scheduleSave(); syncFiatUi();
        if (r.value === 'ref' && !state.fiat.ref) pickRefQuietly();
        else ensurePrices();
      });
    });
    $('fiatPick').addEventListener('click', pickRef);
    function pickRefQuietly() {
      var n = refCandidate();
      if (n) setRef(n); else ensurePrices();                                                                           // nothing suitable yet: today's price is used until one is chosen
    }
    // external sources
    $('arkUrl').value = state.ext.proxy; $('arkToken').value = state.ext.token; $('arkRemember').checked = state.ext.remember;
    $('arkUrl').addEventListener('change', function () {
      var u = this.value.trim().replace(/\/+$/, '');
      if (!proxyUrlOk(u)) { toast('The lookup proxy must run on this machine (http://127.0.0.1:…) or use https: the token would otherwise travel in the clear.', true); this.value = state.ext.proxy; return; }
      state.ext.proxy = u; this.value = u; savePrefs();
    });
    $('arkToken').addEventListener('input', function () { state.ext.token = this.value.trim(); if (state.ext.remember) store.set(TOKEN_KEY, state.ext.token); });
    $('arkRemember').addEventListener('change', function () {
      state.ext.remember = this.checked; savePrefs();
      if (this.checked) store.set(TOKEN_KEY, state.ext.token); else store.del(TOKEN_KEY);
    });
    $('arkTest').addEventListener('click', function () {
      var out = $('arkResult'); out.className = ''; out.textContent = 'Testing…';
      XT.proxyHealth({ fetch: window.fetch.bind(window), base: state.ext.proxy, token: state.ext.token }).then(function (h) {
        out.className = h.keyConfigured ? 'ok' : 'bad';
        out.textContent = h.keyConfigured ? 'Proxy reachable, API key configured (' + String(h.upstream || '').replace(/^https?:\/\//, '') + ').' : 'Proxy reachable, but it has no API key.';
      }, function (e) { out.className = 'bad'; out.textContent = e.message; });
    });
    document.addEventListener('mousedown', function (e) { if (!$('ctxMenu').hidden && !$('ctxMenu').contains(e.target)) closeCtx(); });
    $('ctxMenu').addEventListener('keydown', function (e) { ctxKeys(e); });
    window.addEventListener('blur', closeCtx);
    $('stepPrev').addEventListener('click', function () { stepClick('prev'); });
    $('stepNext').addEventListener('click', function () { stepClick('next'); });
    $('stepLoad').addEventListener('click', function () { if (state.focus) expandNode(state.focus); });
    $('viaWallets').addEventListener('change', function () { state.viaWallets = this.checked; savePrefs(); renderStepBar(); });
    document.addEventListener('click', function (e) { if (!$('stepMenu').hidden && !$('stepbar').contains(e.target)) closeStepMenu(); });
    $('sideCollapse').addEventListener('click', function () { if (fullScr.on) setFullSide(false); else setSideCollapsed(true); });          // in full screen « closes the drawer and leaves the saved choice alone
    $('sideTab').addEventListener('click', function () { if (fullScr.on) setFullSide(true); else setSideCollapsed(false); });
    $('inspCollapse').addEventListener('click', function () { setInspCollapsed(true); });
    $('inspTab').addEventListener('click', function () { setInspCollapsed(false); });
    $('edgeLabels').addEventListener('change', function () { state.edgeLabels = this.checked; savePrefs(); refresh(); });
    $('bundleEdges').addEventListener('change', function () { state.bundleEdges = this.checked; savePrefs(); edgeLabelCache.clear(); refresh(); showInspector(true); });
    $('hoverPreview').addEventListener('change', function () { state.hoverPreview = this.checked; savePrefs(); if (!this.checked) { previewOff(); markFindingsFor(null); } });
    Array.prototype.forEach.call($('showSeg').querySelectorAll('button'), function (b) { b.addEventListener('click', function () { setShow(b.getAttribute('data-show')); }); });
    $('btnAmounts').addEventListener('click', function () { setShow({ both: 'fiat', fiat: 'btc', btc: 'both' }[state.fiat.show] || 'both'); });
    $('navBack').addEventListener('click', function () { stepNav(-1); });
    $('navFwd').addEventListener('click', function () { stepNav(1); });
    window.addEventListener('popstate', onPopState);
    $('focusOn').addEventListener('change', function () {
      state.focusOn = this.checked; savePrefs();
      if (state.focusOn && !state.focus) state.focus = state.nav.current() || Array.from(state.selected)[0] || null;
      if (state.focus) state.keep.add(state.focus);
      afterGraphChange({ fit: true }); scheduleSave();
    });
    $('depth').addEventListener('change', function () { state.hops = num(this.value, 1, 3, 2); savePrefs(); afterGraphChange({ fit: true }); scheduleSave(); });
    $('zoomFit').addEventListener('click', function () { renderer.fit(); });
    $('btnUndoLoad').addEventListener('click', undoLoad); $('btnRedoLoad').addEventListener('click', redoLoad);
    function fromLayoutMenu(fn) { return function () { $('layoutMenu').open = false; fn(); }; }                          // an item of the Layout menu does its work and closes the menu
    $('btnRelayout').addEventListener('click', fromLayoutMenu(function () { if (traceOn()) { traceTidy(); return; } relayoutAll(); }));
    $('btnSpread').addEventListener('click', fromLayoutMenu(function () { spreadLayout(1.3); }));
    $('btnTighten').addEventListener('click', fromLayoutMenu(function () { spreadLayout(1 / 1.3); }));
    $('btnDeclutter').addEventListener('click', fromLayoutMenu(declutterLayout));
    $('traceUndo').addEventListener('click', undoLast);
    $('traceRedo').addEventListener('click', redoLast);
    $('findQ').addEventListener('focus', function () { if (!find.open) findShow(); });
    $('findQ').addEventListener('click', function () { if (!find.open) findShow(); });
    $('findQ').addEventListener('input', function () { clearTimeout(find.timer); find.pending = true; find.timer = setTimeout(findRun, 60); });
    $('findQ').addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); findMove(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); findMove(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); findEnter(); }
      else if (e.key === 'Escape') { e.preventDefault(); findClose(); }
      else if (e.key === 'Tab') findClose(false);
    });
    document.addEventListener('mousedown', function (e) { if (find.open && !$('findQ').parentNode.contains(e.target)) findClose(false); });
    $('traceHide').addEventListener('click', hideSelected);
    $('traceKeep').addEventListener('click', function () { keepOnly(traceOn() ? traceSelected() : Array.from(state.selected)); });
    $('selMenu').addEventListener('click', openSelectMenu);
    $('barMore').addEventListener('click', openBarMore);
    $('hiddenBtn').addEventListener('click', openHiddenMenu);
    $('boxSel').addEventListener('click', function () { setBoxMode(!state.boxMode); });
    $('traceArrange').addEventListener('change', function () { setArrange(this.value); });
    $('traceReset').addEventListener('click', traceReset);
    wireFullScreen();
    $('cancel').addEventListener('click', function () { state.client.abort(); });
    $('sample').addEventListener('click', function () { $('q').value = SAMPLE; openQuery(SAMPLE); });
    $('emptyImport').addEventListener('click', function () { $('fileImport').click(); });
    $('btnImport').addEventListener('click', function () { $('fileImport').click(); });
    $('fileImport').addEventListener('change', function () {
      var f = this.files && this.files[0]; this.value = '';
      if (!f) return;
      if (f.size > 60 * 1024 * 1024) { toast('That file is too large (limit 60 MB).', true); return; }
      var rd = new FileReader(); rd.onload = function () { doImport(String(rd.result), { file: true }); }; rd.onerror = function () { toast('Could not read the file.', true); }; rd.readAsText(f);
    });
    $('shareMax').addEventListener('change', function () { state.shareMax = SH.limitOf(this.value); this.value = state.shareMax; savePrefs(); });
    $('shareOut').addEventListener('focus', function () { this.select(); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-export]'), function (b) { b.addEventListener('click', function () { doExport(b.getAttribute('data-export')); }); });
    $('exportMenu').addEventListener('toggle', function () { if (this.open) { refreshPeerHint(); refreshReportSince(); } });
    $('exportVisible').addEventListener('change', refreshPeerHint); $('exportNoPeers').addEventListener('change', refreshPeerHint);
    $('fileSince').addEventListener('change', function () {
      var f = this.files && this.files[0]; this.value = ''; $('exportMenu').open = false;
      if (!f) return;
      if (f.size > 60 * 1024 * 1024) { toast('That file is too large (limit 60 MB).', true); return; }
      var rd = new FileReader(); rd.onload = function () { sinceFromFile(String(rd.result)); }; rd.onerror = function () { toast('Could not read the file.', true); }; rd.readAsText(f);
    });
    $('fileManifest').addEventListener('change', function () { var f = Array.prototype.slice.call(this.files || []); this.value = ''; listFiles(f); $('exportMenu').open = false; });
    $('btnClear').addEventListener('click', function () {
      var b = $('btnClear');
      if (!state.graph.nodes.size) return;
      if (b.dataset.armed) { clearTimeout(clearTimer); delete b.dataset.armed; b.textContent = 'Clear'; clearAll(); return; }
      b.dataset.armed = '1'; b.textContent = 'Click again to clear';
      clearTimer = setTimeout(function () { delete b.dataset.armed; b.textContent = 'Clear'; }, 3000);
    });
    $('btnSide').addEventListener('click', function () { document.body.classList.toggle('side-open'); });
    $('inspClose').addEventListener('click', function () {
      if (rightView() === 'findings') { setInspCollapsed(true); return; }
      state.selected = new Set(); state.selectedEdge = null; syncSelection();
    });
    $('tabDetails').addEventListener('click', function () { setRightTab('details'); });
    $('tabFindings').addEventListener('click', function () { setRightTab('findings'); });
    $('rpTabs').addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); var next = e.key === 'ArrowRight' ? 'findings' : 'details'; setRightTab(next); $(next === 'findings' ? 'tabFindings' : 'tabDetails').focus();
    });
    $('anOpenFindings').addEventListener('click', function () { openFindings(); });

    // source
    $('source').addEventListener('change', function () { state.source = this.value; applySourceUi(); makeClient(); savePrefs(); });
    $('fallbackOn').addEventListener('change', function () { state.fallback = this.checked; applySourceUi(); makeClient(); savePrefs(); });
    $('customBase').addEventListener('change', function () { state.customBase = this.value.trim(); makeClient(); savePrefs(); applySourceUi(); });
    function setKey() {
      var k = A.cleanKey({ header: $('srcKeyHeader').value, value: $('srcKey').value });
      if (k) state.keys.custom = k; else delete state.keys.custom;
      saveKeys(); makeClient(); makePriceClient(); applySourceUi();
    }
    $('srcKey').addEventListener('change', setKey); $('srcKeyHeader').addEventListener('change', setKey);
    $('srcKeyRemember').addEventListener('change', function () { state.keyRemember = this.checked; saveKeys(); savePrefs(); });
    function setPace() { state.pace = A.cleanPace({ concurrency: $('paceConc').value, delayMs: $('paceDelay').value }); makeClient(); savePrefs(); applySourceUi(); }
    $('paceConc').addEventListener('change', setPace); $('paceDelay').addEventListener('change', setPace);
    $('paceConc').addEventListener('input', function () { $('paceConcOut').textContent = this.value; });
    $('customPrices').addEventListener('change', function () { state.customPrices = this.value; state.books = {}; state.today = null; makePriceClient(); savePrefs(); if (fiatOn()) ensurePrices(); else syncFiatUi(); });
    $('testSource').addEventListener('click', function () {
      var out = $('testResult'), t0 = performance.now();
      if (state.source === 'custom' && !/^https?:\/\//i.test(state.customBase.trim())) { out.textContent = 'Enter a URL first.'; out.className = 'bad'; return; }
      out.textContent = 'Testing…'; out.className = '';
      var probe = new A.Client({ base: sourceBase(), timeoutMs: A.PRESETS[state.source].timeoutMs, retries: 0, delayMs: 0, auth: A.authFor(state), keyHint: state.source === 'custom' });
      probe.tipHeight().then(function (h) { out.textContent = 'OK: chain height ' + fmtInt(h) + ' in ' + ((performance.now() - t0) / 1000).toFixed(1) + ' s'; out.className = 'ok'; },
        function (e) { out.textContent = 'Failed: ' + e.message + (state.source === 'tor' ? ' (open this page in Tor Browser)' : ''); out.className = 'bad'; });
    });

    // view
    Array.prototype.forEach.call($('layoutSeg').querySelectorAll('button'), function (b) { b.addEventListener('click', function () { setLayout(b.getAttribute('data-layout')); }); });
    Array.prototype.forEach.call($('scaleSeg').querySelectorAll('button'), function (b) { b.addEventListener('click', function () { setScale(b.getAttribute('data-scale')); }); });
    Array.prototype.forEach.call($('colorSeg').querySelectorAll('button'), function (b) { b.addEventListener('click', function () { setColor(b.getAttribute('data-color')); }); });
    $('arrowDir').addEventListener('change', function () { state.arrowDir = this.checked; syncDirUi(); refresh(); scheduleSave(); });
    $('dirPalette').addEventListener('change', function () { state.dirPalette = S.directionPalette(this.value) ? this.value : S.DEFAULT_DIRECTION; syncDirUi(); refresh(); scheduleSave(); });
    Array.prototype.forEach.call($('sizeSeg').querySelectorAll('button'), function (b) { b.addEventListener('click', function () { setSizeBy(b.getAttribute('data-size')); }); });
    $('showLabels').addEventListener('change', function () { state.showLabels = this.checked; refresh(); savePrefs(); });
    $('persist').addEventListener('change', function () {
      state.persist = this.checked; savePrefs();
      if (state.persist) scheduleSave(); else { clearTimeout(saveTimer); saveTimer = null; store.del(SAVE_KEY); toast('Saved session deleted from this browser.'); }
    });

    // filters
    $('minAmount').addEventListener('input', function () { setMinAmount(amountFromSlider(this.value), true); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-min]'), function (b) { b.addEventListener('click', function () { setMinAmount(Number(b.getAttribute('data-min')), false); }); });
    [['showData', 'showData'], ['showNonstd', 'showNonstd'], ['incPending', 'includePending'], ['incUnknown', 'includeUnknownTime']].forEach(function (p) {
      $(p[0]).addEventListener('change', function () { state.filter[p[1]] = this.checked; refresh({ relayout: p[1] === 'showData' || p[1] === 'showNonstd' }); scheduleSave(); });
    });
    $('arrowsInRange').addEventListener('change', function () { state.arrowsInRange = this.checked; savePrefs(); renderer.dirty = true; showInspector(true); });
    $('autoBalance').addEventListener('change', function () { state.autoBalance = this.checked; savePrefs(); if (this.checked) autoReadSoon(); });
    $('autoHistory').addEventListener('change', function () { state.autoHistory = this.checked; savePrefs(); if (this.checked) autoReadSoon(); });
    $('autoUpdate').addEventListener('change', function () { state.autoUpdate = this.checked; savePrefs(); });                      // it acts when a file is opened, not now
    $('btnUpdate').addEventListener('click', function () { updateFromChain(); });
    $('btnUpdate').addEventListener('mouseenter', updateBtnTitle);
    $('btnUpdate').addEventListener('focus', updateBtnTitle);
    $('staleYes').addEventListener('click', function () { var ids = state.stale && state.stale.ids; updateFromChain({ ids: ids }); });
    $('staleNo').addEventListener('click', hideStale);
    $('updateChipSelect').addEventListener('click', function () { if (state.updated && state.updated.ids.length) selectIds(state.updated.ids, 'new transactions'); });
    $('updateChipClear').addEventListener('click', function () { state.updated = null; syncUpdateChip(); });
    $('autoTag').addEventListener('change', function () { state.autoTag = this.checked; savePrefs(); });
    $('tagKnownNow').addEventListener('click', tagKnownNow);
    $('groupRows').addEventListener('change', function () { state.groupRows = this.checked; savePrefs(); showInspector(true); });
    $('groupBy').addEventListener('change', function () { state.groupBy = cleanGroupBy(this.value); savePrefs(); showInspector(true); });
    $('dustSats').addEventListener('change', function () { state.dustSats = num(this.value, 0, 1000000000, 10000); this.value = state.dustSats; savePrefs(); showInspector(true); updateFindStrip(); updateFindings(); if (state.colorBy === 'balance') refresh(); });
    $('stepMode').addEventListener('change', function () { state.stepMode = this.value; savePrefs(); renderer.dirty = true; });
    $('stepSize').addEventListener('change', function () { state.stepSize = num(this.value, 1, 50, 5); this.value = state.stepSize; savePrefs(); renderer.dirty = true; });
    ['capTx', 'capReq', 'capPages'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        state.capTx = num($('capTx').value, 1, 500, 25); state.capReq = num($('capReq').value, 1, 1000, 80); state.capPages = num($('capPages').value, 1, 20, 2);
        $('capTx').value = state.capTx; $('capReq').value = state.capReq; $('capPages').value = state.capPages; syncAutoHistN(); savePrefs();
      });
    });

    // time
    $('tFrom').addEventListener('input', function () { stopPlay(); onTimeSlider('from'); });
    $('tTo').addEventListener('input', function () { stopPlay(); onTimeSlider('to'); });
    $('tbReset').addEventListener('click', resetTime);
    $('tbCollapse').addEventListener('click', function () { setTbCollapsed(!state.tbCollapsed); });
    $('hist').addEventListener('pointermove', onTimeHover);
    $('hist').addEventListener('pointerdown', onTimeDown); $('hist').addEventListener('pointerup', onTimeUp); $('hist').addEventListener('pointercancel', onTimeUp);
    $('expandChipClear').addEventListener('click', clearExpandRange);
    $('expandChipFilter').addEventListener('click', filterToExpandRange);
    $('hist').addEventListener('pointerleave', onTimeLeave);
    $('hist').addEventListener('click', onTimeClick);
    $('tbPlay').addEventListener('click', togglePlay);

    // keyboard
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!$('ctxMenu').hidden && e.key === 'Escape') { closeCtx(); return; }
      var mod = e.ctrlKey || e.metaKey || e.altKey;
      if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); selectAllVisible(); return; }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C')) { if (copySelection()) e.preventDefault(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { if (state.selected.size) { e.preventDefault(); if (e.shiftKey) deleteIds(Array.from(state.selected)); else hideSelected(); } }
      else if (e.key === 'Escape') { if (!$('stepMenu').hidden) closeStepMenu(); else if (state.boxMode) setBoxMode(false); else if (fullSideOpen()) setFullSide(false); else if (fullScr.on) setFullScreen(false); else { state.selected = new Set(); state.selectedEdge = null; syncSelection(); } }
      else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        var id = state.selected.size ? Array.from(state.selected)[0] : state.focus;
        if (id && state.graph.nodes.has(id)) { e.preventDefault(); openCtx(id, null, clientPosOf(id)); }
      }
      else if (e.key === '[') { e.preventDefault(); if (traceOn()) traceKey('prev'); else stepClick('prev'); }
      else if (e.key === ']') { e.preventDefault(); if (traceOn()) traceKey('next'); else stepClick('next'); }
      else if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); if (e.shiftKey) redoLast(); else undoLast(); }
      else if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); redoLast(); }
      else if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F') && e.target === $('cv')) { e.preventDefault(); setFullScreen(false); findOpen(); }
      else if (mod) { /* a shortcut with Ctrl, Alt or Cmd held belongs to the browser */ }
      else if (e.key === 'b' || e.key === 'B') { setBoxMode(!state.boxMode); }
      else if (e.key === 'c' || e.key === 'C') { if (fullScr.on) setFullSide(!fullSideOpen()); else setSideCollapsed(!state.sideCollapsed); }
      else if (e.key === 'd' || e.key === 'D') { setInspCollapsed(!state.inspCollapsed); }
      else if (e.key === 't' || e.key === 'T') { setTbCollapsed(!state.tbCollapsed); }
      else if (e.key === 'f' || e.key === 'F') { renderer.fit(); }
      else if (e.key === 'm' || e.key === 'M') { setFullScreen(!fullScr.on); }
      else if (e.key === '/') { e.preventDefault(); setFullScreen(false); $('q').focus(); }
    });
    window.addEventListener('resize', function () { renderer.resize(); drawHistogram(); });
    if (typeof ResizeObserver === 'function') {
      var ro = new ResizeObserver(function () { renderer.resize(); fitBar(); syncBarInset(); if (renderer.autoFit) renderer.fit(); drawHistogram(); });
      ro.observe($('stage')); ro.observe($('cv'));                                         // the canvas also changes size when the time line folds away
    }

    updateLegend(); updateTimebar(); updateAmount(); updateScriptChips();
    refresh({ relayout: true });
    var hp = NV.parseHash(location.hash);
    if (hp) hp.id = canonicalId(hp.id);
    var q = new URLSearchParams(location.search).get('q');
    var src = new URLSearchParams(location.search).get('source');
    if (src && A.PRESETS[src] && src !== 'custom') { state.source = src; applySourceUi(); makeClient(); }
    var openTarget = null;
    var shared = SH.isShareHash(location.hash) ? location.hash : null;
    var idLink = SH.isIdsHash(location.hash) ? location.hash : null;
    if (shared) openTarget = function () { openShared(shared); };                                    // a link to a canvas is opened at once; the saved session waits beside it, as for a vertex in the address
    else if (idLink) openTarget = function () { openIdLink(idLink); };
    else if (hp && (hp.id.indexOf('tx:') === 0 || hp.id.indexOf('addr:') === 0)) openTarget = function () { navigate(hp.id); };
    else if (q) openTarget = function () { $('q').value = q; openQuery(q); };
    if (openTarget && !hp) { offerRestore(null, true); openTarget(); }                 // a link that names what to open (the wallet page's "Open in workspace") is followed at once; the saved session waits beside it and nothing is autosaved until it is answered
    else if (!offerRestore(openTarget) && openTarget) openTarget();
    updateNavUi();
    if (fiatOn()) ensurePrices();
    window.__booted = true;                                                    // the page started: the start-up error banner stays out of the way from here
  }

  window.__hopline = { state: state, openFindings: openFindings, refresh: refresh, afterGraphChange: afterGraphChange, navigate: navigate, drawHistogram: drawHistogram, timeX: timeX, analysis: analysis, autoExpand: autoExpand, importPack: importPack, undoLoad: undoLoad, traceExpand: traceExpand, traceMakeGroup: traceMakeGroup, traceExpandGroup: traceExpandGroup, traceStart: traceStart, traceHideIds: traceHideIds, hideIds: hideIds, showIds: showIds, setSel: setSel, selectAllVisible: selectAllVisible, setArrange: setArrange, fiatOf: fiatOf, openCtx: openCtx, lookupArkham: lookupArkham, renderStepBar: renderStepBar, stepClick: stepClick, get renderer() { return renderer; }, get savePending() { return saveTimer !== null; } };   // read by the end-to-end tests
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
}());
