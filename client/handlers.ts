// client/handlers.ts

import type {
  ServerMessage,
  Move,
  RoomState,
  OnlineUser,
  ScreenName,
  PublicRoomInfo,
  RoomSettings,
} from '../shared/types';
import { gameStore } from './store';
import { send } from './socket';
import { determineWinner, getRandomMove } from '../shared/logic';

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

// Track pending invitations we've sent (as host) - targetId -> true
let pendingInvitations: Map<string, boolean> = new Map();

// Track received invitations - roomCode -> { fromId, fromName, settings }
let receivedInvitations: Map<string, { fromId: string; fromName: string; settings: RoomSettings }> = new Map();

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
  tournamentEnd: null,
  soloEnd: null,
  records: null,
};

function initScreens(): void {
  screens.reconnecting = document.getElementById('screen-reconnecting');
  screens.name = document.getElementById('screen-name');
  screens.menu = document.getElementById('screen-menu');
  screens.lobbyList = document.getElementById('screen-lobby-list');
  screens.create = document.getElementById('screen-create');
  screens.join = document.getElementById('screen-join');
  screens.soloSetup = document.getElementById('screen-solo-setup');
  screens.lobby = document.getElementById('screen-lobby');
  screens.game = document.getElementById('screen-game');
  screens.solo = document.getElementById('screen-solo');
  screens.tournamentEnd = document.getElementById('screen-tournament-end');
  screens.soloEnd = document.getElementById('screen-solo-end');
  screens.records = document.getElementById('screen-records');
}

// ============ Utility Functions ============

export function showScreen(screenName: ScreenName): void {
  if (!screens.name) {
    initScreens();
  }

  Object.values(screens).forEach((s) => {
    if (s) s.classList.remove('active');
  });

  const screen = screens[screenName];
  if (screen) {
    screen.classList.add('active');
  }

  gameStore.getState().setScreen(screenName);
}

export function log(message: string, type: string = ''): void {
  const logContent = document.getElementById('log-content');
  if (!logContent) return;

  const entry = document.createElement('div');
  entry.className = 'log-entry ' + type;
  entry.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
  logContent.insertBefore(entry, logContent.firstChild);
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

  if (rockEl) rockEl.textContent = String(moveStats.rock);
  if (paperEl) paperEl.textContent = String(moveStats.paper);
  if (scissorsEl) scissorsEl.textContent = String(moveStats.scissors);
}

function recordMoveWin(winningMove: Move, prefix: string): void {
  if (winningMove && moveStats.hasOwnProperty(winningMove)) {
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
  const records = localStorage.getItem('rps-records');
  return records ? JSON.parse(records) : { multiplayer: [], solo: [] };
}

function saveMultiplayerRecord(data: Omit<MultiplayerRecord, 'date'>): void {
  const records = getRecords();
  records.multiplayer.unshift({
    ...data,
    date: new Date().toISOString(),
  });
  // Keep only last 50 records
  records.multiplayer = records.multiplayer.slice(0, 50);
  localStorage.setItem('rps-records', JSON.stringify(records));
}

function saveSoloRecord(data: Omit<SoloRecord, 'date'>): void {
  const records = getRecords();
  records.solo.unshift({
    ...data,
    date: new Date().toISOString(),
  });
  // Keep only last 50 records
  records.solo = records.solo.slice(0, 50);
  localStorage.setItem('rps-records', JSON.stringify(records));
}

// ============ Online Users ============

function updateOnlineUsers(users: OnlineUser[], count: number): void {
  const countEl = getElementById('online-count');
  if (countEl) countEl.textContent = String(count);

  const list = getElementById('online-users-list');
  if (!list) return;

  clearElement(list);

  const state = gameStore.getState();

  // Check if we are a host with a player slot available
  const canInvite = state.isHost && state.roomCode;

  if (users.length === 0) {
    const li = document.createElement('li');
    li.style.color = '#666';
    li.textContent = 'No players online';
    list.appendChild(li);
  } else {
    users.forEach((user) => {
      const li = document.createElement('li');
      const textSpan = document.createElement('span');
      textSpan.textContent = user.name;
      li.appendChild(textSpan);

      if (user.id === state.playerId) {
        li.classList.add('is-you');
      }
      if (user.inRoom) {
        li.classList.add('in-game');
      }

      // Show invite button if:
      // 1. We are a host with a player slot (room has < 2 players)
      // 2. The user is not us
      // 3. The user is not in a room
      // 4. We haven't already invited them
      if (canInvite && user.id !== state.playerId && !user.inRoom) {
        if (pendingInvitations.has(user.id)) {
          // Show pending state with cancel button
          const pendingSpan = document.createElement('span');
          pendingSpan.className = 'invitation-pending';
          pendingSpan.textContent = 'Invited';

          const cancelBtn = document.createElement('button');
          cancelBtn.className = 'cancel-invite-btn';
          cancelBtn.textContent = 'Cancel';
          cancelBtn.dataset.targetId = user.id;
          cancelBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            cancelInvitation(user.id);
          });

          li.appendChild(pendingSpan);
          li.appendChild(cancelBtn);
        } else {
          // Show invite button
          const inviteBtn = document.createElement('button');
          inviteBtn.className = 'invite-btn';
          inviteBtn.textContent = 'Invite';
          inviteBtn.dataset.targetId = user.id;
          inviteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            invitePlayer(user.id);
          });
          li.appendChild(inviteBtn);
        }
      }

      // Show if they have a pending invitation from another room
      if (user.pendingInvitation && user.pendingInvitation !== state.roomCode) {
        li.classList.add('has-pending-invite');
      }

      list.appendChild(li);
    });
  }
}

