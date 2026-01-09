// server/index.ts

import type { ServerWebSocket } from 'bun';
import type {
  ClientMessage,
  ServerMessage,
  Move,
  RoomSettings,
  RoomState,
  OnlineUser,
  Player,
  PlayerRoundResult,
  RoundResultType,
  PublicRoomInfo,
} from '../shared/types';
import {
  determineWinner,
  generateRoomCode,
  generatePlayerId,
  generateSessionId,
  getRandomMove,
} from '../shared/logic';
import type { Client, Session, Room, WebSocketData } from './types';
import { RECONNECT_GRACE_PERIOD } from './types';
import {
  rooms,
  clients,
  sessions,
  getClient,
  getSession,
  getRoom,
  setClient,
  setSession,
  setRoom,
  deleteClient,
  deleteSession,
  deleteRoom,
} from './state';

const PORT = process.env.PORT || 3001;

// WebSocket readyState constant - using numeric value directly for Bun compatibility
const WS_OPEN = 1;

// Helper function to send typed messages
function send(ws: ServerWebSocket<WebSocketData>, message: ServerMessage): void {
  ws.send(JSON.stringify(message));
}

// Broadcast a message to all clients in a room
function broadcastToRoom(
  roomCode: string,
  message: ServerMessage,
  excludeWs: ServerWebSocket<WebSocketData> | null = null
): void {
  const room = getRoom(roomCode);
  if (!room) return;

  const allInRoom = [...room.players, ...room.watchers];
  allInRoom.forEach((playerId) => {
    const client = getClient(playerId);
    if (client && client.ws !== excludeWs && client.ws.readyState === WS_OPEN) {
      send(client.ws, message);
    }
  });
}

// Get list of online users
function getOnlineUsers(): OnlineUser[] {
  const users: OnlineUser[] = [];
  clients.forEach((client, id) => {
    if (client.name) {
      // Check if this player has any pending invitations
      let pendingInvitation: string | undefined;
      rooms.forEach((room) => {
        if (room.pendingInvitations.has(id)) {
          pendingInvitation = room.roomCode;
        }
      });

      users.push({
        id,
        name: client.name,
        inRoom: client.roomCode ? true : false,
        roomCode: client.roomCode || undefined,
        pendingInvitation,
      });
    }
  });
  return users;
}

// Broadcast online users to all connected clients
function broadcastOnlineUsers(): void {
  const users = getOnlineUsers();
  const message: ServerMessage = { type: 'onlineUsers', users, count: users.length };
  clients.forEach((client) => {
    if (client.ws.readyState === WS_OPEN) {
      send(client.ws, message);
    }
  });
}

// Get list of public rooms for the lobby
function getPublicRooms(): PublicRoomInfo[] {
  const publicRooms: PublicRoomInfo[] = [];
  rooms.forEach((room) => {
    if (room.isPublic) {
      const hostClient = getClient(room.hostId);
      publicRooms.push({
        roomCode: room.roomCode,
        hostName: hostClient?.name || 'Unknown',
        settings: room.settings,
        playerCount: room.players.length,
        watcherCount: room.watchers.length,
      });
    }
  });
  return publicRooms;
}

// Broadcast room list update to clients in the lobby (not in a room)
function broadcastRoomListUpdate(): void {
  const publicRoomsList = getPublicRooms();
  const message: ServerMessage = { type: 'roomListUpdated', rooms: publicRoomsList };
  clients.forEach((client) => {
    // Only send to clients not in a room (they're in the lobby)
    if (!client.roomCode && client.ws.readyState === WS_OPEN) {
      send(client.ws, message);
    }
  });
}

