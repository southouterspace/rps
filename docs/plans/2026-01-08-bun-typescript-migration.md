# RPS Bun + TypeScript Migration Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Migrate the RPS game from Node.js/vanilla JS to Bun/TypeScript with future-proof architecture for React/React Native.

**Architecture:** Monorepo-style structure with clear separation: `server/` (Bun + SQLite), `shared/` (types + logic), `client/` (Zustand + UI). The shared folder enables code reuse across web and future mobile apps. Zustand provides React-ready state management that works with vanilla JS now.

**Tech Stack:** Bun runtime, TypeScript, SQLite (Bun native), Zustand, WebSocket (Bun native)

---

## Phase 1: Project Setup

### Task 1: Initialize Bun Project

**Files:**
- Create: `bunfig.toml`
- Create: `tsconfig.json`
- Modify: `package.json`

**Step 1: Initialize Bun and verify installation**

Run: `bun --version`
Expected: Version number (1.x.x)

**Step 2: Create bunfig.toml**

```toml
[install]
peer = false

[run]
bun = true
```

**Step 3: Create tsconfig.json**

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true,
    "esModuleInterop": true,
    "allowSyntheticDefaultImports": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "react-jsx",
    "types": ["bun-types"],
    "baseUrl": ".",
    "paths": {
      "@shared/*": ["shared/*"],
      "@server/*": ["server/*"],
      "@client/*": ["client/*"]
    }
  },
  "include": ["server/**/*", "shared/**/*", "client/**/*"],
  "exclude": ["node_modules", "public"]
}
```

**Step 4: Update package.json**

```json
{
  "name": "rps",
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "dev": "bun --watch server/index.ts",
    "start": "bun server/index.ts",
    "build:client": "bun build client/index.ts --outdir public/dist",
    "typecheck": "tsc --noEmit"
  },
  "devDependencies": {
    "bun-types": "latest",
    "typescript": "^5.0.0"
  },
  "dependencies": {
    "zustand": "^4.5.0"
  }
}
```

**Step 5: Install dependencies**

Run: `bun install`
Expected: Dependencies installed successfully

**Step 6: Commit**

```bash
git add bunfig.toml tsconfig.json package.json bun.lockb
git commit -m "chore: initialize Bun + TypeScript project"
```

---

### Task 2: Create Directory Structure

**Files:**
- Create: `server/` directory
- Create: `shared/` directory
- Create: `client/` directory

**Step 1: Create directory structure**

Run:
```bash
mkdir -p server shared client/ui client/store
```

**Step 2: Create placeholder files**

Create `shared/.gitkeep`:
```
```

Create `server/.gitkeep`:
```
```

Create `client/.gitkeep`:
```
```

**Step 3: Commit**

```bash
git add server shared client
git commit -m "chore: create project directory structure"
```

---

## Phase 2: Shared Types

### Task 3: Create Message Types

**Files:**
- Create: `shared/types/messages.ts`

**Step 1: Create message types file**

```typescript
// shared/types/messages.ts

// ============ Client -> Server Messages ============

export type ClientMessage =
  | { type: 'setName'; name: string }
  | { type: 'getOnlineUsers' }
  | { type: 'getNewSession' }
  | { type: 'reconnect'; sessionId: string }
  | { type: 'createRoom'; winsNeeded: number; shotClock: number; bestOf: number }
  | { type: 'joinRoom'; roomCode: string }
  | { type: 'promoteToPlayer'; targetId: string }
  | { type: 'startGame' }
  | { type: 'makeMove'; move: Move }
  | { type: 'leaveRoom' }
  | { type: 'returnToLobby' }
  | { type: 'restartTournament' };

// ============ Server -> Client Messages ============

