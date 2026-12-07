/* Boxes & Lines — persistence: versioned, checksummed local save document.
 * Never stores credentials or tokens. Browser global: window.BLStore.
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BLStore = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var SAVE_VERSION = 1;
  var KEY = 'boxesandlines.save.v1';
  var LB_KEY = 'boxesandlines.leaderboards.v1';

  var DEFAULT_SETTINGS = {
    music: 0.55, effects: 0.9, ambience: 0.5, voice: 0.8,
    muted: false, captions: false,
    graphics: {},               // gfx.js saved form: {preset:'auto'|low|balanced|high|ultra, render_scale, adaptive, show_fps, <category>: tier}
    theme: 'graphite',
    reducedMotion: false,
    highContrast: false,
    colorPalette: 'standard',   // standard | high-visibility
    largeText: false,
    leftHanded: false,
    haptics: true,
    boardMirror: false,         // always-visible DOM board
    confirmMoves: false         // timing assistance: tap target again to confirm
  };

  function defaultProgress() {
    return {
      tutorialDone: {},        // lessonId -> true
      journeyStars: {},        // levelId -> 0..3
      journeyBest: {},         // levelId -> score
      challengeBest: {},       // challengeId -> score
      dailiesDone: {},         // dateStr -> score
      puzzlesSolved: {},
      dailyPuzzles: {},
      achievements: {},        // key -> unlockedAtMs
      stats: { rounds: 0, wins: 0, boxesClaimed: 0, bestChain: 0, playMs: 0, dailyStreak: 0, lastDaily: '' },
      cosmetics: { theme: 'graphite' }
    };
  }

  function checksum(str) { // FNV-1a, decimal string
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36);
  }

  function migrate(doc) {
    // v1 is current; older shapes are upgraded field-by-field here.
    if (!doc || typeof doc !== 'object') return null;
    if (doc.v > SAVE_VERSION) return null; // future format: don't clobber
    doc.v = SAVE_VERSION;
    var g = doc.settings && doc.settings.graphics;
    doc.settings = Object.assign({}, DEFAULT_SETTINGS, doc.settings || {});
    // Old single "quality tier" → graphics preset.
    var oldTier = doc.settings.graphicsTier;
    delete doc.settings.graphicsTier;
    doc.settings.graphics = (g && typeof g === 'object' && !Array.isArray(g)) ? Object.assign({}, g) : {};
    if (!g && oldTier && oldTier !== 'auto') {
      doc.settings.graphics.preset = oldTier === 'medium' ? 'balanced' : oldTier;
    }
    doc.progress = Object.assign(defaultProgress(), doc.progress || {});
    doc.progress.stats = Object.assign(defaultProgress().stats, doc.progress.stats || {});
    return doc;
  }

  function fresh() {
    return { v: SAVE_VERSION, settings: Object.assign({}, DEFAULT_SETTINGS, { graphics: {} }), progress: defaultProgress() };
  }

  var memoryFallback = null; // used when localStorage is unavailable

  // Parses a wrapped {sum, payload} string into a migrated doc, or null.
  // Used for the local copy and the StarHermit cloud mirror alike.
  function loadRaw(raw) {
    if (raw == null) return null;
    try {
      var doc = JSON.parse(raw);
      if (!doc || doc.sum !== checksum(doc.payload)) return null; // corrupt
      return migrate(JSON.parse(doc.payload));
    } catch (e) { return null; }
  }

  function load() {
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) { /* private mode */ }
    if (raw == null && memoryFallback) raw = memoryFallback;
    return loadRaw(raw) || fresh(); // corrupt → clean slate
  }

  function save(doc) {
    doc.v = SAVE_VERSION;
    var payload = JSON.stringify(doc);
    var wrapped = JSON.stringify({ sum: checksum(payload), payload: payload });
    memoryFallback = wrapped;
    try { localStorage.setItem(KEY, wrapped); } catch (e) { /* memory fallback keeps session */ }
    if (root && root.BLPlatform && typeof root.BLPlatform.onLocalSave === 'function')
      root.BLPlatform.onLocalSave(wrapped); // StarHermit cloud + settings mirror
  }

  // ---------- cloud-save conflict merge ----------
  // Another device saved since this one last loaded. Keep the better of each
  // record so neither side's progress is lost; this device's settings and
  // profile name stay. Mutates and returns `local`.
  function mergeProgress(local, remote) {
    if (!remote || !remote.progress) return local;
    var a = local.progress, b = remote.progress;
    function maxMap(k) {
      var out = Object.assign({}, b[k] || {});
      Object.keys(a[k] || {}).forEach(function (id) { out[id] = Math.max(Number(out[id]) || 0, Number(a[k][id]) || 0); });
      a[k] = out;
    }
    ['journeyStars', 'journeyBest', 'challengeBest', 'dailiesDone'].forEach(maxMap);
    var done = Object.assign({}, b.tutorialDone || {});
    Object.keys(a.tutorialDone || {}).forEach(function (id) { if (a.tutorialDone[id]) done[id] = true; });
    a.tutorialDone = done;
    a.puzzlesSolved = Object.assign({}, b.puzzlesSolved || {}, a.puzzlesSolved || {});
    var puzzles = Object.assign({}, b.dailyPuzzles || {});
    Object.keys(a.dailyPuzzles || {}).forEach(function (day) {
      var local = a.dailyPuzzles[day];
      var remote = puzzles[day];
      puzzles[day] = {
        attempts: Array.from(new Set((local.attempts || []).concat(remote ? remote.attempts || [] : []))),
        solved: !!(local.solved || (remote && remote.solved)),
      };
    });
    a.dailyPuzzles = puzzles;
    var ach = Object.assign({}, b.achievements || {});
    Object.keys(a.achievements || {}).forEach(function (k) {
      ach[k] = ach[k] ? Math.min(ach[k], a.achievements[k]) : a.achievements[k]; // earliest unlock
    });
    a.achievements = ach;
    var sa = a.stats, sb = b.stats || {};
    ['rounds', 'wins', 'boxesClaimed', 'bestChain', 'playMs', 'dailyStreak'].forEach(function (k) {
      sa[k] = Math.max(Number(sa[k]) || 0, Number(sb[k]) || 0);
    });
    if (String(sb.lastDaily || '') > String(sa.lastDaily || '')) sa.lastDaily = sb.lastDaily;
    if (!local.profileName && remote.profileName) local.profileName = remote.profileName;
    return local;
  }

  // ---------- leaderboards (local; host adapter may sync) ----------
  function loadBoards() {
    try {
      var raw = localStorage.getItem(LB_KEY);
      return raw ? JSON.parse(raw) : { entries: [] };
    } catch (e) { return { entries: [] }; }
  }
  function saveBoards(b) {
    try { localStorage.setItem(LB_KEY, JSON.stringify(b)); } catch (e) {}
  }

  var REPLAY_KEY = 'boxesandlines.replays.v1';
  var replayFallback = [];
  var replayStorageFailed = false;
  function loadReplays() {
    if (replayStorageFailed) return replayFallback;
    try {
      var raw = localStorage.getItem(REPLAY_KEY);
      if (!raw) return replayFallback;
      var record = JSON.parse(raw);
      if (Array.isArray(record)) return record.filter(function (entry) {
        return entry && Number.isFinite(entry.at) && entry.envelope &&
          entry.envelope.cfg && Array.isArray(entry.envelope.commands) &&
          entry.envelope.result && Array.isArray(entry.envelope.result.scores);
      }).slice(0, 20);
    } catch (e) { /* Storage may be disabled. */ }
    return replayFallback;
  }
  function rememberReplay(entry) {
    var replays = [entry].concat(loadReplays()).slice(0, 20);
    replayFallback = replays;
    try { localStorage.setItem(REPLAY_KEY, JSON.stringify(replays)); } catch (e) { replayStorageFailed = true; }
  }

  // Ties: higher score, then fewer invalid actions, then lower elapsed,
  // then stable session id. Returns sorted copy.
  function sortEntries(entries) {
    return entries.slice().sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if ((a.invalid || 0) !== (b.invalid || 0)) return (a.invalid || 0) - (b.invalid || 0);
      if ((a.durationMs || 0) !== (b.durationMs || 0)) return (a.durationMs || 0) - (b.durationMs || 0);
      return String(a.sessionId).localeCompare(String(b.sessionId));
    });
  }

  // ---------- achievements (static set, idempotent unlocks) ----------
  var ACHIEVEMENTS = [
    { key: 'first-box',    name: 'First Box',      desc: 'Claim your first box.' },
    { key: 'first-win',    name: 'First Victory',  desc: 'Win your first match.' },
    { key: 'chain-3',      name: 'Chain Reaction', desc: 'Claim three or more boxes in a single turn.' },
    { key: 'journey-10',   name: 'Ten Sheets In',  desc: 'Win ten journey stages.' },
    { key: 'daily-3',      name: 'Daily Habit',    desc: 'Finish three daily sheets.' },
    { key: 'boxes-500',    name: 'Five Hundred',   desc: 'Claim 500 boxes across all play.' }
  ];

  return {
    SAVE_VERSION: SAVE_VERSION,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    ACHIEVEMENTS: ACHIEVEMENTS,
    load: load, loadRaw: loadRaw, save: save, fresh: fresh, migrate: migrate, mergeProgress: mergeProgress,
    checksum: checksum,
    loadBoards: loadBoards, saveBoards: saveBoards, sortEntries: sortEntries,
    loadReplays: loadReplays, rememberReplay: rememberReplay
  };
});
