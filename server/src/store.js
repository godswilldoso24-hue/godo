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
    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      platform TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'quiet',
      status_since INTEGER NOT NULL,
      last_contact_at INTEGER,
      created_at INTEGER NOT NULL,
      UNIQUE (user_id, name, platform)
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
    // Every client statement is scoped by user_id, so one account can never touch another's clients.
    clients: db.prepare("SELECT id, name, platform, note, status, status_since, last_contact_at FROM clients WHERE user_id = ? ORDER BY name COLLATE NOCASE"),
    clientCount: db.prepare("SELECT COUNT(*) AS n FROM clients WHERE user_id = ?"),
    insertClient: db.prepare("INSERT INTO clients (user_id, name, platform, note, status_since, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5) ON CONFLICT(user_id, name, platform) DO NOTHING"),
    setStatus: db.prepare("UPDATE clients SET status = ?3, status_since = ?4 WHERE user_id = ?1 AND id = ?2"),
    contacted: db.prepare("UPDATE clients SET status = 'waiting', status_since = ?3, last_contact_at = ?3 WHERE user_id = ?1 AND id = ?2"),
    deleteClient: db.prepare("DELETE FROM clients WHERE user_id = ? AND id = ?"),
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
    clients: (userId) => q.clients.all(userId),
    clientCount: (userId) => q.clientCount.get(userId).n,
    // The next four return false when nothing matched (duplicate, or not this user's client).
    addClient: (userId, name, platform, note, now) => q.insertClient.run(userId, name, platform, note, now).changes > 0,
    setClientStatus: (userId, id, status, now) => q.setStatus.run(userId, id, status, now).changes > 0,
    markContacted: (userId, id, now) => q.contacted.run(userId, id, now).changes > 0,
    deleteClient: (userId, id) => q.deleteClient.run(userId, id).changes > 0,
    close: () => db.close(),
  };
}
