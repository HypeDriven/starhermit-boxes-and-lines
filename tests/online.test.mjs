import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import Rules from '../js/rules.js';
import Session from '../js/session.js';

const script = readFileSync(new URL('../score-script.js', import.meta.url), 'utf8');
const authority = () => {
  const globals = {};
  runInNewContext(script, globals);
  return globals.game;
};
const room = (n, sheet = 'small') => ({
  now: Date.UTC(2026, 10, 29, 12), random: 0, sessionId: 'sample',
  room: { metadata: { sheet } }, players: Array.from({ length: n }, (_, i) => ({ id: 'player-' + i, name: 'Pencil ' + i })),
});
const plain = (input) => JSON.parse(JSON.stringify(input));
function play(ctx, game, selector = (options) => options[0]) {
  let outcome;
  while (!ctx.sessionState.board.over) {
    const board = ctx.sessionState.board;
    const edge = selector(Rules.legalActions(board));
    outcome = game.onPlayerMessage({ ...ctx, message: { from: ctx.players[board.current].id, data: { ...edge, type: 'draw', turn: board.turn } } });
    assert.equal(outcome.ok, true, outcome.error);
    ctx.sessionState = outcome.sessionState;
  }
  return outcome;
}

test('two through four humans finish one authoritative sheet and replay every line', () => {
  for (const count of [2, 3, 4]) {
    const game = authority();
    const ctx = room(count);
    ctx.sessionState = game.createSession(ctx).sessionState;
    const wrong = { type: 'draw', dir: 'h', r: 0, c: 0, turn: 0 };
    assert.equal(game.onPlayerMessage({ ...ctx, message: { from: ctx.players[1].id, data: wrong } }).ok, false);
    const result = play(ctx, game);
    const view = result.broadcast[0].data;
    assert.equal(view.commands.length, 24);
    assert.equal(Object.keys(result.eloUpdates).length, count);
    assert.equal(Object.keys(result.scores['weekly-points']).length, count);
    if (new Set(view.board.scores).size === 1) {
      assert.ok(Object.values(result.eloUpdates).every((value) => value === 1200));
    } else {
      assert.ok(Object.values(result.eloUpdates).some((value) => value > 1200));
      assert.ok(Object.values(result.eloUpdates).some((value) => value < 1200));
    }
    const session = Session.create(plain(view.board.cfg));
    session.state = view.board;
    session.log = view.commands;
    const replay = Session.replayPosition(Session.envelope(session), 24);
    assert.deepEqual(plain(replay.state.scores), plain(view.board.scores));
    assert.equal(replay.state.winner, view.board.winner);
  }
});

test('weekly points reset on Monday and seasonal rating on the next month', () => {
  const game = authority();
  const ctx = room(2, 'wide');
  ctx.sessionState = game.createSession(ctx).sessionState;
  const first = play(ctx, game);
  assert.equal(first.sessionState.board.cols, 6);
  const id = ctx.players[first.sessionState.board.winner].id;
  function at(now) {
    return game.onPlayerMessage({ now, playerStates: first.playerStates,
      message: { from: id, data: { type: 'standing' } } }).broadcast[0].data;
  }
  const sunday = at(ctx.now);
  assert.ok(sunday.weekly > 0 && sunday.season > 1200);
  const monday = at(Date.UTC(2026, 10, 30));
  assert.equal(monday.weekly, 0);
  assert.equal(monday.season, sunday.season);
  const december = at(Date.UTC(2026, 11, 1));
  assert.equal(december.season, 1200);
  assert.equal(december.total, sunday.total);
  assert.equal(december.rating, sunday.rating);
});

test('a forfeit keeps a three-seat game going and a timeout awards the survivor', () => {
  const game = authority();
  const ctx = room(3);
  ctx.sessionState = game.createSession(ctx).sessionState;
  const first = game.onPlayerMessage({ ...ctx, message: { from: ctx.players[0].id, data: { type: 'resign' } } });
  assert.equal(first.sessionState.board.current, 1);
  assert.equal(first.sessionState.board.over, false);
  const final = game.onTick({ ...ctx, now: first.sessionState.deadline, sessionState: first.sessionState });
  assert.equal(final.sessionState.board.winner, 2);
  assert.equal(final.sessionState.board.over, true);
  assert.deepEqual(Object.keys(final.scores['all-time-points']), []);
  const session = Session.create(plain(final.sessionState.board.cfg));
  session.state = final.sessionState.board;
  session.log = final.sessionState.commands;
  assert.equal(Session.replayPosition(Session.envelope(session), 0).state.winner, 2);
});

test('practice submissions retain the old high-score board only', () => {
  const game = authority();
  const result = game.onPlayerMessage({ sessionState: {}, message: { from: 'player-0',
    data: { type: 'result', scores: { 'high-score': 100, 'weekly-points': 1000 } } } });
  assert.deepEqual(Object.keys(result.scores), ['high-score']);
});
