// client/index.ts

import type { Move } from "../shared/types/messages";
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
import { showForfeitModal } from "./modal";
import { connect, onMessage, send } from "./socket";
import { gameStore } from "./store/game-store";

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

  // ============ Initialize Win Condition Sliders ============

  // Helper to update slider display value
  const updateSliderDisplay = (sliderId: string, displayId: string): void => {
    const slider = getElementById<HTMLInputElement>(sliderId);
    const display = getElementById(displayId);
    if (slider && display) {
      display.textContent = slider.value;
    }
  };

  // Create Room slider
  getElementById("first-to")?.addEventListener("input", () => {
    updateSliderDisplay("first-to", "first-to-value");
  });

  // Solo Setup slider
  getElementById("solo-first-to")?.addEventListener("input", () => {
    updateSliderDisplay("solo-first-to", "solo-first-to-value");
  });

  // Lobby slider (with onChange handler to update server)
  getElementById("lobby-first-to")?.addEventListener("input", () => {
    updateSliderDisplay("lobby-first-to", "lobby-first-to-value");
  });
  getElementById("lobby-first-to")?.addEventListener("change", () => {
    const winsNeeded = Number.parseInt(
      getElementById<HTMLInputElement>("lobby-first-to")?.value || "5",
      10
    );
    const bestOf = winsNeeded * 2 - 1;
    const shotClock = Number.parseInt(
      getElementById<HTMLInputElement>("lobby-shot-clock")?.value || "30",
      10
    );
    send({ type: "updateRoomSettings", bestOf, shotClock });
  });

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

  // Create room button (in lobby list)
  getElementById("btn-create-room")?.addEventListener("click", () => {
    showScreen("create");
  });

  // Join room
  getElementById("btn-join-private")?.addEventListener("click", () => {
    showScreen("join");
  });

  getElementById("btn-edit-name")?.addEventListener("click", () => {
    const state = gameStore.getState();
    const nameInput = getElementById<HTMLInputElement>("player-name");
    if (nameInput) {
      nameInput.value = state.playerName || "";
    }
    showScreen("name");
  });

  // ============ Create Room ============

  getElementById("btn-confirm-create")?.addEventListener("click", () => {
    const winsNeeded = Number.parseInt(
      getElementById<HTMLInputElement>("first-to")?.value || "5",
      10
    );
    const bestOf = winsNeeded * 2 - 1;
    const shotClock = Number.parseInt(
      getElementById<HTMLInputElement>("shot-clock")?.value || "30",
      10
    );
    const isPrivate =
      getElementById<HTMLInputElement>("room-private")?.checked ?? false;
    const isPublic = !isPrivate;

    send({
      type: "createRoom",
      isPublic,
      bestOf,
      winsNeeded,
      shotClock,
    });
  });

  getElementById("btn-back-create")?.addEventListener("click", () =>
    showScreen("lobbyList")
  );

  // ============ Join Room (OTP-style input) ============

  const roomCodeInputs =
    document.querySelectorAll<HTMLInputElement>(".room-code-char");

  const getRoomCode = (): string => {
    let code = "";
    for (const input of roomCodeInputs) {
      code += input.value;
    }
    return code.toUpperCase();
  };

  const clearRoomCodeInputs = (): void => {
    for (const input of roomCodeInputs) {
      input.value = "";
    }
    roomCodeInputs[0]?.focus();
  };

  const submitJoinRoom = (): void => {
    const roomCode = getRoomCode();
    if (roomCode.length === 6) {
      send({ type: "joinRoom", roomCode, asPlayer: true });
    }
  };

  for (const input of roomCodeInputs) {
    const index = Number.parseInt(input.dataset.index || "0", 10);

    input.addEventListener("input", () => {
      const value = input.value.toUpperCase();
      input.value = value;

      if (value && index < 5) {
        roomCodeInputs[index + 1]?.focus();
      } else if (value && index === 5) {
        submitJoinRoom();
      }
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !input.value && index > 0) {
        roomCodeInputs[index - 1]?.focus();
      }
    });

    input.addEventListener("paste", (e) => {
      e.preventDefault();
      const pasteData =
        e.clipboardData?.getData("text").toUpperCase().slice(0, 6) || "";
      for (let i = 0; i < pasteData.length && i < 6; i++) {
        roomCodeInputs[i].value = pasteData[i];
      }
      if (pasteData.length >= 6) {
        submitJoinRoom();
      } else {
        roomCodeInputs[Math.min(pasteData.length, 5)]?.focus();
      }
    });
  }

  getElementById("btn-confirm-join")?.addEventListener("click", submitJoinRoom);

  getElementById("btn-back-join")?.addEventListener("click", () =>
    showScreen("lobbyList")
  );

  // Export clear function for error handling
  (
    window as unknown as { clearRoomCodeInputs: () => void }
  ).clearRoomCodeInputs = clearRoomCodeInputs;

  // ============ Solo Setup ============

  getElementById("btn-start-solo")?.addEventListener("click", startSoloGame);
  getElementById("btn-back-solo")?.addEventListener("click", () =>
    showScreen("menu")
  );

  // ============ Lobby ============

  getElementById("btn-leave-room")?.addEventListener("click", () => {
    send({ type: "leaveRoom" });
  });

  // Shot clock change handler (host only)
  getElementById("lobby-shot-clock")?.addEventListener("change", (e) => {
    const shotClock = Number.parseInt((e.target as HTMLInputElement).value, 10);
    const winsNeeded = Number.parseInt(
      getElementById<HTMLInputElement>("lobby-first-to")?.value || "5",
      10
    );
    const bestOf = winsNeeded * 2 - 1;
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
    showForfeitModal(() => send({ type: "forfeitGame" }));
  });

  // ============ Timeout Button ============

  getElementById("btn-timeout")?.addEventListener("click", () => {
    send({ type: "callTimeout" });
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

  // ============ Match End ============

  // Dismiss results -> go back to room
  getElementById("btn-dismiss-results")?.addEventListener("click", () => {
    send({ type: "returnToLobby" });
  });

  // Play button in lobby (ready up system)
  getElementById("btn-lobby-play")?.addEventListener("click", () => {
    send({ type: "readyToPlay" });
  });

  // Play button for watchers to request joining as player
  getElementById("btn-watcher-play")?.addEventListener("click", () => {
    send({ type: "requestToPlay" });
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
