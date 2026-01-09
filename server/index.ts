// server/index.ts

import type { ServerWebSocket } from "bun";
import {
  determineWinner,
  generatePlayerId,
  generateRoomCode,
  generateSessionId,
  getRandomMove,
} from "../shared/logic/game";
import type {
  ClientMessage,
  OnlineUser,
  Player,
  PlayerRoundResult,
  PublicRoomInfo,
  RoomState,
  ServerMessage,
} from "../shared/types/messages";
import {
  clients,
  deleteClient,
  deleteRoom,
  deleteSession,
  getClient,
  getRoom,
  getSession,
  rooms,
  sessions,
  setClient,
  setRoom,
  setSession,
} from "./state";
import type { Client, Room, Session, WebSocketData } from "./types";
import { RECONNECT_GRACE_PERIOD } from "./types";

const PORT = process.env.PORT || 3001;

// WebSocket readyState constant - using numeric value directly for Bun compatibility
const WS_OPEN = 1;

// Helper function to send typed messages
function send(
  ws: ServerWebSocket<WebSocketData>,
  message: ServerMessage
): void {
  ws.send(JSON.stringify(message));
}

// Broadcast a message to all clients in a room
function broadcastToRoom(
  roomCode: string,
  message: ServerMessage,
  excludeWs: ServerWebSocket<WebSocketData> | null = null
): void {
  const room = getRoom(roomCode);
  if (!room) {
    return;
  }

  const allInRoom = [...room.players, ...room.watchers];
  for (const playerId of allInRoom) {
    const client = getClient(playerId);
    if (client && client.ws !== excludeWs && client.ws.readyState === WS_OPEN) {
      send(client.ws, message);
    }
  }
}

// Check if a player has a pending invitation from any room
function getPlayerPendingInvitation(playerId: string): string | undefined {
  for (const room of rooms.values()) {
    if (room.pendingInvitations.has(playerId)) {
      return room.roomCode;
    }
  }
  return undefined;
}

// Get list of online users
function getOnlineUsers(): OnlineUser[] {
  const users: OnlineUser[] = [];
  for (const [id, client] of clients.entries()) {
    if (client.name) {
      const pendingInvitation = getPlayerPendingInvitation(id);

      // Check if player is actively in a game (not just in a room/lobby)
      const room = client.roomCode ? getRoom(client.roomCode) : null;
      const inGame = room?.gameStarted ?? false;

      users.push({
        id,
        name: client.name,
        inRoom: inGame,
        roomCode: client.roomCode || undefined,
        pendingInvitation,
      });
    }
  }
  return users;
}

// Broadcast online users to all connected clients
function broadcastOnlineUsers(): void {
  const users = getOnlineUsers();
  const message: ServerMessage = {
    type: "onlineUsers",
    users,
    count: users.length,
  };
  for (const client of clients.values()) {
    if (client.ws.readyState === WS_OPEN) {
      send(client.ws, message);
    }
  }
}

// Get list of public rooms for the lobby
function getPublicRooms(): PublicRoomInfo[] {
  const publicRooms: PublicRoomInfo[] = [];
  for (const room of rooms.values()) {
    if (room.isPublic) {
      const hostClient = getClient(room.hostId);
      publicRooms.push({
        roomCode: room.roomCode,
        hostName: hostClient?.name || "Unknown",
        settings: room.settings,
        playerCount: room.players.length,
        watcherCount: room.watchers.length,
        hasPendingInvitations: room.pendingInvitations.size > 0,
      });
    }
  }
  return publicRooms;
}

// Broadcast room list update to clients in the lobby (not in a room)
function broadcastRoomListUpdate(): void {
  const publicRoomsList = getPublicRooms();
  const message: ServerMessage = {
    type: "roomListUpdated",
    rooms: publicRoomsList,
  };
  for (const client of clients.values()) {
    // Only send to clients not in a room (they're in the lobby)
    if (!client.roomCode && client.ws.readyState === WS_OPEN) {
      send(client.ws, message);
    }
  }
}

// Get the current state of a room for sending to clients
function getRoomState(roomCode: string): RoomState | null {
  const room = getRoom(roomCode);
  if (!room) {
    return null;
  }

  // Calculate timeouts remaining for each player
  const timeoutsRemaining: Record<string, number> = {};
  for (const playerId of room.players) {
    timeoutsRemaining[playerId] = room.timeoutsUsed[playerId] ? 0 : 1;
  }

  // Calculate active timeout info if there is one
  let activeTimeout: { playerId: string; secondsRemaining: number } | null =
    null;
  if (room.activeTimeout) {
    const secondsRemaining = Math.max(
      0,
      Math.ceil((room.activeTimeout.endsAt - Date.now()) / 1000)
    );
    activeTimeout = {
      playerId: room.activeTimeout.playerId,
      secondsRemaining,
    };
  }

  return {
    roomCode: room.roomCode,
    hostId: room.hostId,
    players: room.players.map((id): Player => {
      const client = getClient(id);
      return { id, name: client?.name || "Unknown" };
    }),
    watchers: room.watchers.map((id): Player => {
      const client = getClient(id);
      return { id, name: client?.name || "Unknown" };
    }),
    settings: room.settings,
    currentRound: room.currentRound,
    gameStarted: room.gameStarted,
    matchWinner: room.matchWinner,
    scores: { ...room.scores },
    readyPlayers: Array.from(room.readyPlayers),
    timeoutsRemaining,
    activeTimeout,
  };
}

