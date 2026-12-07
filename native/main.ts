import { showCursor } from "./cursor.ts";
import { withLanguageRender as __l10nRender } from "./l10n/menu.ts";
// Boxes & Lines on the StarHermit engine: the entry module (starhermit.txt
// engine.entry), played natively by the StarHermit client and in browsers by
// the engine's web runtime. The rules, content, session and save document are
// the browser build's unchanged js/*.js (classic.ts); this module is what
// js/main.js did around them — the sheet in play (validated commands, undo
// checkpoints, hints, the clock and time limit), the AI's pacing, lessons,
// terminal → stars, bests, stats, achievements and the local and platform
// leaderboards, the screen state machine (title ⇄ mode screens → sheet ⇄
// paused → results), input routing (actions for keys and pads, scene taps
// and hovers, the button board) and the lifecycle — with the screens, HUD and
// button board drawn by screens.ts (starhermit:ui) and the desk by
// render.ts (starhermit:scene).
//
// Time is the runtime's fixed steps (60 a second): the AI replies 27 steps
// (450 ms) after the state changes and the session clock ticks every 15
// steps (250 ms), only while the sheet is active and unpaused, so a pause, a
// hidden window or a slow frame never moves them.
import { frame, levelSettings, onFixedUpdate, onPreferencesChange, onQuit, onRender, onResume, onStart, onSuspend, onUpdate, preferences, setFixedRate, setTargetFps } from "starhermit:engine";
import { bindingLabel, onAction, onPointerButton, onPointerMove, onTouch, onWheel, primaryPointer, vibrate } from "starhermit:input";
import * as ui from "starhermit:ui";
import { onPlayerChange, onSessionEnded } from "starhermit:platform";
import { Content, Endgames, Rules, Session, Store, type Breakdown, type Cfg, type Edge, type GameEvent, type Lesson, type ReplayEntry, type Session as Sess, type Theme } from "./classic.ts";
import * as audio from "./audio.ts";
import { T, onLocaleChange } from "./i18n.ts";
import * as platform from "./platform.ts";
import { lookFor } from "./quality.ts";
import * as online from "./online.ts";
import * as render from "./render.ts";
import { drawScreens, loadArt } from "./screens.ts";
import { applyPalette, initStyles } from "./style.ts";
import { BAND_SIZE, DAILY_ATTEMPTS, PUZZLES_PER_PAGE, dailyPuzzleIndex, endgameConfig } from "./positions.ts";

const AI_STEPS = 27; // 450 ms
const TICK_STEPS = 15; // 250 ms

export type ScreenName = "title" | "practice" | "journey" | "challenge" | "learn" | "settings" | "help" | "profile" | "scores" | "replays" | "puzzles" | "rooms" | "points" | "results";
export interface ResultsView {
  headline: string; sub: () => string; won: boolean; breakdown: Breakdown; stars: number | null;
  achievements: { key: string; name: string; desc: string }[]; canNext: boolean;
  lb: { posted: boolean; rank: number | null } | null; posting: boolean; lesson: boolean;
  replay?: ReplayEntry;
  puzzle?: boolean; canRetry?: boolean; online?: boolean;
}
export interface Game {
  sess: Sess; cfg: Cfg; lesson: Lesson | null; lessonCount: number; lessonDone: boolean;
  chainNow: number; bestChain: number; cmdCounter: number;
  aiIn: number; tickIn: number; lastTickSecond: number; lastAnnounced: number;
  finished: boolean;
  replay?: { entry: ReplayEntry; index: number; count: number };
  online?: { id: string; seat: number; view: online.SheetView };
  initialPoints: number;
}

export const app = {
  /** The open dialog screen; null while playing (the HUD shows). */
  screen: "title" as ScreenName | null,
  /** The pause dialog (under a screen opened from it). */
  paused: false,
  /** Frame the screen opened on (the action that opened it must not also close it). */
  openedFrame: 0,
  focusNext: false,
  caption: null as { text: string; until: number } | null,
  results: null as ResultsView | null,
  /** The sheet results' Retry / Next replay (cfg, lesson). */
  last: null as { cfg: Cfg; lesson: Lesson | null } | null,
  scoresTab: "Global" as "Global" | "Platform",
  practicePreset: 0,
  practiceAi: "medium",
  puzzleBand: 0,
  puzzlePage: 0,
  /** The HUD sub-line while an edge is hovered or armed (its consequence). */
  hoverSub: null as string | null,
  hover: null as Edge | null,
  armed: null as Edge | null,
  /** The keyboard / pad focus ring. */
  focus: null as Edge | null,
  hinted: null as { edge: Edge; until: number } | null,
  hintChoice: null as Edge | null,
  signedOut: false,
};
export let game: Game | null = null;
export const settings = platform.settings;
const now = (): number => frame().time;

// ------------------------------------------------------------------ helpers
export function fmtTime(ms: number | null | undefined): string {
  if (ms == null || ms < 0) return "";
  const s = Math.floor(ms / 1000);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}
