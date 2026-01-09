// client/handlers.ts

import { determineWinner, getRandomMove } from "../shared/logic/game";
import type { ScreenName } from "../shared/types/game";
import type {
  Move,
  OnlineUser,
  PublicRoomInfo,
  RoomSettings,
  RoomState,
  ServerMessage,
} from "../shared/types/messages";
import { showConfirmModal, showErrorModal, showInfoModal } from "./modal";
import { send } from "./socket";
import { gameStore } from "./store/game-store";

// ============ Local State (for solo game and timers) ============

let soloGame: {
  round: number;
  playerScore: number;
  computerScore: number;
  winsNeeded: number;
  shotClock: number;
  shotClockTimer: ReturnType<typeof setTimeout> | null;
  shotClockInterval: ReturnType<typeof setInterval> | null;
} | null = null;

let shotClockInterval: ReturnType<typeof setInterval> | null = null;
let moveStats = { rock: 0, paper: 0, scissors: 0 };

// Timeout state tracking (using object to prevent linter from converting to const)
const timeoutState = {
  active: false,
  interval: null as ReturnType<typeof setInterval> | null,
};

// Track pending invitations we've sent (as host) - targetId -> true
const pendingInvitations: Map<string, boolean> = new Map();

// Track received invitations - roomCode -> { fromId, fromName, settings }
const receivedInvitations: Map<
  string,
  { fromId: string; fromName: string; settings: RoomSettings }
> = new Map();

// ============ Screen References ============

const screens: Record<ScreenName, HTMLElement | null> = {
  reconnecting: null,
  name: null,
  menu: null,
  lobbyList: null,
  create: null,
  join: null,
  soloSetup: null,
  lobby: null,
  game: null,
  solo: null,
  matchEnd: null,
  soloEnd: null,
  records: null,
};

function initScreens(): void {
  screens.reconnecting = document.getElementById("screen-reconnecting");
  screens.name = document.getElementById("screen-name");
  screens.menu = document.getElementById("screen-menu");
  screens.lobbyList = document.getElementById("screen-lobby-list");
  screens.create = document.getElementById("screen-create");
  screens.join = document.getElementById("screen-join");
  screens.soloSetup = document.getElementById("screen-solo-setup");
  screens.lobby = document.getElementById("screen-lobby");
  screens.game = document.getElementById("screen-game");
  screens.solo = document.getElementById("screen-solo");
  screens.matchEnd = document.getElementById("screen-match-end");
  screens.soloEnd = document.getElementById("screen-solo-end");
  screens.records = document.getElementById("screen-records");
}

// ============ Utility Functions ============

export function showScreen(screenName: ScreenName): void {
  if (!screens.name) {
    initScreens();
  }

  for (const s of Object.values(screens)) {
    if (s) {
      s.classList.remove("active");
    }
  }

  const screen = screens[screenName];
  if (screen) {
    screen.classList.add("active");
  }

  // Show game log only during multiplayer game
  const gameLog = document.getElementById("game-log");
  if (gameLog) {
    gameLog.classList.toggle("hidden", screenName !== "game");
  }

  gameStore.getState().setScreen(screenName);
}

export function log(message: string, type = ""): void {
  const logContent = document.getElementById("log-content");
  if (!logContent) {
    return;
  }

  const entry = document.createElement("div");
  entry.className = `log-entry ${type}`;
  entry.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
  logContent.insertBefore(entry, logContent.firstChild);
}

function clearGameLog(): void {
  const logContent = document.getElementById("log-content");
  if (logContent) {
    clearElement(logContent);
  }
}

function clearElement(element: HTMLElement): void {
  while (element.firstChild) {
    element.removeChild(element.firstChild);
  }
}

function getElementById<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

// ============ Move Stats ============

function resetMoveStats(prefix: string): void {
  moveStats = { rock: 0, paper: 0, scissors: 0 };
  updateMoveStatsDisplay(prefix);
}

function updateMoveStatsDisplay(prefix: string): void {
  const rockEl = getElementById(`${prefix}-rock-wins`);
  const paperEl = getElementById(`${prefix}-paper-wins`);
  const scissorsEl = getElementById(`${prefix}-scissors-wins`);

  if (rockEl) {
    rockEl.textContent = String(moveStats.rock);
  }
  if (paperEl) {
    paperEl.textContent = String(moveStats.paper);
  }
  if (scissorsEl) {
    scissorsEl.textContent = String(moveStats.scissors);
  }
}

function recordMoveWin(winningMove: Move, prefix: string): void {
  if (winningMove && Object.hasOwn(moveStats, winningMove)) {
    moveStats[winningMove]++;
    updateMoveStatsDisplay(prefix);
  }
}

// ============ Records (localStorage) ============

interface MultiplayerRecord {
  won: boolean;
  opponent: string;
  myScore: number;
  opponentScore: number;
  date: string;
}

interface SoloRecord {
  won: boolean;
  myScore: number;
  computerScore: number;
  date: string;
}

interface RecordsData {
  multiplayer: MultiplayerRecord[];
  solo: SoloRecord[];
}

function getRecords(): RecordsData {
  const records = localStorage.getItem("rps-records");
  return records ? JSON.parse(records) : { multiplayer: [], solo: [] };
}

function saveMultiplayerRecord(data: Omit<MultiplayerRecord, "date">): void {
  const records = getRecords();
  records.multiplayer.unshift({
    ...data,
    date: new Date().toISOString(),
  });
  // Keep only last 50 records
  records.multiplayer = records.multiplayer.slice(0, 50);
  localStorage.setItem("rps-records", JSON.stringify(records));
}

function saveSoloRecord(data: Omit<SoloRecord, "date">): void {
  const records = getRecords();
  records.solo.unshift({
    ...data,
    date: new Date().toISOString(),
  });
  // Keep only last 50 records
  records.solo = records.solo.slice(0, 50);
  localStorage.setItem("rps-records", JSON.stringify(records));
}

// ============ Online Users ============

function createPendingInvitationElements(userId: string): {
  pendingSpan: HTMLSpanElement;
  cancelBtn: HTMLButtonElement;
} {
  const pendingSpan = document.createElement("span");
  pendingSpan.className = "invitation-pending";
  pendingSpan.textContent = "Invited";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "cancel-invite-btn";
  cancelBtn.textContent = "Cancel";
  cancelBtn.dataset.targetId = userId;
  cancelBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    cancelInvitation(userId);
  });

  return { pendingSpan, cancelBtn };
}