// Check if there's a match winner
function checkMatchWinner(room: Room): string | null {
  const winsNeeded = room.settings.winsNeeded;
  for (const [playerId, wins] of Object.entries(room.scores)) {
    if (wins >= winsNeeded) {
      return playerId;
    }
  }
  return null;
}

// Start the shot clock for a round
function startShotClock(roomCode: string): void {
  const room = getRoom(roomCode);
  if (!room || room.settings.shotClock <= 0) {
    return;
  }

  if (room.shotClockTimer) {
    clearTimeout(room.shotClockTimer);
  }

  room.shotClockTimer = setTimeout(() => {
    handleShotClockExpiry(roomCode);
  }, room.settings.shotClock * 1000);

  broadcastToRoom(roomCode, {
    type: "shotClockStarted",
    seconds: room.settings.shotClock,
  });
}

// Handle timeout end - resume normal play
function handleTimeoutEnd(roomCode: string): void {
  const room = getRoom(roomCode);
  if (!room?.gameStarted) {
    return;
  }

  // Clear the timeout
  if (room.activeTimeout?.timer) {
    clearTimeout(room.activeTimeout.timer);
  }
  room.activeTimeout = null;

  const roomState = getRoomState(roomCode);
  if (roomState) {
    broadcastToRoom(roomCode, {
      type: "timeoutEnded",
      ...roomState,
    });
  }

  // Resume the shot clock
  startShotClock(roomCode);
}

// Handle shot clock expiry - assign random moves to players who haven't moved
function handleShotClockExpiry(roomCode: string): void {
  const room = getRoom(roomCode);
  if (!room?.gameStarted) {
    return;
  }

  // Players who haven't moved get random move
  for (const playerId of room.players) {
    if (!room.currentMoves[playerId]) {
      room.currentMoves[playerId] = getRandomMove();
      broadcastToRoom(roomCode, {
        type: "error",
        message: `${getClient(playerId)?.name || playerId} ran out of time - random move selected`,
      });
    }
  }

  // Check if round can be resolved
  if (
    room.players.length === 2 &&
    Object.keys(room.currentMoves).length === 2
  ) {
    resolveRound(roomCode);
  }
}

// Resolve a round after both players have moved
function resolveRound(roomCode: string): void {
  const room = getRoom(roomCode);
  if (!room) {
    return;
  }

  if (room.shotClockTimer) {
    clearTimeout(room.shotClockTimer);
    room.shotClockTimer = null;
  }

  const [player1Id, player2Id] = room.players;
  const move1 = room.currentMoves[player1Id];
  const move2 = room.currentMoves[player2Id];

  const result = determineWinner(move1, move2);

  let winnerId: string | null = null;
  if (result === "player1") {
    winnerId = player1Id;
  } else if (result === "player2") {
    winnerId = player2Id;
  }

  if (winnerId) {
    room.scores[winnerId] = (room.scores[winnerId] || 0) + 1;
  }

  const currentRoundNumber = room.currentRound;
  room.currentRound++;

  const player1Client = getClient(player1Id);
  const player2Client = getClient(player2Id);

  const player1Result: PlayerRoundResult = {
    id: player1Id,
    name: player1Client?.name || "Unknown",
    move: move1,
  };

  const player2Result: PlayerRoundResult = {
    id: player2Id,
    name: player2Client?.name || "Unknown",
    move: move2,
  };

  const roomState = getRoomState(roomCode);
  if (!roomState) {
    return;
  }

  const roundResult: ServerMessage = {
    type: "roundResult",
    round: currentRoundNumber,
    player1: player1Result,
    player2: player2Result,
    result,
    ...roomState,
  };

  broadcastToRoom(roomCode, roundResult);

  // Check for match winner
  const matchWinner = checkMatchWinner(room);
  if (matchWinner) {
    room.matchWinner = matchWinner;
    room.gameStarted = false;
    room.readyPlayers.clear();

    const finalRoomState = getRoomState(roomCode);
    if (finalRoomState) {
      broadcastToRoom(roomCode, {
        type: "matchEnd",
        winner: matchWinner,
        winnerName: getClient(matchWinner)?.name || "Unknown",
        ...finalRoomState,
      });
    }
  } else {
    // Reset for next round
    room.currentMoves = {};
    startShotClock(roomCode);
  }
}

function cancelHostInvitations(room: Room, playerId: string): void {
  for (const targetId of room.pendingInvitations.keys()) {
    const targetClient = getClient(targetId);
    if (targetClient && targetClient.ws.readyState === WS_OPEN) {
      send(targetClient.ws, {
        type: "invitationCancelled",
        fromId: playerId,
        fromName: getClient(playerId)?.name || "Unknown",
        roomCode: room.roomCode,
      });
    }
  }
  room.pendingInvitations.clear();
}

function removePlayerFromRoom(room: Room, playerId: string): void {
  const playerIndex = room.players.indexOf(playerId);
  if (playerIndex !== -1) {
    room.players.splice(playerIndex, 1);
  }

  const watcherIndex = room.watchers.indexOf(playerId);
  if (watcherIndex !== -1) {
    room.watchers.splice(watcherIndex, 1);
  }
}