// Get the current state of a room for sending to clients
function getRoomState(roomCode: string): RoomState | null {
  const room = getRoom(roomCode);
  if (!room) return null;

  return {
    roomCode: room.roomCode,
    hostId: room.hostId,
    players: room.players.map((id): Player => {
      const client = getClient(id);
      return { id, name: client?.name || 'Unknown' };
    }),
    watchers: room.watchers.map((id): Player => {
      const client = getClient(id);
      return { id, name: client?.name || 'Unknown' };
    }),
    settings: room.settings,
    currentRound: room.currentRound,
    gameStarted: room.gameStarted,
    tournamentWinner: room.tournamentWinner,
    scores: { ...room.scores },
    readyPlayers: Array.from(room.readyPlayers),
  };
}

// Check if there's a tournament winner
function checkTournamentWinner(room: Room): string | null {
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
  if (!room || room.settings.shotClock <= 0) return;

  if (room.shotClockTimer) {
    clearTimeout(room.shotClockTimer);
  }

  room.shotClockTimer = setTimeout(() => {
    handleShotClockExpiry(roomCode);
  }, room.settings.shotClock * 1000);

  broadcastToRoom(roomCode, {
    type: 'shotClockStarted',
    seconds: room.settings.shotClock,
  });
}

// Handle shot clock expiry - assign random moves to players who haven't moved
function handleShotClockExpiry(roomCode: string): void {
  const room = getRoom(roomCode);
  if (!room || !room.gameStarted) return;

  // Players who haven't moved get random move
  room.players.forEach((playerId) => {
    if (!room.currentMoves[playerId]) {
      room.currentMoves[playerId] = getRandomMove();
      broadcastToRoom(roomCode, {
        type: 'error',
        message: `${getClient(playerId)?.name || playerId} ran out of time - random move selected`,
      });
    }
  });

  // Check if round can be resolved
  if (room.players.length === 2 && Object.keys(room.currentMoves).length === 2) {
    resolveRound(roomCode);
  }
}

// Resolve a round after both players have moved
function resolveRound(roomCode: string): void {
  const room = getRoom(roomCode);
  if (!room) return;

  if (room.shotClockTimer) {
    clearTimeout(room.shotClockTimer);
    room.shotClockTimer = null;
  }

  const [player1Id, player2Id] = room.players;
  const move1 = room.currentMoves[player1Id];
  const move2 = room.currentMoves[player2Id];

  const result = determineWinner(move1, move2);

  let winnerId: string | null = null;
  if (result === 'player1') winnerId = player1Id;
  else if (result === 'player2') winnerId = player2Id;

  if (winnerId) {
    room.scores[winnerId] = (room.scores[winnerId] || 0) + 1;
  }

  const currentRoundNumber = room.currentRound;
  room.currentRound++;

  const player1Client = getClient(player1Id);
  const player2Client = getClient(player2Id);

  const player1Result: PlayerRoundResult = {
    id: player1Id,
    name: player1Client?.name || 'Unknown',
    move: move1,
  };

  const player2Result: PlayerRoundResult = {
    id: player2Id,
    name: player2Client?.name || 'Unknown',
    move: move2,
  };

  const roomState = getRoomState(roomCode);
  if (!roomState) return;

  const roundResult: ServerMessage = {
    type: 'roundResult',
    round: currentRoundNumber,
    player1: player1Result,
    player2: player2Result,
    result,
    ...roomState,
  };

  broadcastToRoom(roomCode, roundResult);

  // Check for tournament winner
  const tournamentWinner = checkTournamentWinner(room);
  if (tournamentWinner) {
    room.tournamentWinner = tournamentWinner;
    room.gameStarted = false;
    room.readyPlayers.clear();

    const finalRoomState = getRoomState(roomCode);
    if (finalRoomState) {
      broadcastToRoom(roomCode, {
        type: 'tournamentEnd',
        winner: tournamentWinner,
        winnerName: getClient(tournamentWinner)?.name || 'Unknown',
        ...finalRoomState,
      });
    }
  } else {
    // Reset for next round
    room.currentMoves = {};
    startShotClock(roomCode);
  }
}