function createInviteButton(userId: string): HTMLButtonElement {
  const inviteBtn = document.createElement("button");
  inviteBtn.className = "invite-btn";
  inviteBtn.textContent = "Invite";
  inviteBtn.dataset.targetId = userId;
  inviteBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    invitePlayer(userId);
    closeOnlinePanel();
  });
  return inviteBtn;
}

function createUserListItem(
  user: OnlineUser,
  state: ReturnType<typeof gameStore.getState>,
  canInvite: boolean
): HTMLLIElement {
  const li = document.createElement("li");
  const textSpan = document.createElement("span");
  textSpan.textContent = user.name;
  li.appendChild(textSpan);

  if (user.id === state.playerId) {
    li.classList.add("is-you");
  }
  if (user.inRoom) {
    li.classList.add("in-game");
  }

  const shouldShowInvite =
    canInvite && user.id !== state.playerId && !user.inRoom;

  if (shouldShowInvite) {
    if (pendingInvitations.has(user.id)) {
      const { pendingSpan, cancelBtn } = createPendingInvitationElements(
        user.id
      );
      li.appendChild(pendingSpan);
      li.appendChild(cancelBtn);
    } else {
      li.appendChild(createInviteButton(user.id));
    }
  }

  if (user.pendingInvitation && user.pendingInvitation !== state.roomCode) {
    li.classList.add("has-pending-invite");
  }

  return li;
}

function updateOnlineUsers(users: OnlineUser[], _count: number): void {
  const state = gameStore.getState();

  const otherPlayersCount = users.filter((u) => u.id !== state.playerId).length;
  const countEl = getElementById("online-count");
  if (countEl) {
    countEl.textContent = String(otherPlayersCount);
  }

  const list = getElementById("online-users-list");
  if (!list) {
    return;
  }

  clearElement(list);

  const canInvite = !state.roomCode || !!(state.isHost && state.roomCode);

  if (users.length === 0) {
    const li = document.createElement("li");
    li.style.color = "#666";
    li.textContent = "No players online";
    list.appendChild(li);
    return;
  }

  for (const user of users) {
    list.appendChild(createUserListItem(user, state, canInvite));
  }
}

// Invite a player to our room
export function invitePlayer(targetId: string): void {
  send({ type: "invitePlayer", targetId });
}

// Cancel a pending invitation
export function cancelInvitation(targetId: string): void {
  send({ type: "cancelInvitation", targetId });
}

// Accept an invitation
export function acceptInvitation(roomCode: string, fromId: string): void {
  send({ type: "acceptInvitation", roomCode, fromId });
  receivedInvitations.delete(roomCode);
  hideInvitationModal();
}

// Decline an invitation
export function declineInvitation(roomCode: string, fromId: string): void {
  send({ type: "declineInvitation", roomCode, fromId });
  receivedInvitations.delete(roomCode);
  hideInvitationModal();
}

// Show the invitation modal
function showInvitationModal(
  fromName: string,
  roomCode: string,
  fromId: string,
  settings: RoomSettings
): void {
  const modal = getElementById("invitation-modal");
  const fromNameEl = getElementById("invitation-from-name");
  const settingsEl = getElementById("invitation-settings");
  const acceptBtn = getElementById("btn-accept-invitation");
  const declineBtn = getElementById("btn-decline-invitation");

  if (!(modal && fromNameEl && settingsEl)) {
    return;
  }

  fromNameEl.textContent = fromName;
  settingsEl.textContent = `First to ${settings.winsNeeded} | Shot Clock: ${settings.shotClock > 0 ? `${settings.shotClock}s` : "Disabled"}`;

  // Set up button handlers with the correct room/from info
  if (acceptBtn) {
    acceptBtn.onclick = () => acceptInvitation(roomCode, fromId);
  }
  if (declineBtn) {
    declineBtn.onclick = () => declineInvitation(roomCode, fromId);
  }

  modal.classList.remove("hidden");
}

// Hide the invitation modal
function hideInvitationModal(): void {
  const modal = getElementById("invitation-modal");
  if (modal) {
    modal.classList.add("hidden");
  }
}

export function toggleOnlinePanel(): void {
  const panel = getElementById("online-users-panel");
  if (!panel) {
    return;
  }

  panel.classList.toggle("hidden");
  if (!panel.classList.contains("hidden")) {
    send({ type: "getOnlineUsers" });
  }
}

function closeOnlinePanel(): void {
  const panel = getElementById("online-users-panel");
  if (panel) {
    panel.classList.add("hidden");
  }
}

export function updatePublicRooms(rooms: PublicRoomInfo[]): void {
  const listEl = getElementById("public-rooms-list");

  if (!listEl) {
    return;
  }

  clearElement(listEl);

  for (const room of rooms) {
    const roomDiv = document.createElement("div");
    roomDiv.className = "room-item";

    const infoDiv = document.createElement("div");
    infoDiv.className = "room-info-text";

    const hostNameEl = document.createElement("strong");
    hostNameEl.textContent = `${room.hostName}'s Room`;
    infoDiv.appendChild(hostNameEl);

    const detailsEl = document.createElement("span");
    detailsEl.className = "room-details";
    detailsEl.textContent = `First to ${room.settings.winsNeeded} | ${room.playerCount}/2 players`;
    infoDiv.appendChild(detailsEl);

    const buttonsDiv = document.createElement("div");
    buttonsDiv.className = "room-buttons";

    if (room.playerCount < 2) {
      const playBtn = document.createElement("button");
      playBtn.textContent = "Play";
      playBtn.className = "play-btn";
      // Disable play button if room has pending invitations
      if (room.hasPendingInvitations) {
        playBtn.disabled = true;
        playBtn.title = "Host is waiting for an invited player";
      } else {
        playBtn.addEventListener("click", () => {
          send({ type: "joinRoom", roomCode: room.roomCode, asPlayer: true });
        });
      }
      buttonsDiv.appendChild(playBtn);
    }

    const watchBtn = document.createElement("button");
    watchBtn.textContent = "Watch";
    watchBtn.className = "watch-btn secondary";
    watchBtn.addEventListener("click", () => {
      send({ type: "joinRoom", roomCode: room.roomCode });
    });
    buttonsDiv.appendChild(watchBtn);

    roomDiv.appendChild(infoDiv);
    roomDiv.appendChild(buttonsDiv);
    listEl.appendChild(roomDiv);
  }
}