function assignNewHost(room: Room): boolean {
  if (room.players.length > 0) {
    room.hostId = room.players[0];
    return true;
  }
  if (room.watchers.length > 0) {
    room.hostId = room.watchers[0];
    return true;
  }
  return false;
}

function resetRoomGameState(room: Room): void {
  room.gameStarted = false;
  room.matchWinner = null;
  room.currentRound = 1;
  room.currentMoves = {};
  if (room.shotClockTimer) {
    clearTimeout(room.shotClockTimer);
    room.shotClockTimer = null;
  }
}

function leaveRoom(playerId: string, roomCode: string): void {
  const room = getRoom(roomCode);
  if (!room) {
    return;
  }

  const wasPublic = room.isPublic;
  room.readyPlayers.delete(playerId);

  if (room.hostId === playerId) {
    cancelHostInvitations(room, playerId);
  }

  removePlayerFromRoom(room, playerId);

  if (room.hostId === playerId && !assignNewHost(room)) {
    deleteRoom(roomCode);
    if (wasPublic) {
      broadcastRoomListUpdate();
    }
    return;
  }

  if (room.players.length < 2) {
    resetRoomGameState(room);
  }

  const client = getClient(playerId);
  const roomState = getRoomState(roomCode);
  if (roomState) {
    broadcastToRoom(roomCode, {
      type: "playerLeft",
      playerId,
      name: client?.name || "Unknown",
      ...roomState,
    });
  }

  if (wasPublic) {
    broadcastRoomListUpdate();
  }
}

// ============ Message Handlers ============

interface MessageContext {
  ws: ServerWebSocket<WebSocketData>;
  playerId: string;
  client: Client;
}

function handleReconnectMessage(
  ctx: MessageContext,
  message: ClientMessage & { type: "reconnect" }
): void {
  const { ws, playerId, client } = ctx;
  const oldSession = getSession(message.sessionId);
  if (!oldSession) {
    send(ws, { type: "reconnectFailed", reason: "Session not found" });
    return;
  }

  if (
    oldSession.disconnectedAt &&
    Date.now() - oldSession.disconnectedAt > RECONNECT_GRACE_PERIOD
  ) {
    deleteSession(message.sessionId);
    send(ws, { type: "reconnectFailed", reason: "Session expired" });
    return;
  }

  const existingClient = getClient(oldSession.playerId);
  if (existingClient && existingClient.ws.readyState === WS_OPEN) {
    console.log(`Closing existing connection for session ${message.sessionId}`);
    send(existingClient.ws, {
      type: "sessionTakenOver",
      message: "Another tab has taken over this session",
    });
    existingClient.ws.close();
    deleteClient(oldSession.playerId);
  }

  const oldPlayerId = oldSession.playerId;
  client.name = oldSession.name;
  client.roomCode = oldSession.roomCode;
  oldSession.playerId = playerId;
  oldSession.disconnectedAt = null;
  deleteSession(client.sessionId);
  client.sessionId = message.sessionId;

  if (oldSession.roomCode) {
    restorePlayerToRoom(ctx, oldSession, oldPlayerId, message.sessionId);
  } else {
    send(ws, {
      type: "reconnected",
      playerId,
      sessionId: message.sessionId,
      name: client.name || "",
    });
  }

  broadcastOnlineUsers();
  console.log(
    `Player ${client.name} reconnected (${oldPlayerId} -> ${playerId})`
  );
}

function restorePlayerToRoom(
  ctx: MessageContext,
  oldSession: Session,
  oldPlayerId: string,
  sessionId: string
): void {
  const { ws, playerId, client } = ctx;
  const room = getRoom(oldSession.roomCode as string);

  if (!room) {
    client.roomCode = null;
    oldSession.roomCode = null;
    send(ws, {
      type: "reconnected",
      playerId,
      sessionId,
      name: client.name || "",
      roomGone: true,
    });
    return;
  }

  transferPlayerInRoom(room, oldPlayerId, playerId);

  const roomState = getRoomState(oldSession.roomCode as string);
  send(ws, {
    type: "reconnected",
    playerId,
    sessionId,
    name: client.name || "",
    ...roomState,
    gameInProgress: room.gameStarted,
  });

  if (roomState) {
    broadcastToRoom(
      oldSession.roomCode as string,
      {
        type: "playerReconnected",
        playerId,
        name: client.name || "",
        ...roomState,
      },
      ws
    );
  }
}

function transferPlayerInRoom(
  room: Room,
  oldPlayerId: string,
  newPlayerId: string
): void {
  const playerIndex = room.players.indexOf(oldPlayerId);
  if (playerIndex !== -1) {
    room.players[playerIndex] = newPlayerId;
    if (room.scores[oldPlayerId] !== undefined) {
      room.scores[newPlayerId] = room.scores[oldPlayerId];
      delete room.scores[oldPlayerId];
    }
    if (room.currentMoves[oldPlayerId] !== undefined) {
      room.currentMoves[newPlayerId] = room.currentMoves[oldPlayerId];
      delete room.currentMoves[oldPlayerId];
    }
  }

  const watcherIndex = room.watchers.indexOf(oldPlayerId);
  if (watcherIndex !== -1) {
    room.watchers[watcherIndex] = newPlayerId;
  }

  if (room.hostId === oldPlayerId) {
    room.hostId = newPlayerId;
  }
}