// Invite a player to our room
export function invitePlayer(targetId: string): void {
  send({ type: 'invitePlayer', targetId });
}

// Cancel a pending invitation
export function cancelInvitation(targetId: string): void {
  send({ type: 'cancelInvitation', targetId });
}

// Accept an invitation
export function acceptInvitation(roomCode: string, fromId: string): void {
  send({ type: 'acceptInvitation', roomCode, fromId });
  receivedInvitations.delete(roomCode);
  hideInvitationModal();
}

// Decline an invitation
export function declineInvitation(roomCode: string, fromId: string): void {
  send({ type: 'declineInvitation', roomCode, fromId });
  receivedInvitations.delete(roomCode);
  hideInvitationModal();
}

// Show the invitation modal
function showInvitationModal(fromName: string, roomCode: string, fromId: string, settings: RoomSettings): void {
  const modal = getElementById('invitation-modal');
  const fromNameEl = getElementById('invitation-from-name');
  const settingsEl = getElementById('invitation-settings');
  const acceptBtn = getElementById('btn-accept-invitation');
  const declineBtn = getElementById('btn-decline-invitation');

  if (!modal || !fromNameEl || !settingsEl) return;

  fromNameEl.textContent = fromName;
  settingsEl.textContent = `Best of ${settings.bestOf} | Shot Clock: ${settings.shotClock > 0 ? settings.shotClock + 's' : 'Disabled'}`;

  // Set up button handlers with the correct room/from info
  if (acceptBtn) {
    acceptBtn.onclick = () => acceptInvitation(roomCode, fromId);
  }
  if (declineBtn) {
    declineBtn.onclick = () => declineInvitation(roomCode, fromId);
  }

  modal.classList.remove('hidden');
}

// Hide the invitation modal
function hideInvitationModal(): void {
  const modal = getElementById('invitation-modal');
  if (modal) {
    modal.classList.add('hidden');
  }
}

export function toggleOnlinePanel(): void {
  const panel = getElementById('online-users-panel');
  if (!panel) return;

  panel.classList.toggle('hidden');
  if (!panel.classList.contains('hidden')) {
    send({ type: 'getOnlineUsers' });
  }
}

export function updatePublicRooms(rooms: PublicRoomInfo[]): void {
  const listEl = getElementById('public-rooms-list');
  const noRoomsEl = getElementById('no-rooms-message');

  if (!listEl) return;

  clearElement(listEl);

  if (rooms.length === 0) {
    noRoomsEl?.classList.remove('hidden');
  } else {
    noRoomsEl?.classList.add('hidden');

    rooms.forEach((room) => {
      const roomDiv = document.createElement('div');
      roomDiv.className = 'room-item';

      const infoDiv = document.createElement('div');
      infoDiv.className = 'room-info-text';

      const hostNameEl = document.createElement('strong');
      hostNameEl.textContent = `${room.hostName}'s Room`;
      infoDiv.appendChild(hostNameEl);

      const detailsEl = document.createElement('span');
      detailsEl.className = 'room-details';
      detailsEl.textContent = `Best of ${room.settings.bestOf} | ${room.playerCount}/2 players`;
      infoDiv.appendChild(detailsEl);

      const buttonsDiv = document.createElement('div');
      buttonsDiv.className = 'room-buttons';

      if (room.playerCount < 2) {
        const playBtn = document.createElement('button');
        playBtn.textContent = 'Play';
        playBtn.className = 'play-btn';
        playBtn.addEventListener('click', () => {
          send({ type: 'joinRoom', roomCode: room.roomCode, asPlayer: true });
        });
        buttonsDiv.appendChild(playBtn);
      }

      const watchBtn = document.createElement('button');
      watchBtn.textContent = 'Watch';
      watchBtn.className = 'watch-btn secondary';
      watchBtn.addEventListener('click', () => {
        send({ type: 'joinRoom', roomCode: room.roomCode });
      });
      buttonsDiv.appendChild(watchBtn);

      roomDiv.appendChild(infoDiv);
      roomDiv.appendChild(buttonsDiv);
      listEl.appendChild(roomDiv);
    });
  }
}

// ============ UI Update Functions ============

