import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ApiError, api, rowLetter, rupees, when, type EventSummary, type Hold, type SeatStates } from "./api";
import { useLive } from "./live";

const MAX_SEATS = 10;

function ErrorBox({ message }: { message: string }) {
  return (
    <div className="alert alert-error" role="alert">
      {message}
    </div>
  );
}

function Poster({ event, className }: { event: EventSummary; className: string }) {
  const [failed, setFailed] = useState(false);
  if (!event.poster_key || failed) {
    const hue = [...event.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 11);
    return (
      <div className={`${className} poster-placeholder`} style={{ background: `linear-gradient(135deg, hsl(${hue} 60% 42%), hsl(${(hue + 50) % 360} 60% 30%))` }}>
        <span>{event.title}</span>
      </div>
    );
  }
  return <img className={className} src={`/api/events/${event.id}/poster`} alt="" onError={() => setFailed(true)} />;
}

// ── Events list ──────────────────────────────────────────────────────────────
export function EventsPage() {
  const [events, setEvents] = useState<EventSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ events: EventSummary[] }>("/api/events").then((r) => setEvents(r.events), (e: Error) => setError(e.message));
  }, []);
  if (error) return <ErrorBox message={error} />;
  if (!events) return <p className="muted">Loading events…</p>;
  return (
    <>
      <h1>Upcoming events</h1>
      <div className="grid">
        {events.map((event) => {
          const total = event.seat_rows * event.seat_cols;
          const left = total - (event.booked_count ?? 0);
          return (
            <a key={event.id} className="card event-card" href={`#/events/${event.id}`}>
              <Poster event={event} className="event-poster" />
              <div className="event-body">
                <h2>{event.title}</h2>
                <p className="muted">{event.venue}</p>
                <p className="muted">{when(event.starts_at)}</p>
                <div className="event-footer">
                  <strong>{rupees(event.price_paise)}</strong>
                  <span className={left === 0 ? "pill pill-bad" : "pill"}>
                    {left === 0 ? "Sold out" : `${left.toLocaleString()} / ${total.toLocaleString()} seats left`}
                  </span>
                </div>
              </div>
            </a>
          );
        })}
      </div>
    </>
  );
}

