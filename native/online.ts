import { connectGame, gameInfo, leaderboards, player, rooms, serverNow, sessions,
  type GameSocket, type LeaderboardEntry, type Room, type RoomSocket, type Session } from "starhermit:platform";
import type { Edge, State } from "./classic.ts";

export const SHEETS = [
  { key: "small", label: "3×3" }, { key: "standard", label: "4×4" }, { key: "wide", label: "5×6" },
] as const;

export interface Standing {
  id: string; name: string; rating: number; season: number; weekly: number; total: number;
}

export interface SheetView {
  type: "sheet"; board: State; deadline: number; forfeited: number[]; players: Standing[]; commands: unknown[] | null;
}

export const lobby = {
  room: null as Room | null,
  games: [] as Session[],
  busy: false,
  status: "",
  seats: 2,
  size: 1,
  code: "",
  rating: null as number | null,
  record: null as { standing: Standing; month: string } | null,
  weekly: [] as LeaderboardEntry[],
  allTime: [] as LeaderboardEntry[],
  board: "weekly" as "weekly" | "allTime",
};
let generation = 0;
let roomSocket: RoomSocket | null = null;
let rosterTimer: ReturnType<typeof setInterval> | null = null;
let matchSocket: GameSocket | null = null;
let openSheet: ((id: string) => void) | null = null;
let matchPending = false;

function attachRoom(room: Room): void {
  if (room.status === "closed") { detachRoom(); return; }
  detachRoom();
  lobby.room = room;
  if (room.gameSessionId) { openSheet?.(room.gameSessionId); return; }
  roomSocket = rooms.connect(room.id);
  const socket = roomSocket;
  const update = (updated: Room | null): void => {
    if (roomSocket !== socket) return;
    if (!updated || updated.status === "closed") { detachRoom(); return; }
    lobby.room = updated;
    if (updated.gameSessionId) openSheet?.(updated.gameSessionId);
  };
  socket.on("roster", update);
  rosterTimer = setInterval(() => { void rooms.get(room.id).then(update).catch(() => {}); }, 2500);
}

function detachRoom(): void {
  const socket = roomSocket;
  roomSocket = null;
  if (rosterTimer !== null) clearInterval(rosterTimer);
  rosterTimer = null;
  socket?.close();
  lobby.room = null;
}

export function closeLobby(): void {
  generation++;
  openSheet = null;
  lobby.busy = false;
  detachRoom();
}

export function enterLobby(open: (id: string) => void): void {
  closeLobby();
  openSheet = open;
  lobby.status = "";
  const token = generation;
  const account = player();
  if (account) {
    void rooms.mine().then((room) => {
      if (token === generation && !lobby.busy && room && room.status !== "playing") attachRoom(room);
    }).catch(() => {});
    void sessions.list().then((games) => {
      if (token === generation) lobby.games = games.filter((game) => game.status === "active" && game.players.length > 1);
    }).catch(() => {});
    void gameInfo().then(({ me }) => {
      if (token === generation && lobby.record?.standing.id !== account.userId) lobby.rating = me?.elo ?? null;
    }).catch(() => {});
    if (lobby.record?.standing.id !== account.userId || lobby.record.month !== utcMonth()) void fetchStanding(token, account.userId);
  } else lobby.rating = null;
  void loadPoints();
}

async function fetchStanding(token: number, userId: string): Promise<void> {
  try {
    const id = await sessions.practice();
    if (token !== generation) return;
    const socket = connectGame(id);
    const timeout = setTimeout(() => socket.close(), 15000);
    socket.on("open", () => socket.sendCommand({ type: "standing" }));
    socket.on("stopped", () => clearTimeout(timeout));
    socket.on("game", (data) => {
      if (!data || typeof data !== "object" || Array.isArray(data) || data.type !== "standing") return;
      if (token === generation && player()?.userId === userId) {
        const standing = { ...(data as unknown as Standing), id: userId, name: "" };
        lobby.record = { standing, month: utcMonth() };
        lobby.rating = standing.rating;
      }
      socket.close();
    });
  } catch { /* existing rating remains visible if the game server is starting */ }
}