// ============ UI Update Functions ============

function updateLobbySettings(
  data: RoomState,
  state: ReturnType<typeof gameStore.getState>
): void {
  const roomSettings = getElementById("room-settings");
  const roomSettingsEdit = getElementById("room-settings-edit");

  const canEdit =
    state.isHost && (!data.gameStarted || data.players.length === 1);

  if (canEdit) {
    roomSettings?.classList.add("hidden");
    roomSettingsEdit?.classList.remove("hidden");

    const firstToSlider = getElementById<HTMLInputElement>("lobby-first-to");
    const firstToValue = getElementById("lobby-first-to-value");
    if (firstToSlider) {
      firstToSlider.value = String(data.settings.winsNeeded);
    }
    if (firstToValue) {
      firstToValue.textContent = String(data.settings.winsNeeded);
    }
    const shotClockInput = getElementById<HTMLInputElement>("lobby-shot-clock");
    if (shotClockInput) {
      shotClockInput.value = String(data.settings.shotClock);
    }
    return;
  }

  roomSettings?.classList.remove("hidden");
  roomSettingsEdit?.classList.add("hidden");

  if (roomSettings) {
    clearElement(roomSettings);
    const shotClockText =
      data.settings.shotClock > 0 ? `${data.settings.shotClock}s` : "Disabled";
    roomSettings.appendChild(
      document.createTextNode(
        `First to ${data.settings.winsNeeded} | Shot Clock: ${shotClockText}`
      )
    );
  }
}

function updateLobbyPlayersList(
  data: RoomState,
  state: ReturnType<typeof gameStore.getState>
): void {
  const playersList = getElementById("players-list");
  if (!playersList) {
    return;
  }

  clearElement(playersList);
  for (const p of data.players) {
    const li = document.createElement("li");
    const classes: string[] = [];
    if (p.id === data.hostId) {
      classes.push("is-host");
    }
    if (p.id === state.playerId) {
      classes.push("is-you");
    }
    li.className = classes.join(" ");
    li.textContent = p.name || p.id;
    playersList.appendChild(li);
  }
}

function updateLobbyWatchersList(
  data: RoomState,
  state: ReturnType<typeof gameStore.getState>
): void {
  const watchersList = getElementById("watchers-list");
  if (!watchersList) {
    return;
  }

  clearElement(watchersList);
  if (data.watchers.length === 0) {
    const li = document.createElement("li");
    li.style.color = "#666";
    li.textContent = "None";
    watchersList.appendChild(li);
    return;
  }

  for (const w of data.watchers) {
    const li = document.createElement("li");
    if (w.id === state.playerId) {
      li.className = "is-you";
    }

    const nameSpan = document.createElement("span");
    nameSpan.textContent = w.name || w.id;
    li.appendChild(nameSpan);

    if (state.isHost && data.players.length < 2) {
      const btn = document.createElement("button");
      btn.className = "invite-btn";
      btn.textContent = "Invite";
      btn.addEventListener("click", () => inviteWatcher(w.id));
      li.appendChild(btn);
    }
    watchersList.appendChild(li);
  }
}

function updateLobbySections(
  data: RoomState,
  state: ReturnType<typeof gameStore.getState>
): void {
  getElementById("watcher-message")?.classList.add("hidden");

  const waitingForChallenger = getElementById("waiting-for-challenger");
  const watcherPlayBtn = getElementById("btn-watcher-play");
  const playersSection = getElementById("players-section");
  const watchersSection = getElementById("watchers-section");
  const needsChallenger = data.players.length === 1;

  if (needsChallenger) {
    if (state.isPlayer) {
      waitingForChallenger?.classList.remove("hidden");
      watcherPlayBtn?.classList.add("hidden");
    } else {
      waitingForChallenger?.classList.add("hidden");
      watcherPlayBtn?.classList.remove("hidden");
    }
    playersSection?.classList.add("hidden");
  } else {
    waitingForChallenger?.classList.add("hidden");
    watcherPlayBtn?.classList.add("hidden");
    playersSection?.classList.remove("hidden");
  }

  if (data.watchers.length > 0) {
    watchersSection?.classList.remove("hidden");
  } else {
    watchersSection?.classList.add("hidden");
  }
}

function updateLobbyReadyState(
  data: RoomState,
  state: ReturnType<typeof gameStore.getState>
): void {
  const readyStatus = getElementById("ready-status");
  const playBtn = getElementById("btn-lobby-play");

  const canPlay =
    state.isPlayer &&
    data.players.length === 2 &&
    (!data.gameStarted || data.matchWinner !== null);

  if (!canPlay) {
    playBtn?.classList.add("hidden");
    readyStatus?.classList.add("hidden");
    return;
  }

  const amReady = data.readyPlayers?.includes(state.playerId || "");

  if (amReady) {
    const waitingFor = data.players.find(
      (p) => !data.readyPlayers?.includes(p.id)
    );
    if (waitingFor && readyStatus) {
      readyStatus.textContent = `Waiting for ${waitingFor.name}...`;
      readyStatus.classList.remove("hidden");
    }
    playBtn?.classList.add("hidden");
  } else {
    playBtn?.classList.remove("hidden");
    readyStatus?.classList.add("hidden");
  }
}

function updateLobby(data: RoomState): void {
  const roomCodeDisplay = getElementById("room-code-display");
  if (roomCodeDisplay) {
    roomCodeDisplay.textContent = data.roomCode;
  }

  const state = gameStore.getState();

  updateLobbySettings(data, state);
  updateLobbyPlayersList(data, state);
  updateLobbyWatchersList(data, state);
  updateLobbySections(data, state);
  updateLobbyReadyState(data, state);
}

