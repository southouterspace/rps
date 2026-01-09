// server/db/index.ts

import type { Database } from "bun:sqlite";
import { initializeDatabase } from "./schema";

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

  db.run(
    `
    INSERT INTO players (id, name, last_seen)
    VALUES (?, ?, unixepoch())
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      last_seen = unixepoch()
  `,
    [id, name]
  );

  db.run(
    `
    INSERT INTO player_stats (player_id)
    VALUES (?)
    ON CONFLICT(player_id) DO NOTHING
  `,
    [id]
  );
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

  db.run(
    `
    INSERT INTO matches (player1_id, player2_id, player1_name, player2_name, player1_score, player2_score, winner_id, best_of, is_solo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
    [
      player1Id,
      player2Id,
      player1Name,
      player2Name,
      player1Score,
      player2Score,
      winnerId,
      bestOf,
      isSolo ? 1 : 0,
    ]
  );

  // Update stats
  if (isSolo) {
    if (winnerId === player1Id) {
      db.run(
        "UPDATE player_stats SET solo_wins = solo_wins + 1 WHERE player_id = ?",
        [player1Id]
      );
    } else {
      db.run(
        "UPDATE player_stats SET solo_losses = solo_losses + 1 WHERE player_id = ?",
        [player1Id]
      );
    }
  } else if (winnerId) {
    const loserId = winnerId === player1Id ? player2Id : player1Id;
    db.run("UPDATE player_stats SET wins = wins + 1 WHERE player_id = ?", [
      winnerId,
    ]);
    if (loserId) {
      db.run(
        "UPDATE player_stats SET losses = losses + 1 WHERE player_id = ?",
        [loserId]
      );
    }
  }
}

export function getPlayerStats(playerId: string): PlayerRecord | null {
  const db = getDatabase();

  const result = db
    .query(`
    SELECT p.id, p.name,
           COALESCE(s.wins, 0) as wins,
           COALESCE(s.losses, 0) as losses,
           COALESCE(s.solo_wins, 0) as soloWins,
           COALESCE(s.solo_losses, 0) as soloLosses
    FROM players p
    LEFT JOIN player_stats s ON p.id = s.player_id
    WHERE p.id = ?
  `)
    .get(playerId) as PlayerRecord | null;

  return result;
}

export function getLeaderboard(limit = 10): PlayerRecord[] {
  const db = getDatabase();

  return db
    .query(`
    SELECT p.id, p.name,
           COALESCE(s.wins, 0) as wins,
           COALESCE(s.losses, 0) as losses,
           COALESCE(s.solo_wins, 0) as soloWins,
           COALESCE(s.solo_losses, 0) as soloLosses
    FROM players p
    LEFT JOIN player_stats s ON p.id = s.player_id
    ORDER BY s.wins DESC
    LIMIT ?
  `)
    .all(limit) as PlayerRecord[];
}