export async function loadPoints(): Promise<void> {
  const token = generation;
  try {
    const boards = await leaderboards.list();
    const rows = await Promise.all(["weekly-points", "all-time-points"].map(async (key) => {
      const board = boards.find((entry) => entry.key === key);
      return board ? (await leaderboards.entries(board.id, { pageSize: 20 })).items : [];
    }));
    if (token === generation) {
      lobby.weekly = rows[0] ?? [];
      lobby.allTime = rows[1] ?? [];
    }
  } catch { /* the scores may be unavailable while offline */ }
}

async function action(run: () => Promise<Room | void>): Promise<void> {
  if (lobby.busy || !openSheet) return;
  const token = generation;
  lobby.busy = true;
  lobby.status = "";
  try {
    const room = await run();
    if (room && token === generation) attachRoom(room);
  } catch {
    if (token === generation) lobby.status = "Could not open the room. Check the code or try again.";
  } finally {
    if (token === generation) lobby.busy = false;
  }
}

export function createRoom(): void {
  void action(() => rooms.create({
    teamCount: 1, seatsPerTeam: lobby.seats, isVisible: false, backfillAiPlayers: false,
    joinInProgress: false, metadata: { sheet: SHEETS[lobby.size]!.key },
  }));
}

export function joinRoom(): void {
  const code = lobby.code.trim();
  if (code) void action(() => rooms.joinByCode(code));
}

export function launchRoom(): void {
  const room = lobby.room;
  if (room?.participants.length && room.participants.length === room.seatsPerTeam) void action(() => rooms.start(room.id));
}

export function leaveRoom(): void {
  const room = lobby.room;
  if (!room) return;
  void action(async () => { await rooms.leave(room.id); detachRoom(); });
}

export function reconnectSheet(id: string): void { openSheet?.(id); }

export function disconnectMatch(): void {
  const socket = matchSocket;
  matchSocket = null;
  matchPending = false;
  socket?.close();
}

export function openMatch(id: string, receive: (view: SheetView) => void, notice: (key: string) => void): void {
  disconnectMatch();
  const socket = connectGame(id);
  matchSocket = socket;
  socket.on("open", () => socket.sendCommand({ type: "sync" }));
  socket.on("disconnected", () => {
    if (matchSocket !== socket) return;
    matchPending = false;
    notice("Reconnecting…");
  });
  socket.on("stopped", (reason) => {
    if (matchSocket !== socket) return;
    matchPending = false;
    if (reason !== "closed") notice("The live connection closed.");
  });
  socket.on("error", () => {
    if (matchSocket !== socket) return;
    matchPending = false;
    notice("Move unavailable. Try again.");
  });
  socket.on("game", (data) => {
    if (matchSocket !== socket || !data || typeof data !== "object" || Array.isArray(data) || data.type !== "sheet") return;
    matchPending = false;
    const view = data as unknown as SheetView;
    const standing = view.players.find((entry) => entry.id === player()?.userId);
    if (standing) {
      lobby.rating = standing.rating;
      lobby.record = { standing, month: utcMonth() };
    }
    receive(view);
  });
}

function command(data: { type: "draw"; dir: string; r: number; c: number; turn: number } | { type: "resign" }): boolean {
  if (matchPending || matchSocket?.state !== "open") return false;
  return matchPending = matchSocket.sendCommand(data);
}

export function drawEdge(edge: Edge, turn: number): boolean { return command({ type: "draw", ...edge, turn }); }
export function resign(): boolean { return command({ type: "resign" }); }
export const matchReady = (): boolean => matchSocket?.state === "open";
export const millisLeft = (deadline: number): number => Math.max(0, deadline - (serverNow() ?? Date.now()));
export const utcMonth = (): string => new Date(serverNow() ?? Date.now()).toISOString().slice(0, 7);

export function rankName(rating: number): string {
  const ranks = ["Bronze", "Silver", "Gold", "Platinum", "Diamond", "Master", "Grandmaster"];
  return ranks[Math.max(0, Math.min(ranks.length - 1, Math.floor((rating - 1100) / 150)))]!;
}