function updateGameScreen(data: RoomState): void {
  const roundNumber = getElementById("round-number");
  if (roundNumber) {
    roundNumber.textContent = String(data.currentRound);
  }

  const players = data.players;
  if (players.length === 2) {
    const p1Name = getElementById("p1-name");
    const p1Score = getElementById("p1-score");
    const p2Name = getElementById("p2-name");
    const p2Score = getElementById("p2-score");

    if (p1Name) {
      p1Name.textContent = players[0].name;
    }
    if (p1Score) {
      p1Score.textContent = String(data.scores[players[0].id] || 0);
    }
    if (p2Name) {
      p2Name.textContent = players[1].name;
    }
    if (p2Score) {
      p2Score.textContent = String(data.scores[players[1].id] || 0);
    }
  }

  // Update score progress bars
  updateScoreProgressBars(data);

  // Update timeout indicators
  updateTimeoutIndicators(data);

  // Update timeout button state
  updateTimeoutButton(data);

  // Reset move buttons
  getElementById("move-buttons")?.classList.remove("hidden");
  getElementById("waiting-opponent")?.classList.add("hidden");
  getElementById("round-result")?.classList.add("hidden");
  for (const btn of document.querySelectorAll(".move-btn")) {
    btn.classList.remove("selected");
  }
}

function startShotClockDisplay(seconds: number): void {
  const display = getElementById("shot-clock-display");
  const timeSpan = getElementById("shot-clock-time");

  if (!(display && timeSpan)) {
    return;
  }

  if (seconds <= 0) {
    display.classList.add("hidden");
    return;
  }

  display.classList.remove("hidden");
  let remaining = seconds;

  if (shotClockInterval) {
    clearInterval(shotClockInterval);
  }

  timeSpan.textContent = String(remaining);
  display.classList.remove("warning");

  shotClockInterval = setInterval(() => {
    remaining--;
    timeSpan.textContent = String(remaining);

    if (remaining <= 5) {
      display.classList.add("warning");
    }

    if (remaining <= 0 && shotClockInterval) {
      clearInterval(shotClockInterval);
    }
  }, 1000);
}

// ============ Timeout UI Functions ============

function startTimeoutDisplay(seconds: number, playerName: string): void {
  const display = getElementById("shot-clock-display");
  const timeSpan = getElementById("shot-clock-time");
  const roundLabel = getElementById("round-label");
  const roundNumber = getElementById("round-number");
  const timeoutBtn = getElementById("btn-timeout");

  // Stop any existing shot clock
  if (shotClockInterval) {
    clearInterval(shotClockInterval);
    shotClockInterval = null;
  }

  // Stop any existing timeout interval
  if (timeoutState.interval) {
    clearInterval(timeoutState.interval);
  }

  timeoutState.active = true;

  // Update round label to "Timeout"
  if (roundLabel) {
    roundLabel.textContent = "Timeout";
    roundLabel.classList.add("timeout-active");
  }
  if (roundNumber) {
    roundNumber.classList.add("hidden");
  }

  // Show timeout countdown
  if (display && timeSpan) {
    display.classList.remove("hidden", "warning");
    display.classList.add("timeout");
    let remaining = seconds;
    timeSpan.textContent = String(remaining);

    timeoutState.interval = setInterval(() => {
      remaining--;
      timeSpan.textContent = String(remaining);

      if (remaining <= 5) {
        display.classList.add("warning");
      }

      if (remaining <= 0 && timeoutState.interval) {
        clearInterval(timeoutState.interval);
        timeoutState.interval = null;
      }
    }, 1000);
  }

  // Disable timeout button
  if (timeoutBtn) {
    timeoutBtn.classList.add("active");
    (timeoutBtn as HTMLButtonElement).disabled = true;
  }

  log(`${playerName} called a timeout!`, "system");
}

function endTimeoutDisplay(): void {
  const display = getElementById("shot-clock-display");
  const roundLabel = getElementById("round-label");
  const roundNumber = getElementById("round-number");
  const timeoutBtn = getElementById("btn-timeout");

  // Stop timeout interval
  if (timeoutState.interval) {
    clearInterval(timeoutState.interval);
    timeoutState.interval = null;
  }

  timeoutState.active = false;

  // Restore round label
  if (roundLabel) {
    roundLabel.textContent = "Round";
    roundLabel.classList.remove("timeout-active");
  }
  if (roundNumber) {
    roundNumber.classList.remove("hidden");
  }

  // Remove timeout styling from shot clock
  if (display) {
    display.classList.remove("timeout");
  }

  // Re-enable timeout button (will be handled by updateTimeoutUI)
  if (timeoutBtn) {
    timeoutBtn.classList.remove("active");
  }

  log("Timeout ended", "system");
}

function updateScoreProgressBars(data: RoomState): void {
  const p1Progress = getElementById("p1-progress");
  const p2Progress = getElementById("p2-progress");

  if (!(p1Progress && p2Progress) || data.players.length < 2) {
    return;
  }

  const winsNeeded = data.settings.winsNeeded;
  const p1Score = data.scores[data.players[0].id] || 0;
  const p2Score = data.scores[data.players[1].id] || 0;

  // Clear and regenerate segments for player 1 using safe DOM methods
  while (p1Progress.firstChild) {
    p1Progress.removeChild(p1Progress.firstChild);
  }
  for (let i = 0; i < winsNeeded; i++) {
    const segment = document.createElement("div");
    segment.className = `score-segment p1${i < p1Score ? " filled" : ""}`;
    p1Progress.appendChild(segment);
  }

  // Clear and regenerate segments for player 2 using safe DOM methods
  while (p2Progress.firstChild) {
    p2Progress.removeChild(p2Progress.firstChild);
  }
  for (let i = 0; i < winsNeeded; i++) {
    const segment = document.createElement("div");
    segment.className = `score-segment p2${i < p2Score ? " filled" : ""}`;
    p2Progress.appendChild(segment);
  }
}

function updateTimeoutIndicators(data: RoomState): void {
  if (data.players.length < 2) {
    return;
  }

  const p1Indicator = getElementById("p1-timeout-indicator");
  const p2Indicator = getElementById("p2-timeout-indicator");

  if (p1Indicator) {
    const pip = p1Indicator.querySelector(".timeout-pip");
    const hasTimeout = (data.timeoutsRemaining?.[data.players[0].id] ?? 1) > 0;
    if (pip) {
      pip.classList.toggle("available", hasTimeout);
      pip.classList.toggle("used", !hasTimeout);
    }
    p1Indicator.title = hasTimeout ? "Timeout available" : "Timeout used";
  }

  if (p2Indicator) {
    const pip = p2Indicator.querySelector(".timeout-pip");
    const hasTimeout = (data.timeoutsRemaining?.[data.players[1].id] ?? 1) > 0;
    if (pip) {
      pip.classList.toggle("available", hasTimeout);
      pip.classList.toggle("used", !hasTimeout);
    }
    p2Indicator.title = hasTimeout ? "Timeout available" : "Timeout used";
  }
}

