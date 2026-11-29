import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

// Accounts, sign-in sessions and daily usage, kept in one SQLite file so they
// survive a server restart.
export function createStore(file) {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      paid INTEGER NOT NULL DEFAULT 0,
      trial_ends_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS usage (
      user_id INTEGER NOT NULL REFERENCES users(id),
      day TEXT NOT NULL,
      used INTEGER NOT NULL,
      PRIMARY KEY (user_id, day)
    );
  `);

  const q = {
    insertUser: db.prepare("INSERT INTO users (email, password_hash, trial_ends_at, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING RETURNING *"),
    userByEmail: db.prepare("SELECT * FROM users WHERE email = ?"),
    insertSession: db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)"),
    userBySession: db.prepare("SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id WHERE token_hash = ? AND expires_at > ?"),
    deleteSession: db.prepare("DELETE FROM sessions WHERE token_hash = ?"),
    purgeSessions: db.prepare("DELETE FROM sessions WHERE expires_at <= ?"),
    used: db.prepare("SELECT used FROM usage WHERE user_id = ? AND day = ?"),
    // One statement, so two requests arriving together cannot both take the last polish.
    consume: db.prepare(`INSERT INTO usage (user_id, day, used) VALUES (?1, ?2, 1)
      ON CONFLICT(user_id, day) DO UPDATE SET used = used + 1 WHERE used < ?3 RETURNING used`),
    refund: db.prepare("UPDATE usage SET used = used - 1 WHERE user_id = ? AND day = ? AND used > 0"),
  };

  return {
    // Returns the new user, or null when the email already has an account.
    createUser: (email, passwordHash, trialEndsAt, now) => q.insertUser.get(email, passwordHash, trialEndsAt, now) ?? null,
    userByEmail: (email) => q.userByEmail.get(email) ?? null,
    createSession(tokenHash, userId, expiresAt, now) {
      q.purgeSessions.run(now);
      q.insertSession.run(tokenHash, userId, expiresAt);
    },
    userBySession: (tokenHash, now) => q.userBySession.get(tokenHash, now) ?? null,
    deleteSession: (tokenHash) => q.deleteSession.run(tokenHash),
    used: (userId, day) => q.used.get(userId, day)?.used ?? 0,
    tryConsume: (userId, day, limit) => limit > 0 && q.consume.get(userId, day, limit) !== undefined,
    refund: (userId, day) => q.refund.run(userId, day),
    close: () => db.close(),
  };
}