function updateLobby(data: RoomState): void {
  const roomCodeDisplay = getElementById('room-code-display');
  if (roomCodeDisplay) roomCodeDisplay.textContent = data.roomCode;

  const roomSettings = getElementById('room-settings');
  const roomSettingsEdit = getElementById('room-settings-edit');
  const state = gameStore.getState();

  // Show editable settings for host when game not started
  if (state.isHost && !data.gameStarted && data.tournamentWinner === null) {
    roomSettings?.classList.add('hidden');
    roomSettingsEdit?.classList.remove('hidden');

    const bestOfSelect = getElementById('lobby-best-of') as HTMLSelectElement | null;
    const shotClockInput = getElementById('lobby-shot-clock') as HTMLInputElement | null;

    if (bestOfSelect) bestOfSelect.value = String(data.settings.bestOf);
    if (shotClockInput) shotClockInput.value = String(data.settings.shotClock);
  } else {
    // Show read-only settings for non-hosts or during game
    roomSettings?.classList.remove('hidden');
    roomSettingsEdit?.classList.add('hidden');

    if (roomSettings) {
      clearElement(roomSettings);
      roomSettings.appendChild(
        document.createTextNode(
          `Best of ${data.settings.bestOf} (First to ${data.settings.winsNeeded}) | Shot Clock: ${data.settings.shotClock > 0 ? data.settings.shotClock + 's' : 'Disabled'}`
        )
      );
    }
  }

  const playersList = getElementById('players-list');
  if (playersList) {
    clearElement(playersList);
    data.players.forEach((p) => {
      const li = document.createElement('li');
      const classes: string[] = [];
      if (p.id === data.hostId) classes.push('is-host');
      if (p.id === state.playerId) classes.push('is-you');
      li.className = classes.join(' ');
      li.textContent = p.name || p.id;
      playersList.appendChild(li);
    });
  }

  const watchersList = getElementById('watchers-list');
  if (watchersList) {
    clearElement(watchersList);
    if (data.watchers.length === 0) {
      const li = document.createElement('li');
      li.style.color = '#666';
      li.textContent = 'None';
      watchersList.appendChild(li);
    } else {
      data.watchers.forEach((w) => {
        const li = document.createElement('li');
        if (w.id === state.playerId) li.className = 'is-you';
        li.textContent = w.name || w.id;

        if (state.isHost && data.players.length < 2) {
          const btn = document.createElement('button');
          btn.textContent = 'Add to Game';
          btn.addEventListener('click', () => promotePlayer(w.id));
          li.appendChild(btn);
        }
        watchersList.appendChild(li);
      });
    }
  }

  // Host controls
  const hostControls = getElementById('host-controls');
  const watcherMessage = getElementById('watcher-message');
  const startBtn = getElementById<HTMLButtonElement>('btn-start-game');

  if (state.isHost) {
    hostControls?.classList.remove('hidden');
    watcherMessage?.classList.add('hidden');
    if (startBtn) {
      startBtn.disabled = data.players.length !== 2;
    }
  } else if (!state.isPlayer) {
    hostControls?.classList.add('hidden');
    watcherMessage?.classList.remove('hidden');
  } else {
    hostControls?.classList.add('hidden');
    watcherMessage?.classList.add('hidden');
  }

  // Handle ready status and play again button
  const readyStatus = getElementById('ready-status');
  const playAgainBtn = getElementById('btn-lobby-play-again');

  // Show Play Again button if tournament has ended (tournamentWinner exists) and user is a player
  if (data.tournamentWinner !== null && state.isPlayer) {
    playAgainBtn?.classList.remove('hidden');

    // Check if current player is ready
    const amReady = data.readyPlayers?.includes(state.playerId || '');

    if (amReady) {
      // Find who we're waiting for
      const waitingFor = data.players.find(
        (p) => !data.readyPlayers?.includes(p.id)
      );
      if (waitingFor && readyStatus) {
        readyStatus.textContent = `Waiting for ${waitingFor.name}...`;
        readyStatus.classList.remove('hidden');
      }
      playAgainBtn?.classList.add('hidden'); // Hide button since we clicked it
    } else {
      readyStatus?.classList.add('hidden');
    }
  } else {
    playAgainBtn?.classList.add('hidden');
    readyStatus?.classList.add('hidden');
  }
}

function updateGameScreen(data: RoomState): void {
  const roundNumber = getElementById('round-number');
  if (roundNumber) roundNumber.textContent = String(data.currentRound);

  const winsTarget = getElementById('wins-target');
  if (winsTarget) winsTarget.textContent = String(data.settings.winsNeeded);

  const players = data.players;
  if (players.length === 2) {
    const p1Name = getElementById('p1-name');
    const p1Score = getElementById('p1-score');
    const p2Name = getElementById('p2-name');
    const p2Score = getElementById('p2-score');

    if (p1Name) p1Name.textContent = players[0].name;
    if (p1Score) p1Score.textContent = String(data.scores[players[0].id] || 0);
    if (p2Name) p2Name.textContent = players[1].name;
    if (p2Score) p2Score.textContent = String(data.scores[players[1].id] || 0);
  }

  // Reset move buttons
  getElementById('move-buttons')?.classList.remove('hidden');
  getElementById('waiting-opponent')?.classList.add('hidden');
  getElementById('round-result')?.classList.add('hidden');
  document
    .querySelectorAll('.move-btn')
    .forEach((btn) => btn.classList.remove('selected'));
}