function updateTimeoutButton(data: RoomState): void {
  const timeoutBtn = getElementById("btn-timeout") as HTMLButtonElement | null;
  if (!timeoutBtn) {
    return;
  }

  const state = gameStore.getState();
  const playerId = state.playerId;

  // Disable if:
  // 1. No shot clock (timeouts not available)
  // 2. Player has used their timeout
  // 3. A timeout is currently active
  // 4. Player is not a player in the game
  const hasShotClock = data.settings.shotClock > 0;
  const hasTimeout = playerId
    ? (data.timeoutsRemaining?.[playerId] ?? 1) > 0
    : false;
  const timeoutActive = data.activeTimeout !== null;
  const isPlayer = data.players.some((p) => p.id === playerId);

  const enabled = hasShotClock && hasTimeout && !timeoutActive && isPlayer;
  timeoutBtn.disabled = !enabled;

  // Hide timeout button if no shot clock at all
  timeoutBtn.classList.toggle("hidden", !hasShotClock);
}

function getLogType(
  result: "tie" | "player1" | "player2",
  winnerId: string,
  playerId: string | null
): string {
  if (result === "tie") {
    return "tie";
  }
  return winnerId === playerId ? "win" : "lose";
}

function getSoloLogType(result: "tie" | "player1" | "player2"): string {
  if (result === "tie") {
    return "tie";
  }
  return result === "player1" ? "win" : "lose";
}

function getRoundResultText(
  result: "tie" | "player1" | "player2",
  winnerId: string,
  playerId: string | null
): string {
  if (result === "tie") {
    return "Tie";
  }
  return winnerId === playerId ? "You won" : "You lost";
}

function displayRoundResult(
  message: ServerMessage & { type: "roundResult" }
): void {
  if (shotClockInterval) {
    clearInterval(shotClockInterval);
    shotClockInterval = null;
  }

  const resultDiv = getElementById("round-result");
  if (!resultDiv) {
    return;
  }

  const state = gameStore.getState();
  const p1Move = message.player1.move;
  const p2Move = message.player2.move;
  const winnerId =
    message.result === "player1" ? message.player1.id : message.player2.id;

  let resultText = `${p1Move.toUpperCase()} vs ${p2Move.toUpperCase()}\n`;

  if (message.result === "tie") {
    resultText += "It's a TIE!";
  } else {
    const winnerName =
      winnerId === state.playerId ? "You win!" : "Opponent wins!";
    resultText += winnerName;
    const winningMove = message.result === "player1" ? p1Move : p2Move;
    recordMoveWin(winningMove, "mp");
  }

  resultDiv.textContent = resultText;
  resultDiv.classList.remove("hidden");
  getElementById("move-buttons")?.classList.add("hidden");
  getElementById("waiting-opponent")?.classList.add("hidden");

  const logType = getLogType(message.result, winnerId, state.playerId);
  const roundResultText = getRoundResultText(
    message.result,
    winnerId,
    state.playerId
  );
  log(
    `Round ${message.round}: ${p1Move} vs ${p2Move} - ${roundResultText}`,
    logType
  );

  const p1Score = getElementById("p1-score");
  const p2Score = getElementById("p2-score");
  if (p1Score) {
    p1Score.textContent = String(message.scores[message.player1.id] || 0);
  }
  if (p2Score) {
    p2Score.textContent = String(message.scores[message.player2.id] || 0);
  }

  updateScoreProgressBars(message);

  setTimeout(() => {
    const roundNumber = getElementById("round-number");
    if (roundNumber) {
      roundNumber.textContent = String(message.round + 1);
    }
    getElementById("move-buttons")?.classList.remove("hidden");
    resultDiv.classList.add("hidden");
    for (const btn of document.querySelectorAll(".move-btn")) {
      btn.classList.remove("selected");
    }
  }, 2000);
}

function displayMatchEnd(message: ServerMessage & { type: "matchEnd" }): void {
  if (shotClockInterval) {
    clearInterval(shotClockInterval);
    shotClockInterval = null;
  }

  const state = gameStore.getState();
  const isWinner = message.winner === state.playerId;

  const matchWinner = getElementById("match-winner");
  if (matchWinner) {
    matchWinner.textContent = isWinner
      ? "YOU WIN THE MATCH!"
      : `${message.winnerName} WINS THE MATCH!`;
  }

  const finalScoresDiv = getElementById("final-scores");
  if (finalScoresDiv) {
    clearElement(finalScoresDiv);
    for (const [id, score] of Object.entries(message.scores)) {
      const div = document.createElement("div");
      div.textContent = `${id === state.playerId ? "You" : "Opponent"}: ${score}`;
      finalScoresDiv.appendChild(div);
    }
  }

  // Save record
  const myScore = message.scores[state.playerId || ""] || 0;
  const opponentScore =
    Object.entries(message.scores).find(([id]) => id !== state.playerId)?.[1] ||
    0;

  saveMultiplayerRecord({
    won: isWinner,
    opponent: isWinner ? "Opponent" : message.winnerName,
    myScore,
    opponentScore,
  });

  showScreen("matchEnd");
  log(
    isWinner ? "You won the match!" : "You lost the match.",
    isWinner ? "win" : "lose"
  );
}

// ============ Solo Game Functions ============

