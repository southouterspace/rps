// shared/types/game.ts

import type { Move, RoomSettings, Player } from './messages';

export interface GameState {
  // Connection
  playerId: string | null;
  sessionId: string | null;
  playerName: string | null;
  isConnected: boolean;

  // Room
  roomCode: string | null;
  isHost: boolean;
  isPlayer: boolean;

  // Current screen
  currentScreen: ScreenName;

  // Game state (when in game)
  currentRound: number;
  scores: Record<string, number>;
  myMove: Move | null;

  // Move stats (for display)
  moveStats: {
    rock: number;
    paper: number;
    scissors: number;
  };
}

export type ScreenName =
  | 'reconnecting'
  | 'name'
  | 'menu'
  | 'lobbyList'
  | 'create'
  | 'join'
  | 'soloSetup'
  | 'lobby'
  | 'game'
  | 'solo'
  | 'tournamentEnd'
  | 'soloEnd'
  | 'records';

export interface SoloGameState {
  round: number;
  playerScore: number;
  computerScore: number;
  winsNeeded: number;
  shotClock: number;
  isActive: boolean;
}

export const INITIAL_GAME_STATE: GameState = {
  playerId: null,
  sessionId: null,
  playerName: null,
  isConnected: false,
  roomCode: null,
  isHost: false,
  isPlayer: false,
  currentScreen: 'name',
  currentRound: 1,
  scores: {},
  myMove: null,
  moveStats: { rock: 0, paper: 0, scissors: 0 },
};
