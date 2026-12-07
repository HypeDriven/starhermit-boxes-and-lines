'use strict';

const { eq, ok, test } = require('./helpers.js');
const Rules = require('../js/rules.js');
const Endgames = require('../js/endgames.js');
const Store = require('../js/store.js');
const deck = require('../assets/endgame-puzzles.json');
const players = [{ name: 'You', type: 'human' }, { name: 'Vega', type: 'ai', ai: 'hard' }];

test('all 4,200 puzzles offer both a solution and a tempting losing line', () => {
  eq(deck.length, 4200);
  const counts = Array.from({ length: 3 }, () => ({ win: 0, take: 0 }));
  const ranges = [[3, 5], [6, 7], [8, 10]];
  deck.forEach((position, index) => {
    const state = Rules.createGame({ ...position, players });
    const options = Endgames.options(state);
    const [min, max] = ranges[position.band];
    const best = options[0].future;
    const worst = options.at(-1).future;
    eq(position.band, Math.floor(index / 1400));
    ok(!state.over && state.current === 0 && state.moves.every((moves) => moves === 0));
    ok(options.length >= min && options.length <= max);
    const goal = position.goal === 'win'
      ? (boxes) => state.scores[0] + boxes > state.scores[1] + state.boxesLeft - boxes
      : (boxes) => boxes >= position.target;
    ok(goal(best) && !goal(worst), 'Puzzle ' + (index + 1));
    counts[position.band][position.goal]++;
  });
  eq(counts, Array.from({ length: 3 }, () => ({ win: 700, take: 700 })));
});

test('the solver agrees with actual game rules in both seats', () => {
  for (const position of [deck[0], deck[7], deck[1401]]) {
    function search(path) {
      const state = Rules.createGame({ ...position, players });
      for (const edge of path) Rules.applyCommand(state, { ...edge, type: 'draw' });
      if (state.over) return state.scores[0];
      const values = Rules.legalActions(state).map((edge) => search(path.concat(edge)));
      return state.current === 0 ? Math.max(...values) : Math.min(...values);
    }
    const state = Rules.createGame({ ...position, players });
    eq(Endgames.options(state)[0].future + state.scores[0], search([]));
  }
});

test('cloud progress combines daily attempts and completed puzzles', () => {
  const day = '2026-12-02';
  const local = Store.fresh();
  const remote = Store.fresh();
  local.progress.dailyPuzzles[day] = { attempts: ['first', 'second'], solved: false };
  remote.progress.dailyPuzzles[day] = { attempts: ['second', 'third'], solved: true };
  local.progress.puzzlesSolved['endgame-3'] = true;
  remote.progress.puzzlesSolved['endgame-4'] = true;
  const { progress } = Store.mergeProgress(local, remote);
  eq(progress.dailyPuzzles[day], { attempts: ['first', 'second', 'third'], solved: true });
  ok(progress.puzzlesSolved['endgame-3'] && progress.puzzlesSolved['endgame-4']);
});