function startShotClockDisplay(seconds: number): void {
  const display = getElementById('shot-clock-display');
  const timeSpan = getElementById('shot-clock-time');

  if (!display || !timeSpan) return;

  if (seconds <= 0) {
    display.classList.add('hidden');
    return;
  }

  display.classList.remove('hidden');
  let remaining = seconds;

  if (shotClockInterval) {
    clearInterval(shotClockInterval);
  }

  timeSpan.textContent = String(remaining);
  display.classList.remove('warning');

  shotClockInterval = setInterval(() => {
    remaining--;
    timeSpan.textContent = String(remaining);

    if (remaining <= 5) {
      display.classList.add('warning');
    }

    if (remaining <= 0 && shotClockInterval) {
      clearInterval(shotClockInterval);
    }
  }, 1000);
}

function displayRoundResult(message: ServerMessage & { type: 'roundResult' }): void {
  if (shotClockInterval) {
    clearInterval(shotClockInterval);
    shotClockInterval = null;
  }

  const resultDiv = getElementById('round-result');
  if (!resultDiv) return;

  const state = gameStore.getState();
  const p1Move = message.player1.move;
  const p2Move = message.player2.move;

  let resultText = `${p1Move.toUpperCase()} vs ${p2Move.toUpperCase()}\n`;

  if (message.result === 'tie') {
    resultText += "It's a TIE!";
  } else {
    const winnerId =
      message.result === 'player1' ? message.player1.id : message.player2.id;
    const winnerName = winnerId === state.playerId ? 'You win!' : 'Opponent wins!';
    resultText += winnerName;
    // Track winning move
    const winningMove = message.result === 'player1' ? p1Move : p2Move;
    recordMoveWin(winningMove, 'mp');
  }

  resultDiv.textContent = resultText;
  resultDiv.classList.remove('hidden');
  getElementById('move-buttons')?.classList.add('hidden');
  getElementById('waiting-opponent')?.classList.add('hidden');

  // Log result
  const winnerId =
    message.result === 'player1' ? message.player1.id : message.player2.id;
  const logType =
    message.result === 'tie' ? 'tie' : winnerId === state.playerId ? 'win' : 'lose';
  log(
    `Round ${message.round}: ${p1Move} vs ${p2Move} - ${message.result === 'tie' ? 'Tie' : winnerId === state.playerId ? 'You won' : 'You lost'}`,
    logType
  );

  // Update scores
  const p1Score = getElementById('p1-score');
  const p2Score = getElementById('p2-score');
  if (p1Score) p1Score.textContent = String(message.scores[message.player1.id] || 0);
  if (p2Score) p2Score.textContent = String(message.scores[message.player2.id] || 0);

  // Prepare for next round after delay
  setTimeout(() => {
    const roundNumber = getElementById('round-number');
    if (roundNumber) roundNumber.textContent = String(message.round + 1);
    getElementById('move-buttons')?.classList.remove('hidden');
    resultDiv.classList.add('hidden');
    document
      .querySelectorAll('.move-btn')
      .forEach((btn) => btn.classList.remove('selected'));
  }, 2000);
}

function displayTournamentEnd(message: ServerMessage & { type: 'tournamentEnd' }): void {
  if (shotClockInterval) {
    clearInterval(shotClockInterval);
    shotClockInterval = null;
  }

  const state = gameStore.getState();
  const isWinner = message.winner === state.playerId;

  const tournamentWinner = getElementById('tournament-winner');
  if (tournamentWinner) {
    tournamentWinner.textContent = isWinner
      ? 'YOU WIN THE TOURNAMENT!'
      : `${message.winnerName} WINS THE TOURNAMENT!`;
  }

  const finalScoresDiv = getElementById('final-scores');
  if (finalScoresDiv) {
    clearElement(finalScoresDiv);
    Object.entries(message.scores).forEach(([id, score]) => {
      const div = document.createElement('div');
      div.textContent = `${id === state.playerId ? 'You' : 'Opponent'}: ${score}`;
      finalScoresDiv.appendChild(div);
    });
  }

  // Save record
  const myScore = message.scores[state.playerId || ''] || 0;
  const opponentScore =
    Object.entries(message.scores).find(([id]) => id !== state.playerId)?.[1] || 0;

  saveMultiplayerRecord({
    won: isWinner,
    opponent: isWinner ? 'Opponent' : message.winnerName,
    myScore,
    opponentScore,
  });

  showScreen('tournamentEnd');
  log(
    isWinner ? 'You won the tournament!' : 'You lost the tournament.',
    isWinner ? 'win' : 'lose'
  );
}

