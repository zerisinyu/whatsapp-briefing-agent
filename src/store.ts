import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './config.js'

export interface StoredMessage {
  id: string
  chat_jid: string
  chat_name: string | null
  sender_name: string | null
  ts: number
  text: string
  mentions_me: number
}

/** A message row including its rowid (SQLite's auto-increment insert order, used as the progress pointer) */
export type StoredMessageRow = StoredMessage & { rowid: number }

export class Store {
  private db: Database.Database

  constructor() {
    mkdirSync(join(ROOT, 'data'), { recursive: true })
    this.db = new Database(join(ROOT, 'data', 'messages.db'))
    this.db.pragma('journal_mode = WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        chat_jid TEXT NOT NULL,
        chat_name TEXT,
        sender_name TEXT,
        ts INTEGER NOT NULL,
        text TEXT NOT NULL,
        mentions_me INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(ts);
      CREATE TABLE IF NOT EXISTS state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
  }

  /** INSERT OR IGNORE: the message id primary key dedupes naturally, so redelivery / multi-window collection is safe */
  insertMessage(m: StoredMessage): boolean {
    const r = this.db
      .prepare(
        `INSERT OR IGNORE INTO messages (id, chat_jid, chat_name, sender_name, ts, text, mentions_me)
         VALUES (@id, @chat_jid, @chat_name, @sender_name, @ts, @text, @mentions_me)`
      )
      .run(m)
    return r.changes > 0
  }

  /** Incremental read: only rows whose rowid is greater than the last progress pointer (the backlog since the last briefing) */
  getMessagesSinceRowid(rowid: number): StoredMessageRow[] {
    return this.db
      .prepare(`SELECT rowid, * FROM messages WHERE rowid > ? ORDER BY chat_jid, ts`)
      .all(rowid) as StoredMessageRow[]
  }

  /** Highest rowid currently stored (0 if empty) */
  getMaxRowid(): number {
    const row = this.db.prepare(`SELECT MAX(rowid) AS m FROM messages`).get() as { m: number | null }
    return row.m ?? 0
  }

  /** Highest rowid with ts <= the given timestamp; used to seed the pointer on first run */
  getMaxRowidUpToTs(ts: number): number {
    const row = this.db.prepare(`SELECT MAX(rowid) AS m FROM messages WHERE ts <= ?`).get(ts) as {
      m: number | null
    }
    return row.m ?? 0
  }

  /** Backfill group names that were missing when the message arrived (metadata can lag behind messages) */
  updateChatNames(names: Map<string, string>) {
    const stmt = this.db.prepare(`UPDATE messages SET chat_name = ? WHERE chat_jid = ? AND chat_name IS NULL`)
    for (const [jid, name] of names) stmt.run(name, jid)
  }

  getState(key: string): string | null {
    const row = this.db.prepare(`SELECT value FROM state WHERE key = ?`).get(key) as { value: string } | undefined
    return row?.value ?? null
  }

  setState(key: string, value: string) {
    this.db
      .prepare(`INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(key, value)
  }

  close() {
    this.db.close()
  }
}
