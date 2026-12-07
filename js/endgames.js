/* Exact endgame search shared by the puzzle library, daily puzzle and authoring tool. */
(function (root, factory) {
  var rules = typeof module === 'object' && module.exports ? require('./rules.js') : root.BLRules;
  var api = factory(rules);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BLEndgames = api;
})(typeof self !== 'undefined' ? self : this, function (Rules) {
  'use strict';

  // Bit i denotes one currently empty edge. Each open box is a mask of
  // its remaining sides. A move that completes a box leaves the turn with
  // the same player, exactly as the sheet rules do.
  function options(state) {
    var edges = Rules.legalActions(state);
    if (!edges.length || edges.length > 12 || state.players.length !== 2) return [];
    var boxes = new Map();
    var touching = edges.map(function (edge, index) {
      return Rules.boxesOfEdge(state, edge.dir, edge.r, edge.c)
        .filter(function (cell) { return state.cells[cell[0]][cell[1]] === -1; })
        .map(function (cell) {
          var key = cell[0] * state.cols + cell[1];
          var box = boxes.get(key);
          if (!box) {
            box = { mask: 0, value: Rules.isGolden(state, cell[0], cell[1]) ? 2 : 1 };
            boxes.set(key, box);
          }
          box.mask |= 1 << index;
          return box;
        });
    });
    var full = (1 << edges.length) - 1;
    var memo = new Int16Array((full + 1) * 2);
    memo.fill(-1);

    function points(mask, index) {
      var bit = 1 << index;
      return touching[index].reduce(function (count, box) {
        return count + ((box.mask & mask) === bit ? box.value : 0);
      }, 0);
    }
    function solve(mask, player) {
      if (!mask) return 0;
      var key = mask * 2 + player;
      if (memo[key] >= 0) return memo[key];
      var best = player === 0 ? -Infinity : Infinity;
      for (var i = 0; i < edges.length; i++) {
        var bit = 1 << i;
        if (!(mask & bit)) continue;
        var gain = points(mask, i);
        var value = (player === 0 ? gain : 0) + solve(mask ^ bit, gain > 0 ? player : 1 - player);
        best = player === 0 ? Math.max(best, value) : Math.min(best, value);
      }
      memo[key] = best;
      return best;
    }

    return edges.map(function (edge, index) {
      var gain = points(full, index);
      return {
        edge: edge, gain: gain,
        future: (state.current === 0 ? gain : 0) + solve(full ^ (1 << index), gain > 0 ? state.current : 1 - state.current),
      };
    }).sort(function (a, b) {
      return (state.current === 0 ? b.future - a.future : a.future - b.future) || b.gain - a.gain;
    });
  }

  return { options: options };
});