// ============ Solo Game Functions ============

export function startSoloGame(): void {
  const bestOfSelect = getElementById<HTMLSelectElement>('solo-best-of');
  const shotClockSelect = getElementById<HTMLSelectElement>('solo-shot-clock');

  if (!bestOfSelect || !shotClockSelect) return;

  const bestOf = parseInt(bestOfSelect.value);
  const shotClock = parseInt(shotClockSelect.value);
  const winsNeeded = Math.ceil(bestOf / 2);

  soloGame = {
    round: 1,
    playerScore: 0,
    computerScore: 0,
    winsNeeded,
    shotClock,
    shotClockTimer: null,
    shotClockInterval: null,
  };

  const soloRound = getElementById('solo-round');
  const soloPlayerScore = getElementById('solo-player-score');
  const soloComputerScore = getElementById('solo-computer-score');
  const soloWinsTarget = getElementById('solo-wins-target');

  if (soloRound) soloRound.textContent = '1';
  if (soloPlayerScore) soloPlayerScore.textContent = '0';
  if (soloComputerScore) soloComputerScore.textContent = '0';
  if (soloWinsTarget) soloWinsTarget.textContent = String(winsNeeded);

  getElementById('solo-result')?.classList.add('hidden');
  getElementById('btn-solo-next')?.classList.add('hidden');
  getElementById('solo-move-buttons')?.classList.remove('hidden');

  resetMoveStats('solo');
  showScreen('solo');
  startSoloShotClock();
  log('Solo game started', 'system');
}

function startSoloShotClock(): void {
  if (!soloGame || soloGame.shotClock <= 0) {
    getElementById('solo-shot-clock-display')?.classList.add('hidden');
    return;
  }

  const display = getElementById('solo-shot-clock-display');
  const timeSpan = getElementById('solo-shot-clock-time');

  if (!display || !timeSpan) return;

  display.classList.remove('hidden');
  display.classList.remove('warning');

  let remaining = soloGame.shotClock;
  timeSpan.textContent = String(remaining);

  if (soloGame.shotClockInterval) clearInterval(soloGame.shotClockInterval);
  if (soloGame.shotClockTimer) clearTimeout(soloGame.shotClockTimer);

  soloGame.shotClockInterval = setInterval(() => {
    remaining--;
    timeSpan.textContent = String(remaining);
    if (remaining <= 5) display.classList.add('warning');
    if (remaining <= 0 && soloGame?.shotClockInterval) {
      clearInterval(soloGame.shotClockInterval);
    }
  }, 1000);

  soloGame.shotClockTimer = setTimeout(() => {
    // Auto-select random move on timeout
    const randomMove = getRandomMove();
    playSoloRound(randomMove);
    log('Time ran out - random move selected', 'lose');
  }, soloGame.shotClock * 1000);
}

export function playSoloRound(playerMove: Move): void {
  if (!soloGame) return;

  if (soloGame.shotClockInterval) clearInterval(soloGame.shotClockInterval);
  if (soloGame.shotClockTimer) clearTimeout(soloGame.shotClockTimer);

  const computerMove = getRandomMove();
  const result = determineWinner(playerMove, computerMove);

  if (result === 'player1') {
    soloGame.playerScore++;
    recordMoveWin(playerMove, 'solo');
  } else if (result === 'player2') {
    soloGame.computerScore++;
    recordMoveWin(computerMove, 'solo');
  }

  // Update UI
  const soloPlayerScore = getElementById('solo-player-score');
  const soloComputerScore = getElementById('solo-computer-score');

  if (soloPlayerScore) soloPlayerScore.textContent = String(soloGame.playerScore);
  if (soloComputerScore) soloComputerScore.textContent = String(soloGame.computerScore);

  getElementById('solo-move-buttons')?.classList.add('hidden');

  let resultText = `You: ${playerMove.toUpperCase()} vs Computer: ${computerMove.toUpperCase()}\n`;
  if (result === 'tie') {
    resultText += "It's a TIE!";
  } else if (result === 'player1') {
    resultText += 'You win this round!';
  } else {
    resultText += 'Computer wins this round!';
  }

  const soloResult = getElementById('solo-result');
  if (soloResult) {
    soloResult.textContent = resultText;
    soloResult.classList.remove('hidden');
  }

  const logType = result === 'tie' ? 'tie' : result === 'player1' ? 'win' : 'lose';
  log(`Round ${soloGame.round}: ${playerMove} vs ${computerMove}`, logType);

  // Check for tournament end
  if (
    soloGame.playerScore >= soloGame.winsNeeded ||
    soloGame.computerScore >= soloGame.winsNeeded
  ) {
    setTimeout(() => endSoloGame(), 1500);
  } else {
    soloGame.round++;
    getElementById('btn-solo-next')?.classList.remove('hidden');
  }
}