export function startSoloGame(): void {
  const firstToSlider = getElementById<HTMLInputElement>("solo-first-to");
  const shotClockInput = getElementById<HTMLInputElement>("solo-shot-clock");

  if (!(firstToSlider && shotClockInput)) {
    return;
  }

  const winsNeeded = Number.parseInt(firstToSlider.value, 10);
  const shotClock = Number.parseInt(shotClockInput.value, 10);

  soloGame = {
    round: 1,
    playerScore: 0,
    computerScore: 0,
    winsNeeded,
    shotClock,
    shotClockTimer: null,
    shotClockInterval: null,
  };

  const soloRound = getElementById("solo-round");
  const soloPlayerScore = getElementById("solo-player-score");
  const soloComputerScore = getElementById("solo-computer-score");
  const soloWinsTarget = getElementById("solo-wins-target");

  if (soloRound) {
    soloRound.textContent = "1";
  }
  if (soloPlayerScore) {
    soloPlayerScore.textContent = "0";
  }
  if (soloComputerScore) {
    soloComputerScore.textContent = "0";
  }
  if (soloWinsTarget) {
    soloWinsTarget.textContent = String(winsNeeded);
  }

  getElementById("solo-result")?.classList.add("hidden");
  getElementById("btn-solo-next")?.classList.add("hidden");
  getElementById("solo-move-buttons")?.classList.remove("hidden");

  resetMoveStats("solo");
  showScreen("solo");
  startSoloShotClock();
  log("Solo game started", "system");
}

function startSoloShotClock(): void {
  if (!soloGame || soloGame.shotClock <= 0) {
    getElementById("solo-shot-clock-display")?.classList.add("hidden");
    return;
  }

  const display = getElementById("solo-shot-clock-display");
  const timeSpan = getElementById("solo-shot-clock-time");

  if (!(display && timeSpan)) {
    return;
  }

  display.classList.remove("hidden");
  display.classList.remove("warning");

  let remaining = soloGame.shotClock;
  timeSpan.textContent = String(remaining);

  if (soloGame.shotClockInterval) {
    clearInterval(soloGame.shotClockInterval);
  }
  if (soloGame.shotClockTimer) {
    clearTimeout(soloGame.shotClockTimer);
  }

  soloGame.shotClockInterval = setInterval(() => {
    remaining--;
    timeSpan.textContent = String(remaining);
    if (remaining <= 5) {
      display.classList.add("warning");
    }
    if (remaining <= 0 && soloGame?.shotClockInterval) {
      clearInterval(soloGame.shotClockInterval);
    }
  }, 1000);

  soloGame.shotClockTimer = setTimeout(() => {
    // Auto-select random move on timeout
    const randomMove = getRandomMove();
    playSoloRound(randomMove);
    log("Time ran out - random move selected", "lose");
  }, soloGame.shotClock * 1000);
}

export function playSoloRound(playerMove: Move): void {
  if (!soloGame) {
    return;
  }

  if (soloGame.shotClockInterval) {
    clearInterval(soloGame.shotClockInterval);
  }
  if (soloGame.shotClockTimer) {
    clearTimeout(soloGame.shotClockTimer);
  }

  const computerMove = getRandomMove();
  const result = determineWinner(playerMove, computerMove);

  if (result === "player1") {
    soloGame.playerScore++;
    recordMoveWin(playerMove, "solo");
  } else if (result === "player2") {
    soloGame.computerScore++;
    recordMoveWin(computerMove, "solo");
  }

  // Update UI
  const soloPlayerScore = getElementById("solo-player-score");
  const soloComputerScore = getElementById("solo-computer-score");

  if (soloPlayerScore) {
    soloPlayerScore.textContent = String(soloGame.playerScore);
  }
  if (soloComputerScore) {
    soloComputerScore.textContent = String(soloGame.computerScore);
  }

  getElementById("solo-move-buttons")?.classList.add("hidden");

  let resultText = `You: ${playerMove.toUpperCase()} vs Computer: ${computerMove.toUpperCase()}\n`;
  if (result === "tie") {
    resultText += "It's a TIE!";
  } else if (result === "player1") {
    resultText += "You win this round!";
  } else {
    resultText += "Computer wins this round!";
  }

  const soloResult = getElementById("solo-result");
  if (soloResult) {
    soloResult.textContent = resultText;
    soloResult.classList.remove("hidden");
  }

  const logType = getSoloLogType(result);
  log(`Round ${soloGame.round}: ${playerMove} vs ${computerMove}`, logType);

  // Check for match end
  if (
    soloGame.playerScore >= soloGame.winsNeeded ||
    soloGame.computerScore >= soloGame.winsNeeded
  ) {
    setTimeout(() => endSoloGame(), 1500);
  } else {
    soloGame.round++;
    getElementById("btn-solo-next")?.classList.remove("hidden");
  }
}

export function nextSoloRound(): void {
  if (!soloGame) {
    return;
  }

  const soloRound = getElementById("solo-round");
  if (soloRound) {
    soloRound.textContent = String(soloGame.round);
  }

  getElementById("solo-result")?.classList.add("hidden");
  getElementById("btn-solo-next")?.classList.add("hidden");
  getElementById("solo-move-buttons")?.classList.remove("hidden");

  for (const btn of document.querySelectorAll(".solo-move-btn")) {
    btn.classList.remove("selected");
  }

  startSoloShotClock();
}

function endSoloGame(): void {
  if (!soloGame) {
    return;
  }

  const won = soloGame.playerScore >= soloGame.winsNeeded;

  const soloEndResult = getElementById("solo-end-result");
  if (soloEndResult) {
    soloEndResult.textContent = won ? "YOU WIN!" : "COMPUTER WINS!";
  }

  const soloEndScores = getElementById("solo-end-scores");
  if (soloEndScores) {
    clearElement(soloEndScores);
    const youDiv = document.createElement("div");
    youDiv.textContent = `You: ${soloGame.playerScore}`;
    const compDiv = document.createElement("div");
    compDiv.textContent = `Computer: ${soloGame.computerScore}`;
    soloEndScores.appendChild(youDiv);
    soloEndScores.appendChild(compDiv);
  }

  saveSoloRecord({
    won,
    myScore: soloGame.playerScore,
    computerScore: soloGame.computerScore,
  });

  showScreen("soloEnd");
  log(
    won ? "You won the solo game!" : "Computer won the solo game.",
    won ? "win" : "lose"
  );
}

export function quitSoloGame(): void {
  if (soloGame) {
    if (soloGame.shotClockInterval) {
      clearInterval(soloGame.shotClockInterval);
    }
    if (soloGame.shotClockTimer) {
      clearTimeout(soloGame.shotClockTimer);
    }
  }
  soloGame = null;
  showScreen("menu");
}

function createNoRecordsElement(): HTMLDivElement {
  const noRecords = document.createElement("div");
  noRecords.style.color = "#666";
  noRecords.textContent = "No records yet";
  return noRecords;
}