export type ServerMessage =
  | { type: 'connected'; playerId: string; sessionId: string }
  | { type: 'nameSet'; name: string }
  | { type: 'onlineUsers'; users: OnlineUser[]; count: number }
  | { type: 'newSession'; sessionId: string }
  | { type: 'reconnected'; playerId: string; sessionId: string; name: string; roomCode?: string; roomGone?: boolean; gameInProgress?: boolean } & Partial<RoomState>
  | { type: 'reconnectFailed'; reason: string }
  | { type: 'sessionTakenOver'; message: string }
  | { type: 'roomCreated' } & RoomState
  | { type: 'joinedRoom' } & RoomState
  | { type: 'playerJoined'; playerId: string; name: string; asWatcher: boolean } & RoomState
  | { type: 'playerLeft'; playerId: string; name: string } & RoomState
  | { type: 'playerDisconnected'; playerId: string; name: string; message: string }
  | { type: 'playerReconnected'; playerId: string; name: string } & RoomState
  | { type: 'playerPromoted'; playerId: string; name: string } & RoomState
  | { type: 'gameStarted' } & RoomState
  | { type: 'shotClockStarted'; seconds: number }
  | { type: 'moveReceived' }
  | { type: 'roundResult'; round: number; player1: PlayerRoundResult; player2: PlayerRoundResult; result: RoundResultType } & RoomState
  | { type: 'tournamentEnd'; winner: string; winnerName: string } & RoomState
  | { type: 'tournamentReset' } & RoomState
  | { type: 'returnedToLobby' } & RoomState
  | { type: 'leftRoom' }
  | { type: 'error'; message: string };

// ============ Shared Types ============

export type Move = 'rock' | 'paper' | 'scissors';

export type RoundResultType = 'player1' | 'player2' | 'tie';

export interface OnlineUser {
  id: string;
  name: string;
  inRoom: boolean;
}

export interface Player {
  id: string;
  name: string;
}

export interface RoomSettings {
  winsNeeded: number;
  shotClock: number;
  bestOf: number;
}

export interface RoomState {
  roomCode: string;
  hostId: string;
  players: Player[];
  watchers: Player[];
  settings: RoomSettings;
  currentRound: number;
  gameStarted: boolean;
  tournamentWinner: string | null;
  scores: Record<string, number>;
}

export interface PlayerRoundResult {
  id: string;
  name: string;
  move: Move;
}
```

**Step 2: Run typecheck**

Run: `bun run typecheck`
Expected: No errors (or "no files" since we haven't wired it up yet)

**Step 3: Commit**

```bash
git add shared/types/messages.ts
git commit -m "feat: add shared message and game types"
```

---

### Task 4: Create Game Logic Types

**Files:**
- Create: `shared/types/game.ts`
- Create: `shared/types/index.ts`

**Step 1: Create game state types**

```typescript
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
```

**Step 2: Create index export**

```typescript
// shared/types/index.ts

export * from './messages';
export * from './game';
```

**Step 3: Run typecheck**

Run: `bun run typecheck`
Expected: No errors

**Step 4: Commit**

```bash
git add shared/types/game.ts shared/types/index.ts
git commit -m "feat: add game state types and initial state"
```

---

### Task 5: Create Shared Game Logic

**Files:**
- Create: `shared/logic/game.ts`
- Create: `shared/logic/index.ts`

**Step 1: Create pure game logic functions**

```typescript
// shared/logic/game.ts

import type { Move, RoundResultType } from '../types';

export function determineWinner(move1: Move, move2: Move): RoundResultType {
  if (move1 === move2) return 'tie';

  const wins: Record<Move, Move> = {
    rock: 'scissors',
    paper: 'rock',
    scissors: 'paper',
  };

  return wins[move1] === move2 ? 'player1' : 'player2';
}