export function nextSoloRound(): void {
  if (!soloGame) return;

  const soloRound = getElementById('solo-round');
  if (soloRound) soloRound.textContent = String(soloGame.round);

  getElementById('solo-result')?.classList.add('hidden');
  getElementById('btn-solo-next')?.classList.add('hidden');
  getElementById('solo-move-buttons')?.classList.remove('hidden');

  document
    .querySelectorAll('.solo-move-btn')
    .forEach((btn) => btn.classList.remove('selected'));

  startSoloShotClock();
}

function endSoloGame(): void {
  if (!soloGame) return;

  const won = soloGame.playerScore >= soloGame.winsNeeded;

  const soloEndResult = getElementById('solo-end-result');
  if (soloEndResult) {
    soloEndResult.textContent = won ? 'YOU WIN!' : 'COMPUTER WINS!';
  }

  const soloEndScores = getElementById('solo-end-scores');
  if (soloEndScores) {
    clearElement(soloEndScores);
    const youDiv = document.createElement('div');
    youDiv.textContent = `You: ${soloGame.playerScore}`;
    const compDiv = document.createElement('div');
    compDiv.textContent = `Computer: ${soloGame.computerScore}`;
    soloEndScores.appendChild(youDiv);
    soloEndScores.appendChild(compDiv);
  }

  saveSoloRecord({
    won,
    myScore: soloGame.playerScore,
    computerScore: soloGame.computerScore,
  });

  showScreen('soloEnd');
  log(
    won ? 'You won the solo game!' : 'Computer won the solo game.',
    won ? 'win' : 'lose'
  );
}

export function quitSoloGame(): void {
  if (soloGame) {
    if (soloGame.shotClockInterval) clearInterval(soloGame.shotClockInterval);
    if (soloGame.shotClockTimer) clearTimeout(soloGame.shotClockTimer);
  }
  soloGame = null;
  showScreen('menu');
}

export function showRecords(): void {
  const records = getRecords();

  const mpRecords = getElementById('mp-records');
  if (mpRecords) {
    clearElement(mpRecords);
    if (records.multiplayer.length === 0) {
      const noRecords = document.createElement('div');
      noRecords.style.color = '#666';
      noRecords.textContent = 'No records yet';
      mpRecords.appendChild(noRecords);
    } else {
      records.multiplayer.slice(0, 10).forEach((r) => {
        const div = document.createElement('div');
        div.className = 'record-item';
        div.textContent = `${r.won ? 'WIN' : 'LOSS'} - ${r.myScore} vs ${r.opponentScore} (${new Date(r.date).toLocaleDateString()})`;
        mpRecords.appendChild(div);
      });
    }
  }

  const soloRecordsEl = getElementById('solo-records');
  if (soloRecordsEl) {
    clearElement(soloRecordsEl);
    if (records.solo.length === 0) {
      const noRecords = document.createElement('div');
      noRecords.style.color = '#666';
      noRecords.textContent = 'No records yet';
      soloRecordsEl.appendChild(noRecords);
    } else {
      records.solo.slice(0, 10).forEach((r) => {
        const div = document.createElement('div');
        div.className = 'record-item';
        div.textContent = `${r.won ? 'WIN' : 'LOSS'} - ${r.myScore} vs ${r.computerScore} (${new Date(r.date).toLocaleDateString()})`;
        soloRecordsEl.appendChild(div);
      });
    }
  }

  showScreen('records');
}

export function clearRecords(): void {
  if (confirm('Clear all records?')) {
    localStorage.removeItem('rps-records');
    showRecords();
  }
}

// ============ Player Actions ============

export function promotePlayer(targetId: string): void {
  send({ type: 'promoteToPlayer', targetId });
}

// ============ Main Message Handler ============