// Handle a player leaving a room
function leaveRoom(playerId: string, roomCode: string): void {
  const room = getRoom(roomCode);
  if (!room) return;

  const wasPublic = room.isPublic;

  // Remove from ready players
  room.readyPlayers.delete(playerId);

  // If host is leaving, cancel all pending invitations
  if (room.hostId === playerId) {
    room.pendingInvitations.forEach((_, targetId) => {
      const targetClient = getClient(targetId);
      if (targetClient && targetClient.ws.readyState === WS_OPEN) {
        send(targetClient.ws, {
          type: 'invitationCancelled',
          fromId: playerId,
          fromName: getClient(playerId)?.name || 'Unknown',
          roomCode: room.roomCode,
        });
      }
    });
    room.pendingInvitations.clear();
  }

  const playerIndex = room.players.indexOf(playerId);
  if (playerIndex !== -1) {
    room.players.splice(playerIndex, 1);
  }

  const watcherIndex = room.watchers.indexOf(playerId);
  if (watcherIndex !== -1) {
    room.watchers.splice(watcherIndex, 1);
  }

  // If host left, assign new host or close room
  if (room.hostId === playerId) {
    if (room.players.length > 0) {
      room.hostId = room.players[0];
    } else if (room.watchers.length > 0) {
      room.hostId = room.watchers[0];
    } else {
      deleteRoom(roomCode);
      // Update public room list since room was deleted
      if (wasPublic) {
        broadcastRoomListUpdate();
      }
      return;
    }
  }

  // Stop game if less than 2 players
  if (room.players.length < 2 && room.gameStarted) {
    room.gameStarted = false;
    if (room.shotClockTimer) {
      clearTimeout(room.shotClockTimer);
      room.shotClockTimer = null;
    }
  }

  const client = getClient(playerId);
  const roomState = getRoomState(roomCode);
  if (roomState) {
    broadcastToRoom(roomCode, {
      type: 'playerLeft',
      playerId,
      name: client?.name || 'Unknown',
      ...roomState,
    });
  }

  // Update public room list since player/watcher count changed
  if (wasPublic) {
    broadcastRoomListUpdate();
  }
}

