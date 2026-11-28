// இருக்கை முன்பதிவு logic: hold → pay → booked / released. Realtime அறிவிப்புகள் இங்கிருந்தே.
//
// Hold நிலைகள்: active → paying → booked | payment_failed | error
//               active → cancelled | expired;  paying (5 நிமிடத்துக்கு மேல் சிக்கியது) → expired
// seat_locks.status: held | booked. "booked" locks ஒருபோதும் நீக்கப்படாது.
import type { Bucket, Config, EdgeDatabase, Realtime } from "./env.js";
import { errorMessage, log, maskEmail } from "./log.js";
import { charge } from "./payment.js";

export class BookingError extends Error {
  constructor(
    readonly status: 400 | 401 | 402 | 403 | 404 | 409 | 410 | 413 | 415 | 502,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export interface EventRow {
  id: string;
  title: string;
  venue: string;
  starts_at: string;
  seat_rows: number;
  seat_cols: number;
  price_paise: number;
  poster_key: string | null;
  created_at: string;
}

export interface HoldRow {
  id: string;
  event_id: string;
  customer_name: string;
  customer_email: string;
  seats: string;
  total_paise: number;
  status: "active" | "paying" | "booked" | "payment_failed" | "error" | "cancelled" | "expired";
  payment_ref: string | null;
  failure_reason: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface Deps {
  db: EdgeDatabase;
  config: Config;
  realtime?: Realtime;
  bucket?: Bucket;
  defer(task: Promise<unknown>): void;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const SEAT = /^([A-Z])([1-9][0-9]?)$/;
const MAX_SEATS_PER_HOLD = 10;
const STUCK_PAYING_MS = 5 * 60_000;

export const eventChannel = (eventId: string) => `event-${eventId}`;

const iso = (ms: number) => new Date(ms).toISOString();

/** Realtime: clients செய்தி வந்ததும் seat நிலையை மீண்டும் படிக்கும். */
function announce(deps: Deps, eventId: string, type: "held" | "booked" | "released", seats: string[]) {
  if (!deps.realtime || !seats.length) return;
  deps.defer(
    deps.realtime.publish(eventChannel(eventId), { type, seats }).catch((error: unknown) => {
      log("warn", "realtime.publish_failed", { eventId, type, message: errorMessage(error) });
    }),
  );
}

// ── Events ─────────────────────────────────────────────────────────────────
export async function listEvents(db: EdgeDatabase) {
  return (
    await db
      .prepare(
        `SELECT e.id, e.title, e.venue, e.starts_at, e.seat_rows, e.seat_cols, e.price_paise, e.poster_key,
                (SELECT COUNT(*) FROM seat_locks l WHERE l.event_id = e.id AND l.status = 'booked') AS booked_count
           FROM events e ORDER BY e.starts_at`,
      )
      .all<EventRow & { booked_count: number }>()
  ).results;
}

export async function getEvent(db: EdgeDatabase, id: string): Promise<EventRow> {
  const event = await db.prepare("SELECT * FROM events WHERE id = ?").bind(id).first<EventRow>();
  if (!event) throw new BookingError(404, "not_found", "Event not found.");
  return event;
}

/** இருக்கை நிலை: காலாவதியான holds "available" ஆகக் கருதப்படும் (cron ஓடாவிட்டாலும் சரியாக இருக்க). */
export async function seatStates(db: EdgeDatabase, eventId: string, now = Date.now()) {
  const rows = (
    await db
      .prepare(
        `SELECT l.seat_id, l.status, h.status AS hold_status, h.expires_at
           FROM seat_locks l JOIN holds h ON h.id = l.hold_id WHERE l.event_id = ?`,
      )
      .bind(eventId)
      .all<{ seat_id: string; status: string; hold_status: string; expires_at: string }>()
  ).results;
  const booked: string[] = [];
  const held: string[] = [];
  for (const row of rows) {
    if (row.status === "booked") booked.push(row.seat_id);
    else if (row.hold_status === "paying" || row.expires_at > iso(now)) held.push(row.seat_id);
  }
  return { booked, held };
}

export interface NewEvent {
  title: string;
  venue: string;
  startsAt: string;
  rows: number;
  cols: number;
  pricePaise: number;
}

export async function createEvent(db: EdgeDatabase, body: unknown): Promise<EventRow> {
  const b = (body ?? {}) as Record<string, unknown>;
  const text = (key: string, max: number) => {
    const value = typeof b[key] === "string" ? (b[key] as string).trim() : "";
    if (!value || value.length > max) throw new BookingError(400, "invalid_" + key, `${key} is required (max ${max} characters).`);
    return value;
  };
  const int = (key: string, min: number, max: number) => {
    const value = b[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
      throw new BookingError(400, "invalid_" + key, `${key} must be a whole number between ${min} and ${max}.`);
    }
    return value;
  };
  const title = text("title", 120);
  const venue = text("venue", 160);
  const startsAt = text("startsAt", 40);
  if (Number.isNaN(Date.parse(startsAt))) throw new BookingError(400, "invalid_startsAt", "startsAt must be an ISO date-time.");
  const rows = int("rows", 1, 26);
  const cols = int("cols", 1, 80);
  const price = int("pricePaise", 0, 10_000_000);
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "event";
  const suffix = [...crypto.getRandomValues(new Uint8Array(4))].map((x) => x.toString(16).padStart(2, "0")).join("");
  const event: EventRow = {
    id: `${slug}-${suffix}`,
    title,
    venue,
    starts_at: new Date(startsAt).toISOString(),
    seat_rows: rows,
    seat_cols: cols,
    price_paise: price,
    poster_key: null,
    created_at: iso(Date.now()),
  };
  await db
    .prepare(
      `INSERT INTO events (id, title, venue, starts_at, seat_rows, seat_cols, price_paise, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(event.id, title, venue, event.starts_at, rows, cols, price, event.created_at)
    .run();
  log("info", "event.created", { eventId: event.id, seats: rows * cols });
  return event;
}

// ── Holds ──────────────────────────────────────────────────────────────────
function parseSeats(event: EventRow, raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_SEATS_PER_HOLD) {
    throw new BookingError(400, "invalid_seats", `Select between 1 and ${MAX_SEATS_PER_HOLD} seats.`);
  }
  const seats = new Set<string>();
  for (const value of raw) {
    const match = typeof value === "string" ? SEAT.exec(value) : null;
    const row = match ? match[1]!.charCodeAt(0) - 65 : -1;
    const col = match ? Number(match[2]) : 0;
    if (!match || row >= event.seat_rows || col > event.seat_cols) {
      throw new BookingError(400, "invalid_seats", `Seat ${String(value).slice(0, 8)} does not exist for this event.`);
    }
    seats.add(value as string);
  }
  if (seats.size !== raw.length) throw new BookingError(400, "invalid_seats", "Each seat can be selected only once.");
  return [...seats].sort();
}

export async function createHold(deps: Deps, eventId: string, body: unknown): Promise<HoldRow> {
  const { db, config } = deps;
  const event = await getEvent(db, eventId);
  const b = (body ?? {}) as Record<string, unknown>;
  const customer = (b.customer ?? {}) as Record<string, unknown>;
  const name = typeof customer.name === "string" ? customer.name.trim() : "";
  const email = typeof customer.email === "string" ? customer.email.trim().toLowerCase() : "";
  if (name.length < 1 || name.length > 80) throw new BookingError(400, "invalid_name", "Enter a name (1-80 characters).");
  if (!EMAIL.test(email)) throw new BookingError(400, "invalid_email", "Enter a valid email address.");
  const seats = parseSeats(event, b.seats);

  const now = Date.now();
  // இந்த event-இன் காலாவதியான holds-ஐ முதலில் விடுவி (cron-ஐ மட்டும் சார்ந்திருக்க வேண்டாம்)
  await expireHolds(deps, now, eventId);

  const hold: HoldRow = {
    id: crypto.randomUUID(),
    event_id: eventId,
    customer_name: name,
    customer_email: email,
    seats: seats.join(","),
    total_paise: event.price_paise * seats.length,
    status: "active",
    payment_ref: null,
    failure_reason: null,
    expires_at: iso(now + config.holdMinutes * 60_000),
    created_at: iso(now),
    updated_at: iso(now),
  };
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO holds (id, event_id, customer_name, customer_email, seats, total_paise, status, expires_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        )
        .bind(hold.id, eventId, name, email, hold.seats, hold.total_paise, hold.expires_at, hold.created_at, hold.updated_at),
      ...seats.map((seat) =>
        db.prepare("INSERT INTO seat_locks (event_id, seat_id, hold_id, status) VALUES (?, ?, ?, 'held')").bind(eventId, seat, hold.id),
      ),
    ]);
  } catch (error) {
    if (!/UNIQUE constraint failed/i.test(errorMessage(error))) throw error;
    const taken = (
      await db
        .prepare(`SELECT seat_id FROM seat_locks WHERE event_id = ? AND seat_id IN (${seats.map(() => "?").join(", ")})`)
        .bind(eventId, ...seats)
        .all<{ seat_id: string }>()
    ).results.map((r) => r.seat_id);
    log("warn", "hold.conflict", { eventId, requested: seats, taken });
    throw new BookingError(409, "seats_taken", "Some of these seats were just taken. Pick other seats.", { seats: taken });
  }
  log("info", "hold.created", { holdId: hold.id, eventId, seats: seats.length, customer: maskEmail(email) });
  announce(deps, eventId, "held", seats);
  return hold;
}

export async function getHold(db: EdgeDatabase, id: string): Promise<HoldRow> {
  const hold = await db.prepare("SELECT * FROM holds WHERE id = ?").bind(id).first<HoldRow>();
  if (!hold) throw new BookingError(404, "not_found", "Hold not found.");
  return hold;
}

export function publicHold(hold: HoldRow) {
  return { ...hold, customer_email: maskEmail(hold.customer_email), seats: hold.seats.split(",") };
}

export async function cancelHold(deps: Deps, id: string): Promise<HoldRow> {
  const { db } = deps;
  const hold = await getHold(db, id);
  if (hold.status !== "active") throw new BookingError(409, "hold_not_active", `This hold is ${hold.status}.`);
  const now = iso(Date.now());
  await db.batch([
    // நீக்குவது hold இன்னும் active எனில் மட்டும் (அதே நேரத்தில் pay தொடங்கியிருந்தால் தொடாது)
    db
      .prepare(
        "DELETE FROM seat_locks WHERE hold_id = ? AND status = 'held' AND EXISTS (SELECT 1 FROM holds WHERE id = ? AND status = 'active')",
      )
      .bind(id, id),
    db.prepare("UPDATE holds SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'active'").bind(now, id),
  ]);
  const after = await getHold(db, id);
  if (after.status === "cancelled") {
    log("info", "hold.cancelled", { holdId: id, eventId: hold.event_id });
    announce(deps, hold.event_id, "released", hold.seats.split(","));
  }
  return after;
}

/** காலாவதியான holds → expired, அவற்றின் "held" locks நீக்கம். Cron, hold உருவாக்கம் இரண்டும் அழைக்கும். */
export async function expireHolds(deps: Deps, now = Date.now(), eventId?: string): Promise<number> {
  const { db } = deps;
  const filter = eventId ? " AND event_id = ?" : "";
  const params: (string | number)[] = [iso(now), iso(now - STUCK_PAYING_MS)];
  if (eventId) params.push(eventId);
  const expired = (
    await db
      .prepare(
        `SELECT id, event_id, seats FROM holds
          WHERE ((status = 'active' AND expires_at < ?) OR (status = 'paying' AND expires_at < ?))${filter}
          LIMIT 200`,
      )
      .bind(...params)
      .all<{ id: string; event_id: string; seats: string }>()
  ).results;
  if (!expired.length) return 0;
  const stamp = iso(now);
  await db.batch(
    expired.flatMap((h) => [
      db.prepare("DELETE FROM seat_locks WHERE hold_id = ? AND status = 'held'").bind(h.id),
      db.prepare("UPDATE holds SET status = 'expired', updated_at = ? WHERE id = ? AND status IN ('active', 'paying')").bind(stamp, h.id),
    ]),
  );
  const byEvent = new Map<string, string[]>();
  for (const h of expired) byEvent.set(h.event_id, [...(byEvent.get(h.event_id) ?? []), ...h.seats.split(",")]);
  for (const [event, seats] of byEvent) announce(deps, event, "released", seats);
  log("info", "holds.expired", { count: expired.length, events: [...byEvent.keys()] });
  return expired.length;
}

// ── Payment ────────────────────────────────────────────────────────────────
export async function payHold(deps: Deps, id: string): Promise<HoldRow> {
  const { db, config } = deps;
  const hold = await getHold(db, id);
  if (hold.status === "booked") return hold; // மீண்டும் அழுத்தினாலும் ஒரே முடிவு
  if (hold.status !== "active") throw new BookingError(409, "hold_not_active", `This hold is ${hold.status}.`);

  const now = Date.now();
  if (hold.expires_at <= iso(now)) {
    await expireHolds(deps, now, hold.event_id);
    throw new BookingError(410, "hold_expired", "This hold has expired. Select your seats again.");
  }
  // active → paying (ஒருவர் மட்டுமே; cancel / cron இதைத் தொடாது)
  const claim = await db
    .prepare("UPDATE holds SET status = 'paying', updated_at = ? WHERE id = ? AND status = 'active' AND expires_at > ?")
    .bind(iso(now), id, iso(now))
    .run();
  if ((claim.meta?.changes ?? 0) !== 1) throw new BookingError(409, "hold_not_active", "This hold changed while paying. Refresh and try again.");

  const seats = hold.seats.split(",");
  const started = Date.now();
  let result: Awaited<ReturnType<typeof charge>> | null = null;
  try {
    result = await charge(hold.customer_email, config.paymentDelayMs, config.paymentDeclineRate);
  } catch (error) {
    log("error", "payment.exception", { holdId: id, message: errorMessage(error) });
  }
  const stamp = iso(Date.now());

  if (result?.ok) {
    await db.batch([
      db.prepare("UPDATE seat_locks SET status = 'booked' WHERE hold_id = ?").bind(id),
      db.prepare("UPDATE holds SET status = 'booked', payment_ref = ?, updated_at = ? WHERE id = ? AND status = 'paying'").bind(result.reference, stamp, id),
    ]);
    const locked = await db.prepare("SELECT COUNT(*) AS n FROM seat_locks WHERE hold_id = ? AND status = 'booked'").bind(id).first<{ n: number }>();
    if (Number(locked?.n ?? 0) !== seats.length) {
      log("error", "booking.seat_mismatch", { holdId: id, expected: seats.length, locked: Number(locked?.n ?? 0) });
    }
    log("info", "payment.succeeded", { holdId: id, eventId: hold.event_id, totalPaise: hold.total_paise, durationMs: Date.now() - started });
    announce(deps, hold.event_id, "booked", seats);
    if (deps.bucket) deps.defer(storeTicket(deps, id));
    return getHold(db, id);
  }

  const status = result ? "payment_failed" : "error";
  const reason = result && !result.ok ? result.reason : "payment_exception";
  await db.batch([
    db.prepare("DELETE FROM seat_locks WHERE hold_id = ? AND status = 'held'").bind(id),
    db.prepare("UPDATE holds SET status = ?, failure_reason = ?, updated_at = ? WHERE id = ? AND status = 'paying'").bind(status, reason, stamp, id),
  ]);
  announce(deps, hold.event_id, "released", seats);
  if (result) {
    log("warn", "payment.declined", { holdId: id, reason, durationMs: Date.now() - started });
    throw new BookingError(402, "payment_declined", `Payment declined (${reason.replace(/_/g, " ")}). Your seats were released.`, { reason });
  }
  throw new BookingError(502, "payment_error", "The payment service failed. Your seats were released.");
}

// ── Tickets (SVG) ──────────────────────────────────────────────────────────
const escapeXml = (value: string) =>
  value.replace(/[<>&"']/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[ch]!);

export function ticketSvg(event: EventRow, hold: HoldRow): string {
  const seats = hold.seats.split(",").join(", ");
  const when = new Date(event.starts_at).toUTCString().replace(" GMT", " UTC");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="260" viewBox="0 0 600 260" font-family="system-ui, sans-serif">
  <rect width="600" height="260" rx="16" fill="#101828"/>
  <rect x="440" y="0" width="160" height="260" rx="16" fill="#1f6feb"/>
  <line x1="440" y1="16" x2="440" y2="244" stroke="#101828" stroke-width="4" stroke-dasharray="8 8"/>
  <text x="28" y="56" fill="#ffffff" font-size="26" font-weight="700">${escapeXml(event.title)}</text>
  <text x="28" y="88" fill="#9aa7b4" font-size="15">${escapeXml(event.venue)}</text>
  <text x="28" y="112" fill="#9aa7b4" font-size="15">${escapeXml(when)}</text>
  <text x="28" y="160" fill="#9aa7b4" font-size="13">SEATS</text>
  <text x="28" y="184" fill="#ffffff" font-size="20" font-weight="600">${escapeXml(seats)}</text>
  <text x="28" y="226" fill="#9aa7b4" font-size="13">${escapeXml(hold.customer_name)}</text>
  <text x="520" y="110" fill="#ffffff" font-size="13" text-anchor="middle">ADMIT</text>
  <text x="520" y="150" fill="#ffffff" font-size="40" font-weight="700" text-anchor="middle">${hold.seats.split(",").length}</text>
  <text x="520" y="226" fill="#dbe7ff" font-size="12" text-anchor="middle" font-family="monospace">${escapeXml(hold.id.slice(0, 8).toUpperCase())}</text>
</svg>`;
}

export const ticketKey = (holdId: string) => `tickets/${holdId}.svg`;

async function storeTicket(deps: Deps, holdId: string): Promise<void> {
  try {
    const hold = await getHold(deps.db, holdId);
    const event = await getEvent(deps.db, hold.event_id);
    await deps.bucket!.put(ticketKey(holdId), ticketSvg(event, hold), { contentType: "image/svg+xml" });
    log("info", "ticket.stored", { holdId });
  } catch (error) {
    log("warn", "ticket.store_failed", { holdId, message: errorMessage(error) });
  }
}
