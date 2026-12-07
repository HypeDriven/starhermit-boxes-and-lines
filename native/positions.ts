import { files } from "starhermit:engine";
import { Content, RNG, type Cfg, type Progress } from "./classic.ts";

interface Position {
  rows: number; cols: number; opening: number[]; goal: "win" | "take"; target: number; band: number;
}

let pack: Position[] | null = null;
function positions(): Position[] {
  return pack ??= files.readJson("assets/endgame-puzzles.json") as unknown as Position[];
}

export const BAND_SIZE = 1400;
export const PUZZLES_PER_PAGE = 24;
export const DAILY_ATTEMPTS = 3;
export function endgameConfig(index: number, date?: string): Cfg | null {
  const puzzle = positions()[index];
  if (!puzzle) return null;
  return {
    id: date ? `daily-puzzle-${date}` : `endgame-${index + 1}`,
    version: Content.CONTENT_VERSION, kind: "endgame", name: "Endgame puzzles", seed: index + 1,
    rows: puzzle.rows, cols: puzzle.cols, opening: puzzle.opening,
    players: [{ name: "You", type: "human", ai: "medium" }, { name: Content.AI_NAMES.hard, type: "ai", ai: "hard" }],
    mechanics: { undo: false, hint: !date }, ranked: false, theme: "graphite",
    endgame: { index, goal: puzzle.goal, target: puzzle.target, date },
  };
}

export function dailyPuzzleIndex(date: string): number {
  return RNG.hashString("boxes-and-lines:daily-puzzle:" + date) % positions().length;
}

export function dailyPuzzleStreak(records: Progress["dailyPuzzles"], today: string): number {
  const dayMs = 86400000;
  let stamp = Date.parse(today + "T00:00:00Z");
  if (!records[today]?.solved) stamp -= dayMs;
  let streak = 0;
  for (; Number.isFinite(stamp); stamp -= dayMs) {
    const day = new Date(stamp).toISOString().slice(0, 10);
    if (!records[day]?.solved) break;
    streak++;
  }
  return streak;
}
