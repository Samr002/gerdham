use rusqlite::Connection;

pub fn open(path: &str) -> rusqlite::Result<Connection> {
    let c = Connection::open(path)?;
    c.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS users(
            id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
            pass_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN('owner','member')),
            active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions(
            token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS invites(
            id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, email TEXT,
            created_by INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL,
            used_at INTEGER, created_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS signup_requests(
            id INTEGER PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL, pass_hash TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected')),
            created_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS meetings(
            id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
            host_id INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL, ended_at INTEGER);
        CREATE TABLE IF NOT EXISTS recordings(
            id TEXT PRIMARY KEY, slug TEXT NOT NULL, title TEXT NOT NULL, uploader_id INTEGER NOT NULL REFERENCES users(id),
            mime TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, next_chunk INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'uploading' CHECK(status IN('uploading','ready')),
            token TEXT UNIQUE, expires_at INTEGER, created_at INTEGER NOT NULL);",
    )?;
    // Migration: bot notification flag (ignore error if column already exists).
    let _ = c.execute("ALTER TABLE signup_requests ADD COLUMN notified INTEGER NOT NULL DEFAULT 0", []);
    // Requests that come from the Telegram bot carry the applicant's chat id (no password: approval issues a one-time invite link).
    let _ = c.execute("ALTER TABLE signup_requests ADD COLUMN telegram_chat_id INTEGER", []);
    let _ = c.execute("ALTER TABLE signup_requests ADD COLUMN telegram_user TEXT", []);
    // Web-side decisions on Telegram requests: the bot delivers the outcome (and the one-time link) to the applicant later.
    let _ = c.execute("ALTER TABLE signup_requests ADD COLUMN outcome_pending INTEGER NOT NULL DEFAULT 0", []);
    let _ = c.execute("ALTER TABLE signup_requests ADD COLUMN delivery_link TEXT", []);
    // Profile picture (resized to 256x256 by the browser) and its version (0 = none); the name in the URL cache key.
    let _ = c.execute("ALTER TABLE users ADD COLUMN avatar BLOB", []);
    let _ = c.execute("ALTER TABLE users ADD COLUMN avatar_v INTEGER NOT NULL DEFAULT 0", []);
    // Telegram identity linked to an account (Mini App sign-in). Accounts always keep email + password too.
    let _ = c.execute("CREATE TABLE IF NOT EXISTS meeting_bans(slug TEXT NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(slug,user_id))", []);
    let _ = c.execute("ALTER TABLE users ADD COLUMN telegram_id INTEGER", []);
    let _ = c.execute("CREATE UNIQUE INDEX IF NOT EXISTS users_telegram ON users(telegram_id) WHERE telegram_id IS NOT NULL", []);
    let _ = c.execute("ALTER TABLE invites ADD COLUMN telegram_id INTEGER", []);
    // Meeting security + scheduling (additive migrations).
    // Server-side (Egress) recordings reuse the recordings table: kind='server', egress_id set while recording.
    let _ = c.execute("ALTER TABLE recordings ADD COLUMN egress_id TEXT", []);
    let _ = c.execute("ALTER TABLE recordings ADD COLUMN kind TEXT NOT NULL DEFAULT 'client'", []);
    // Subtitles for server recordings: the meeting notes that ran during the recording (notes_auto = started by the recording itself), and when the video file begins.
    let _ = c.execute("ALTER TABLE recordings ADD COLUMN notes_id TEXT", []);
    let _ = c.execute("ALTER TABLE recordings ADD COLUMN notes_auto INTEGER NOT NULL DEFAULT 0", []);
    let _ = c.execute("ALTER TABLE recordings ADD COLUMN rec_start_ms INTEGER", []);
    // Registered users who joined a meeting (they may see that meeting's recordings later).
    let _ = c.execute("CREATE TABLE IF NOT EXISTS meeting_participants(slug TEXT NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(slug,user_id))", []);
    let _ = c.execute("ALTER TABLE meetings ADD COLUMN locked INTEGER NOT NULL DEFAULT 0", []);
    let _ = c.execute("ALTER TABLE meetings ADD COLUMN waiting INTEGER NOT NULL DEFAULT 0", []);
    let _ = c.execute("ALTER TABLE meetings ADD COLUMN passcode TEXT", []);
    let _ = c.execute("ALTER TABLE meetings ADD COLUMN scheduled_at INTEGER", []);
    let _ = c.execute("CREATE TABLE IF NOT EXISTS meeting_cohosts(slug TEXT NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(slug,user_id))", []);
    let _ = c.execute("CREATE TABLE IF NOT EXISTS meeting_admits(slug TEXT NOT NULL, user_id INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(slug,user_id))", []);
    // Meeting notes (transcripts). Audio of each speaker is uploaded by their own browser while notes are on, transcribed, then deleted.
    let _ = c.execute("CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, slug TEXT NOT NULL, title TEXT NOT NULL, started_by INTEGER NOT NULL, started_at INTEGER NOT NULL, started_ms INTEGER NOT NULL, stopped_at INTEGER, status TEXT NOT NULL DEFAULT 'recording', lang TEXT NOT NULL DEFAULT 'fa', segments TEXT, error TEXT)", []);
    let _ = c.execute("CREATE TABLE IF NOT EXISTS note_tracks(note_id TEXT NOT NULL, user_id INTEGER NOT NULL, part TEXT NOT NULL, name TEXT NOT NULL, start_ms INTEGER NOT NULL, next_seq INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(note_id,user_id,part))", []);
    Ok(c)
}