// ── One event: seat map + hold ───────────────────────────────────────────────
export function EventPage({ id }: { id: string }) {
  const [event, setEvent] = useState<EventSummary | null>(null);
  const [states, setStates] = useState<SeatStates>({ booked: [], held: [] });
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);

  const refreshSeats = useCallback(async () => {
    try {
      const next = await api<SeatStates>(`/api/events/${id}/seats`);
      setStates(next);
      const taken = new Set([...next.booked, ...next.held]);
      setSelected((current) => {
        const kept = current.filter((s) => !taken.has(s));
        if (kept.length !== current.length) setNotice("Some seats you selected were just taken by someone else.");
        return kept;
      });
    } catch {
      /* அடுத்த update-இல் மீண்டும் */
    }
  }, [id]);

  useEffect(() => {
    api<{ event: EventSummary; seats: SeatStates }>(`/api/events/${id}`).then(
      (r) => {
        setEvent(r.event);
        setStates(r.seats);
      },
      (e: Error) => setError(e.message),
    );
  }, [id]);

  const mode = useLive(id, () => void refreshSeats());

  const booked = useMemo(() => new Set(states.booked), [states]);
  const held = useMemo(() => new Set(states.held), [states]);
  const chosen = useMemo(() => new Set(selected), [selected]);

  if (error) return <ErrorBox message={error} />;
  if (!event) return <p className="muted">Loading event…</p>;

  const toggle = (seat: string) => {
    setNotice(null);
    setSelected((current) =>
      current.includes(seat) ? current.filter((s) => s !== seat) : current.length >= MAX_SEATS ? current : [...current, seat].sort(),
    );
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const { hold } = await api<{ hold: Hold }>(`/api/events/${id}/holds`, {
        method: "POST",
        body: JSON.stringify({ seats: selected, customer: { name, email } }),
      });
      window.location.hash = `#/holds/${hold.id}`;
    } catch (err) {
      if (err instanceof ApiError && err.code === "seats_taken") {
        const taken = (err.body.seats as string[] | undefined) ?? [];
        setNotice(`Seat${taken.length === 1 ? "" : "s"} ${taken.join(", ")} ${taken.length === 1 ? "was" : "were"} just taken. Pick other seats.`);
        await refreshSeats();
      } else {
        setNotice(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  }

  const total = event.seat_rows * event.seat_cols;
  return (
    <>
      <div className="event-hero">
        <Poster event={event} className="hero-poster" />
        <div>
          <h1>{event.title}</h1>
          <p className="muted">
            {event.venue} · {when(event.starts_at)}
          </p>
          <p>
            <strong>{rupees(event.price_paise)}</strong> per seat · {total.toLocaleString()} seats
          </p>
          <span className={`live live-${mode}`}>{mode === "realtime" ? "● Live" : mode === "poll" ? "● Polling" : "● Connecting"}</span>
        </div>
      </div>

      <div className="booking">
        <section className="card">
          <div className="legend">
            <span>
              <i className="seat-dot" /> Available
            </span>
            <span>
              <i className="seat-dot is-selected" /> Selected
            </span>
            <span>
              <i className="seat-dot is-held" /> On hold
            </span>
            <span>
              <i className="seat-dot is-booked" /> Booked
            </span>
          </div>
          <div className="stage">STAGE</div>
          <div className="seatmap-wrap">
            <div className="seatmap" style={{ gridTemplateColumns: `1.5rem repeat(${event.seat_cols}, var(--seat))` }}>
              {Array.from({ length: event.seat_rows }, (_, r) => {
                const row = rowLetter(r);
                return [
                  <span key={`l${row}`} className="row-label">
                    {row}
                  </span>,
                  ...Array.from({ length: event.seat_cols }, (_, c) => {
                    const seat = `${row}${c + 1}`;
                    const state = booked.has(seat) ? "is-booked" : held.has(seat) ? "is-held" : chosen.has(seat) ? "is-selected" : "";
                    const disabled = booked.has(seat) || held.has(seat);
                    return (
                      <button
                        key={seat}
                        className={`seat ${state}`}
                        disabled={disabled}
                        aria-label={`Seat ${seat}`}
                        aria-pressed={chosen.has(seat)}
                        title={seat}
                        onClick={() => toggle(seat)}
                      />
                    );
                  }),
                ];
              })}
            </div>
          </div>
        </section>

        <form className="card form" onSubmit={submit}>
          <h2>Your seats</h2>
          {selected.length ? (
            <p className="seat-list">{selected.join(", ")}</p>
          ) : (
            <p className="muted">Tap seats on the map (up to {MAX_SEATS}).</p>
          )}
          <p className="total">
            Total <strong>{selected.length ? rupees(event.price_paise * selected.length) : "—"}</strong>
          </p>
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" />
          </label>
          <label>
            Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          </label>
          <p className="hint">
            Test tags: <code>you+approve@…</code> always pays, <code>+decline</code> fails, <code>+slow</code> takes 6 s, <code>+crash</code> errors.
          </p>
          {notice && <ErrorBox message={notice} />}
          <button className="btn btn-primary" disabled={busy || !selected.length}>
            {busy ? "Holding seats…" : `Hold ${selected.length || ""} seat${selected.length === 1 ? "" : "s"}`}
          </button>
        </form>
      </div>
    </>
  );
}

// ── Hold: countdown, pay, cancel, ticket ─────────────────────────────────────
const STATUS: Record<string, string> = {
  active: "On hold",
  paying: "Processing payment",
  booked: "Booked",
  payment_failed: "Payment failed",
  error: "Payment error",
  cancelled: "Cancelled",
  expired: "Expired",
};

export function HoldPage({ id }: { id: string }) {
  const [hold, setHold] = useState<Hold | null>(null);
  const [event, setEvent] = useState<{ id: string; title: string; venue: string; starts_at: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      const r = await api<{ hold: Hold; event: { id: string; title: string; venue: string; starts_at: string } }>(`/api/holds/${id}`);
      setHold(r.hold);
      setEvent(r.event);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  useEffect(() => void load(), [load]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  async function act(method: "POST" | "DELETE") {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ hold: Hold }>(method === "POST" ? `/api/holds/${id}/pay` : `/api/holds/${id}`, { method });
      setHold(r.hold);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (!hold || !event) return error ? <ErrorBox message={error} /> : <p className="muted">Loading…</p>;

  const remaining = Math.max(0, Math.floor((Date.parse(hold.expires_at) - now) / 1000));
  const expiredLocally = hold.status === "active" && remaining === 0;
  const status = expiredLocally ? "expired" : hold.status;

  return (
    <>
      <h1>{event.title}</h1>
      <p className="muted">
        {event.venue} · {when(event.starts_at)}
      </p>
      <div className="card hold">
        <div className="hold-head">
          <span className={`status status-${status}`}>{STATUS[status] ?? status}</span>
          {hold.status === "active" && !expiredLocally && (
            <span className={remaining < 60 ? "countdown urgent" : "countdown"}>
              {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")} left to pay
            </span>
          )}
        </div>
        <dl className="meta">
          <dt>Seats</dt>
          <dd className="seat-list">{hold.seats.join(", ")}</dd>
          <dt>Total</dt>
          <dd>{rupees(hold.total_paise)}</dd>
          <dt>Name</dt>
          <dd>
            {hold.customer_name} ({hold.customer_email})
          </dd>
          {hold.failure_reason && (
            <>
              <dt>Reason</dt>
              <dd>{hold.failure_reason.replace(/_/g, " ")}</dd>
            </>
          )}
        </dl>
        {error && <ErrorBox message={error} />}
        {hold.status === "active" && !expiredLocally && (
          <div className="actions">
            <button className="btn btn-primary" disabled={busy} onClick={() => void act("POST")}>
              {busy ? "Processing…" : `Pay ${rupees(hold.total_paise)} (simulated)`}
            </button>
            <button className="btn" disabled={busy} onClick={() => void act("DELETE")}>
              Release seats
            </button>
          </div>
        )}
        {hold.status === "booked" && (
          <div className="ticket">
            <img src={`/api/holds/${hold.id}/ticket`} alt={`Ticket for seats ${hold.seats.join(", ")}`} />
            <a className="btn" href={`/api/holds/${hold.id}/ticket`} download={`ticket-${hold.id.slice(0, 8)}.svg`}>
              Download ticket
            </a>
          </div>
        )}
        {["payment_failed", "error", "cancelled", "expired"].includes(status) && (
          <a className="btn" href={`#/events/${event.id}`}>
            Choose seats again
          </a>
        )}
      </div>
    </>
  );
}

// ── Admin ────────────────────────────────────────────────────────────────────
const TOKEN_KEY = "seat-booking-admin-token";
const readToken = () => {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
};

export function AdminPage() {
  const [token, setToken] = useState(readToken);
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [form, setForm] = useState({ title: "", venue: "", startsAt: "", rows: 10, cols: 20, price: 300 });
  const [posterEvent, setPosterEvent] = useState("");
  const [posterFile, setPosterFile] = useState<File | null>(null);

  const loadEvents = useCallback(() => api<{ events: EventSummary[] }>("/api/events").then((r) => setEvents(r.events), () => {}), []);
  useEffect(() => void loadEvents(), [loadEvents]);
  useEffect(() => {
    try {
      sessionStorage.setItem(TOKEN_KEY, token);
    } catch {
      /* private mode */
    }
  }, [token]);

  const auth = { authorization: `Bearer ${token}` };
  const report = (ok: boolean, text: string) => setMessage({ ok, text });

  async function createEvent(e: FormEvent) {
    e.preventDefault();
    try {
      const { event } = await api<{ event: EventSummary }>("/api/admin/events", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          title: form.title,
          venue: form.venue,
          startsAt: new Date(form.startsAt).toISOString(),
          rows: Number(form.rows),
          cols: Number(form.cols),
          pricePaise: Math.round(Number(form.price) * 100),
        }),
      });
      report(true, `Created ${event.title} (${event.id}).`);
      await loadEvents();
    } catch (err) {
      report(false, err instanceof Error ? err.message : String(err));
    }
  }

  async function uploadPoster(e: FormEvent) {
    e.preventDefault();
    if (!posterFile || !posterEvent) return;
    const body = new FormData();
    body.append("file", posterFile);
    try {
      const response = await fetch(`/api/admin/events/${posterEvent}/poster`, { method: "POST", headers: auth, body });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.message ?? `Upload failed (HTTP ${response.status}).`);
      report(true, "Poster uploaded.");
      await loadEvents();
    } catch (err) {
      report(false, err instanceof Error ? err.message : String(err));
    }
  }

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <>
      <h1>Admin</h1>
      <div className="card form">
        <label>
          Admin token
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" placeholder="ADMIN_TOKEN" />
        </label>
        <p className="hint">Kept in this browser tab only. Set ADMIN_TOKEN as a secret in the project settings.</p>
      </div>
      {message && <div className={message.ok ? "alert alert-ok" : "alert alert-error"}>{message.text}</div>}
      <div className="admin-grid">
        <form className="card form" onSubmit={createEvent}>
          <h2>New event</h2>
          <label>
            Title
            <input value={form.title} onChange={set("title")} required maxLength={120} />
          </label>
          <label>
            Venue
            <input value={form.venue} onChange={set("venue")} required maxLength={160} />
          </label>
          <label>
            Starts at
            <input type="datetime-local" value={form.startsAt} onChange={set("startsAt")} required />
          </label>
          <div className="row3">
            <label>
              Rows (1-26)
              <input type="number" min={1} max={26} value={form.rows} onChange={set("rows")} required />
            </label>
            <label>
              Seats per row (1-80)
              <input type="number" min={1} max={80} value={form.cols} onChange={set("cols")} required />
            </label>
            <label>
              Price (₹)
              <input type="number" min={0} step="0.01" value={form.price} onChange={set("price")} required />
            </label>
          </div>
          <button className="btn btn-primary">Create event</button>
        </form>

        <form className="card form" onSubmit={uploadPoster}>
          <h2>Event poster</h2>
          <label>
            Event
            <select value={posterEvent} onChange={(e) => setPosterEvent(e.target.value)} required>
              <option value="">Choose…</option>
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Image (PNG, JPEG or WebP, max 5 MB)
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setPosterFile(e.target.files?.[0] ?? null)} required />
          </label>
          <button className="btn btn-primary">Upload poster</button>
        </form>
      </div>
    </>
  );
}