function createNewRoom(
  playerId: string,
  isPublic: boolean,
  settings: { winsNeeded: number; shotClock: number; bestOf: number }
): Room {
  return {
    roomCode: generateRoomCode(),
    hostId: playerId,
    players: [playerId],
    watchers: [],
    settings,
    scores: { [playerId]: 0 },
    currentMoves: {},
    currentRound: 1,
    gameStarted: false,
    matchWinner: null,
    shotClockTimer: null,
    isPublic,
    readyPlayers: new Set<string>(),
    pendingInvitations: new Map<string, number>(),
    timeoutsUsed: {},
    activeTimeout: null,
  };
}

function handleCreateRoom(
  ctx: MessageContext,
  message: ClientMessage & { type: "createRoom" }
): void {
  const { ws, playerId, client } = ctx;
  const isPublic = message.isPublic ?? false;
  const newRoom = createNewRoom(playerId, isPublic, {
    winsNeeded: message.winsNeeded || 4,
    shotClock: message.shotClock || 30,
    bestOf: message.bestOf || 7,
  });

  setRoom(newRoom.roomCode, newRoom);
  client.roomCode = newRoom.roomCode;

  const session = getSession(client.sessionId);
  if (session) {
    session.roomCode = newRoom.roomCode;
  }

  const roomState = getRoomState(newRoom.roomCode);
  if (roomState) {
    send(ws, { type: "roomCreated", ...roomState });
  }

  broadcastOnlineUsers();
  if (isPublic) {
    broadcastRoomListUpdate();
  }
}

function startNewGame(room: Room): void {
  room.gameStarted = true;
  room.currentRound = 1;
  room.scores = {};
  for (const p of room.players) {
    room.scores[p] = 0;
  }
  room.currentMoves = {};
  room.matchWinner = null;
  room.readyPlayers.clear();
  room.timeoutsUsed = {};
  room.activeTimeout = null;
}

function handleJoinRoom(
  ctx: MessageContext,
  message: ClientMessage & { type: "joinRoom" }
): void {
  const { ws, playerId, client } = ctx;
  const room = getRoom(message.roomCode);
  if (!room) {
    send(ws, { type: "error", message: "Room not found" });
    return;
  }

  const hasPlayerSlot = room.players.length < 2 && !room.gameStarted;
  const joinAsPlayer = message.asPlayer === true && hasPlayerSlot;

  if (joinAsPlayer) {
    room.players.push(playerId);
    room.scores[playerId] = 0;
  } else {
    room.watchers.push(playerId);
  }

  client.roomCode = message.roomCode;
  const session = getSession(client.sessionId);
  if (session) {
    session.roomCode = message.roomCode;
  }

  let gameAutoStarted = false;
  if (joinAsPlayer && room.players.length === 2) {
    startNewGame(room);
    gameAutoStarted = true;
  }

  const roomState = getRoomState(message.roomCode);
  if (roomState) {
    send(ws, { type: "joinedRoom", ...roomState });
    broadcastToRoom(
      message.roomCode,
      {
        type: "playerJoined",
        playerId,
        name: client.name || "",
        asWatcher: !joinAsPlayer,
        ...roomState,
      },
      ws
    );

    if (gameAutoStarted) {
      broadcastToRoom(message.roomCode, { type: "gameStarted", ...roomState });
      startShotClock(message.roomCode);
    }
  }

  broadcastOnlineUsers();
  if (room.isPublic) {
    broadcastRoomListUpdate();
  }
}

function handleMakeMove(
  ctx: MessageContext,
  message: ClientMessage & { type: "makeMove" }
): void {
  const { ws, playerId, client } = ctx;
  if (!client.roomCode) {
    return;
  }
  const room = getRoom(client.roomCode);
  if (!room?.gameStarted) {
    send(ws, { type: "error", message: "Game not in progress" });
    return;
  }
  if (!room.players.includes(playerId)) {
    send(ws, { type: "error", message: "You are not a player" });
    return;
  }
  if (room.currentMoves[playerId]) {
    send(ws, { type: "error", message: "Already made a move this round" });
    return;
  }

  room.currentMoves[playerId] = message.move;
  send(ws, { type: "moveReceived" });
  broadcastToRoom(
    client.roomCode,
    { type: "playerMoved", playerId, name: client.name || "Unknown" },
    ws
  );

  if (
    room.players.length === 2 &&
    Object.keys(room.currentMoves).length === 2
  ) {
    resolveRound(client.roomCode);
  }
}

function handleForfeitGame(ctx: MessageContext): void {
  const { ws, playerId, client } = ctx;
  if (!client.roomCode) {
    return;
  }
  const room = getRoom(client.roomCode);
  if (!room?.gameStarted) {
    send(ws, { type: "error", message: "No active game to forfeit" });
    return;
  }
  if (!room.players.includes(playerId)) {
    send(ws, { type: "error", message: "You are not a player" });
    return;
  }

  if (room.shotClockTimer) {
    clearTimeout(room.shotClockTimer);
    room.shotClockTimer = null;
  }

  const winnerId = room.players.find((p) => p !== playerId);
  if (!winnerId) {
    return;
  }

  const winnerClient = getClient(winnerId);
  room.gameStarted = false;
  room.matchWinner = winnerId;
  room.readyPlayers.clear();

  const roomState = getRoomState(client.roomCode);
  if (roomState) {
    broadcastToRoom(client.roomCode, {
      type: "gameForfeit",
      forfeiterId: playerId,
      forfeiterName: client.name || "Unknown",
      winnerId,
      winnerName: winnerClient?.name || "Unknown",
      ...roomState,
    });
  }
}

