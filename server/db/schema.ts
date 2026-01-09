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