// ── Diagnostics ──────────────────────────────────────────────────────────────
type Check = { label: string; path: string; method?: "GET" | "POST"; body?: unknown };
const CHECKS: Check[] = [
  { label: "Health", path: "/api/health" },
  { label: "Bindings & config", path: "/api/diagnostics/env" },
  { label: "Edge Database", path: "/api/diagnostics/db" },
  { label: "CPU 50 ms", path: "/api/diagnostics/cpu?ms=50" },
  { label: "CPU 500 ms (plan limit)", path: "/api/diagnostics/cpu?ms=500" },
  { label: "10 subrequests", path: "/api/diagnostics/subrequests?n=10" },
  { label: "60 subrequests (plan limit)", path: "/api/diagnostics/subrequests?n=60" },
  { label: "Server error (500)", path: "/api/diagnostics/error" },
  { label: "Write a warning log", path: "/api/diagnostics/log", method: "POST", body: { level: "warn", message: "manual warning from diagnostics page" } },
];

export function DiagnosticsPage() {
  const [results, setResults] = useState<Record<string, { status: number | string; ms: number; body: string }>>({});

  async function run(check: Check) {
    const started = performance.now();
    try {
      const response = await fetch(check.path, {
        method: check.method ?? "GET",
        headers: { "content-type": "application/json" },
        body: check.body ? JSON.stringify(check.body) : undefined,
      });
      const text = await response.text();
      let pretty = text;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        /* JSON அல்ல */
      }
      setResults((r) => ({ ...r, [check.path]: { status: response.status, ms: Math.round(performance.now() - started), body: pretty } }));
    } catch (e) {
      setResults((r) => ({ ...r, [check.path]: { status: "network error", ms: Math.round(performance.now() - started), body: String(e) } }));
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>Diagnostics</h1>
        <button className="btn btn-small" onClick={() => CHECKS.forEach((c) => void run(c))}>
          Run all
        </button>
      </div>
      <p className="muted">Each check calls the backend once and shows the raw response. Secret values are never returned.</p>
      <div className="diag">
        {CHECKS.map((check) => {
          const result = results[check.path];
          const ok = typeof result?.status === "number" && result.status < 400;
          return (
            <div key={check.path} className="card diag-item">
              <div className="diag-head">
                <div>
                  <strong>{check.label}</strong>
                  <div className="muted">
                    <code>
                      {check.method ?? "GET"} {check.path}
                    </code>
                  </div>
                </div>
                <button className="btn btn-small" onClick={() => void run(check)}>
                  Run
                </button>
              </div>
              {result && (
                <>
                  <p className={ok ? "diag-ok" : "diag-bad"}>
                    {result.status} · {result.ms} ms
                  </p>
                  <pre>{result.body}</pre>
                </>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