function handleCallTimeout(ctx: MessageContext): void {
  const { ws, playerId, client } = ctx;
  if (!client.roomCode) {
    return;
  }
  const room = getRoom(client.roomCode);
  if (!room?.gameStarted) {
    send(ws, { type: "error", message: "No active game" });
    return;
  }
  if (!room.players.includes(playerId)) {
    send(ws, { type: "error", message: "You are not a player" });
    return;
  }
  if (room.settings.shotClock <= 0) {
    send(ws, {
      type: "error",
      message: "Timeouts not available without shot clock",
    });
    return;
  }
  if (room.timeoutsUsed[playerId]) {
    send(ws, { type: "error", message: "You have already used your timeout" });
    return;
  }
  if (room.activeTimeout) {
    send(ws, { type: "error", message: "A timeout is already active" });
    return;
  }

  room.timeoutsUsed[playerId] = true;
  const timeoutDuration = Math.max(room.settings.shotClock, 30);

  if (room.shotClockTimer) {
    clearTimeout(room.shotClockTimer);
    room.shotClockTimer = null;
  }

  room.activeTimeout = {
    playerId,
    endsAt: Date.now() + timeoutDuration * 1000,
    timer: setTimeout(() => {
      handleTimeoutEnd(client.roomCode as string);
    }, timeoutDuration * 1000),
  };

  const roomState = getRoomState(client.roomCode);
  if (roomState) {
    broadcastToRoom(client.roomCode, {
      type: "timeoutStarted",
      playerId,
      playerName: client.name || "Unknown",
      seconds: timeoutDuration,
      ...roomState,
    });
  }
}

function handleLeaveRoom(ctx: MessageContext): void {
  const { ws, playerId, client } = ctx;
  if (!client.roomCode) {
    return;
  }
  const roomCode = client.roomCode;
  const room = getRoom(roomCode);
  const wasPublic = room?.isPublic ?? false;

  leaveRoom(playerId, roomCode);
  client.roomCode = null;
  const session = getSession(client.sessionId);
  if (session) {
    session.roomCode = null;
  }
  send(ws, { type: "leftRoom" });
  broadcastOnlineUsers();
  if (wasPublic) {
    broadcastRoomListUpdate();
  }
}

function handleReadyToPlay(ctx: MessageContext): void {
  const { ws, playerId, client } = ctx;
  if (!client.roomCode) {
    return;
  }
  const room = getRoom(client.roomCode);
  if (!room) {
    return;
  }
  if (!room.players.includes(playerId)) {
    send(ws, { type: "error", message: "You are not a player" });
    return;
  }
  if (room.gameStarted) {
    send(ws, { type: "error", message: "Game already in progress" });
    return;
  }

  room.readyPlayers.add(playerId);
  const roomState = getRoomState(client.roomCode);
  if (!roomState) {
    return;
  }

  if (room.readyPlayers.size === 2 && room.players.length === 2) {
    startNewGame(room);
    const newRoomState = getRoomState(client.roomCode);
    if (newRoomState) {
      broadcastToRoom(client.roomCode, {
        type: "allPlayersReady",
        ...newRoomState,
      });
      broadcastToRoom(client.roomCode, {
        type: "gameStarted",
        ...newRoomState,
      });
    }
    startShotClock(client.roomCode);
  } else {
    broadcastToRoom(client.roomCode, {
      type: "playerReady",
      playerId,
      name: client.name || "Unknown",
      readyPlayers: Array.from(room.readyPlayers),
      ...roomState,
    });
  }
}

function handleInvitePlayer(
  ctx: MessageContext,
  message: ClientMessage & { type: "invitePlayer" }
): void {
  const { ws, playerId, client } = ctx;
  const targetClient = getClient(message.targetId);
  if (!targetClient) {
    send(ws, { type: "error", message: "Player not found" });
    return;
  }

  const targetRoom = targetClient.roomCode
    ? getRoom(targetClient.roomCode)
    : null;
  if (targetRoom?.gameStarted) {
    send(ws, { type: "error", message: "Player is in an active game" });
    return;
  }

  const existingInvitation = getPlayerPendingInvitation(message.targetId);
  if (existingInvitation) {
    send(ws, {
      type: "error",
      message: "Player already has a pending invitation",
    });
    return;
  }

  let room: Room;
  if (client.roomCode) {
    const existingRoom = getRoom(client.roomCode);
    if (!existingRoom) {
      send(ws, { type: "error", message: "Room not found" });
      return;
    }
    if (existingRoom.hostId !== playerId) {
      send(ws, { type: "error", message: "Only the host can invite players" });
      return;
    }
    if (existingRoom.players.length >= 2) {
      send(ws, {
        type: "error",
        message: "Room is full, no player slot available",
      });
      return;
    }
    room = existingRoom;
  } else {
    room = createNewRoom(playerId, true, {
      winsNeeded: 4,
      shotClock: 30,
      bestOf: 7,
    });
    setRoom(room.roomCode, room);
    client.roomCode = room.roomCode;

    const session = getSession(client.sessionId);
    if (session) {
      session.roomCode = room.roomCode;
    }

    const roomState = getRoomState(room.roomCode);
    if (roomState) {
      send(ws, { type: "roomCreated", ...roomState });
    }
    broadcastRoomListUpdate();
  }

  if (room.pendingInvitations.has(message.targetId)) {
    send(ws, {
      type: "error",
      message: "Already sent invitation to this player",
    });
    return;
  }

  room.pendingInvitations.set(message.targetId, Date.now());
  send(ws, {
    type: "invitationSent",
    targetId: message.targetId,
    targetName: targetClient.name || "Unknown",
  });
  send(targetClient.ws, {
    type: "invitationReceived",
    fromId: playerId,
    fromName: client.name || "Unknown",
    roomCode: room.roomCode,
    settings: room.settings,
  });
  broadcastOnlineUsers();
}

