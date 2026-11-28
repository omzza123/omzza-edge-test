// Edge Database schema + seed. முதல் request-இல் (ஒரு isolate-க்கு ஒருமுறை) ஓடும்.
//
// இருக்கைப் போட்டி: seat_locks (event_id, seat_id) PRIMARY KEY. ஒரு hold-இன் எல்லா இருக்கைகளும் ஒரே batch-இல்
// insert ஆகும் — ஒன்று ஏற்கனவே எடுக்கப்பட்டிருந்தால் UNIQUE மீறல் → முழு batch rollback (ஒன்றும் ஒதுக்கப்படாது).
import type { EdgeDatabase } from "./env.js";

const DDL = [
  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    venue TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    seat_rows INTEGER NOT NULL CHECK (seat_rows BETWEEN 1 AND 26),
    seat_cols INTEGER NOT NULL CHECK (seat_cols BETWEEN 1 AND 80),
    price_paise INTEGER NOT NULL CHECK (price_paise >= 0),
    poster_key TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS holds (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events (id),
    customer_name TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    seats TEXT NOT NULL,
    total_paise INTEGER NOT NULL,
    status TEXT NOT NULL,
    payment_ref TEXT,
    failure_reason TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS holds_status_expires ON holds (status, expires_at)`,
  `CREATE TABLE IF NOT EXISTS seat_locks (
    event_id TEXT NOT NULL REFERENCES events (id),
    seat_id TEXT NOT NULL,
    hold_id TEXT NOT NULL REFERENCES holds (id),
    status TEXT NOT NULL,
    PRIMARY KEY (event_id, seat_id)
  )`,
  `CREATE INDEX IF NOT EXISTS seat_locks_hold ON seat_locks (hold_id)`,
];

const DAY = 86_400_000;

// [id, title, venue, days from now, rows, cols, price (paise)]
// "tech-meetup" 26 × 80 = 2,080 இருக்கைகள் — பெரிய seat map / CPU வரம்புச் சோதனைக்கு.
const SEED: [string, string, string, number, number, number, number][] = [
  ["film-premiere", "Indie Film Premiere", "Riverside Cinema, Madurai", 2, 8, 12, 30000],
  ["carnatic-evening", "Carnatic Evening", "Heritage Music Hall, Chennai", 7, 10, 20, 50000],
  ["tech-meetup", "Edge Developers Meetup", "Convention Centre, Bengaluru", 14, 26, 80, 25000],
];

async function migrate(db: EdgeDatabase): Promise<void> {
  for (const sql of DDL) await db.prepare(sql).run();
  const now = Date.now();
  await db.batch(
    SEED.map(([id, title, venue, days, rows, cols, price]) =>
      db
        .prepare(
          `INSERT INTO events (id, title, venue, starts_at, seat_rows, seat_cols, price_paise, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
        )
        .bind(id, title, venue, new Date(now + days * DAY).toISOString(), rows, cols, price, new Date(now).toISOString()),
    ),
  );
}

const ready = new WeakMap<EdgeDatabase, Promise<void>>();

export function ensureSchema(db: EdgeDatabase): Promise<void> {
  let promise = ready.get(db);
  if (!promise) {
    promise = migrate(db).catch((error) => {
      ready.delete(db);
      throw error;
    });
    ready.set(db, promise);
  }
  return promise;
}
