'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Rules = require('../js/rules.js');
const Endgames = require('../js/endgames.js');
const RNG = require('../js/rng.js');

const perBand = 1400;
const bands = [{ min: 3, max: 5 }, { min: 6, max: 7 }, { min: 8, max: 10 }];
const sizes = [[3, 3], [3, 4], [4, 4], [4, 5]];
const players = [{ name: 'You', type: 'human' }, { name: 'Vega', type: 'ai', ai: 'hard' }];
const rng = RNG.create(0x42e7da9d);
const deck = [];

function keyFor(state) {
  // Orientation and move order do not create new puzzles. Retain ownership
  // of filled boxes, but edges only matter for whether they are already drawn.
  const { rows, cols } = state;
  const views = [];
  for (const flipRows of [false, true]) for (const flipCols of [false, true]) {
    const bits = [];
    const r = (i, last) => flipRows ? last - i : i;
    const c = (i, last) => flipCols ? last - i : i;
    for (let i = 0; i <= rows; i++) for (let j = 0; j < cols; j++) {
      bits.push(state.he[r(i, rows)][c(j, cols - 1)] !== 0 ? '1' : '0');
    }
    for (let i = 0; i < rows; i++) for (let j = 0; j <= cols; j++) {
      bits.push(state.ve[r(i, rows - 1)][c(j, cols)] !== 0 ? '1' : '0');
    }
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
      bits.push(String(state.cells[r(i, rows - 1)][c(j, cols - 1)] + 1));
    }
    views.push(bits.join(''));
  }
  return rows + 'x' + cols + ':' + views.sort()[0];
}

for (const [band, { min, max }] of bands.entries()) {
  const seen = new Set();
  const positions = [];
  let wins = 0;
  for (let attempt = 0; positions.length < perBand && attempt < 120000; attempt++) {
    const [rows, cols] = sizes[attempt % sizes.length];
    const remain = min + rng.int(max - min + 1);
    const total = (rows + 1) * cols + rows * (cols + 1);
    const state = Rules.createGame({ rows, cols, players, seed: 1 });
    const opening = [];
    for (let n = 0; n < total - remain; n++) {
      const options = Rules.legalActions(state);
      const index = rng.int(options.length);
      const edge = options[index];
      if (!edge) break;
      opening.push(Rules.edgeNumber(rows, cols, edge));
      Rules.applyCommand(state, Object.assign({ type: 'draw' }, edge));
    }
    if (state.current !== 0 || state.boxesLeft < 3 || state.over) continue;
    const choices = Endgames.options(state);
    if (choices.length !== remain) continue;
    const best = choices[0].future, worst = choices.at(-1).future;
    if (best < 2 || best === worst) continue;
    const winning = (take) => state.scores[0] + take > state.scores[1] + state.boxesLeft - take;
    const canWin = winning(best) && !winning(worst) && wins < perBand / 2;
    const canTarget = positions.length - wins < perBand / 2;
    if (!canWin && !canTarget) continue;
    const canonical = keyFor(state);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    const goal = canWin ? 'win' : 'take';
    if (canWin) wins++;
    positions.push({ rows, cols, opening, goal, target: goal === 'take' ? best : 0, band });
  }
  if (positions.length !== perBand) throw new Error(`Band ${band + 1} has ${positions.length} qualifying endgames`);
  deck.push(...positions);
  console.log(`Band ${band + 1}: ${positions.length} puzzles (${wins} win the sheet, ${positions.length - wins} take a target)`);
}

const json = '[\n' + deck.map((entry) => '  ' + JSON.stringify(entry)).join(',\n') + '\n]\n';
fs.writeFileSync(path.join(__dirname, '../assets/endgame-puzzles.json'), json);