function handleAcceptInvitation(
  ctx: MessageContext,
  message: ClientMessage & { type: "acceptInvitation" }
): void {
  const { ws, playerId, client } = ctx;
  const room = getRoom(message.roomCode);
  if (!room) {
    send(ws, { type: "error", message: "Room no longer exists" });
    return;
  }

  if (!room.pendingInvitations.has(playerId)) {
    send(ws, { type: "error", message: "No pending invitation found" });
    return;
  }

  if (room.players.length >= 2) {
    send(ws, { type: "error", message: "Room is now full" });
    room.pendingInvitations.delete(playerId);
    return;
  }

  room.pendingInvitations.delete(playerId);

  const watcherIndex = room.watchers.indexOf(playerId);
  if (watcherIndex !== -1) {
    room.watchers.splice(watcherIndex, 1);
  } else {
    client.roomCode = message.roomCode;
    const session = getSession(client.sessionId);
    if (session) {
      session.roomCode = message.roomCode;
    }
  }

  room.players.push(playerId);
  room.scores[playerId] = 0;

  if (room.players.length === 2) {
    startNewGame(room);
  }

  const roomState = getRoomState(message.roomCode);
  if (roomState) {
    send(ws, { type: "joinedRoom", ...roomState });
    broadcastToRoom(
      message.roomCode,
      {
        type: "invitationAccepted",
        playerId,
        playerName: client.name || "Unknown",
        ...roomState,
      },
      ws
    );

    if (room.gameStarted) {
      broadcastToRoom(message.roomCode, { type: "gameStarted", ...roomState });
      startShotClock(message.roomCode);
    }
  }

  broadcastOnlineUsers();
  if (room.isPublic) {
    broadcastRoomListUpdate();
  }
}

function handlePromoteToPlayer(
  ctx: MessageContext,
  message: ClientMessage & { type: "promoteToPlayer" }
): void {
  const { ws, playerId, client } = ctx;
  if (!client.roomCode) {
    return;
  }
  const room = getRoom(client.roomCode);
  if (!room || room.hostId !== playerId) {
    send(ws, { type: "error", message: "Only host can promote players" });
    return;
  }
  if (room.players.length >= 2) {
    send(ws, { type: "error", message: "Room already has 2 players" });
    return;
  }
  const watcherIndex = room.watchers.indexOf(message.targetId);
  if (watcherIndex === -1) {
    send(ws, { type: "error", message: "Player not found in watchers" });
    return;
  }
  room.watchers.splice(watcherIndex, 1);
  room.players.push(message.targetId);
  room.scores[message.targetId] = 0;

  const targetClient = getClient(message.targetId);
  const roomState = getRoomState(client.roomCode);
  if (roomState) {
    broadcastToRoom(client.roomCode, {
      type: "playerPromoted",
      playerId: message.targetId,
      name: targetClient?.name || "",
      ...roomState,
    });
  }
}

function handleRequestToPlay(ctx: MessageContext): void {
  const { ws, playerId, client } = ctx;
  if (!client.roomCode) {
    return;
  }
  const room = getRoom(client.roomCode);
  if (!room) {
    return;
  }
  if (room.players.length >= 2) {
    send(ws, { type: "error", message: "Room already has 2 players" });
    return;
  }
  const watcherIndex = room.watchers.indexOf(playerId);
  if (watcherIndex === -1) {
    send(ws, { type: "error", message: "You are not a watcher" });
    return;
  }
  room.watchers.splice(watcherIndex, 1);
  room.players.push(playerId);
  room.scores[playerId] = 0;

  if (room.players.length === 2) {
    startNewGame(room);
    const roomState = getRoomState(client.roomCode);
    if (roomState) {
      broadcastToRoom(client.roomCode, {
        type: "allPlayersReady",
        ...roomState,
      });
      startShotClock(client.roomCode);
    }
  } else {
    const roomState = getRoomState(client.roomCode);
    if (roomState) {
      broadcastToRoom(client.roomCode, {
        type: "playerPromoted",
        playerId,
        name: client.name || "",
        ...roomState,
      });
    }
  }
}