// Handle incoming WebSocket messages
function handleMessage(
  ws: ServerWebSocket<WebSocketData>,
  playerId: string,
  message: ClientMessage
): void {
  const client = getClient(playerId);
  if (!client) return;

  switch (message.type) {
    case 'setName': {
      client.name = message.name;
      send(ws, { type: 'nameSet', name: message.name });
      broadcastOnlineUsers();
      break;
    }

    case 'getOnlineUsers': {
      const users = getOnlineUsers();
      send(ws, { type: 'onlineUsers', users, count: users.length });
      break;
    }

    case 'getPublicRooms': {
      send(ws, { type: 'publicRooms', rooms: getPublicRooms() });
      break;
    }

    case 'getNewSession': {
      // Send the current session ID (already created on connect)
      send(ws, { type: 'newSession', sessionId: client.sessionId });
      break;
    }

    case 'reconnect': {
      const oldSession = getSession(message.sessionId);
      if (!oldSession) {
        send(ws, { type: 'reconnectFailed', reason: 'Session not found' });
        break;
      }

      // Check if session expired
      if (
        oldSession.disconnectedAt &&
        Date.now() - oldSession.disconnectedAt > RECONNECT_GRACE_PERIOD
      ) {
        deleteSession(message.sessionId);
        send(ws, { type: 'reconnectFailed', reason: 'Session expired' });
        break;
      }

      // Check if session is already actively connected (another tab)
      // If so, close the old connection first
      const existingClient = getClient(oldSession.playerId);
      if (existingClient && existingClient.ws.readyState === WS_OPEN) {
        console.log(`Closing existing connection for session ${message.sessionId}`);
        send(existingClient.ws, {
          type: 'sessionTakenOver',
          message: 'Another tab has taken over this session',
        });
        existingClient.ws.close();
        deleteClient(oldSession.playerId);
      }

      // Restore the session
      const oldPlayerId = oldSession.playerId;

      // Update client with old player's identity
      client.name = oldSession.name;
      client.roomCode = oldSession.roomCode;

      // Update session with new playerId and clear disconnect time
      oldSession.playerId = playerId;
      oldSession.disconnectedAt = null;

      // Delete the new session that was created on connect
      deleteSession(client.sessionId);
      client.sessionId = message.sessionId;

      // If player was in a room, restore them
      if (oldSession.roomCode) {
        const room = getRoom(oldSession.roomCode);
        if (room) {
          // Replace old playerId with new one in room
          const playerIndex = room.players.indexOf(oldPlayerId);
          if (playerIndex !== -1) {
            room.players[playerIndex] = playerId;
            // Transfer score
            if (room.scores[oldPlayerId] !== undefined) {
              room.scores[playerId] = room.scores[oldPlayerId];
              delete room.scores[oldPlayerId];
            }
            // Transfer current move if any
            if (room.currentMoves[oldPlayerId] !== undefined) {
              room.currentMoves[playerId] = room.currentMoves[oldPlayerId];
              delete room.currentMoves[oldPlayerId];
            }
          }

          const watcherIndex = room.watchers.indexOf(oldPlayerId);
          if (watcherIndex !== -1) {
            room.watchers[watcherIndex] = playerId;
          }

          // Update host if needed
          if (room.hostId === oldPlayerId) {
            room.hostId = playerId;
          }

          const roomState = getRoomState(oldSession.roomCode);

          // Send reconnected message with full room state
          send(ws, {
            type: 'reconnected',
            playerId,
            sessionId: message.sessionId,
            name: client.name || '',
            ...roomState,
            gameInProgress: room.gameStarted,
          });

          // Notify room that player reconnected
          if (roomState) {
            broadcastToRoom(
              oldSession.roomCode,
              {
                type: 'playerReconnected',
                playerId,
                name: client.name || '',
                ...roomState,
              },
              ws
            );
          }
        } else {
          // Room no longer exists
          client.roomCode = null;
          oldSession.roomCode = null;
          send(ws, {
            type: 'reconnected',
            playerId,
            sessionId: message.sessionId,
            name: client.name || '',
            roomGone: true,
          });
        }
      } else {
        // Not in a room, just restore identity
        send(ws, {
          type: 'reconnected',
          playerId,
          sessionId: message.sessionId,
          name: client.name || '',
        });
      }

      broadcastOnlineUsers();
      console.log(`Player ${client.name} reconnected (${oldPlayerId} -> ${playerId})`);
      break;
    }

    case 'createRoom': {
      const roomCode = generateRoomCode();
      const isPublic = message.isPublic ?? false;
      const newRoom: Room = {
        roomCode,
        hostId: playerId,
        players: [playerId],
        watchers: [],
        settings: {
          winsNeeded: message.winsNeeded || 4,
          shotClock: message.shotClock || 30,
          bestOf: message.bestOf || 7,
        },
        scores: { [playerId]: 0 },
        currentMoves: {},
        currentRound: 1,
        gameStarted: false,
        tournamentWinner: null,
        shotClockTimer: null,
        isPublic,
        readyPlayers: new Set<string>(),
        pendingInvitations: new Map<string, number>(),
      };
      setRoom(roomCode, newRoom);
      client.roomCode = roomCode;

      // Update session with room info
      const createSession = getSession(client.sessionId);
      if (createSession) {
        createSession.roomCode = roomCode;
      }

      const roomState = getRoomState(roomCode);
      if (roomState) {
        send(ws, { type: 'roomCreated', ...roomState });
      }

      // Notify lobby clients if this is a public room
      if (isPublic) {
        broadcastRoomListUpdate();
      }
      break;
    }

    case 'joinRoom': {
      const joinRoom = getRoom(message.roomCode);
      if (!joinRoom) {
        send(ws, { type: 'error', message: 'Room not found' });
        return;
      }

      // For public rooms with available player slots, allow direct join as player
      const canJoinAsPlayer = message.asPlayer &&
        joinRoom.isPublic &&
        joinRoom.players.length < 2 &&
        !joinRoom.gameStarted;

      if (canJoinAsPlayer) {
        joinRoom.players.push(playerId);
      } else {
        joinRoom.watchers.push(playerId);
      }

      client.roomCode = message.roomCode;

      // Update session with room info
      const joinSession = getSession(client.sessionId);
      if (joinSession) {
        joinSession.roomCode = message.roomCode;
      }

      const roomState = getRoomState(message.roomCode);
      if (roomState) {
        send(ws, { type: 'joinedRoom', ...roomState });
        broadcastToRoom(
          message.roomCode,
          {
            type: 'playerJoined',
            playerId,
            name: client.name || '',
            asWatcher: !canJoinAsPlayer,
            ...roomState,
          },
          ws
        );
      }

      // Update public room list since player/watcher count changed
      if (joinRoom.isPublic) {
        broadcastRoomListUpdate();
      }
      break;
    }

    case 'promoteToPlayer': {
      if (!client.roomCode) return;
      const promoteRoom = getRoom(client.roomCode);
      if (!promoteRoom || promoteRoom.hostId !== playerId) {
        send(ws, { type: 'error', message: 'Only host can promote players' });
        return;
      }
      if (promoteRoom.players.length >= 2) {
        send(ws, { type: 'error', message: 'Room already has 2 players' });
        return;
      }
      const watcherIndex = promoteRoom.watchers.indexOf(message.targetId);
      if (watcherIndex === -1) {
        send(ws, { type: 'error', message: 'Player not found in watchers' });
        return;
      }
      promoteRoom.watchers.splice(watcherIndex, 1);
      promoteRoom.players.push(message.targetId);
      promoteRoom.scores[message.targetId] = 0;

      const targetClient = getClient(message.targetId);
      const roomState = getRoomState(client.roomCode);
      if (roomState) {
        broadcastToRoom(client.roomCode, {
          type: 'playerPromoted',
          playerId: message.targetId,
          name: targetClient?.name || '',
          ...roomState,
        });
      }
      break;
    }

    case 'startGame': {
      if (!client.roomCode) return;
      const startRoom = getRoom(client.roomCode);
      if (!startRoom || startRoom.hostId !== playerId) {
        send(ws, { type: 'error', message: 'Only host can start game' });
        return;
      }
      if (startRoom.players.length !== 2) {
        send(ws, { type: 'error', message: 'Need exactly 2 players to start' });
        return;
      }
      startRoom.gameStarted = true;
      startRoom.currentRound = 1;
      startRoom.scores = {};
      startRoom.players.forEach((p) => (startRoom.scores[p] = 0));
      startRoom.currentMoves = {};
      startRoom.tournamentWinner = null;

      const roomState = getRoomState(client.roomCode);
      if (roomState) {
        broadcastToRoom(client.roomCode, { type: 'gameStarted', ...roomState });
      }
      startShotClock(client.roomCode);
      break;
    }

    case 'makeMove': {
      if (!client.roomCode) return;
      const moveRoom = getRoom(client.roomCode);
      if (!moveRoom || !moveRoom.gameStarted) {
        send(ws, { type: 'error', message: 'Game not in progress' });
        return;
      }
      if (!moveRoom.players.includes(playerId)) {
        send(ws, { type: 'error', message: 'You are not a player' });
        return;
      }
      if (moveRoom.currentMoves[playerId]) {
        send(ws, { type: 'error', message: 'Already made a move this round' });
        return;
      }
      moveRoom.currentMoves[playerId] = message.move;
      send(ws, { type: 'moveReceived' });
      broadcastToRoom(
        client.roomCode,
        {
          type: 'playerMoved',
          playerId,
          name: client.name || 'Unknown',
        },
        ws
      );

      // Check if both players have moved
      if (moveRoom.players.length === 2 && Object.keys(moveRoom.currentMoves).length === 2) {
        resolveRound(client.roomCode);
      }
      break;
    }

    case 'forfeitGame': {
      if (!client.roomCode) return;
      const room = getRoom(client.roomCode);
      if (!room || !room.gameStarted) {
        send(ws, { type: 'error', message: 'No active game to forfeit' });
        return;
      }
      if (!room.players.includes(playerId)) {
        send(ws, { type: 'error', message: 'You are not a player' });
        return;
      }

      // Stop shot clock
      if (room.shotClockTimer) {
        clearTimeout(room.shotClockTimer);
        room.shotClockTimer = null;
      }

      // Determine winner (opponent)
      const winnerId = room.players.find((p) => p !== playerId);
      if (!winnerId) return;

      const winnerClient = getClient(winnerId);

      room.gameStarted = false;
      room.tournamentWinner = winnerId;
      room.readyPlayers.clear();

      const roomState = getRoomState(client.roomCode);
      if (roomState) {
        broadcastToRoom(client.roomCode, {
          type: 'gameForfeit',
          forfeiterId: playerId,
          forfeiterName: client.name || 'Unknown',
          winnerId,
          winnerName: winnerClient?.name || 'Unknown',
          ...roomState,
        });
      }
      break;
    }

    case 'leaveRoom': {
      if (client.roomCode) {
        const roomCode = client.roomCode;
        leaveRoom(playerId, roomCode);
        client.roomCode = null;
        // Update session so reconnect doesn't rejoin the room they left
        const leaveSession = getSession(client.sessionId);
        if (leaveSession) {
          leaveSession.roomCode = null;
        }
        send(ws, { type: 'leftRoom' });
      }
      break;
    }

    case 'returnToLobby': {
      if (!client.roomCode) return;
      const roomState = getRoomState(client.roomCode);
      if (roomState) {
        send(ws, { type: 'returnedToLobby', ...roomState });
      }
      break;
    }

    case 'restartTournament': {
      if (!client.roomCode) return;
      const restartRoom = getRoom(client.roomCode);
      if (!restartRoom || restartRoom.hostId !== playerId) {
        send(ws, { type: 'error', message: 'Only host can restart' });
        return;
      }
      restartRoom.gameStarted = false;
      restartRoom.currentRound = 1;
      restartRoom.scores = {};
      restartRoom.players.forEach((p) => (restartRoom.scores[p] = 0));
      restartRoom.currentMoves = {};
      restartRoom.tournamentWinner = null;
      if (restartRoom.shotClockTimer) {
        clearTimeout(restartRoom.shotClockTimer);
        restartRoom.shotClockTimer = null;
      }

      const roomState = getRoomState(client.roomCode);
      if (roomState) {
        broadcastToRoom(client.roomCode, { type: 'tournamentReset', ...roomState });
      }
      break;
    }

    case 'readyToPlay': {
      if (!client.roomCode) return;
      const room = getRoom(client.roomCode);
      if (!room) return;
      if (!room.players.includes(playerId)) {
        send(ws, { type: 'error', message: 'You are not a player' });
        return;
      }
      if (room.gameStarted) {
        send(ws, { type: 'error', message: 'Game already in progress' });
        return;
      }

      room.readyPlayers.add(playerId);

      const roomState = getRoomState(client.roomCode);
      if (!roomState) return;

      // Check if all players ready (need exactly 2 players both ready)
      if (room.readyPlayers.size === 2 && room.players.length === 2) {
        // Start the game
        room.gameStarted = true;
        room.currentRound = 1;
        room.scores = {};
        room.players.forEach((p) => (room.scores[p] = 0));
        room.currentMoves = {};
        room.tournamentWinner = null;
        room.readyPlayers.clear();

        const newRoomState = getRoomState(client.roomCode);
        if (newRoomState) {
          broadcastToRoom(client.roomCode, { type: 'allPlayersReady', ...newRoomState });
          broadcastToRoom(client.roomCode, { type: 'gameStarted', ...newRoomState });
        }
        startShotClock(client.roomCode);
      } else {
        // Notify everyone one player is ready
        broadcastToRoom(client.roomCode, {
          type: 'playerReady',
          playerId,
          name: client.name || 'Unknown',
          readyPlayers: Array.from(room.readyPlayers),
          ...roomState,
        });
      }
      break;
    }

    case 'updateRoomSettings': {
      if (!client.roomCode) return;
      const room = getRoom(client.roomCode);
      if (!room) return;

      if (room.hostId !== playerId) {
        send(ws, { type: 'error', message: 'Only host can change settings' });
        return;
      }

      if (room.gameStarted) {
        send(ws, { type: 'error', message: 'Cannot change settings during game' });
        return;
      }

      // Validate and update settings
      const bestOf = Math.max(1, Math.min(21, message.bestOf));
      const shotClock = Math.max(0, Math.min(120, message.shotClock));
      const winsNeeded = Math.ceil(bestOf / 2);

      room.settings = { bestOf, shotClock, winsNeeded };

      const roomState = getRoomState(client.roomCode);
      if (roomState) {
        broadcastToRoom(client.roomCode, {
          type: 'roomSettingsUpdated',
          ...roomState,
          settings: room.settings,
        });
      }

      // Update lobby list if public room
      if (room.isPublic) {
        broadcastRoomListUpdate();
      }
      break;
    }

    case 'invitePlayer': {
      // Only host in a room can invite
      if (!client.roomCode) {
        send(ws, { type: 'error', message: 'You must be in a room to invite players' });
        return;
      }
      const room = getRoom(client.roomCode);
      if (!room) {
        send(ws, { type: 'error', message: 'Room not found' });
        return;
      }
      if (room.hostId !== playerId) {
        send(ws, { type: 'error', message: 'Only the host can invite players' });
        return;
      }
      if (room.players.length >= 2) {
        send(ws, { type: 'error', message: 'Room is full, no player slot available' });
        return;
      }

      const targetClient = getClient(message.targetId);
      if (!targetClient) {
        send(ws, { type: 'error', message: 'Player not found' });
        return;
      }
      if (targetClient.roomCode) {
        send(ws, { type: 'error', message: 'Player is already in a room' });
        return;
      }

      // Check if already invited
      if (room.pendingInvitations.has(message.targetId)) {
        send(ws, { type: 'error', message: 'Already sent invitation to this player' });
        return;
      }

      // Add to pending invitations
      room.pendingInvitations.set(message.targetId, Date.now());

      // Notify the host that invitation was sent
      send(ws, {
        type: 'invitationSent',
        targetId: message.targetId,
        targetName: targetClient.name || 'Unknown',
      });

      // Notify the target player about the invitation
      send(targetClient.ws, {
        type: 'invitationReceived',
        fromId: playerId,
        fromName: client.name || 'Unknown',
        roomCode: room.roomCode,
        settings: room.settings,
      });

      // Update online users list so others can see the pending invitation state
      broadcastOnlineUsers();
      break;
    }

    case 'acceptInvitation': {
      const room = getRoom(message.roomCode);
      if (!room) {
        send(ws, { type: 'error', message: 'Room no longer exists' });
        return;
      }

      // Verify invitation exists
      if (!room.pendingInvitations.has(playerId)) {
        send(ws, { type: 'error', message: 'No pending invitation found' });
        return;
      }

      // Check if room still has a player slot
      if (room.players.length >= 2) {
        send(ws, { type: 'error', message: 'Room is now full' });
        room.pendingInvitations.delete(playerId);
        return;
      }

      // Remove the invitation
      room.pendingInvitations.delete(playerId);

      // Add player directly to players (not watchers)
      room.players.push(playerId);
      room.scores[playerId] = 0;
      client.roomCode = message.roomCode;

      // Update session with room info
      const acceptSession = getSession(client.sessionId);
      if (acceptSession) {
        acceptSession.roomCode = message.roomCode;
      }

      // Auto-start game if we now have 2 players
      if (room.players.length === 2) {
        room.gameStarted = true;
        room.currentRound = 1;
        room.scores = {};
        room.players.forEach((p) => (room.scores[p] = 0));
        room.currentMoves = {};
        room.tournamentWinner = null;
      }

      const roomState = getRoomState(message.roomCode);
      if (roomState) {
        // Notify the invitee that they joined
        send(ws, { type: 'joinedRoom', ...roomState });

        // Notify everyone in the room including the host
        broadcastToRoom(
          message.roomCode,
          {
            type: 'invitationAccepted',
            playerId,
            playerName: client.name || 'Unknown',
            ...roomState,
          },
          ws
        );

        // If game auto-started, broadcast game started
        if (room.gameStarted) {
          broadcastToRoom(message.roomCode, { type: 'gameStarted', ...roomState });
          startShotClock(message.roomCode);
        }
      }

      // Update online users and room list
      broadcastOnlineUsers();
      if (room.isPublic) {
        broadcastRoomListUpdate();
      }
      break;
    }

    case 'declineInvitation': {
      const room = getRoom(message.roomCode);
      if (!room) {
        // Room already gone, nothing to do
        return;
      }

      // Remove the invitation
      room.pendingInvitations.delete(playerId);

      // Notify the host that the invitation was declined
      const hostClient = getClient(room.hostId);
      if (hostClient && hostClient.ws.readyState === WS_OPEN) {
        send(hostClient.ws, {
          type: 'invitationDeclined',
          targetId: playerId,
          targetName: client.name || 'Unknown',
        });
      }

      // Update online users list
      broadcastOnlineUsers();
      break;
    }

    case 'cancelInvitation': {
      if (!client.roomCode) return;
      const room = getRoom(client.roomCode);
      if (!room) return;
      if (room.hostId !== playerId) {
        send(ws, { type: 'error', message: 'Only the host can cancel invitations' });
        return;
      }

      // Check if invitation exists
      if (!room.pendingInvitations.has(message.targetId)) {
        send(ws, { type: 'error', message: 'No pending invitation to this player' });
        return;
      }

      // Remove the invitation
      room.pendingInvitations.delete(message.targetId);

      // Notify the target player that invitation was cancelled
      const targetClient = getClient(message.targetId);
      if (targetClient && targetClient.ws.readyState === WS_OPEN) {
        send(targetClient.ws, {
          type: 'invitationCancelled',
          fromId: playerId,
          fromName: client.name || 'Unknown',
          roomCode: room.roomCode,
        });
      }

      // Update online users list
      broadcastOnlineUsers();
      break;
    }
  }
}

// Cleanup stale sessions periodically
setInterval(() => {
  const now = Date.now();
  for (const [sessionId, session] of sessions.entries()) {
    if (session.disconnectedAt && now - session.disconnectedAt > RECONNECT_GRACE_PERIOD) {
      // Session expired, remove player from room if still there
      if (session.roomCode) {
        leaveRoom(session.playerId, session.roomCode);
      }
      deleteSession(sessionId);
      console.log(`Session ${sessionId} expired and cleaned up`);
    }
  }
}, 30000); // Check every 30 seconds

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
    const filePath = url.pathname === '/' ? '/index.html' : url.pathname;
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

      send(ws, { type: 'connected', playerId, sessionId });
    },

    message(ws, message) {
      const playerId = ws.data.playerId;
      try {
        const msg = JSON.parse(message.toString()) as ClientMessage;
        console.log('Received message:', msg.type, 'from', playerId);
        handleMessage(ws, playerId, msg);
      } catch (e) {
        console.error('Invalid message:', e);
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
            type: 'playerDisconnected',
            playerId,
            name: client.name || '',
            message: `${client.name || 'A player'} disconnected. Waiting for reconnect...`,
          });
        }
      }
    },
  },
});

console.log(`RPS Server running on http://localhost:${server.port}`);
