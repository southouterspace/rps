// client/store/gameStore.ts

import { createStore } from "zustand/vanilla";
import type { GameState, ScreenName } from "../../shared/types/game";
import { INITIAL_GAME_STATE } from "../../shared/types/game";

interface GameActions {
  setConnected: (playerId: string, sessionId: string) => void;
  setDisconnected: () => void;
  setPlayerName: (name: string) => void;
  setRoom: (roomCode: string, isHost: boolean, isPlayer: boolean) => void;
  leaveRoom: () => void;
  setScreen: (screen: ScreenName) => void;
  reset: () => void;
}

export type GameStore = GameState & GameActions;

export const gameStore = createStore<GameStore>((set) => ({
  ...INITIAL_GAME_STATE,

  setConnected: (playerId, sessionId) =>
    set({
      playerId,
      sessionId,
      isConnected: true,
    }),

  setDisconnected: () => set({ isConnected: false }),

  setPlayerName: (playerName) => set({ playerName }),

  setRoom: (roomCode, isHost, isPlayer) =>
    set({
      roomCode,
      isHost,
      isPlayer,
    }),

  leaveRoom: () =>
    set({
      roomCode: null,
      isHost: false,
      isPlayer: false,
    }),

  setScreen: (currentScreen) => set({ currentScreen }),

  reset: () => set(INITIAL_GAME_STATE),
}));

// Subscribe helper for vanilla JS
export function subscribeToStore<T>(
  selector: (state: GameStore) => T,
  callback: (value: T) => void
): () => void {
  let currentValue = selector(gameStore.getState());
  callback(currentValue);

  return gameStore.subscribe((state) => {
    const newValue = selector(state);
    if (newValue !== currentValue) {
      currentValue = newValue;
      callback(newValue);
    }
  });
}