function handleRestartMatch(ctx: MessageContext): void {
  const { ws, playerId, client } = ctx;
  if (!client.roomCode) {
    return;
  }
  const room = getRoom(client.roomCode);
  if (!room || room.hostId !== playerId) {
    send(ws, { type: "error", message: "Only host can restart" });
    return;
  }
  room.gameStarted = false;
  room.currentRound = 1;
  room.scores = {};
  for (const p of room.players) {
    room.scores[p] = 0;
  }
  room.currentMoves = {};
  room.matchWinner = null;
  if (room.shotClockTimer) {
    clearTimeout(room.shotClockTimer);
    room.shotClockTimer = null;
  }
  room.timeoutsUsed = {};
  if (room.activeTimeout?.timer) {
    clearTimeout(room.activeTimeout.timer);
  }
  room.activeTimeout = null;

  const roomState = getRoomState(client.roomCode);
  if (roomState) {
    broadcastToRoom(client.roomCode, { type: "matchReset", ...roomState });
  }
}

function handleUpdateRoomSettings(
  ctx: MessageContext,
  message: ClientMessage & { type: "updateRoomSettings" }
): void {
  const { ws, playerId, client } = ctx;
  if (!client.roomCode) {
    return;
  }
  const room = getRoom(client.roomCode);
  if (!room) {
    return;
  }
  if (room.hostId !== playerId) {
    send(ws, { type: "error", message: "Only host can change settings" });
    return;
  }
  if (room.gameStarted) {
    send(ws, { type: "error", message: "Cannot change settings during game" });
    return;
  }

  const bestOf = Math.max(1, Math.min(21, message.bestOf));
  const shotClock = Math.max(0, Math.min(120, message.shotClock));
  const winsNeeded = Math.ceil(bestOf / 2);

  room.settings = { bestOf, shotClock, winsNeeded };

  const roomState = getRoomState(client.roomCode);
  if (roomState) {
    broadcastToRoom(client.roomCode, {
      type: "roomSettingsUpdated",
      ...roomState,
      settings: room.settings,
    });
  }

  if (room.isPublic) {
    broadcastRoomListUpdate();
  }
}

function handleInviteWatcher(
  ctx: MessageContext,
  message: ClientMessage & { type: "inviteWatcher" }
): void {
  const { ws, playerId, client } = ctx;
  if (!client.roomCode) {
    send(ws, {
      type: "error",
      message: "You must be in a room to invite watchers",
    });
    return;
  }
  const room = getRoom(client.roomCode);
  if (!room || room.hostId !== playerId) {
    send(ws, { type: "error", message: "Only host can invite watchers" });
    return;
  }
  if (room.players.length >= 2) {
    send(ws, { type: "error", message: "Room already has 2 players" });
    return;
  }
  if (!room.watchers.includes(message.targetId)) {
    send(ws, {
      type: "error",
      message: "Player is not a watcher in this room",
    });
    return;
  }

  const targetWatcher = getClient(message.targetId);
  if (!targetWatcher) {
    send(ws, { type: "error", message: "Watcher not found" });
    return;
  }

  if (room.pendingInvitations.has(message.targetId)) {
    send(ws, {
      type: "error",
      message: "Already sent invitation to this watcher",
    });
    return;
  }

  room.pendingInvitations.set(message.targetId, Date.now());
  send(ws, {
    type: "invitationSent",
    targetId: message.targetId,
    targetName: targetWatcher.name || "Unknown",
  });
  send(targetWatcher.ws, {
    type: "invitationReceived",
    fromId: playerId,
    fromName: client.name || "Unknown",
    roomCode: room.roomCode,
    settings: room.settings,
  });
}

function handleDeclineInvitation(
  ctx: MessageContext,
  message: ClientMessage & { type: "declineInvitation" }
): void {
  const { playerId, client } = ctx;
  const room = getRoom(message.roomCode);
  if (!room) {
    return;
  }

  room.pendingInvitations.delete(playerId);

  const hostClient = getClient(room.hostId);
  if (hostClient && hostClient.ws.readyState === WS_OPEN) {
    send(hostClient.ws, {
      type: "invitationDeclined",
      targetId: playerId,
      targetName: client.name || "Unknown",
    });
  }
  broadcastOnlineUsers();
}

function handleCancelInvitation(
  ctx: MessageContext,
  message: ClientMessage & { type: "cancelInvitation" }
): void {
  const { ws, playerId, client } = ctx;
  if (!client.roomCode) {
    return;
  }
  const room = getRoom(client.roomCode);
  if (!room) {
    return;
  }
  if (room.hostId !== playerId) {
    send(ws, {
      type: "error",
      message: "Only the host can cancel invitations",
    });
    return;
  }
  if (!room.pendingInvitations.has(message.targetId)) {
    send(ws, {
      type: "error",
      message: "No pending invitation to this player",
    });
    return;
  }

  room.pendingInvitations.delete(message.targetId);

  const targetClient = getClient(message.targetId);
  if (targetClient && targetClient.ws.readyState === WS_OPEN) {
    send(targetClient.ws, {
      type: "invitationCancelled",
      fromId: playerId,
      fromName: client.name || "Unknown",
      roomCode: room.roomCode,
    });
  }
  broadcastOnlineUsers();
}

