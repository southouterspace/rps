// client/index.ts

import type { Move } from "../shared/types";
import {
  clearRecords,
  handleServerMessage,
  nextSoloRound,
  playSoloRound,
  quitSoloGame,
  showRecords,
  showScreen,
  startSoloGame,
  toggleOnlinePanel,
} from "./handlers";
import { connect, onMessage, send } from "./socket";
import { gameStore } from "./store";

function getElementById<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

// Initialize on DOM ready
document.addEventListener("DOMContentLoaded", () => {
  // Check if we might be reconnecting - show reconnecting screen early to avoid flash
  const storedSessionId = localStorage.getItem("rps-session-id");
  if (storedSessionId) {
    showScreen("reconnecting");
  }

  // Pre-fill saved name if exists
  const savedName = localStorage.getItem("rps-player-name");
  const playerNameInput = getElementById<HTMLInputElement>("player-name");
  if (savedName && playerNameInput) {
    playerNameInput.value = savedName;
  }

  // Set up message handler
  onMessage(handleServerMessage);

  // Connect to server
  connect();

  // ============ Online Users Panel ============

  getElementById("online-users-toggle")?.addEventListener(
    "click",
    toggleOnlinePanel
  );
  getElementById("btn-close-online")?.addEventListener("click", () => {
    getElementById("online-users-panel")?.classList.add("hidden");
  });

  // ============ Name Entry ============

  getElementById("btn-set-name")?.addEventListener("click", () => {
    const nameInput = getElementById<HTMLInputElement>("player-name");
    const name = nameInput?.value.trim();
    if (name) {
      send({ type: "setName", name });
    }
  });

  getElementById("player-name")?.addEventListener("keypress", (e) => {
    if ((e as KeyboardEvent).key === "Enter") {
      getElementById("btn-set-name")?.click();
    }
  });

  // ============ Menu Buttons ============

  // Multiplayer button -> Lobby List
  getElementById("btn-multiplayer")?.addEventListener("click", () => {
    showScreen("lobbyList");
    send({ type: "getPublicRooms" });
  });

  getElementById("btn-solo-game")?.addEventListener("click", () =>
    showScreen("soloSetup")
  );
  getElementById("btn-view-records")?.addEventListener("click", showRecords);

  // ============ Lobby List ============

  // Back from lobby list
  getElementById("btn-back-lobby")?.addEventListener("click", () => {
    showScreen("menu");
  });

  // Create room button (in lobby list)
  getElementById("btn-create-room")?.addEventListener("click", () => {
    showScreen("create");
  });

  // Join private room
  getElementById("btn-join-private")?.addEventListener("click", () => {
    showScreen("join");
  });

  getElementById("btn-edit-name")?.addEventListener("click", () => {
    const state = gameStore.getState();
    const playerNameInput = getElementById<HTMLInputElement>("player-name");
    if (playerNameInput) {
      playerNameInput.value = state.playerName || "";
    }
    showScreen("name");
  });

  // ============ Create Room ============

  getElementById("btn-confirm-create")?.addEventListener("click", () => {
    const bestOf = Number.parseInt(
      (getElementById("best-of") as HTMLSelectElement)?.value || "7",
      10
    );
    const shotClock = Number.parseInt(
      (getElementById("shot-clock") as HTMLInputElement)?.value || "30",
      10
    );
    const visibility = (getElementById("room-visibility") as HTMLSelectElement)
      ?.value;
    const isPublic = visibility === "public";

    send({
      type: "createRoom",
      isPublic,
      bestOf,
      winsNeeded: Math.ceil(bestOf / 2),
      shotClock,
    });
  });

  getElementById("btn-back-create")?.addEventListener("click", () =>
    showScreen("lobbyList")
  );

  // ============ Join Room ============

  getElementById("btn-confirm-join")?.addEventListener("click", () => {
    const roomCodeInput = getElementById<HTMLInputElement>("room-code-input");
    const roomCode = roomCodeInput?.value.trim().toUpperCase();
    if (roomCode) {
      send({ type: "joinRoom", roomCode });
    }
  });

  getElementById("btn-back-join")?.addEventListener("click", () =>
    showScreen("lobbyList")
  );

  // ============ Solo Setup ============

  getElementById("btn-start-solo")?.addEventListener("click", startSoloGame);
  getElementById("btn-back-solo")?.addEventListener("click", () =>
    showScreen("menu")
  );

  // ============ Lobby ============

  getElementById("btn-start-game")?.addEventListener("click", () => {
    send({ type: "startGame" });
  });

  getElementById("btn-leave-room")?.addEventListener("click", () => {
    send({ type: "leaveRoom" });
  });

  // Room settings change handlers (host only)
  getElementById("lobby-best-of")?.addEventListener("change", (e) => {
    const bestOf = Number.parseInt((e.target as HTMLSelectElement).value, 10);
    const shotClock = Number.parseInt(
      (getElementById("lobby-shot-clock") as HTMLInputElement)?.value || "30",
      10
    );
    send({ type: "updateRoomSettings", bestOf, shotClock });
  });

  getElementById("lobby-shot-clock")?.addEventListener("change", (e) => {
    const shotClock = Number.parseInt((e.target as HTMLInputElement).value, 10);
    const bestOf = Number.parseInt(
      (getElementById("lobby-best-of") as HTMLSelectElement)?.value || "7",
      10
    );
    send({ type: "updateRoomSettings", bestOf, shotClock });
  });

  // ============ Game Moves (Multiplayer) ============

  for (const btn of document.querySelectorAll(".move-btn")) {
    btn.addEventListener("click", () => {
      const move = (btn as HTMLButtonElement).dataset.move as Move;
      for (const b of document.querySelectorAll(".move-btn")) {
        b.classList.remove("selected");
      }
      btn.classList.add("selected");
      send({ type: "makeMove", move });
    });
  }

  // ============ Forfeit Button ============

  getElementById("btn-forfeit")?.addEventListener("click", () => {
    if (confirm("Forfeit game? Opponent will win the tournament.")) {
      send({ type: "forfeitGame" });
    }
  });

  // ============ Solo Moves ============

  for (const btn of document.querySelectorAll(".solo-move-btn")) {
    btn.addEventListener("click", () => {
      const move = (btn as HTMLButtonElement).dataset.move as Move;
      for (const b of document.querySelectorAll(".solo-move-btn")) {
        b.classList.remove("selected");
      }
      btn.classList.add("selected");
      playSoloRound(move);
    });
  }

  getElementById("btn-solo-next")?.addEventListener("click", nextSoloRound);
  getElementById("btn-solo-quit")?.addEventListener("click", quitSoloGame);

  // ============ Tournament End ============

  // Dismiss results -> go back to room
  getElementById("btn-dismiss-results")?.addEventListener("click", () => {
    send({ type: "returnToLobby" });
  });

  // Play again in lobby
  getElementById("btn-lobby-play-again")?.addEventListener("click", () => {
    send({ type: "readyToPlay" });
  });

  // ============ Solo End ============

  getElementById("btn-solo-play-again")?.addEventListener("click", () => {
    showScreen("soloSetup");
  });

  getElementById("btn-solo-menu")?.addEventListener("click", () =>
    showScreen("menu")
  );

  // ============ Records ============

  getElementById("btn-clear-records")?.addEventListener("click", clearRecords);
  getElementById("btn-back-records")?.addEventListener("click", () =>
    showScreen("menu")
  );
});