function renderMultiplayerRecords(
  container: HTMLElement,
  records: MultiplayerRecord[]
): void {
  clearElement(container);
  if (records.length === 0) {
    container.appendChild(createNoRecordsElement());
    return;
  }
  for (const r of records.slice(0, 10)) {
    const div = document.createElement("div");
    div.className = "record-item";
    const winLoss = r.won ? "WIN" : "LOSS";
    const date = new Date(r.date).toLocaleDateString();
    div.textContent = `${winLoss} - ${r.myScore} vs ${r.opponentScore} (${date})`;
    container.appendChild(div);
  }
}

function renderSoloRecords(
  container: HTMLElement,
  records: SoloRecord[]
): void {
  clearElement(container);
  if (records.length === 0) {
    container.appendChild(createNoRecordsElement());
    return;
  }
  for (const r of records.slice(0, 10)) {
    const div = document.createElement("div");
    div.className = "record-item";
    const winLoss = r.won ? "WIN" : "LOSS";
    const date = new Date(r.date).toLocaleDateString();
    div.textContent = `${winLoss} - ${r.myScore} vs ${r.computerScore} (${date})`;
    container.appendChild(div);
  }
}

export function showRecords(): void {
  const records = getRecords();

  const mpRecords = getElementById("mp-records");
  if (mpRecords) {
    renderMultiplayerRecords(mpRecords, records.multiplayer);
  }

  const soloRecordsEl = getElementById("solo-records");
  if (soloRecordsEl) {
    renderSoloRecords(soloRecordsEl, records.solo);
  }

  showScreen("records");
}

export function clearRecords(): void {
  showConfirmModal(
    "Clear Records",
    "Clear all records? This action cannot be undone.",
    () => {
      localStorage.removeItem("rps-records");
      showRecords();
    }
  );
}

// ============ Player Actions ============

export function promotePlayer(targetId: string): void {
  send({ type: "promoteToPlayer", targetId });
}

// Invite a watcher to become a player (shows modal on their end)
export function inviteWatcher(targetId: string): void {
  send({ type: "inviteWatcher", targetId });
}

// ============ Main Message Handler ============

function handleConnected(message: ServerMessage & { type: "connected" }): void {
  gameStore.getState().setConnected(message.playerId, message.sessionId);

  const storedSessionId = localStorage.getItem("rps-session-id");
  if (storedSessionId) {
    showScreen("reconnecting");
    const reconnectMessage = getElementById("reconnect-message");
    if (reconnectMessage) {
      reconnectMessage.textContent = "Restoring your session...";
    }
    send({ type: "reconnect", sessionId: storedSessionId });
    return;
  }

  localStorage.setItem("rps-session-id", message.sessionId);
  const savedName = localStorage.getItem("rps-player-name");
  if (savedName) {
    send({ type: "setName", name: savedName });
  } else {
    showScreen("name");
  }
}

function handleReconnected(
  message: ServerMessage & { type: "reconnected" }
): void {
  console.log("Reconnected message received:", message);
  gameStore.getState().setConnected(message.playerId, message.sessionId);
  gameStore.getState().setPlayerName(message.name);
  localStorage.setItem("rps-session-id", message.sessionId);

  const displayName = getElementById("display-name");
  if (displayName) {
    displayName.textContent = message.name || "";
  }

  if (message.roomGone) {
    console.log("Room gone, going to menu");
    log("Your previous room no longer exists", "system");
    showScreen("menu");
    return;
  }

  if (message.roomCode) {
    handleReconnectedToRoom(message);
    return;
  }

  console.log("No room, going to menu");
  log(`Welcome back, ${message.name}!`, "system");
  showScreen("menu");
}

function handleReconnectedToRoom(
  message: ServerMessage & { type: "reconnected" }
): void {
  console.log(
    "Restoring to room:",
    message.roomCode,
    "gameInProgress:",
    message.gameStarted
  );
  const currentPlayerId = gameStore.getState().playerId;
  const isHost = message.hostId === currentPlayerId;
  const isPlayer =
    message.players?.some((p) => p.id === currentPlayerId) ?? false;

  gameStore.getState().setRoom(message.roomCode as string, isHost, isPlayer);
  console.log("isHost:", isHost, "isPlayer:", isPlayer);

  if (message.gameStarted && isPlayer) {
    console.log("Restoring to game screen");
    updateGameScreen(message as RoomState);
    showScreen("game");
    log("Reconnected! Rejoined game in progress.", "system");
  } else {
    console.log("Restoring to lobby");
    updateLobby(message as RoomState);
    showScreen("lobby");
    log(`Reconnected! Rejoined room ${message.roomCode}`, "system");
  }
}

function handleReconnectFailed(): void {
  localStorage.removeItem("rps-session-id");
  send({ type: "getNewSession" });

  const savedName = localStorage.getItem("rps-player-name");
  if (savedName) {
    const reconnectMessage = getElementById("reconnect-message");
    if (reconnectMessage) {
      reconnectMessage.textContent = "Session expired. Logging you in...";
    }
    send({ type: "setName", name: savedName });
    log("Session expired. Starting fresh.", "system");
  } else {
    showScreen("name");
  }
}

function handleRoomStateUpdate(message: RoomState & { type: string }): void {
  const currentPlayerId = gameStore.getState().playerId;
  const isHost = message.hostId === currentPlayerId;
  const isPlayer = message.players.some((p) => p.id === currentPlayerId);

  gameStore.getState().setRoom(message.roomCode, isHost, isPlayer);
  updateLobby(message);
}

function handleGameForfeit(
  message: ServerMessage & { type: "gameForfeit" }
): void {
  if (shotClockInterval) {
    clearInterval(shotClockInterval);
    shotClockInterval = null;
  }

  const state = gameStore.getState();
  const isWinner = message.winnerId === state.playerId;
  const isForfeiter = message.forfeiterId === state.playerId;

  saveMultiplayerRecord({
    won: isWinner,
    opponent: isWinner ? message.forfeiterName : message.winnerName,
    myScore: message.scores[state.playerId || ""] || 0,
    opponentScore:
      Object.entries(message.scores).find(
        ([id]) => id !== state.playerId
      )?.[1] || 0,
  });

  if (isForfeiter) {
    log("You forfeited.", "lose");
    send({ type: "leaveRoom" });
    gameStore.getState().leaveRoom();
    showScreen("lobbyList");
    send({ type: "getPublicRooms" });
    return;
  }

  const matchWinner = getElementById("match-winner");
  if (matchWinner) {
    matchWinner.textContent = `YOU WIN! ${message.forfeiterName} forfeited.`;
  }

  const finalScoresDiv = getElementById("final-scores");
  if (finalScoresDiv) {
    clearElement(finalScoresDiv);
    const scoreText = document.createElement("div");
    scoreText.textContent = "Game ended by forfeit";
    finalScoresDiv.appendChild(scoreText);
  }

  showScreen("matchEnd");
  log("Opponent forfeited - you win!", "win");
}