export const starsText = (n: number): string => "★".repeat(n) + "☆".repeat(3 - n);
export function playerName(p: { type: string; name: string } | undefined): string { return p && p.type === "human" ? T("You") : p ? p.name : ""; }
export function levelName(cfg: Cfg): string { return cfg.kind === "daily" ? T("Daily Sheet — {date}", { date: cfg.date ?? "" }) : T(cfg.name); }
export function goalText(cfg: Cfg): string {
  if (cfg.kind === "journey" && cfg.mastery) return T("Win by {n}+ boxes", { n: cfg.starMargin ?? 1 });
  return T(cfg.goalText || "Claim the most boxes");
}
export function edgeLabel(e: Edge): string {
  return T(e.dir === "h" ? "horizontal edge row {r} column {c}" : "vertical edge row {r} column {c}", { r: e.r + 1, c: e.c + 1 });
}
export const sameEdge = (a: Edge | null, b: Edge | null): boolean => !!a && !!b && a.dir === b.dir && a.r === b.r && a.c === b.c;
const INVALID_TEXT: Record<string, string> = {};
INVALID_TEXT[Rules.INVALID.ENDED!] = "The sheet is already finished.";
INVALID_TEXT[Rules.INVALID.DRAWN!] = "That line is already drawn.";
INVALID_TEXT[Rules.INVALID.BOUNDS!] = "That edge is off the sheet.";
INVALID_TEXT[Rules.INVALID.BAD_CMD!] = "Unknown action.";
INVALID_TEXT[Rules.INVALID.BAD_SHAPE!] = "Malformed action.";
INVALID_TEXT[Rules.INVALID.WRONG_PLAYER!] = "Not your turn.";
function invalidText(reason: string | undefined): string { return T(INVALID_TEXT[reason ?? ""] ?? "That move is not allowed."); }
export const utcDate = (): string => Content.utcDateString(Date.now());
export function dailyCountdown(): string {
  const d = new Date(Date.now());
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  const ms = Math.max(0, next - d.getTime());
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return T("resets in {time}", { time: h + ":" + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0") });
}
export function totalStars(): number {
  const js = platform.progress().journeyStars;
  return Object.keys(js).reduce((n, k) => n + (js[k] || 0), 0);
}
export function displayName(): string { return platform.displayName() || platform.data.profileName || T("Guest"); }

/** A key's name as the Help card shows it (arrows as arrows). */
function keyName(action: string): string {
  const names: Record<string, string> = { "Arrow Left": "←", "Arrow Right": "→", "Arrow Up": "↑", "Arrow Down": "↓", Escape: "Esc" };
  const raw = bindingLabel(action, "keyboard");
  return names[raw] ?? raw;
}
export function keysText(): string {
  return T("{left} {right} {up} {down} move the focus, {draw} draws, {undo} undo (practice), {hint} hint, {pause} pause, {skip} skip animation, {camera} reset camera", {
    left: keyName("left"), right: keyName("right"), up: keyName("up"), down: keyName("down"), draw: keyName("draw"),
    undo: keyName("undo"), hint: keyName("hint"), pause: keyName("pause"), skip: keyName("skip"), camera: keyName("camera"),
  });
}

export function announce(msg: string): void { if (msg) ui.announce(msg.slice(0, 500)); }
/** One toast at a time; offset is the old distance from the edge − the stack's 16 px margin (above the portrait tray in a sheet). */
let shownToast: ui.Toast | null = null;
export function toast(text: string, ms = 3000): void {
  shownToast?.dismiss();
  const v = ui.viewport!();
  const overTray = v.width <= 700 && v.height > v.width && !!game && !app.screen;
  shownToast = ui.toast!(text, { duration: ms / 1000, style: ["toast", "toast-text"], dismissible: false, announce: false, position: "bottom", offset: overTray ? 68 : 8 });
}
audio.setOnCaption((k) => { if (settings.captions) app.caption = { text: T(k), until: now() + 1.5 }; });

export function playerColors(n = 4): number[] {
  const hv = settings.colorPalette === "high-visibility";
  return Content.PLAYER_STYLES.slice(0, n).map((s) => (hv ? s.colorHC : s.color));
}
export function themeFor(cfg: Cfg | null): Theme {
  const stars = totalStars();
  const pick = (id: string | undefined): Theme | null => {
    const t = Content.THEMES.find((x) => x.id === id);
    return t && stars >= t.unlockStars ? t : null;
  };
  return (cfg && pick(cfg.theme)) || pick(settings.theme) || Content.THEMES[0]!;
}
function applyTheme(): void {
  render.setPalette(themeFor(game ? game.cfg : null).palette, playerColors(4));
}

// ------------------------------------------------------------------ screens
/** A sheet the player can still return to (results do not count). */
export const inPlay = (): boolean => !!game && !game.finished;
export function showScreen(name: ScreenName | null): void {
  app.screen = name;
  app.openedFrame = frame().frame;
  app.focusNext = !!name;
  if (name) audio.play("page");
  else ui.setFocus(null);
}
export function closeScreen(): void {
  app.screen = null;
  app.openedFrame = frame().frame;
  app.focusNext = app.paused;
  ui.setFocus(null);
}
/** Whether the screen's ← Back (and Escape) exists: hidden on the title with no sheet in play. */
export const canGoBack = (): boolean => !!app.screen && !(app.screen === "title" && !inPlay());
/** The ← Back affordance, shared by the button and Escape. */
export function screenBack(): void {
  if (!canGoBack()) return;
  if (app.paused) { closeScreen(); return; } // back to the pause dialog
  if (app.screen === "title") { if (inPlay()) closeScreen(); return; }
  if (app.screen === "results" && app.results?.puzzle) { leaveEndgame(); return; }
  if (app.screen === "results" && app.results?.online) { showRooms(); return; }
  if (app.screen === "rooms") { online.closeLobby(); online.disconnectMatch(); }
  if (app.screen === "points") { showRooms(); return; }
  if (!inPlay()) teardownGame(); // leaving a finished sheet for good
  showScreen("title");
}
export function goTitle(): void { online.closeLobby(); teardownGame(); showScreen("title"); }

// ------------------------------------------------------------------ the sheet
export function startGame(cfg: Cfg, lesson: Lesson | null = null, replay?: Game["replay"], match?: Game["online"]): void {
  const sess = Session.create(cfg, cfg.kind);
  if (lesson) Content.applyLessonFixture(sess.state, lesson, Rules);
  if (match) sess.state = match.view.board;
  game = {
    sess, cfg: sess.cfg, lesson, lessonCount: 0, lessonDone: false, chainNow: 0, bestChain: 0, cmdCounter: 0,
    aiIn: -1, tickIn: TICK_STEPS, lastTickSecond: -1, lastAnnounced: -1, finished: false, replay, online: match, initialPoints: sess.state.scores[0] ?? 0,
  };
  app.paused = false;
  app.results = null;
  app.armed = app.focus = app.hover = null;
  app.hoverSub = null;
  app.hinted = null;
  app.hintChoice = null;
  closeScreen();
  audio.start();
  audio.setPaused(false);
  const st = sess.state;
  render.setSeats(st.players.length);
  render.setPalette(themeFor(game.cfg).palette, playerColors(4));
  render.setBoard(st.rows, st.cols, st.holes, st.cfg.goldBoxes);
  render.syncState(st);
  render.setPreview(null, null);
  render.setFocusEdge(null);
  render.resetCamera();
  announce(cfgName() + ". " + objectiveText());
  const intro = game.cfg.intro;
  if (intro && !replay) toast(T(intro));
  hudChanged();
  if (!match) scheduleAi();
}

export function openReplay(entry: ReplayEntry): void {
  const { envelope } = entry;
  const opening = Session.replayPosition(envelope, 0);
  if (!opening) { toast(T("This replay could not be opened.")); return; }
  startGame(envelope.cfg, null, { entry, index: 0, count: opening.count });
  if (!opening.count) game!.sess.state = opening.state;
}

export function seekReplay(index: number): void {
  const g = game;
  if (!g?.replay || index < 0 || index > g.replay.count || index === g.replay.index) return;
  const snapshot = Session.replayPosition(g.replay.entry.envelope, index);
  if (!snapshot) { toast(T("This replay could not be opened.")); return; }
  g.replay.index = index;
  g.sess.state = snapshot.state;
  app.focus = snapshot.last;
  render.syncState(snapshot.state);
  render.setFocusEdge(snapshot.last);
  if (snapshot.last) render.revealEdge(snapshot.last);
  announce(T("Line {n} of {total}", { n: index, total: g.replay.count }));
}

export function leaveReplay(): void { teardownGame(); showScreen("replays"); }
export function teardownGame(): void {
  online.disconnectMatch();
  game = null;
  app.paused = false;
  app.armed = app.focus = app.hover = null;
  app.hoverSub = null;
  render.setPreview(null, null);
  render.setFocusEdge(null);
  applyTheme();
  render.showDemo();
}
export function cfgName(): string {
  const g = game!;
  return g.lesson ? T(g.lesson.title) : levelName(g.cfg);
}
export function puzzleGoal(cfg: Cfg): string {
  const puzzle = cfg.endgame!;
  return puzzle.goal === "win" ? T("Win the sheet") : T("Claim {n} more boxes", { n: puzzle.target });
}
export function objectiveText(): string {
  const g = game;
  if (!g) return "";
  if (g.replay) return levelName(g.cfg);
  if (g.cfg.endgame) {
    const puzzle = g.cfg.endgame;
    const gained = (g.sess.state.scores[0] ?? 0) - g.initialPoints;
    const remaining = Math.max(0, puzzle.target - gained);
    return puzzle.goal === "win" ? puzzleGoal(g.cfg) : remaining === 1 ? T("Claim one more box") : T("Claim {n} more boxes", { n: remaining });
  }
  if (g.lesson) return T(g.lesson.text);
  if (g.cfg.goalText || !g.cfg.intro) return goalText(g.cfg);
  return T(g.cfg.intro);
}
export const isHumanTurn = (): boolean => {
  if (!game) return false;
  const match = game.online;
  if (!match) return Session.isHumanTurn(game.sess);
  const state = game.sess.state;
  return !state.over && state.current === match.seat && !match.view.forfeited.includes(match.seat) && online.matchReady();
};
const pName = (i: number): string => playerName(game!.sess.state.players[i]);
/** The HUD's sub-line: lesson progress, whose turn, or the hovered edge's consequence. */
export function subLine(): string {
  const g = game;
  if (!g) return "";
  if (g.replay) return T("Line {n} of {total}", { n: g.replay.index, total: g.replay.count });
  if (app.hoverSub) return app.hoverSub;
  const suggested = suggestedEdge();
  if (suggested) return T("Hint: try the {edge}", { edge: edgeLabel(suggested) });
  const st = g.sess.state;
  if (g.lesson) return g.lesson.goal.count > 1 ? T("Progress: {n} / {total}", { n: Math.min(g.lessonCount, g.lesson.goal.count), total: g.lesson.goal.count }) : "";
  if (isHumanTurn()) return T("Your turn — pick an edge");
  if (!st.over) return T("{name} is drawing…", { name: pName(st.current) });
  return "";
}
export function turnText(): string {
  const st = game!.sess.state;
  return st.over || game!.finished ? T("Sheet complete") : isHumanTurn() ? T("Your turn") : T("{name}’s turn", { name: pName(st.current) });
}
/** Turn announcements (the browser build's updateHUD side effect). */
function hudChanged(): void {
  const g = game!;
  if (g.replay) return;
  const st = g.sess.state;
  if (st.current !== g.lastAnnounced && !st.over) {
    g.lastAnnounced = st.current;
    announce(isHumanTurn() ? T("Your turn") : T("{name}’s turn", { name: pName(st.current) }));
  }
}

function handleEvents(events: readonly GameEvent[] | undefined): void {
  const g = game!;
  for (const ev of events ?? []) {
    switch (ev.type) {
      case "draw": audio.play(ev.gives ? "danger" : "draw"); break;
      case "box":
        audio.play(ev.player === (g.online?.seat ?? 0) ? "box" : "box-rival");
        if (ev.player === 0) {
          g.chainNow++;
          if (g.chainNow === 3) audio.play("chain");
          if (g.chainNow > g.bestChain) g.bestChain = g.chainNow;
          if (settings.haptics) vibrate(15);
        }
        break;
      case "pass": g.chainNow = 0; break;
      case "extra-turn": audio.play("extra"); break;
    }
    const l = g.lesson;
    if (l && !g.lessonDone) {
      const goal = l.goal;
      const match = goal.event === "draw-safe" ? ev.type === "draw" && ev.gives === false
        : goal.event === ev.type;
      if (match && ++g.lessonCount >= goal.count) {
        g.lessonDone = true;
        platform.progress().tutorialDone[l.id] = true;
        platform.persist();
      }
    }
  }
}
function afterStateChange(): void {
  const g = game!;
  app.armed = null;
  app.hoverSub = null;
  app.hintChoice = null;
  render.syncState(g.sess.state);
  hudChanged();
  if (g.cfg.endgame) {
    const state = g.sess.state;
    const puzzle = g.cfg.endgame;
    const targetReached = puzzle.goal === "take" && (state.scores[0] ?? 0) - g.initialPoints >= puzzle.target;
    if (targetReached || state.over) {
      const won = puzzle.goal === "win" && state.reason === Rules.TERMINAL.FULL && (state.scores[0] ?? 0) > (state.scores[1] ?? 0);
      finishEndgame(targetReached || won);
      return;
    }
  }
  if (g.sess.state.over) { finishGame(); return; }
  if (g.lesson && g.lessonDone) { finishLesson(); return; }
  scheduleAi();
}
const interactiveSheet = (): boolean => !!game && !game.finished && !app.paused && !app.screen;
const running = (): boolean => interactiveSheet() && !game?.replay;
function scheduleAi(): void {
  const g = game!;
  const state = g.sess.state;
  const chaining = g.cfg.endgame && state.events.some((event) => event.type === "extra-turn");
  g.aiIn = !state.over && state.players[state.current]!.type === "ai" ? (chaining ? 15 : AI_STEPS) : -1;
}
function runAi(): void {
  const g = game!;
  const best = g.cfg.endgame ? Endgames.options(g.sess.state)[0] : undefined;
  const res = best ? Session.apply(g.sess, { type: "draw", ...best.edge, player: g.sess.state.current }) : Session.aiStep(g.sess);
  if (res && res.ok) {
    handleEvents(res.events);
    render.animateEvents(res.events);
    afterStateChange();
  }
}

// ------------------------------------------------------------------ human input
export function onPick(e: Edge): void {
  const g = game;
  if (!g || !running()) return;
  if (!isHumanTurn()) { audio.play("invalid"); return; }
  // Rejected up front so "confirm moves" never asks to confirm a line that cannot be drawn.
  const bad = Rules.checkDraw(g.sess.state, e.dir, e.r, e.c);
  if (bad) {
    app.armed = null;
    render.setPreview(null, null);
    audio.play("invalid");
    const msg = invalidText(bad);
    toast(msg);
    announce(msg);
    return;
  }
  if (settings.confirmMoves) {
    if (sameEdge(app.armed, e)) commitDraw(e);
    else {
      app.armed = e;
      const kind = previewKind(e);
      render.setPreview(e, kind);
      app.hoverSub = consequence(kind, e);
      toast(T("Tap again to confirm"));
    }
    return;
  }
  commitDraw(e);
}
function previewKind(e: Edge): "ok" | "risky" | "claim" {
  const pv = Rules.previewDraw(game!.sess.state, e.dir, e.r, e.c);
  return pv.claims.length ? "claim" : pv.gives ? "risky" : "ok";
}
function consequence(kind: "ok" | "risky" | "claim", edge: Edge): string {
  const state = game!.sess.state;
  if (kind === "claim" && state.cfg.goldBoxes) {
    const { claims } = Rules.previewDraw(state, edge.dir, edge.r, edge.c);
    const n = Rules.claimPoints(state, claims);
    if (n > 1) return T("Claim {n} points and draw again", { n });
  }
  return T(kind === "claim" ? "Claims a box — draw again!" : kind === "risky" ? "Risky: gives away a box" : "Safe line");
}
function commitDraw(e: Edge): void {
  const g = game!;
  if (g.sess.state.over) return;
  if (g.online) {
    if (online.drawEdge(e, g.sess.state.turn)) {
      app.armed = null;
      render.setPreview(null, null);
    }
    return;
  }
  g.aiIn = -1;
  Session.checkpoint(g.sess);
  const res = Session.apply(g.sess, { id: "c" + (++g.cmdCounter), type: "draw", dir: e.dir, r: e.r, c: e.c, player: g.sess.state.current });
  if (!res.ok) {
    audio.play("invalid");
    const msg = invalidText(res.reason);
    toast(msg);
    announce(msg);
    return;
  }
  handleEvents(res.events);
  render.animateEvents(res.events);
  render.setPreview(null, null);
  app.hover = null;
  afterStateChange();
}
/** Pointer hover over an edge (null: off the sheet). */
export function onHover(e: Edge | null): void {
  const g = game;
  if (sameEdge(e, app.hover) || (!e && !app.hover)) return;
  app.hover = e;
  if (!g || !running() || !isHumanTurn() || app.armed) return;
  if (!e || Rules.checkDraw(g.sess.state, e.dir, e.r, e.c)) { render.setPreview(null, null); app.hoverSub = null; return; }
  const kind = previewKind(e);
  render.setPreview(e, kind);
  app.hoverSub = consequence(kind, e);
}
export function doUndo(): void {
  const g = game;
  if (!g || !running() || !Session.canUndo(g.sess)) return;
  g.aiIn = -1;
  if (Session.undo(g.sess)) {
    app.armed = null;
    app.hoverSub = null;
    app.hintChoice = null;
    audio.play("undo");
    render.syncState(g.sess.state);
    render.setPreview(null, null);
    announce(T("Move undone. Your turn."));
  }
}
export function doHint(): void {
  const g = game;
  if (!g || !running() || !g.cfg.mechanics.hint || !isHumanTurn()) return;
  const m = g.cfg.endgame ? Endgames.options(g.sess.state)[0]?.edge : Session.hint(g.sess);
  if (!m) return;
  app.focus = m;
  app.hintChoice = m;
  render.setFocusEdge(m);
  render.revealEdge(m);
  app.hinted = { edge: m, until: now() + 1.6 };
  audio.play("hint");
  announce(T("Hint: try the {edge}", { edge: edgeLabel(m) }));
}
export const canHint = (): boolean => !!game && !!game.cfg.mechanics.hint && isHumanTurn() && !game.finished;
export function suggestedEdge(): Edge | null {
  const e = app.hintChoice;
  return e && running() && isHumanTurn() && !Rules.checkDraw(game!.sess.state, e.dir, e.r, e.c) ? e : null;
}
export const canUndo = (): boolean => !!game && Session.canUndo(game.sess) && !game.finished;
export function doSkip(): void {
  render.skipAnimations();
  audio.play("ui");
  announce(T("Animations skipped"));
}
function setFocusEdge(e: Edge | null): void {
  app.focus = e;
  render.setFocusEdge(e);
  if (e) render.revealEdge(e);
  if (e) announce(edgeLabel(e));
}
const edgeXY = (e: Edge): { x: number; y: number } => (e.dir === "h" ? { x: e.c + 0.5, y: e.r } : { x: e.c, y: e.r + 0.5 });
function moveFocus(dx: number, dy: number): void {
  const legal = Rules.legalActions(game!.sess.state);
  if (!legal.length) return;
  if (!app.focus) { setFocusEdge(legal[0]!); return; }
  const cur = edgeXY(app.focus);
  let best: Edge | null = null, bestScore = Infinity;
  for (const e of legal) {
    const p = edgeXY(e);
    const ddx = p.x - cur.x, ddy = p.y - cur.y;
    const primary = dx ? ddx * dx : ddy * dy;
    if (primary <= 0.01) continue;
    const score = primary + (dx ? Math.abs(ddy) : Math.abs(ddx)) * 3;
    if (score < bestScore) { bestScore = score; best = e; }
  }
  if (best) setFocusEdge(best);
}

// ------------------------------------------------------------------ pause
export function pauseGame(): void {
  if (!game || !running()) return;
  app.paused = true;
  app.openedFrame = frame().frame;
  app.focusNext = true;
  audio.setPaused(true);
  audio.play("pause");
  announce(T("Paused"));
}
export function resumeGame(): void {
  if (!app.paused) return;
  app.paused = false;
  app.screen = null;
  ui.setFocus(null);
  audio.setPaused(false);
  announce(T("Resumed.") + (isHumanTurn() ? " " + T("Your turn.") : ""));
}
export function leaveSheet(): void {
  app.screen = null;
  if (game?.online) showRooms();
  else if (game?.cfg.endgame) leaveEndgame();
  else goTitle();
}

export function showRooms(): void {
  teardownGame();
  showScreen("rooms");
  online.enterLobby(openOnlineSheet);
}

function openOnlineSheet(id: string): void {
  online.closeLobby();
  online.lobby.status = "Connecting to the sheet…";
  try {
    online.openMatch(id, (view) => receiveOnlineSheet(id, view), (key) => {
      if (game?.online && !game.finished) toast(T(key));
      else if (app.screen === "rooms") {
        if (key !== "Reconnecting…") {
          online.disconnectMatch();
          online.enterLobby(openOnlineSheet);
        }
        online.lobby.status = key;
      }
    });
  } catch {
    online.enterLobby(openOnlineSheet);
    online.lobby.status = "The live connection closed.";
  }
}

function receiveOnlineSheet(id: string, view: online.SheetView): void {
  const seat = view.players.findIndex((entry) => entry.id === platform.userId());
  if (seat < 0) return;
  view = { ...view, board: JSON.parse(JSON.stringify(view.board)) as online.SheetView["board"] };
  view.board.players.forEach((player, i) => { player.type = i === seat ? "human" : "remote"; });
  const current = game?.online?.id === id ? game : null;
  if (!current) {
    startGame(view.board.cfg, null, undefined, { id, seat, view });
  } else {
    const advanced = view.board.turn === current.sess.state.turn + 1;
    current.online!.view = view;
    current.sess.state = view.board;
    app.armed = app.hover = null;
    render.setPreview(null, null);
    if (advanced) handleEvents(view.board.events);
    render.syncState(view.board);
    if (advanced) render.animateEvents(view.board.events);
    hudChanged();
  }
  if (view.board.over && !game!.finished) finishOnlineSheet(view, seat);
}

function finishOnlineSheet(view: online.SheetView, seat: number): void {
  const state = view.board;
  const won = state.winner === seat;
  const standing = view.players[seat]!;
  game!.finished = true;
  shownToast?.dismiss();
  shownToast = null;
  const sess = game!.sess;
  let replay: ReplayEntry | undefined;
  if (view.commands) {
    sess.log = view.commands;
    replay = { at: Date.now(), envelope: Session.envelope(sess) };
    Store.rememberReplay(replay);
  }
  app.paused = false;
  online.disconnectMatch();
  audio.setPaused(false);
  audio.play(state.winner === -1 ? "drawn-game" : won ? "win" : "lose");
  app.results = {
    headline: state.winner === -1 ? "A tie!" : won ? "Victory!" : "Defeat",
    sub: () => state.players.map((p, i) => playerName(p) + " " + state.scores[i]).join(" · ") + "\n" +
      T("Rating {n}", { n: standing.rating }) + " · " + T("Season rank: {rank}", { rank: T(online.rankName(standing.season)) }),
    won, breakdown: Rules.scoreBreakdown(state, seat, 0), stars: null, achievements: [], canNext: false,
    lb: null, posting: false, lesson: false, canRetry: false, online: true, replay,
  };
  showScreen("results");
}

// ------------------------------------------------------------------ the end of a sheet
function finishLesson(): void {
  const g = game!, l = g.lesson!;
  g.finished = true;
  g.sess.active = false;
  audio.play("win");
  announce(T("Lesson complete: {name}", { name: T(l.title) }));
  const lessons = Content.tutorialLessons();
  const idx = lessons.findIndex((x) => x.id === l.id);
  app.last = { cfg: g.cfg, lesson: l };
  const title = l.title;
  app.results = {
    headline: "Lesson complete", sub: () => T(title), won: true, breakdown: { components: [], total: 0, won: true, boxes: 0 }, stars: null,
    achievements: [], canNext: idx >= 0 && idx + 1 < lessons.length, lb: null, posting: false, lesson: true,
  };
  showScreen("results");
}
function finishGame(): void {
  const g = game!;
  if (g.lesson && g.lessonDone) { finishLesson(); return; }
  g.finished = true;
  const st = g.sess.state, cfg = g.cfg, sess = g.sess;
  const out = Rules.outcome(st);
  audio.play(out.draw ? "drawn-game" : out.winner === 0 ? "win" : "lose");
  const players = st.players.slice(), scores = st.scores.slice();
  const scoreLine = (): string => players.map((p, i) => playerName(p) + " " + scores[i]).join(" · ");
  announce(T(out.draw ? "A tie." : out.winner === 0 ? "Victory!" : "Defeat.") + " " + scoreLine());
  const breakdown = Rules.scoreBreakdown(st, 0, sess.elapsedMs);
  const replay: ReplayEntry = { at: Date.now(), envelope: Session.envelope(sess) };
  Store.rememberReplay(replay);
  const won = out.winner === 0;
  const p = platform.progress(), stt = p.stats;
  stt.rounds += 1;
  if (won) stt.wins += 1;
  stt.boxesClaimed += breakdown.boxes;
  if (g.bestChain > stt.bestChain) stt.bestChain = g.bestChain;
  stt.playMs += sess.elapsedMs;
  let stars: number | null = null;
  if (cfg.kind === "journey" && won) {
    const margin = st.scores[0]! - Math.max(0, ...st.scores.filter((_, i) => i !== 0));
    stars = 1 + (margin >= (cfg.starMargin || 1) ? 1 : 0) + (cfg.par && sess.elapsedMs <= cfg.par.timeSec * 1000 ? 1 : 0);
    p.journeyStars[cfg.id] = Math.max(p.journeyStars[cfg.id] || 0, stars);
    p.journeyBest[cfg.id] = Math.max(p.journeyBest[cfg.id] || 0, breakdown.total);
  } else if (cfg.kind === "challenge" && won) {
    p.challengeBest[cfg.id] = Math.max(p.challengeBest[cfg.id] || 0, breakdown.total);
  } else if (cfg.kind === "daily") {
    const date = cfg.date || utcDate();
    p.dailiesDone[date] = Math.max(p.dailiesDone[date] || 0, breakdown.total);
    const yStr = Content.utcDateString(new Date(date + "T00:00:00Z").getTime() - 86400000);
    stt.dailyStreak = p.dailiesDone[yStr] != null ? (stt.lastDaily === date ? stt.dailyStreak : stt.dailyStreak + 1) : 1;
    stt.lastDaily = date;
  }
  const unlocked: { key: string; name: string; desc: string }[] = [];
  const unlock = (key: string): void => {
    if (p.achievements[key]) return;
    p.achievements[key] = Date.now();
    const meta = Store.ACHIEVEMENTS.find((a) => a.key === key);
    if (meta) { unlocked.push(meta); toast("★ " + T(meta.name)); audio.play("star"); }
  };
  if (stt.boxesClaimed > 0) unlock("first-box");
  if (stt.wins > 0) unlock("first-win");
  if (stt.bestChain >= 3) unlock("chain-3");
  if (Object.keys(p.journeyStars).filter((k) => p.journeyStars[k]! > 0).length >= 10) unlock("journey-10");
  if (stt.dailyStreak >= 3 || Object.keys(p.dailiesDone).length >= 3) unlock("daily-3");
  if (stt.boxesClaimed >= 500) unlock("boxes-500");

  const ranked = !!(cfg.ranked && !sess.assists);
  if (ranked) {
    const boards = Store.loadBoards();
    boards.entries = Store.sortEntries(boards.entries.concat([{
      name: displayName(), playerId: platform.userId() ?? undefined, score: breakdown.total, board: cfg.id, seed: cfg.seed,
      ruleset: cfg.kind, contentVersion: cfg.version, assists: sess.assists, durationMs: sess.elapsedMs, invalid: sess.invalid[0] || 0,
      sessionId: (Math.random().toString(16) + "0000000000").slice(2, 18), at: Date.now(),
    }])).slice(0, 100);
    Store.saveBoards(boards);
  }
  platform.persist();
  app.last = { cfg, lesson: null };
  const next = cfg.kind === "journey" ? Content.JOURNEY[(cfg.index ?? 0) + 1] : undefined;
  const post = ranked && platform.signedIn();
  const view: ResultsView = {
    headline: out.reason === Rules.TERMINAL.TIME ? "Time!" : out.draw ? "A tie!" : won ? "Victory!" : "Defeat",
    sub: scoreLine, won, breakdown, stars: cfg.kind === "journey" ? (stars || p.journeyStars[cfg.id] || 0) : null,
    achievements: unlocked, canNext: !!(next && won), lb: null, posting: post, lesson: false, replay,
  };
  app.results = view;
  showScreen("results");
  // Signed in, every finished ranked, unassisted sheet goes to the StarHermit high-score board.
  if (post) void platform.postLeaderboard(breakdown.total).then((r) => { view.lb = r; view.posting = false; });
}
export function retry(): void {
  const l = app.last;
  if (l?.cfg.endgame?.date) { startDailyPuzzle(l.cfg.endgame.date); return; }
  if (l) startGame(l.cfg, l.lesson);
}
export function nextSheet(): void {
  const l = app.last;
  if (l?.cfg.endgame && !l.cfg.endgame.date) { startEndgame(l.cfg.endgame.index + 1); return; }
  if (l && l.lesson) {
    const lessons = Content.tutorialLessons();
    const idx = lessons.findIndex((x) => x.id === l.lesson!.id);
    if (idx >= 0 && idx + 1 < lessons.length) { startGame(lessons[idx + 1]!.cfg, lessons[idx + 1]!); return; }
    teardownGame();
    showScreen("learn");
    return;
  }
  if (l && l.cfg.kind === "journey") {
    const next = Content.JOURNEY[(l.cfg.index ?? 0) + 1];
    if (next) { startGame(next); return; }
  }
  goTitle();
}
export function startLesson(i: number): void {
  const lesson = Content.tutorialLessons()[i];
  if (lesson) startGame(lesson.cfg, lesson);
}
export function startDaily(): void { startGame(Content.dailyConfig(utcDate())); }

export function startEndgame(index: number): void {
  const cfg = endgameConfig(index);
  if (!cfg) return;
  app.puzzleBand = Math.floor(index / BAND_SIZE);
  app.puzzlePage = Math.floor((index % BAND_SIZE) / PUZZLES_PER_PAGE);
  startGame(cfg);
}

export function startDailyPuzzle(date = utcDate()): void {
  if (date !== utcDate()) { leaveEndgame(); return; }
  const record = (platform.progress().dailyPuzzles[date] ??= { attempts: [], solved: false });
  if (record.solved || record.attempts.length >= DAILY_ATTEMPTS) return;
  const cfg = endgameConfig(dailyPuzzleIndex(date), date);
  if (!cfg) return;
  record.attempts.push(Date.now().toString(36) + "-" + Math.random().toString(36).slice(2));
  platform.persist();
  startGame(cfg);
}

function finishEndgame(solved: boolean): void {
  const g = game!;
  const cfg = g.cfg;
  const puzzle = cfg.endgame!;
  const score = g.sess.state.scores.slice();
  g.finished = true;
  if (solved) {
    const progress = platform.progress();
    if (puzzle.date) (progress.dailyPuzzles[puzzle.date] ??= { attempts: [], solved: false }).solved = true;
    else progress.puzzlesSolved[cfg.id] = true;
    platform.persist();
  }
  const attempts = puzzle.date ? platform.progress().dailyPuzzles[puzzle.date]?.attempts.length ?? 0 : 0;
  app.last = { cfg, lesson: null };
  app.results = {
    headline: solved ? "Puzzle solved" : "Puzzle missed",
    sub: () => puzzle.goal === "take"
      ? puzzleGoal(cfg) + " · " + T("Progress: {n} / {total}", { n: (score[0] ?? 0) - g.initialPoints, total: puzzle.target })
      : g.sess.state.players.map((p, i) => playerName(p) + " " + score[i]).join(" · "),
    won: solved, stars: null, breakdown: { components: [], total: 0, won: solved, boxes: 0 },
    canNext: solved && !puzzle.date && endgameConfig(puzzle.index + 1) !== null,
    canRetry: !puzzle.date || (!solved && puzzle.date === utcDate() && attempts < DAILY_ATTEMPTS),
    achievements: [], lb: null, posting: false, lesson: false, puzzle: true,
  };
  audio.play(solved ? "win" : "lose");
  announce(T(app.results.headline));
  showScreen("results");
}

export function leaveEndgame(): void { teardownGame(); showScreen("puzzles"); }
export function startPractice(): void {
  const preset = Content.PRACTICE[app.practicePreset] ?? Content.PRACTICE[0]!;
  startGame(Content.practiceConfig(preset.id, app.practiceAi, (Math.random() * 0xffffffff) >>> 0));
}

// ------------------------------------------------------------------ input
onAction((e) => {
  if (!e.pressed || ui.capturingKeys()) return;
  const a = e.action;
  const replay = game?.replay;
  if (replay && !app.screen) {
    if (a === "pause" || a === "cancel") leaveReplay();
    else if (a === "camera") render.resetCamera();
    else if (!ui.focused()) {
      if (a === "left") seekReplay(replay.index - 1);
      if (a === "right") seekReplay(replay.index + 1);
      if (a === "first") seekReplay(0);
      if (a === "last") seekReplay(replay.count);
    }
    return;
  }
  if (a === "pause") {
    if (frame().frame === app.openedFrame) return;
    if (app.screen) return; // Escape on a screen is its Back (screens.ts, ui.back())
    if (app.paused) resumeGame(); else pauseGame();
    return;
  }
  if (!running() || !isHumanTurn()) return;
  // While a widget has focus (Tab), arrows and Enter are the widgets'; else
  // they are the focus ring's, and the interface must not take them too.
  const widget = !!ui.focused();
  if (!widget && ["left", "right", "up", "down", "first", "last", "draw"].includes(a)) ui.setFocus(null);
  switch (a) {
    case "left": if (!widget) moveFocus(-1, 0); break;
    case "right": if (!widget) moveFocus(1, 0); break;
    case "up": if (!widget) moveFocus(0, -1); break;
    case "down": if (!widget) moveFocus(0, 1); break;
    case "first": case "last": {
      const legal = Rules.legalActions(game!.sess.state);
      if (legal.length) { setFocusEdge(a === "last" ? legal[legal.length - 1]! : legal[0]!); }
      break;
    }
    case "draw": if (!widget && app.focus) onPick(app.focus); break;
    case "cancel": app.armed = null; app.hoverSub = null; app.hintChoice = null; render.setPreview(null, null); break;
    case "undo": doUndo(); break;
    case "hint": doHint(); break;
    case "skip": doSkip(); break;
    case "camera": render.resetCamera(); break;
  }
});

// Scene taps pick an edge, and swiping from one dot to its neighbour draws it.
// Drags started off a dot orbit or pan. Suppress the mouse event some touch
// devices send after an actual touch.
type Dot = { r: number; c: number };
let down: { x: number; y: number; lastX: number; lastY: number; moved: boolean; dot: Dot | null } | null = null;
let pointer = { x: 0, y: 0 };
let lastTouch = -1e9;
const tapDist = (): number => 6 * frame().scale;
function edgeBetween(a: Dot, b: Dot | null): Edge | null {
  if (!b || Math.abs(a.r - b.r) + Math.abs(a.c - b.c) !== 1) return null;
  return { dir: a.r === b.r ? "h" : "v", r: Math.min(a.r, b.r), c: Math.min(a.c, b.c) };
}
function sceneDown(x: number, y: number, touch = false): void {
  down = interactiveSheet() && !ui.pointerOver() && render.inPlayfield(x, y)
    ? { x, y, lastX: x, lastY: y, moved: false, dot: touch && running() && isHumanTurn() ? render.pickDot(x, y) : null } : null;
}
function sceneMove(x: number, y: number): void {
  pointer = { x, y };
  if (down) {
    if (!down.moved && Math.hypot(x - down.x, y - down.y) > tapDist()) down.moved = true;
    if (down.moved) {
      if (down.dot) {
        onHover(edgeBetween(down.dot, render.pickDot(x, y)));
        return;
      }
      if (render.isLargeSheet()) render.panSheet(x - down.lastX, y - down.lastY);
      else render.setOrbit((x - down.x) / frame().scale, (y - down.y) / frame().scale);
      down.lastX = x;
      down.lastY = y;
      onHover(null);
      return;
    }
  }
  onHover(game && !ui.pointerOver() ? render.pick(x, y) : null);
}
function sceneUp(x: number, y: number): void {
  const d = down;
  down = null;
  if (!d || !game || ui.pointerOver() || !render.inPlayfield(x, y)) return;
  const e = d.moved ? d.dot && edgeBetween(d.dot, render.pickDot(x, y)) : render.pick(x, y);
  if (e) onPick(e);
}
onPointerButton((e) => {
  if (e.button !== 0 || now() - lastTouch < 0.6) return;
  if (e.pressed) sceneDown(e.x, e.y); else sceneUp(e.x, e.y);
});
onPointerMove((x, y) => { if (now() - lastTouch >= 0.6) sceneMove(x, y); });
onWheel((_x, y) => {
  if (!interactiveSheet() || !render.isLargeSheet() || !y || ui.pointerOver() || !render.inPlayfield(pointer.x, pointer.y)) return;
  render.zoomSheet(y < 0 ? 1.25 : 0.8);
  onHover(null);
});
onTouch((e) => {
  if (!e.primary) return;
  lastTouch = now();
  if (e.phase === "start") sceneDown(e.x, e.y, true);
  else if (e.phase === "move") { if (down) sceneMove(e.x, e.y); }
  else if (e.phase === "end") { sceneUp(e.x, e.y); onHover(null); }
  else down = null;
});

// ------------------------------------------------------------------ boot and lifecycle
let lookKey = "";
function applyLook(): void {
  const f = frame();
  const key = f.level;
  if (key === lookKey) return;
  lookKey = key;
  render.applyLook(lookFor(levelSettings(f.level)));
}
function applyPrefs(): void {
  const p = preferences();
  render.setReducedMotion(p.reducedMotion);
  applyPalette(p.highContrast, settings.colorPalette === "high-visibility");
}

onStart(() => {
  showCursor();
  setFixedRate(60);
  initStyles();
  platform.initPlatform();
  audio.loadSfx();
  applyPrefs();
  applyLook();
  loadArt();
  applyTheme();
  render.showDemo();
  showScreen("title");
});
onPreferencesChange(() => applyPrefs());
onLocaleChange(() => { if (game?.lesson) announce(objectiveText()); });
platform.onSettingsChange(() => { applyPrefs(); applyTheme(); });
platform.onProgressMerged(() => applyTheme());
onSessionEnded(() => { app.signedOut = true; toast(T("starhermit.signedOut")); });
onPlayerChange((p) => { if (p) app.signedOut = false; });
onSuspend(() => {
  // Backgrounding pauses the sheet; nothing is lost.
  if (running()) pauseGame();
  audio.setPaused(true);
  platform.flush();
});
onResume(() => { if (!app.paused && !app.screen) audio.setPaused(false); });
onQuit(() => platform.flush());

onFixedUpdate(() => {
  const g = game;
  if (!g || g.online || !running()) return;
  if (g.aiIn > 0 && --g.aiIn === 0) { g.aiIn = -1; runAi(); if (!game || game.finished) return; }
  if (--g.tickIn <= 0) {
    g.tickIn = TICK_STEPS;
    const res = Session.tick(g.sess, 250);
    if (res && res.ok) { handleEvents(res.events); render.animateEvents(res.events); afterStateChange(); return; }
    const limit = g.cfg.timeLimitSec;
    if (limit) {
      const remain = Math.max(0, limit * 1000 - g.sess.elapsedMs), sec = Math.ceil(remain / 1000);
      if (remain > 0 && remain <= 10000 && sec !== g.lastTickSecond) { g.lastTickSecond = sec; audio.play("tick"); }
    }
  }
});
/** The game's frame cap (host API 1.49 setTargetFps, set only on a change): 30 on phone levels
 * (levelIndex <= 3) under a finger, where steady 33 ms frames beat 33/50 ms jitter; none otherwise.
 * The title keeps the display rate: its scrim shows the live demo sheet. The engine sets the cap
 * aside while its menus are open, and the player's frame-rate limit still applies. */
let frameCap = -1;
function capFrames(): void {
  const cap = frame().levelIndex <= 3 && primaryPointer() === "coarse" ? 30 : 0;
  if (cap === frameCap) return;
  frameCap = cap;
  setTargetFps(cap || null);
}

let frameDt = 0;
onUpdate((dt) => {
  frameDt = dt;
  applyLook();
  capFrames();
  audio.update();
  const t0 = now();
  if (app.caption && t0 > app.caption.until) app.caption = null;
  if (app.hinted && t0 > app.hinted.until) app.hinted = null;
});
onRender(__l10nRender(() => {
  drawScreens();
  render.frame(frameDt);
}));

// localization-runtime:menu
import { installLanguageMenu as __installLanguageMenu } from "./l10n/menu.ts";
__installLanguageMenu(false);
