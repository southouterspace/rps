// server/types.ts

import type { ServerWebSocket } from "bun";
import type { Move, RoomSettings } from "../shared/types/messages";

export interface Client {
  ws: ServerWebSocket<WebSocketData>;
  name: string | null;
  roomCode: string | null;
  sessionId: string;
}

export interface Session {
  playerId: string;
  name: string | null;
  roomCode: string | null;
  disconnectedAt: number | null;
}

export interface Room {
  roomCode: string;
  hostId: string;
  players: string[];
  watchers: string[];
  settings: RoomSettings;
  scores: Record<string, number>;
  currentMoves: Record<string, Move>;
  currentRound: number;
  gameStarted: boolean;
  matchWinner: string | null;
  shotClockTimer: ReturnType<typeof setTimeout> | null;
  isPublic: boolean;
  readyPlayers: Set<string>;
  pendingInvitations: Map<string, number>; // targetPlayerId -> timestamp
  // Timeout system
  timeoutsUsed: Record<string, boolean>; // playerId -> whether timeout has been used
  activeTimeout: {
    playerId: string;
    endsAt: number; // timestamp when timeout ends
    timer: ReturnType<typeof setTimeout> | null;
  } | null;
}

export interface WebSocketData {
  playerId: string;
}

export const RECONNECT_GRACE_PERIOD = 2 * 60 * 1000; // 2 minutes