// Handle incoming WebSocket messages
function handleMessage(
  ws: ServerWebSocket<WebSocketData>,
  playerId: string,
  message: ClientMessage
): void {
  const client = getClient(playerId);
  if (!client) {
    return;
  }

  const ctx: MessageContext = { ws, playerId, client };

  switch (message.type) {
    case "setName":
      client.name = message.name;
      send(ws, { type: "nameSet", name: message.name });
      broadcastOnlineUsers();
      break;

    case "getOnlineUsers": {
      const users = getOnlineUsers();
      send(ws, { type: "onlineUsers", users, count: users.length });
      break;
    }

    case "getPublicRooms":
      send(ws, { type: "publicRooms", rooms: getPublicRooms() });
      break;

    case "getNewSession":
      send(ws, { type: "newSession", sessionId: client.sessionId });
      break;

    case "reconnect":
      handleReconnectMessage(ctx, message);
      break;

    case "createRoom":
      handleCreateRoom(ctx, message);
      break;

    case "joinRoom":
      handleJoinRoom(ctx, message);
      break;

    case "promoteToPlayer":
      handlePromoteToPlayer(ctx, message);
      break;

    case "requestToPlay":
      handleRequestToPlay(ctx);
      break;

    case "makeMove":
      handleMakeMove(ctx, message);
      break;

    case "forfeitGame":
      handleForfeitGame(ctx);
      break;

    case "callTimeout":
      handleCallTimeout(ctx);
      break;

    case "leaveRoom":
      handleLeaveRoom(ctx);
      break;

    case "returnToLobby": {
      if (!client.roomCode) {
        return;
      }
      const roomState = getRoomState(client.roomCode);
      if (roomState) {
        send(ws, { type: "returnedToLobby", ...roomState });
      }
      break;
    }

    case "restartMatch":
      handleRestartMatch(ctx);
      break;

    case "readyToPlay":
      handleReadyToPlay(ctx);
      break;

    case "updateRoomSettings":
      handleUpdateRoomSettings(ctx, message);
      break;

    case "invitePlayer":
      handleInvitePlayer(ctx, message);
      break;

    case "inviteWatcher":
      handleInviteWatcher(ctx, message);
      break;

    case "acceptInvitation":
      handleAcceptInvitation(ctx, message);
      break;

    case "declineInvitation":
      handleDeclineInvitation(ctx, message);
      break;

    case "cancelInvitation":
      handleCancelInvitation(ctx, message);
      break;

    default:
      break;
  }
}

// Cleanup stale sessions periodically
setInterval(() => {
  const now = Date.now();
  let needsBroadcast = false;
  for (const [sessionId, session] of sessions.entries()) {
    if (
      session.disconnectedAt &&
      now - session.disconnectedAt > RECONNECT_GRACE_PERIOD
    ) {
      // Session expired, remove player from room if still there
      if (session.roomCode) {
        leaveRoom(session.playerId, session.roomCode);
        needsBroadcast = true;
      }
      deleteSession(sessionId);
      console.log(`Session ${sessionId} expired and cleaned up`);
    }
  }
  // Broadcast online users if any sessions were cleaned up
  if (needsBroadcast) {
    broadcastOnlineUsers();
  }
}, 30_000); // Check every 30 seconds

// Start the Bun server
const server = Bun.serve<WebSocketData>({
  port: PORT,
  fetch(req, server) {
    // Handle WebSocket upgrade
    if (server.upgrade(req, { data: { playerId: generatePlayerId() } })) {
      return;
    }

    // Serve static files from public/
    const url = new URL(req.url);
    const filePath = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = Bun.file(`public${filePath}`);
    return new Response(file);
  },
  websocket: {
    open(ws) {
      const playerId = ws.data.playerId;
      const sessionId = generateSessionId();

      const client: Client = {
        ws,
        name: null,
        roomCode: null,
        sessionId,
      };
      setClient(playerId, client);

      const session: Session = {
        playerId,
        name: null,
        roomCode: null,
        disconnectedAt: null,
      };
      setSession(sessionId, session);

      send(ws, { type: "connected", playerId, sessionId });
    },

    message(ws, message) {
      const playerId = ws.data.playerId;
      try {
        const msg = JSON.parse(message.toString()) as ClientMessage;
        console.log("Received message:", msg.type, "from", playerId);
        handleMessage(ws, playerId, msg);
      } catch (e) {
        console.error("Invalid message:", e);
      }
    },

    close(ws) {
      const playerId = ws.data.playerId;
      const client = getClient(playerId);
      if (client) {
        // Mark session as disconnected but don't remove from room yet
        const session = getSession(client.sessionId);
        if (session) {
          session.disconnectedAt = Date.now();
          session.name = client.name;
          session.roomCode = client.roomCode;
        }
        // Remove client but keep session for potential reconnect
        deleteClient(playerId);
        broadcastOnlineUsers();

        // Notify room that player disconnected (but may reconnect)
        if (client.roomCode) {
          broadcastToRoom(client.roomCode, {
            type: "playerDisconnected",
            playerId,
            name: client.name || "",
            message: `${client.name || "A player"} disconnected. Waiting for reconnect...`,
          });
        }
      }
    },
  },
});

console.log(`RPS Server running on http://localhost:${server.port}`);