function handleInvitationReceived(
  message: ServerMessage & { type: "invitationReceived" }
): void {
  receivedInvitations.set(message.roomCode, {
    fromId: message.fromId,
    fromName: message.fromName,
    settings: message.settings,
  });
  showInvitationModal(
    message.fromName,
    message.roomCode,
    message.fromId,
    message.settings
  );
  log(`${message.fromName} invited you to play!`, "system");
}

function handleInvitationAccepted(
  message: ServerMessage & { type: "invitationAccepted" }
): void {
  pendingInvitations.delete(message.playerId);
  log(`${message.playerName} accepted the invitation and joined!`, "system");
  handleRoomStateUpdate(message);
}

export function handleServerMessage(message: ServerMessage): void {
  switch (message.type) {
    case "connected":
      handleConnected(message);
      break;

    case "reconnected":
      handleReconnected(message);
      break;

    case "reconnectFailed":
      handleReconnectFailed();
      break;

    case "newSession":
      localStorage.setItem("rps-session-id", message.sessionId);
      break;

    case "playerDisconnected":
      log(message.message, "system");
      break;

    case "sessionTakenOver":
      log("This session was opened in another tab", "system");
      localStorage.removeItem("rps-session-id");
      showInfoModal(
        "Session Taken Over",
        "This session has been opened in another tab. This tab will now close.",
        () => showScreen("name")
      );
      break;

    case "playerReconnected": {
      log(`${message.name} reconnected!`, "system");
      handleRoomStateUpdate(message);
      const currentScreen = gameStore.getState().currentScreen;
      if (currentScreen === "lobby") {
        updateLobby(message);
      }
      break;
    }

    case "nameSet": {
      gameStore.getState().setPlayerName(message.name);
      localStorage.setItem("rps-player-name", message.name);
      const displayName = getElementById("display-name");
      if (displayName) {
        displayName.textContent = message.name;
      }
      showScreen("menu");
      break;
    }

    case "roomCreated":
    case "joinedRoom":
      handleRoomStateUpdate(message);
      showScreen("lobby");
      log(`Joined room ${message.roomCode}`, "system");
      break;

    case "playerJoined":
    case "playerPromoted":
    case "playerLeft": {
      handleRoomStateUpdate(message);
      if (message.type === "playerJoined") {
        log(`${message.name || "Someone"} joined the room`, "system");
      } else if (message.type === "playerLeft") {
        log("A player left the room", "system");
      } else {
        log("A watcher was promoted to player", "system");
      }
      break;
    }

    case "gameStarted":
      clearGameLog();
      updateGameScreen(message);
      resetMoveStats("mp");
      showScreen("game");
      log("Game started!", "system");
      break;

    case "shotClockStarted":
      startShotClockDisplay(message.seconds);
      break;

    case "timeoutStarted":
      startTimeoutDisplay(message.seconds, message.playerName);
      updateTimeoutIndicators(message);
      updateTimeoutButton(message);
      break;

    case "timeoutEnded":
      endTimeoutDisplay();
      updateTimeoutIndicators(message);
      updateTimeoutButton(message);
      break;

    case "moveReceived":
      getElementById("waiting-opponent")?.classList.remove("hidden");
      getElementById("move-buttons")?.classList.add("hidden");
      break;

    case "playerMoved":
      log(`${message.name || "Opponent"} has made their move`, "system");
      break;

    case "roundResult":
      displayRoundResult(message);
      break;

    case "matchEnd":
      displayMatchEnd(message);
      break;

    case "gameForfeit":
      handleGameForfeit(message);
      break;

    case "matchReset":
      updateLobby(message);
      showScreen("lobby");
      log("Match reset", "system");
      break;

    case "returnedToLobby":
      updateLobby(message);
      showScreen("lobby");
      break;

    case "leftRoom":
      gameStore.getState().leaveRoom();
      pendingInvitations.clear();
      send({ type: "getPublicRooms" });
      showScreen("lobbyList");
      log("Left the room", "system");
      break;

    case "error": {
      log(`Error: ${message.message}`, "lose");
      showErrorModal(message.message);
      const clearFn = (
        window as unknown as { clearRoomCodeInputs?: () => void }
      ).clearRoomCodeInputs;
      if (clearFn) {
        clearFn();
      }
      break;
    }

    case "onlineUsers":
      updateOnlineUsers(message.users, message.count);
      break;

    case "publicRooms":
    case "roomListUpdated":
      updatePublicRooms(message.rooms);
      break;

    case "playerReady":
      log(`${message.name} is ready to play again`, "system");
      updateLobby(message);
      break;

    case "allPlayersReady":
      log("All players ready - starting game!", "system");
      break;

    case "roomSettingsUpdated":
      updateLobby(message);
      log(
        `Settings updated: First to ${message.settings.winsNeeded}, Shot Clock: ${message.settings.shotClock}s`,
        "system"
      );
      break;

    case "invitationSent":
      pendingInvitations.set(message.targetId, true);
      log(`Invitation sent to ${message.targetName}`, "system");
      send({ type: "getOnlineUsers" });
      break;

    case "invitationReceived":
      handleInvitationReceived(message);
      break;

    case "invitationAccepted":
      handleInvitationAccepted(message);
      break;

    case "invitationDeclined":
      pendingInvitations.delete(message.targetId);
      log(`${message.targetName} declined the invitation`, "system");
      send({ type: "getOnlineUsers" });
      break;

    case "invitationCancelled":
      receivedInvitations.delete(message.roomCode);
      hideInvitationModal();
      log(`${message.fromName} cancelled the invitation`, "system");
      break;

    default:
      break;
  }
}