export function generateRoomCode(): string {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

export function generatePlayerId(): string {
  return 'P' + Math.random().toString(36).substring(2, 10);
}

export function generateSessionId(): string {
  return 'S' + Math.random().toString(36).substring(2, 10) + Date.now().toString(36);
}

export function getRandomMove(): Move {
  const moves: Move[] = ['rock', 'paper', 'scissors'];
  return moves[Math.floor(Math.random() * moves.length)];
}

export function calculateWinsNeeded(bestOf: number): number {
  return Math.ceil(bestOf / 2);
}
```

**Step 2: Create index export**

```typescript
// shared/logic/index.ts

export * from './game';
```

**Step 3: Commit**

```bash
git add shared/logic/game.ts shared/logic/index.ts
git commit -m "feat: add shared pure game logic functions"
```

---

## Phase 3: SQLite Database

### Task 6: Create Database Schema

**Files:**
- Create: `server/db/schema.ts`
- Create: `server/db/index.ts`

**Step 1: Create database schema**

```typescript
// server/db/schema.ts

import { Database } from 'bun:sqlite';

export function initializeDatabase(dbPath: string = 'rps.db'): Database {
  const db = new Database(dbPath);

  // Enable WAL mode for better performance
  db.run('PRAGMA journal_mode = WAL');

  // Create tables
  db.run(`
    CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER DEFAULT (unixepoch()),
      last_seen INTEGER DEFAULT (unixepoch())
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      player1_id TEXT NOT NULL,
      player2_id TEXT,
      player1_name TEXT NOT NULL,
      player2_name TEXT,
      player1_score INTEGER NOT NULL,
      player2_score INTEGER NOT NULL,
      winner_id TEXT,
      is_solo INTEGER DEFAULT 0,
      best_of INTEGER NOT NULL,
      created_at INTEGER DEFAULT (unixepoch()),
      FOREIGN KEY (player1_id) REFERENCES players(id),
      FOREIGN KEY (player2_id) REFERENCES players(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS player_stats (
      player_id TEXT PRIMARY KEY,
      wins INTEGER DEFAULT 0,
      losses INTEGER DEFAULT 0,
      solo_wins INTEGER DEFAULT 0,
      solo_losses INTEGER DEFAULT 0,
      FOREIGN KEY (player_id) REFERENCES players(id)
    )
  `);

  return db;
}
```

**Step 2: Create database operations**

```typescript
// server/db/index.ts

import { Database } from 'bun:sqlite';
import { initializeDatabase } from './schema';

let db: Database;

export function getDatabase(): Database {
  if (!db) {
    db = initializeDatabase();
  }
  return db;
}

export interface PlayerRecord {
  id: string;
  name: string;
  wins: number;
  losses: number;
  soloWins: number;
  soloLosses: number;
}

export function upsertPlayer(id: string, name: string): void {
  const db = getDatabase();

  db.run(`
    INSERT INTO players (id, name, last_seen)
    VALUES (?, ?, unixepoch())
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      last_seen = unixepoch()
  `, [id, name]);

  db.run(`
    INSERT INTO player_stats (player_id)
    VALUES (?)
    ON CONFLICT(player_id) DO NOTHING
  `, [id]);
}

export function recordMatch(
  player1Id: string,
  player1Name: string,
  player1Score: number,
  player2Id: string | null,
  player2Name: string | null,
  player2Score: number,
  winnerId: string | null,
  bestOf: number,
  isSolo: boolean
): void {
  const db = getDatabase();

  db.run(`
    INSERT INTO matches (player1_id, player2_id, player1_name, player2_name, player1_score, player2_score, winner_id, best_of, is_solo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [player1Id, player2Id, player1Name, player2Name, player1Score, player2Score, winnerId, bestOf, isSolo ? 1 : 0]);

  // Update stats
  if (isSolo) {
    if (winnerId === player1Id) {
      db.run('UPDATE player_stats SET solo_wins = solo_wins + 1 WHERE player_id = ?', [player1Id]);
    } else {
      db.run('UPDATE player_stats SET solo_losses = solo_losses + 1 WHERE player_id = ?', [player1Id]);
    }
  } else if (winnerId) {
    const loserId = winnerId === player1Id ? player2Id : player1Id;
    db.run('UPDATE player_stats SET wins = wins + 1 WHERE player_id = ?', [winnerId]);
    if (loserId) {
      db.run('UPDATE player_stats SET losses = losses + 1 WHERE player_id = ?', [loserId]);
    }
  }
}

export function getPlayerStats(playerId: string): PlayerRecord | null {
  const db = getDatabase();

  const result = db.query(`
    SELECT p.id, p.name,
           COALESCE(s.wins, 0) as wins,
           COALESCE(s.losses, 0) as losses,
           COALESCE(s.solo_wins, 0) as soloWins,
           COALESCE(s.solo_losses, 0) as soloLosses
    FROM players p
    LEFT JOIN player_stats s ON p.id = s.player_id
    WHERE p.id = ?
  `).get(playerId) as PlayerRecord | null;

  return result;
}

export function getLeaderboard(limit: number = 10): PlayerRecord[] {
  const db = getDatabase();

  return db.query(`
    SELECT p.id, p.name,
           COALESCE(s.wins, 0) as wins,
           COALESCE(s.losses, 0) as losses,
           COALESCE(s.solo_wins, 0) as soloWins,
           COALESCE(s.solo_losses, 0) as soloLosses
    FROM players p
    LEFT JOIN player_stats s ON p.id = s.player_id
    ORDER BY s.wins DESC
    LIMIT ?
  `).all(limit) as PlayerRecord[];
}
```

**Step 3: Run typecheck**

Run: `bun run typecheck`
Expected: No errors

**Step 4: Commit**

```bash
git add server/db/schema.ts server/db/index.ts
git commit -m "feat: add SQLite database with player stats and match history"
```

---

## Phase 4: Server Migration

### Task 7: Create Server Types

**Files:**
- Create: `server/types.ts`

**Step 1: Create server-specific types**

```typescript
// server/types.ts

import type { ServerWebSocket } from 'bun';
import type { RoomSettings, Move, Player } from '../shared/types';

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
  tournamentWinner: string | null;
  shotClockTimer: ReturnType<typeof setTimeout> | null;
}

export interface WebSocketData {
  playerId: string;
}

export const RECONNECT_GRACE_PERIOD = 2 * 60 * 1000; // 2 minutes
```

**Step 2: Commit**

```bash
git add server/types.ts
git commit -m "feat: add server-specific types"
```

---

### Task 8: Create Server State Management

**Files:**
- Create: `server/state.ts`

**Step 1: Create centralized state management**

```typescript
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
```

**Step 2: Commit**

```bash
git add server/state.ts
git commit -m "feat: add centralized server state management"
```

---

### Task 9: Create Main Server Entry Point

**Files:**
- Create: `server/index.ts`

**Step 1: Create Bun server with WebSocket**

This task involves migrating all the logic from the current `server.js` to TypeScript using Bun's native APIs. The server will:

1. Use `Bun.serve()` for HTTP and WebSocket
2. Serve static files from `public/`
3. Handle all WebSocket message types
4. Use the shared types and logic

**Implementation approach:**
- Copy logic from `server.js`
- Add TypeScript types
- Replace `ws` library with Bun native WebSocket
- Replace `http` with `Bun.serve()`

**Step 2: Test server starts**

Run: `bun server/index.ts`
Expected: "RPS Server running on http://localhost:3001"

**Step 3: Commit**

```bash
git add server/index.ts
git commit -m "feat: add main Bun server entry point with WebSocket"
```

---

## Phase 5: Client State (Zustand)

### Task 10: Create Zustand Store

**Files:**
- Create: `client/store/gameStore.ts`
- Create: `client/store/index.ts`

**Step 1: Create Zustand store**

```typescript
// client/store/gameStore.ts

import { createStore } from 'zustand/vanilla';
import type { GameState, ScreenName } from '../../shared/types';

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

const initialState: GameState = {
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

export const gameStore = createStore<GameStore>((set) => ({
  ...initialState,

  setConnected: (playerId, sessionId) => set({
    playerId,
    sessionId,
    isConnected: true
  }),

  setDisconnected: () => set({ isConnected: false }),

  setPlayerName: (playerName) => set({ playerName }),

  setRoom: (roomCode, isHost, isPlayer) => set({
    roomCode,
    isHost,
    isPlayer
  }),

  leaveRoom: () => set({
    roomCode: null,
    isHost: false,
    isPlayer: false,
  }),

  setScreen: (currentScreen) => set({ currentScreen }),

  reset: () => set(initialState),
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
```

**Step 2: Create store index**

```typescript
// client/store/index.ts

export { gameStore, subscribeToStore } from './gameStore';
export type { GameStore } from './gameStore';
```

**Step 3: Commit**

```bash
git add client/store/
git commit -m "feat: add Zustand game store with vanilla JS support"
```

---

### Task 11: Create WebSocket Client

**Files:**
- Create: `client/socket.ts`

**Step 1: Create WebSocket client abstraction**

```typescript
// client/socket.ts

import type { ClientMessage, ServerMessage } from '../shared/types';

let ws: WebSocket | null = null;
let messageHandler: ((message: ServerMessage) => void) | null = null;

export function connect(): void {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}`;

  ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    console.log('WebSocket connected');
    updateConnectionStatus(true);
  };

  ws.onclose = () => {
    console.log('WebSocket disconnected');
    updateConnectionStatus(false);
    setTimeout(() => connect(), 3000);
  };

  ws.onmessage = (event) => {
    try {
      const message = JSON.parse(event.data) as ServerMessage;
      if (messageHandler) {
        messageHandler(message);
      }
    } catch (e) {
      console.error('Failed to parse message:', e);
    }
  };
}

export function send(message: ClientMessage): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

export function onMessage(handler: (message: ServerMessage) => void): void {
  messageHandler = handler;
}

function updateConnectionStatus(connected: boolean): void {
  const statusEl = document.getElementById('connection-status');
  if (statusEl) {
    statusEl.textContent = connected ? 'Connected' : 'Disconnected';
    statusEl.className = connected ? 'connected' : 'disconnected';
  }
}
```

**Step 2: Commit**

```bash
git add client/socket.ts
git commit -m "feat: add WebSocket client abstraction"
```

---

## Phase 6: Client Migration

### Task 12: Create Client Entry Point and Handlers

**Files:**
- Create: `client/index.ts`
- Create: `client/handlers.ts`

**Step 1: Create message handlers**

Migrate all message handling logic from `public/game.js` to TypeScript, using the Zustand store for state management.

**Step 2: Create client entry point**

Set up screen management, UI event listeners, and wire up the store subscriptions.

**Step 3: Commit**

```bash
git add client/index.ts client/handlers.ts
git commit -m "feat: add client entry point with Zustand integration"
```

---

## Phase 7: Build and Integration

### Task 13: Bundle Client and Update HTML

**Files:**
- Modify: `public/index.html`

**Step 1: Build client bundle**

Run: `bun build client/index.ts --outdir public/dist`
Expected: Creates `public/dist/index.js`

**Step 2: Update HTML to use bundled script**

Change `<script src="game.js">` to `<script type="module" src="dist/index.js">`

**Step 3: Test the application**

Run: `bun server/index.ts`
Open: `http://localhost:3001`
Expected: Application loads and connects

**Step 4: Commit**

```bash
git add public/index.html public/dist/
git commit -m "feat: bundle client and update HTML"
```

---

### Task 14: Add Development Scripts

**Files:**
- Modify: `package.json`

**Step 1: Update package.json scripts**

```json
{
  "scripts": {
    "dev": "bun --watch server/index.ts",
    "start": "bun server/index.ts",
    "build": "bun build client/index.ts --outdir public/dist",
    "typecheck": "tsc --noEmit"
  }
}
```

**Step 2: Test dev mode**

Run: `bun run dev`
Expected: Server starts with hot reload

**Step 3: Commit**

```bash
git add package.json
git commit -m "feat: add development scripts"
```

---

## Phase 8: Cleanup

### Task 15: Remove Old Files

**Files:**
- Delete: `server.js`
- Delete: `public/game.js`
- Update: `.gitignore`

**Step 1: Update .gitignore**

```
node_modules/
*.db
public/dist/
.DS_Store
```

**Step 2: Verify everything works**

Run: `bun run dev`
Test: Full game flow works

**Step 3: Delete old files**

```bash
rm server.js public/game.js
```

**Step 4: Final commit**

```bash
git add -A
git commit -m "chore: remove old JS files, migration complete"
```

---

## Summary

**Migration complete!** The codebase now has:

- **Bun runtime** with native WebSocket and SQLite
- **TypeScript** throughout with strict types
- **Zustand** for React-ready state management
- **Shared types and logic** for future React Native
- **SQLite persistence** for player stats and match history
- **Clean separation** of concerns (server/shared/client)

**Future React migration effort:** ~30% rewrite (only UI layer)

**Project structure:**
```
rps/
├── server/
│   ├── index.ts          # Bun server entry point
│   ├── types.ts          # Server-specific types
│   ├── state.ts          # In-memory state management
│   └── db/
│       ├── schema.ts     # SQLite schema
│       └── index.ts      # Database operations
├── shared/
│   ├── types/
│   │   ├── messages.ts   # Message type definitions
│   │   ├── game.ts       # Game state types
│   │   └── index.ts      # Type exports
│   └── logic/
│       ├── game.ts       # Pure game logic
│       └── index.ts      # Logic exports
├── client/
│   ├── index.ts          # Client entry point
│   ├── handlers.ts       # Message handlers
│   ├── socket.ts         # WebSocket client
│   └── store/
│       ├── gameStore.ts  # Zustand store
│       └── index.ts      # Store exports
├── public/
│   ├── index.html
│   ├── styles.css
│   └── dist/             # Bundled client
├── bunfig.toml
├── tsconfig.json
├── package.json
└── rps.db                # SQLite database
```