export function handleServerMessage(message: ServerMessage): void {
  const state = gameStore.getState();

  switch (message.type) {
    case 'connected': {
      gameStore.getState().setConnected(message.playerId, message.sessionId);

      // Check if we have a stored session to reconnect to
      const storedSessionId = localStorage.getItem('rps-session-id');
      if (storedSessionId) {
        // Show reconnecting screen and attempt reconnect
        showScreen('reconnecting');
        const reconnectMessage = getElementById('reconnect-message');
        if (reconnectMessage) {
          reconnectMessage.textContent = 'Restoring your session...';
        }
        send({ type: 'reconnect', sessionId: storedSessionId });
      } else {
        // New session - store it
        localStorage.setItem('rps-session-id', message.sessionId);
        // Check if we have a saved name
        const savedName = localStorage.getItem('rps-player-name');
        if (savedName) {
          // Auto-login and go to menu
          send({ type: 'setName', name: savedName });
        } else {
          // Show name entry screen
          showScreen('name');
        }
      }
      break;
    }

    case 'reconnected': {
      console.log('Reconnected message received:', message);
      gameStore.getState().setConnected(message.playerId, message.sessionId);
      gameStore.getState().setPlayerName(message.name);
      localStorage.setItem('rps-session-id', message.sessionId);

      const displayName = getElementById('display-name');
      if (displayName) displayName.textContent = message.name || '';

      if (message.roomGone) {
        // Room no longer exists - go to menu
        console.log('Room gone, going to menu');
        log('Your previous room no longer exists', 'system');
        showScreen('menu');
      } else if (message.roomCode) {
        // Restore to room
        console.log(
          'Restoring to room:',
          message.roomCode,
          'gameInProgress:',
          message.gameStarted
        );
        const currentPlayerId = gameStore.getState().playerId;
        const isHost = message.hostId === currentPlayerId;
        const isPlayer = message.players?.some((p) => p.id === currentPlayerId) ?? false;

        gameStore.getState().setRoom(message.roomCode, isHost, isPlayer);
        console.log('isHost:', isHost, 'isPlayer:', isPlayer);

        if (message.gameStarted && isPlayer) {
          // Restore to active game
          console.log('Restoring to game screen');
          updateGameScreen(message as RoomState);
          showScreen('game');
          log('Reconnected! Rejoined game in progress.', 'system');
        } else {
          // Restore to lobby
          console.log('Restoring to lobby');
          updateLobby(message as RoomState);
          showScreen('lobby');
          log(`Reconnected! Rejoined room ${message.roomCode}`, 'system');
        }
      } else {
        // Not in a room - go to menu
        console.log('No room, going to menu');
        log(`Welcome back, ${message.name}!`, 'system');
        showScreen('menu');
      }
      break;
    }

    case 'reconnectFailed': {
      // Clear the invalid session
      localStorage.removeItem('rps-session-id');
      // Store the new session from the current connection
      send({ type: 'getNewSession' });

      // Check if we have a saved name to auto-login
      const savedName = localStorage.getItem('rps-player-name');
      if (savedName) {
        const reconnectMessage = getElementById('reconnect-message');
        if (reconnectMessage) {
          reconnectMessage.textContent = 'Session expired. Logging you in...';
        }
        send({ type: 'setName', name: savedName });
        log('Session expired. Starting fresh.', 'system');
      } else {
        showScreen('name');
      }
      break;
    }

    case 'newSession': {
      localStorage.setItem('rps-session-id', message.sessionId);
      break;
    }

    case 'playerDisconnected': {
      log(message.message, 'system');
      break;
    }

    case 'sessionTakenOver': {
      // Another tab has taken over this session - disable this tab
      log('This session was opened in another tab', 'system');
      alert('This session has been opened in another tab. This tab will now close.');
      // Clear session so this tab doesn't try to reconnect
      localStorage.removeItem('rps-session-id');
      showScreen('name');
      break;
    }

    case 'playerReconnected': {
      log(`${message.name} reconnected!`, 'system');
      const currentPlayerId = gameStore.getState().playerId;
      const isHost = message.hostId === currentPlayerId;
      const isPlayer = message.players.some((p) => p.id === currentPlayerId);

      gameStore.getState().setRoom(message.roomCode, isHost, isPlayer);

      const currentScreen = gameStore.getState().currentScreen;
      if (currentScreen === 'lobby') {
        updateLobby(message);
      }
      break;
    }

    case 'nameSet': {
      gameStore.getState().setPlayerName(message.name);
      localStorage.setItem('rps-player-name', message.name);
      const displayName = getElementById('display-name');
      if (displayName) displayName.textContent = message.name;
      showScreen('menu');
      break;
    }

    case 'roomCreated':
    case 'joinedRoom': {
      const currentPlayerId = gameStore.getState().playerId;
      const isHost = message.hostId === currentPlayerId;
      const isPlayer = message.players.some((p) => p.id === currentPlayerId);

      gameStore.getState().setRoom(message.roomCode, isHost, isPlayer);
      updateLobby(message);
      showScreen('lobby');
      log(`Joined room ${message.roomCode}`, 'system');
      break;
    }

    case 'playerJoined':
    case 'playerPromoted':
    case 'playerLeft': {
      const currentPlayerId = gameStore.getState().playerId;
      const isHost = message.hostId === currentPlayerId;
      const isPlayer = message.players.some((p) => p.id === currentPlayerId);

      gameStore.getState().setRoom(message.roomCode, isHost, isPlayer);
      updateLobby(message);

      if (message.type === 'playerJoined') {
        log(`${message.name || 'Someone'} joined the room`, 'system');
      } else if (message.type === 'playerLeft') {
        log(`A player left the room`, 'system');
      } else if (message.type === 'playerPromoted') {
        log(`A watcher was promoted to player`, 'system');
      }
      break;
    }

    case 'gameStarted': {
      updateGameScreen(message);
      resetMoveStats('mp');
      showScreen('game');
      log('Game started!', 'system');
      break;
    }

    case 'shotClockStarted': {
      startShotClockDisplay(message.seconds);
      break;
    }

    case 'moveReceived': {
      getElementById('waiting-opponent')?.classList.remove('hidden');
      getElementById('move-buttons')?.classList.add('hidden');
      break;
    }

    case 'playerMoved': {
      log(`${message.name || 'Opponent'} has made their move`, 'system');
      break;
    }

    case 'roundResult': {
      displayRoundResult(message);
      break;
    }

    case 'tournamentEnd': {
      displayTournamentEnd(message);
      break;
    }

    case 'gameForfeit': {
      if (shotClockInterval) {
        clearInterval(shotClockInterval);
        shotClockInterval = null;
      }

      const state = gameStore.getState();
      const isWinner = message.winnerId === state.playerId;
      const isForfeiter = message.forfeiterId === state.playerId;

      // Save record
      saveMultiplayerRecord({
        won: isWinner,
        opponent: isWinner ? message.forfeiterName : message.winnerName,
        myScore: message.scores[state.playerId || ''] || 0,
        opponentScore: Object.entries(message.scores).find(([id]) => id !== state.playerId)?.[1] || 0,
      });

      if (isForfeiter) {
        // Forfeiter leaves room and goes back to multiplayer lobby
        log('You forfeited.', 'lose');
        send({ type: 'leaveRoom' });
        gameStore.getState().leaveRoom();
        showScreen('lobbyList');
        send({ type: 'getPublicRooms' });
      } else {
        // Winner sees tournament end screen
        const tournamentWinner = getElementById('tournament-winner');
        if (tournamentWinner) {
          tournamentWinner.textContent = `YOU WIN! ${message.forfeiterName} forfeited.`;
        }

        const finalScoresDiv = getElementById('final-scores');
        if (finalScoresDiv) {
          clearElement(finalScoresDiv);
          const scoreText = document.createElement('div');
          scoreText.textContent = 'Game ended by forfeit';
          finalScoresDiv.appendChild(scoreText);
        }

        showScreen('tournamentEnd');
        log('Opponent forfeited - you win!', 'win');
      }
      break;
    }

    case 'tournamentReset': {
      updateLobby(message);
      showScreen('lobby');
      log('Tournament reset', 'system');
      break;
    }

    case 'returnedToLobby': {
      updateLobby(message);
      showScreen('lobby');
      break;
    }

    case 'leftRoom': {
      gameStore.getState().leaveRoom();
      // Clear pending invitations since we left the room
      pendingInvitations.clear();
      showScreen('menu');
      log('Left the room', 'system');
      break;
    }

    case 'error': {
      log(`Error: ${message.message}`, 'lose');
      alert(message.message);
      break;
    }

    case 'onlineUsers': {
      updateOnlineUsers(message.users, message.count);
      break;
    }

    case 'publicRooms':
    case 'roomListUpdated': {
      updatePublicRooms(message.rooms);
      break;
    }

    case 'playerReady': {
      log(`${message.name} is ready to play again`, 'system');
      updateLobby(message);
      break;
    }

    case 'allPlayersReady': {
      log('All players ready - starting game!', 'system');
      // The gameStarted message will handle the screen transition
      break;
    }

    case 'roomSettingsUpdated': {
      updateLobby(message);
      log(`Settings updated: Best of ${message.settings.bestOf}, Shot Clock: ${message.settings.shotClock}s`, 'system');
      break;
    }

    case 'invitationSent': {
      // Track the pending invitation
      pendingInvitations.set(message.targetId, true);
      log(`Invitation sent to ${message.targetName}`, 'system');
      // Refresh the online users panel to show the pending state
      send({ type: 'getOnlineUsers' });
      break;
    }

    case 'invitationReceived': {
      // Store the invitation
      receivedInvitations.set(message.roomCode, {
        fromId: message.fromId,
        fromName: message.fromName,
        settings: message.settings,
      });
      // Show the invitation modal
      showInvitationModal(message.fromName, message.roomCode, message.fromId, message.settings);
      log(`${message.fromName} invited you to play!`, 'system');
      break;
    }

    case 'invitationAccepted': {
      // Remove from pending invitations
      pendingInvitations.delete(message.playerId);
      log(`${message.playerName} accepted the invitation and joined!`, 'system');
      // Update the lobby
      const currentPlayerId = gameStore.getState().playerId;
      const isHost = message.hostId === currentPlayerId;
      const isPlayer = message.players.some((p) => p.id === currentPlayerId);
      gameStore.getState().setRoom(message.roomCode, isHost, isPlayer);
      updateLobby(message);
      break;
    }

    case 'invitationDeclined': {
      // Remove from pending invitations
      pendingInvitations.delete(message.targetId);
      log(`${message.targetName} declined the invitation`, 'system');
      // Refresh the online users panel
      send({ type: 'getOnlineUsers' });
      break;
    }

    case 'invitationCancelled': {
      // Remove the received invitation
      receivedInvitations.delete(message.roomCode);
      hideInvitationModal();
      log(`${message.fromName} cancelled the invitation`, 'system');
      break;
    }
  }
}
