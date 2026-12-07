// Generated from js/rng.js, js/rules.js, tools/server-entry.js.
(function () {
var self = globalThis;
/* Boxes & Lines — seeded random streams.
 * UMD: usable from the browser (window.BLRNG) and Node (require).
 * Three independent streams are derived from one master seed so that
 * rules, decoration, and audiovisual randomness never interfere.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BLRNG = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var STREAM_RULES = 0x9e3779b9;
  var STREAM_DECOR = 0x85ebca6b;
  var STREAM_AV = 0xc2b2ae35;

  // mulberry32: tiny, fast, deterministic 32-bit PRNG.
  function create(state) {
    state = state >>> 0;
    return {
      get state() { return state >>> 0; },
      set state(s) { state = s >>> 0; },
      next: function () { // float in [0, 1)
        state = (state + 0x6D2B79F5) >>> 0;
        var t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      },
      int: function (n) { // integer in [0, n)
        return Math.floor(this.next() * n);
      },
      range: function (lo, hi) { // integer in [lo, hi]
        return lo + Math.floor(this.next() * (hi - lo + 1));
      },
      pick: function (arr) {
        return arr[this.int(arr.length)];
      },
      shuffle: function (arr) { // in-place Fisher–Yates
        for (var i = arr.length - 1; i > 0; i--) {
          var j = this.int(i + 1);
          var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
        }
        return arr;
      }
    };
  }

  // FNV-1a string hash → 32-bit seed (used for daily dates, session ids).
  function hashString(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  function derive(masterSeed, streamTag) {
    return create(((masterSeed >>> 0) ^ streamTag) >>> 0);
  }

  function streams(masterSeed) {
    return {
      rules: derive(masterSeed, STREAM_RULES),
      decor: derive(masterSeed, STREAM_DECOR),
      av: derive(masterSeed, STREAM_AV)
    };
  }

  return {
    create: create,
    hashString: hashString,
    derive: derive,
    streams: streams,
    STREAM_RULES: STREAM_RULES,
    STREAM_DECOR: STREAM_DECOR,
    STREAM_AV: STREAM_AV
  };
});

/* Boxes & Lines — pure deterministic rules engine.
 * No rendering, no DOM, no Date.now(): every transition derives from
 * (state, command) only. Usable from browser (window.BLRules) and Node.
 *
 * Core loop: the current player draws one undrawn edge between adjacent
 * dots. If that completes one or two boxes, the player claims them and
 * keeps the pencil (extra turn); otherwise play passes clockwise.
 * Most claimed boxes wins when the sheet is full.
 *
 * Board model for a rows×cols grid of boxes:
 *   he: (rows+1) × cols  horizontal edges, he[r][c]
 *   ve: rows × (cols+1)  vertical edges,   ve[r][c]
 *   cells: rows × cols, -1 unclaimed, -2 hole, ≥0 owner index
 * Edge values: 0 undrawn, -1 pre-drawn by setup, ≥1 drawn by player (v-1).
 */
(function (root, factory) {
  var RNG = (typeof module === 'object' && module.exports) ? require('./rng.js') : root.BLRNG;
  var api = factory(RNG);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BLRules = api;
})(typeof self !== 'undefined' ? self : this, function (RNG) {
  'use strict';

  var STATE_VERSION = 1;

  var TERMINAL = {
    FULL: 'board-full',
    GOAL: 'goal-reached',
    RESIGN: 'resigned',
    TIME: 'time-up'
  };

  var INVALID = {
    ENDED: 'game-ended',
    DRAWN: 'edge-drawn',
    BOUNDS: 'out-of-bounds',
    BAD_CMD: 'unknown-command',
    BAD_SHAPE: 'malformed-command',
    WRONG_PLAYER: 'wrong-player'
  };

  // ---------- helpers ----------

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  // Stable stringify: object keys sorted recursively → canonical hashing.
  function stableStringify(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) {
      var out = '[';
      for (var i = 0; i < v.length; i++) out += (i ? ',' : '') + stableStringify(v[i]);
      return out + ']';
    }
    var keys = Object.keys(v).sort(), s = '{';
    for (var k = 0; k < keys.length; k++) {
      s += (k ? ',' : '') + JSON.stringify(keys[k]) + ':' + stableStringify(v[keys[k]]);
    }
    return s + '}';
  }

  function hashState(state) {
    var copy = clone(state);
    delete copy.events;
    return RNG.hashString(stableStringify(copy));
  }

  function holeKey(r, c) { return r + ',' + c; }

  function isHole(state, r, c) { return !!state.holes[holeKey(r, c)]; }

  function isGolden(state, r, c) {
    return !!state.cfg.goldBoxes && state.cfg.goldBoxes.some(function (cell) { return cell[0] === r && cell[1] === c; });
  }

  function boxValue(state, r, c) { return isGolden(state, r, c) ? 2 : 1; }

  function claimPoints(state, cells) {
    return cells.reduce(function (total, cell) { return total + boxValue(state, cell[0], cell[1]); }, 0);
  }

  function edgeValue(state, dir, r, c) {
    return dir === 'h' ? state.he[r][c] : state.ve[r][c];
  }

  function edgeInBounds(state, dir, r, c) {
    if (!Number.isInteger(r) || !Number.isInteger(c)) return false;
    if (dir === 'h') return r >= 0 && r <= state.rows && c >= 0 && c < state.cols;
    if (dir === 'v') return r >= 0 && r < state.rows && c >= 0 && c <= state.cols;
    return false;
  }

  function edgeNumber(rows, cols, edge) {
    return edge.dir === 'h' ? edge.r * cols + edge.c
      : (rows + 1) * cols + edge.r * (cols + 1) + edge.c;
  }

  function edgeFromNumber(rows, cols, value) {
    var horizontal = (rows + 1) * cols;
    if (!Number.isInteger(value) || value < 0 || value >= horizontal + rows * (cols + 1)) return null;
    if (value < horizontal) return { dir: 'h', r: Math.floor(value / cols), c: value % cols };
    value -= horizontal;
    return { dir: 'v', r: Math.floor(value / (cols + 1)), c: value % (cols + 1) };
  }

  // Boxes touching an edge: list of [r, c].
  function boxesOfEdge(state, dir, r, c) {
    var out = [];
    if (dir === 'h') {
      if (r > 0) out.push([r - 1, c]);          // box above
      if (r < state.rows) out.push([r, c]);     // box below
    } else {
      if (c > 0) out.push([r, c - 1]);          // box left
      if (c < state.cols) out.push([r, c]);     // box right
    }
    return out;
  }

  // Number of drawn sides of box (r,c); extraEdge may be treated as drawn.
  function boxEdgeCount(state, r, c, extra) {
    var n = 0;
    if (state.he[r][c] !== 0 || (extra && extra.dir === 'h' && extra.r === r && extra.c === c)) n++;
    if (state.he[r + 1][c] !== 0 || (extra && extra.dir === 'h' && extra.r === r + 1 && extra.c === c)) n++;
    if (state.ve[r][c] !== 0 || (extra && extra.dir === 'v' && extra.r === r && extra.c === c)) n++;
    if (state.ve[r][c + 1] !== 0 || (extra && extra.dir === 'v' && extra.r === r && extra.c === c + 1)) n++;
    return n;
  }

  function openBox(state, r, c) {
    return r >= 0 && r < state.rows && c >= 0 && c < state.cols &&
      !isHole(state, r, c) && state.cells[r][c] === -1;
  }

  // ---------- game creation ----------

  // cfg: { id, version, kind, name, seed, rows, cols,
  //        players: [{name, type:'human'|'ai', ai:'easy'|'medium'|'hard'}],
  //        startPlayer, holes: [[r,c]], goldBoxes: [[r,c]], prefill (neutral edges),
  //        goal: {type:'first-to', target} | null,
  //        timeLimitSec, par: {timeSec} | null,
  //        mechanics: {undo, hint}, ranked, theme, intro }
  function normalizeCfg(cfg) {
    var c = clone(cfg);
    c.rows = c.rows || 4;
    c.cols = c.cols || 4;
    c.seed = (c.seed == null ? 1 : c.seed) >>> 0;
    c.players = c.players && c.players.length ? c.players :
      [{ name: 'You', type: 'human' }, { name: 'Rival', type: 'ai', ai: 'medium' }];
    c.startPlayer = c.startPlayer || 0;
    c.holes = c.holes || [];
    if (Array.isArray(c.goldBoxes)) {
      var seen = new Set();
      var blocked = new Set(c.holes.map(function (cell) { return holeKey(cell[0], cell[1]); }));
      c.goldBoxes = c.goldBoxes.filter(function (cell) {
        if (!Array.isArray(cell) || !Number.isInteger(cell[0]) || !Number.isInteger(cell[1])) return false;
        var r = cell[0], col = cell[1], key = holeKey(r, col);
        if (r < 0 || r >= c.rows || col < 0 || col >= c.cols || seen.has(key) || blocked.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    if (!Array.isArray(c.goldBoxes) || c.goldBoxes.length === 0) delete c.goldBoxes;
    c.prefill = c.prefill || 0;
    c.goal = c.goal || null;
    c.timeLimitSec = c.timeLimitSec || 0;
    c.par = c.par || null;
    c.mechanics = Object.assign({ undo: false, hint: true }, c.mechanics || {});
    return c;
  }

  function createGame(cfg) {
    cfg = normalizeCfg(cfg);
    var rng = RNG.derive(cfg.seed, RNG.STREAM_RULES);
    var r, c;
    var he = [], ve = [], cells = [], holes = {};
    for (r = 0; r <= cfg.rows; r++) {
      var hrow = [];
      for (c = 0; c < cfg.cols; c++) hrow.push(0);
      he.push(hrow);
    }
    for (r = 0; r < cfg.rows; r++) {
      var vrow = [], crow = [];
      for (c = 0; c <= cfg.cols; c++) vrow.push(0);
      for (c = 0; c < cfg.cols; c++) crow.push(-1);
      ve.push(vrow); cells.push(crow);
    }
    cfg.holes.forEach(function (h) {
      if (h[0] >= 0 && h[0] < cfg.rows && h[1] >= 0 && h[1] < cfg.cols) {
        holes[holeKey(h[0], h[1])] = true;
        cells[h[0]][h[1]] = -2;
      }
    });
    var players = cfg.players.map(function (p) {
      return { name: String(p.name || 'Player'), type: p.type === 'ai' || p.type === 'remote' ? p.type : 'human', ai: p.ai || 'medium' };
    });
    var state = {
      v: STATE_VERSION,
      cfg: cfg,
      rows: cfg.rows, cols: cfg.cols,
      holes: holes,
      he: he, ve: ve, cells: cells,
      players: players,
      current: cfg.startPlayer % players.length,
      scores: players.map(function () { return 0; }),
      moves: players.map(function () { return 0; }),
      turn: 0,
      boxesLeft: cfg.rows * cfg.cols - Object.keys(holes).length,
      over: false, winner: -1, reason: null,
      rng: rng.state,
      events: []
    };
    // Neutral pre-drawn edges (never completing a box at setup).
    var tries = 0, placed = 0;
    while (placed < cfg.prefill && tries < cfg.prefill * 40 + 100) {
      tries++;
      var dir = rng.next() < 0.5 ? 'h' : 'v';
      var er = dir === 'h' ? rng.int(cfg.rows + 1) : rng.int(cfg.rows);
      var ec = dir === 'h' ? rng.int(cfg.cols) : rng.int(cfg.cols + 1);
      if (edgeValue(state, dir, er, ec) !== 0) continue;
      var completes = boxesOfEdge(state, dir, er, ec).some(function (b) {
        return openBox(state, b[0], b[1]) && boxEdgeCount(state, b[0], b[1]) === 3;
      });
      if (completes) continue;
      if (dir === 'h') state.he[er][ec] = -1; else state.ve[er][ec] = -1;
      placed++;
    }
    state.rng = rng.state;
    if (Array.isArray(cfg.opening) && cfg.opening.length) {
      cfg.opening.forEach(function (number) {
        var edge = edgeFromNumber(cfg.rows, cfg.cols, number);
        if (!edge || !applyCommand(state, Object.assign({ type: 'draw' }, edge)).ok) throw new Error('Invalid starting sheet');
      });
      if (state.over) throw new Error('Starting sheet is finished');
      state.turn = 0;
      state.moves = players.map(function () { return 0; });
      state.events = [];
    }
    return state;
  }

  // ---------- legality ----------

  function legalActions(state) {
    var out = [], r, c;
    if (state.over) return out;
    for (r = 0; r <= state.rows; r++)
      for (c = 0; c < state.cols; c++)
        if (state.he[r][c] === 0) out.push({ dir: 'h', r: r, c: c });
    for (r = 0; r < state.rows; r++)
      for (c = 0; c <= state.cols; c++)
        if (state.ve[r][c] === 0) out.push({ dir: 'v', r: r, c: c });
    return out;
  }

  // Returns null when the draw is legal, otherwise an INVALID reason.
  function checkDraw(state, dir, r, c) {
    if (state.over) return INVALID.ENDED;
    if (!edgeInBounds(state, dir, r, c)) return INVALID.BOUNDS;
    if (edgeValue(state, dir, r, c) !== 0) return INVALID.DRAWN;
    return null;
  }

  // What a draw would do, without applying it: {claims:[[r,c]..], gives:bool}
  function previewDraw(state, dir, r, c) {
    var claims = [], gives = false;
    boxesOfEdge(state, dir, r, c).forEach(function (b) {
      if (!openBox(state, b[0], b[1])) return;
      var n = boxEdgeCount(state, b[0], b[1], { dir: dir, r: r, c: c });
      if (n === 4) claims.push([b[0], b[1]]);
      else if (n === 3) gives = true;
    });
    return { claims: claims, gives: gives };
  }

  // ---------- command application ----------

  function endGame(state, reason) {
    state.over = true;
    state.reason = reason;
    var best = -1, winner = -1, tied = false;
    state.scores.forEach(function (s, i) {
      if (s > best) { best = s; winner = i; tied = false; }
      else if (s === best) tied = true;
    });
    state.winner = tied ? -1 : winner;
    state.events.push({ type: 'over', reason: reason, winner: state.winner, scores: state.scores.slice() });
  }

  // cmd: { id?, type:'draw', dir, r, c, player? }
  //      { id?, type:'resign', player? }  { id?, type:'timeout', player? }
  // Returns { ok:true, events } or { ok:false, reason }. Invalid commands
  // never mutate state.
  function applyCommand(state, cmd) {
    state.events = [];
    if (!cmd || typeof cmd !== 'object' || typeof cmd.type !== 'string')
      return { ok: false, reason: INVALID.BAD_SHAPE };
    if (state.over) return { ok: false, reason: INVALID.ENDED };
    if (cmd.player != null && cmd.player !== state.current)
      return { ok: false, reason: INVALID.WRONG_PLAYER };

    if (cmd.type === 'resign') {
      state.turn++;
      state.events.push({ type: 'resign', player: state.current });
      endGame(state, TERMINAL.RESIGN);
      return { ok: true, events: state.events };
    }
    if (cmd.type === 'timeout') {
      state.turn++;
      state.events.push({ type: 'timeout', player: cmd.player != null ? cmd.player : state.current });
      endGame(state, TERMINAL.TIME);
      return { ok: true, events: state.events };
    }
    if (cmd.type !== 'draw') return { ok: false, reason: INVALID.BAD_CMD };

    var reason = checkDraw(state, cmd.dir, cmd.r, cmd.c);
    if (reason) return { ok: false, reason: reason };

    var p = state.current;
    if (cmd.dir === 'h') state.he[cmd.r][cmd.c] = p + 1;
    else state.ve[cmd.r][cmd.c] = p + 1;
    state.turn++;
    state.moves[p]++;

    var pv = previewDrawAfter(state, cmd.dir, cmd.r, cmd.c);
    state.events.push({ type: 'draw', dir: cmd.dir, r: cmd.r, c: cmd.c, player: p, gives: pv.gives, claims: pv.claims.length });

    pv.claims.forEach(function (b) {
      state.cells[b[0]][b[1]] = p;
      var points = boxValue(state, b[0], b[1]);
      state.scores[p] += points;
      state.boxesLeft--;
      var boxEvent = { type: 'box', r: b[0], c: b[1], player: p, total: state.scores[p] };
      if (points > 1) boxEvent.points = points;
      state.events.push(boxEvent);
    });

    if (pv.claims.length === 0) {
      state.current = (p + 1) % state.players.length;
      state.events.push({ type: 'pass', to: state.current });
    } else {
      state.events.push({ type: 'extra-turn', player: p });
    }

    var goal = state.cfg.goal;
    if (goal && goal.type === 'first-to' && state.scores[p] >= goal.target) {
      endGame(state, TERMINAL.GOAL);
      state.winner = p; // first-to is explicit, never a tie
      state.events[state.events.length - 1].winner = p;
    } else if (state.boxesLeft <= 0) {
      endGame(state, TERMINAL.FULL);
    }
    return { ok: true, events: state.events };
  }

  // Like previewDraw but for an edge that was just drawn.
  function previewDrawAfter(state, dir, r, c) {
    var claims = [], gives = false;
    boxesOfEdge(state, dir, r, c).forEach(function (b) {
      if (!openBox(state, b[0], b[1])) return;
      var n = boxEdgeCount(state, b[0], b[1]);
      if (n === 4) claims.push([b[0], b[1]]);
      else if (n === 3) gives = true;
    });
    return { claims: claims, gives: gives };
  }

  function applyRoomCommand(state, forfeited, cmd) {
    if (state.over || !cmd || !Number.isInteger(cmd.player) || cmd.player < 0 ||
        cmd.player >= state.players.length || forfeited.includes(cmd.player)) return { ok: false };
    var result;
    if (cmd.type === 'forfeit') {
      forfeited.push(cmd.player);
      state.events = [];
      state.turn++;
      if (forfeited.length + 1 === state.players.length) endGame(state, cmd.reason);
      result = { ok: true, events: state.events };
    } else {
      result = applyCommand(state, cmd);
      if (!result.ok) return result;
    }
    if (state.over) {
      var eligible = state.scores.map(function (score, i) { return forfeited.includes(i) ? -1 : score; });
      var best = Math.max.apply(null, eligible);
      state.winner = eligible.indexOf(best) === eligible.lastIndexOf(best) ? eligible.indexOf(best) : -1;
      state.events[state.events.length - 1].winner = state.winner;
    } else {
      while (forfeited.includes(state.current)) state.current = (state.current + 1) % state.players.length;
    }
    return result;
  }

  // ---------- AI (deterministic; uses the rules random stream) ----------

  // Estimated points the opponent could chain together after we draw `edge`.
  function chainOffer(state, edge) {
    var extra = edge;
    var visited = {}, total = 0;
    var stack = [];
    boxesOfEdge(state, edge.dir, edge.r, edge.c).forEach(function (b) {
      if (openBox(state, b[0], b[1]) && boxEdgeCount(state, b[0], b[1], extra) === 3)
        stack.push(b);
    });
    while (stack.length) {
      var b = stack.pop(), key = holeKey(b[0], b[1]);
      if (visited[key]) continue;
      visited[key] = true;
      total += boxValue(state, b[0], b[1]);
      // Walk through every side of b that is still undrawn (after extra):
      // the box across it joins the chain when it has ≥2 sides drawn.
      var sides = [
        { dir: 'h', r: b[0], c: b[1], nb: [b[0] - 1, b[1]] },
        { dir: 'h', r: b[0] + 1, c: b[1], nb: [b[0] + 1, b[1]] },
        { dir: 'v', r: b[0], c: b[1], nb: [b[0], b[1] - 1] },
        { dir: 'v', r: b[0], c: b[1] + 1, nb: [b[0], b[1] + 1] }
      ];
      sides.forEach(function (s) {
        var drawn = edgeValue(state, s.dir, s.r, s.c) !== 0 ||
          (s.dir === edge.dir && s.r === edge.r && s.c === edge.c);
        if (drawn) return;
        var nr = s.nb[0], nc = s.nb[1];
        if (!openBox(state, nr, nc)) return;
        if (boxEdgeCount(state, nr, nc, extra) >= 2) stack.push([nr, nc]);
      });
    }
    return total;
  }

  var TRAINING = { rookie: 0.2, learner: 0.4, steady: 0.6, sharp: 0.8 };

  function controlledOffer(state, risky, takers) {
    // A hard-hearted handout is only useful once no safe moves remain.
    // Leave exactly two boxes in the current chain and make the opponent
    // open a different chain after taking them.
    if (state.boxesLeft < 5) return null;
    var ready = new Set();
    takers.forEach(function (taker) { taker.claims.forEach(function (box) { ready.add(holeKey(box[0], box[1])); }); });
    if (ready.size !== 1) return null;
    var top = takers[0].claims[0];
    return risky.find(function (edge) {
      var boxes = boxesOfEdge(state, edge.dir, edge.r, edge.c).filter(function (cell) { return openBox(state, cell[0], cell[1]); });
      if (boxes.length !== 1) return false;
      var end = boxes[0];
      if (boxEdgeCount(state, end[0], end[1]) !== 2 || Math.abs(end[0] - top[0]) + Math.abs(end[1] - top[1]) !== 1) return false;
      var join = end[0] === top[0] ? { dir: 'v', r: end[0], c: Math.max(end[1], top[1]) }
        : { dir: 'h', r: Math.max(end[0], top[0]), c: end[1] };
      return edgeValue(state, join.dir, join.r, join.c) === 0 &&
        claimPoints(state, [top, end]) === 2 &&
        risky.every(function (other) { return other === edge || chainOffer(state, other) >= 3; });
    }) || null;
  }

  function exposure(state, edge) {
    return boxesOfEdge(state, edge.dir, edge.r, edge.c).reduce(function (total, cell) {
      return total + (openBox(state, cell[0], cell[1]) ? boxEdgeCount(state, cell[0], cell[1]) : 0);
    }, 0);
  }

  // Pick an edge using the chosen practice or authored opponent policy.
  function aiMove(state, difficulty) {
    var legal = legalActions(state);
    if (!legal.length) return null;
    var rng = RNG.create(state.rng);
    var pick = null;

    var training = TRAINING[difficulty];
    if (difficulty === 'easy' || (training && rng.next() >= training)) {
      pick = legal[rng.int(legal.length)];
    } else {
      var takers = [], safe = [], risky = [];
      legal.forEach(function (e) {
        var pv = previewDraw(state, e.dir, e.r, e.c);
        if (pv.claims.length) takers.push({ e: e, n: claimPoints(state, pv.claims), claims: pv.claims });
        else if (!pv.gives) safe.push(e);
        else risky.push(e);
      });
      if (difficulty === 'sacrifice' && !safe.length && takers.length) pick = controlledOffer(state, risky, takers);
      if (pick) {
        state.rng = rng.state;
        return pick;
      }
      if (takers.length) {
        var bestN = Math.max.apply(null, takers.map(function (t) { return t.n; }));
        var bestT = takers.filter(function (t) { return t.n === bestN; });
        pick = bestT[rng.int(bestT.length)].e;
      } else if (safe.length) {
        if (difficulty === 'careful' || difficulty === 'trap' || difficulty === 'sacrifice') {
          var least = Math.min.apply(null, safe.map(function (e) { return exposure(state, e); }));
          safe = safe.filter(function (e) { return exposure(state, e) === least; });
        }
        pick = safe[rng.int(safe.length)];
      } else if (difficulty === 'hard' || difficulty === 'trap' || difficulty === 'sacrifice') {
        // Forced to offer: open the smallest chain.
        var bestOffer = Infinity, bests = [];
        risky.forEach(function (e) {
          var profile = difficulty === 'hard' ? 0 : 0.1 * exposure(state, e);
          var offer = chainOffer(state, e) + profile;
          if (offer < bestOffer) { bestOffer = offer; bests = [e]; }
          else if (offer === bestOffer) bests.push(e);
        });
        pick = bests[rng.int(bests.length)];
      } else {
        pick = risky[rng.int(risky.length)];
      }
    }
    state.rng = rng.state; // persist stream position into the state
    return pick;
  }

  // Hint for a human: same search as the hard AI (same legal-action API).
  function suggest(state) {
    var saved = state.rng;
    var move = aiMove(state, 'hard');
    state.rng = saved; // hints must not consume the stream
    return move;
  }

  // ---------- results ----------

  function outcome(state) {
    return {
      over: state.over,
      winner: state.winner,
      draw: state.over && state.winner === -1,
      reason: state.reason,
      scores: state.scores.slice(),
      boxesTotal: state.rows * state.cols - Object.keys(state.holes).length
    };
  }

  // Integer score breakdown for results screens and leaderboards.
  // 100 per sheet point, with win, margin and time bonuses.
  function scoreBreakdown(state, playerIdx, elapsedMs) {
    var points = state.scores[playerIdx];
    var weighted = !!state.cfg.goldBoxes;
    var boxes = weighted ? state.cells.reduce(function (count, row) {
      return count + row.filter(function (owner) { return owner === playerIdx; }).length;
    }, 0) : points;
    var best = Math.max.apply(null, state.scores);
    var won = state.over && state.winner === playerIdx;
    var margin = points - Math.max.apply(null, state.scores.filter(function (_, i) { return i !== playerIdx; }).concat([0]));
    var parMs = state.cfg.par && state.cfg.par.timeSec ? state.cfg.par.timeSec * 1000 : 0;
    var components = [
      { key: 'boxes', label: weighted ? 'Points from boxes' : 'Boxes claimed', points: points * 100 },
      { key: 'win', label: 'Victory', points: won ? 500 : 0 },
      { key: 'margin', label: 'Winning margin', points: won ? Math.max(0, margin) * 25 : 0 },
      { key: 'time', label: 'Under par time', points: won && parMs && elapsedMs < parMs ? Math.floor((parMs - elapsedMs) / 1000) * 5 : 0 }
    ];
    var total = components.reduce(function (s, c) { return s + c.points; }, 0);
    return { components: components, total: total, boxes: boxes, won: won, best: best, margin: margin };
  }

  // ---------- serialization ----------

  function serialize(state) { return JSON.stringify(state); }
  function deserialize(json) {
    var s = JSON.parse(json);
    if (!s || s.v !== STATE_VERSION) return null;
    s.events = [];
    return s;
  }

  return {
    STATE_VERSION: STATE_VERSION,
    TERMINAL: TERMINAL,
    applyRoomCommand: applyRoomCommand,
    INVALID: INVALID,
    createGame: createGame,
    normalizeCfg: normalizeCfg,
    legalActions: legalActions,
    checkDraw: checkDraw,
    previewDraw: previewDraw,
    applyCommand: applyCommand,
    aiMove: aiMove,
    suggest: suggest,
    chainOffer: chainOffer,
    outcome: outcome,
    scoreBreakdown: scoreBreakdown,
    boxesOfEdge: boxesOfEdge,
    boxEdgeCount: boxEdgeCount,
    edgeValue: edgeValue,
    edgeNumber: edgeNumber,
    edgeFromNumber: edgeFromNumber,
    isHole: isHole,
    isGolden: isGolden,
    claimPoints: claimPoints,
    serialize: serialize,
    deserialize: deserialize,
    clone: clone,
    stableStringify: stableStringify,
    hashState: hashState
  };
});

// StarHermit authority for both live rooms and the legacy solo board.

// BOARDS:BEGIN — JSON, read by tools/leaderboards.mjs to create the boards.
var BOARDS = {
  "high-score": { "name": "High score", "scoreType": "integer", "sortDirection": "desc", "minScore": 0, "maxScore": 100000 },
  "weekly-points": { "name": "Weekly points", "scoreType": "integer", "sortDirection": "desc", "minScore": 0, "maxScore": 1000000000, "resetSchedule": "weekly" },
  "all-time-points": { "name": "All-time points", "scoreType": "integer", "sortDirection": "desc", "minScore": 0, "maxScore": 1000000000 }
};
// BOARDS:END

function valid(board, v) {
  if (typeof v !== 'number' || !isFinite(v)) return false;
  if (board.scoreType !== 'decimal' && Math.floor(v) !== v) return false;
  if (board.scoreType === 'time-ms' && v < 0) return false;
  if (board.minScore != null && v < board.minScore) return false;
  if (board.maxScore != null && v > board.maxScore) return false;
  return true;
}

var RULES = globalThis.BLRules;
var TURN_MS = 60000;
var INITIAL_RATING = 1200;
var SIZES = { small: [3, 3], standard: [4, 4], wide: [5, 6] };

// Convert the UTC day number to a Gregorian month without the Date global.
function monthOf(time) {
  var days = Math.floor(time / 86400000) + 719468;
  var era = Math.floor(days / 146097);
  var inEra = days - era * 146097;
  var year = Math.floor((inEra - Math.floor(inEra / 1460) + Math.floor(inEra / 36524) - Math.floor(inEra / 146096)) / 365);
  var inYear = inEra - (year * 365 + Math.floor(year / 4) - Math.floor(year / 100));
  var month = Math.floor((5 * inYear + 2) / 153) + 3;
  return (era * 400 + year) * 12 + month;
}

function weeklyPeriod(time) { return Math.floor((Math.floor(time / 86400000) + 3) / 7); }

function recordOf(ctx, id) {
  var saved = (ctx.playerStates || {})[id] || {};
  var month = monthOf(ctx.now), week = weeklyPeriod(ctx.now);
  return {
    elo: Number.isFinite(saved.elo) ? saved.elo : INITIAL_RATING,
    month: month, season: saved.month === month ? saved.season : INITIAL_RATING,
    week: week, weekly: saved.week === week ? saved.weekly : 0,
    total: saved.total || 0,
  };
}

function updateSummary(state) {
  state.summary = {
    status: state.board.over ? 'finished' : 'active',
    turnPlayerId: state.board.over ? null : state.players[state.board.current].id,
    moveCount: state.board.turn,
    deadline: state.board.over ? null : state.deadline,
  };
}

function broadcast(ctx, state, target, records) {
  return [{ to: target, data: {
    type: 'sheet', board: state.board, deadline: state.deadline, forfeited: state.forfeited,
    commands: state.board.over ? state.commands : null,
    players: state.players.map(function (p) {
      var record = records ? records[p.id] : recordOf(ctx, p.id);
      return { id: p.id, name: p.name, rating: record.elo, season: record.season, weekly: record.weekly, total: record.total };
    }),
  } }];
}

function startRoom(ctx, humans) {
  if (humans.length < 2 || humans.length > 4) return { ok: false, error: 'Two to four players required' };
  var code = ctx.room.metadata && ctx.room.metadata.sheet;
  var size = Object.prototype.hasOwnProperty.call(SIZES, code) ? SIZES[code] : SIZES.standard;
  var players = humans.map(function (p) { return { id: p.id, name: p.displayName || p.name || '' }; });
  var board = RULES.createGame({
    id: ctx.sessionId, version: 1, kind: 'online', name: 'Friend rooms', rows: size[0], cols: size[1],
    players: players.map(function (p) { return { type: 'remote', name: p.name }; }),
    startPlayer: Math.floor(ctx.random * players.length),
    seed: (ctx.random * 4294967296) >>> 0, mechanics: { undo: false, hint: false },
  });
  var state = { kind: 'room', board: board, players: players, forfeited: [], commands: [], deadline: ctx.now + TURN_MS };
  updateSummary(state);
  return { ok: true, sessionState: state };
}

function calculateRating(records, ranks, index, key) {
  var rating = records[index][key], sum = 0;
  records.forEach(function (opponent, other) {
    if (other === index) return;
    var expected = 1 / (1 + Math.pow(10, (opponent[key] - rating) / 400));
    var actual = ranks[index] === ranks[other] ? 0.5 : ranks[index] > ranks[other] ? 1 : 0;
    sum += actual - expected;
  });
  return Math.max(0, rating + Math.round(32 * sum / (records.length - 1)));
}

function finish(ctx, state) {
  var board = state.board;
  var ranks = board.scores.map(function (score, i) { return state.forfeited.includes(i) ? -1 : score; });
  updateSummary(state);
  var records = state.players.map(function (p) { return recordOf(ctx, p.id); });
  var saved = {}, elo = {}, scores = { 'weekly-points': {}, 'all-time-points': {} };
  state.players.forEach(function (player, i) {
    var result = Object.assign({}, records[i], {
      elo: calculateRating(records, ranks, i, 'elo'),
      season: calculateRating(records, ranks, i, 'season'),
    });
    if (board.reason === RULES.TERMINAL.FULL && !state.forfeited.includes(i)) {
      var strength = records.reduce(function (sum, record, j) { return sum + (j === i ? 0 : record.elo); }, 0) / (records.length - 1);
      var weight = Math.max(0.5, Math.min(2, strength / INITIAL_RATING));
      var points = Math.round((board.scores[i] * 10 + (board.winner === i ? board.rows * board.cols * 5 : 0)) * weight);
      result.weekly = Math.min(1000000000, result.weekly + points);
      result.total = Math.min(1000000000, result.total + points);
      scores['weekly-points'][player.id] = result.weekly;
      scores['all-time-points'][player.id] = result.total;
    }
    saved[player.id] = result;
    elo[player.id] = result.elo;
  });
  return {
    ok: true, sessionState: state, playerStates: saved, eloUpdates: elo, scores: scores,
    broadcast: broadcast(ctx, state, 'all', saved),
    result: { kind: board.winner === -1 ? 'draw' : 'player-' + (board.winner + 1), reason: board.reason },
  };
}

function forfeit(ctx, state, seat, reason) {
  var board = state.board;
  var passed = board.current === seat;
  var command = { type: 'forfeit', player: seat, reason: reason };
  RULES.applyRoomCommand(board, state.forfeited, command);
  state.commands.push(command);
  if (board.over) return finish(ctx, state);
  if (passed) state.deadline = ctx.now + TURN_MS;
  updateSummary(state);
  return { ok: true, sessionState: state, broadcast: broadcast(ctx, state, 'all') };
}

function expire(ctx, state) {
  if (state && state.kind === 'room' && !state.board.over && ctx.now >= state.deadline) {
    return forfeit(ctx, state, state.board.current, RULES.TERMINAL.TIME);
  }
  return null;
}

function roomMessage(ctx, state, data) {
  var seat = state.players.findIndex(function (p) { return p.id === ctx.message.from; });
  if (seat < 0) return { ok: false, error: 'Player not seated' };
  var expired = expire(ctx, state);
  if (expired) return expired;
  if (data.type === 'sync') return { ok: true, broadcast: broadcast(ctx, state, [ctx.message.from]) };
  var board = state.board;
  if (board.over || state.forfeited.includes(seat)) return { ok: false, error: 'Sheet unavailable' };
  if (data.type === 'resign') return forfeit(ctx, state, seat, RULES.TERMINAL.RESIGN);
  if (data.type !== 'draw' || data.turn !== board.turn || seat !== board.current) return { ok: false, error: 'Wait for your turn' };
  var command = { type: 'draw', dir: data.dir, r: data.r, c: data.c, player: seat };
  var outcome = RULES.applyRoomCommand(board, state.forfeited, command);
  if (!outcome.ok) return { ok: false, error: outcome.reason };
  state.commands.push(command);
  if (board.over) return finish(ctx, state);
  state.deadline = ctx.now + TURN_MS;
  updateSummary(state);
  return { ok: true, sessionState: state, broadcast: broadcast(ctx, state, 'all') };
}

globalThis.game = {
  tickRateHz: 0.5,
  rooms: 'server',

  createSession: function (ctx) {
    if (ctx.room) return startRoom(ctx, ctx.players.filter(function (player) { return !player.ai; }));
    return { ok: true, sessionState: { startedAt: ctx.now, summary: { status: 'active' } } };
  },

  onPlayerMessage: function (ctx) {
    var data = ctx.message.data || {};
    if (ctx.sessionState && ctx.sessionState.kind === 'room') return roomMessage(ctx, ctx.sessionState, data);
    if (data.type === 'standing') {
      var record = recordOf(ctx, ctx.message.from);
      return {
        ok: true,
        sessionState: { summary: { status: 'finished' } },
        broadcast: [{ to: [ctx.message.from], data: { type: 'standing', rating: record.elo, season: record.season, weekly: record.weekly, total: record.total } }],
        result: { kind: 'finished', reason: 'standing' },
      };
    }
    if (data.type !== 'result' || !data.scores || typeof data.scores !== 'object') {
      return { ok: false, error: 'Unknown command' };
    }
    var from = ctx.message.from;
    var scores = {}, accepted = [];
    var high = data.scores['high-score'];
    if (valid(BOARDS['high-score'], high)) {
      scores['high-score'] = {};
      scores['high-score'][from] = high;
      accepted.push('high-score');
    }
    var state = ctx.sessionState || {};
    state.summary = { status: 'finished' };
    return {
      ok: true,
      sessionState: state,
      scores: scores,
      broadcast: [{ to: [from], data: { type: 'result-ack', accepted: accepted } }],
      result: { kind: 'finished', reason: 'result' }
    };
  },

  onTick: function (ctx) { return expire(ctx, ctx.sessionState) || { ok: true }; }
};
})();
