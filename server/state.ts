// server/state.ts

import type { Client, Session, Room } from './types';

// In-memory state
export const rooms = new Map<string, Room>();
export const clients = new Map<string, Client>();
export const sessions = new Map<string, Session>();

// State accessors
export function getClient(playerId: string): Client | undefined {
  return clients.get(playerId);
}

export function getSession(sessionId: string): Session | undefined {
  return sessions.get(sessionId);
}

export function getRoom(roomCode: string): Room | undefined {
  return rooms.get(roomCode);
}

// State mutators
export function setClient(playerId: string, client: Client): void {
  clients.set(playerId, client);
}

export function setSession(sessionId: string, session: Session): void {
  sessions.set(sessionId, session);
}

export function setRoom(roomCode: string, room: Room): void {
  rooms.set(roomCode, room);
}

export function deleteClient(playerId: string): void {
  clients.delete(playerId);
}

export function deleteSession(sessionId: string): void {
  sessions.delete(sessionId);
}

export function deleteRoom(roomCode: string): void {
  rooms.delete(roomCode);
}
