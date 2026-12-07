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
