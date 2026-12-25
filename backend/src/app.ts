// Hono routes (/api/*). Frontend கோப்புகளை OmzzaCloud Edge தானே serve செய்யும்.
import { Hono, type Context } from "hono";
import {
  BookingError,
  cancelHold,
  createEvent,
  createHold,
  eventChannel,
  getEvent,
  getHold,
  listEvents,
  payHold,
  publicHold,
  seatStates,
  ticketKey,
  ticketSvg,
  type Deps,
} from "./booking.js";
import { presentKeys, readConfig, type Env, type ExecutionContext } from "./env.js";
import { errorMessage, log } from "./log.js";
import { ensureSchema } from "./schema.js";

type AppEnv = { Bindings: Env; Variables: { deps: Deps; requestId: string } };

const POSTER_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const MAX_POSTER_BYTES = 5 * 1024 * 1024;

function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

const clampInt = (value: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

function requireAdmin(c: Context<AppEnv>) {
  const token = c.get("deps").config.adminToken;
  if (!token) throw new BookingError(403, "admin_disabled", "Admin actions are disabled (ADMIN_TOKEN is not set).");
  const given = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!safeEqual(given, token)) {
    log("warn", "admin.unauthorized", { path: c.req.path, requestId: c.get("requestId") });
    throw new BookingError(401, "unauthorized", "Invalid admin token.");
  }
}

export function createApp() {
  const app = new Hono<AppEnv>();

  app.use("/api/*", async (c, next) => {
    const started = Date.now();
    const requestId = c.req.header("x-request-id")?.slice(0, 64) || crypto.randomUUID();
    c.set("requestId", requestId);
    if (!c.env?.DB) throw new BookingError(502, "db_missing", "Edge Database (DB) is not connected to this project.");
    const ctx = c.executionCtx as unknown as ExecutionContext;
    c.set("deps", {
      db: c.env.DB,
      config: readConfig(c.env),
      bucket: c.env.BUCKET,
      realtime: c.env.REALTIME,
      defer: (task) => ctx.waitUntil(task),
    });
    await ensureSchema(c.env.DB);
    await next();
    c.header("x-request-id", requestId);
    const status = c.res.status;
    const level = status >= 500 ? "error" : status >= 400 ? "warn" : c.req.path === "/api/health" ? "debug" : "info";
    log(level, "http.request", { method: c.req.method, path: c.req.path, status, durationMs: Date.now() - started, requestId });
  });

  app.onError((error, c) => {
    if (error instanceof BookingError) {
      return c.json({ error: error.code, message: error.message, ...error.extra }, error.status);
    }
    const requestId = c.get("requestId");
    log("error", "http.unhandled", {
      method: c.req.method,
      path: c.req.path,
      requestId,
      message: errorMessage(error),
      stack: error instanceof Error ? error.stack?.split("\n").slice(0, 6).join(" | ") : undefined,
    });
    return c.json({ error: "internal_error", message: "Something went wrong.", requestId }, 500);
  });

  app.notFound((c) => c.json({ error: "not_found", message: "Not found." }, 404));

  // ── Diagnostics ────────────────────────────────────────────────────────────
  app.get("/api/health", (c) =>
    c.json({
      status: "ok",
      runtime: "edge",
      deploymentId: c.env.OMZZA_DEPLOYMENT_ID || null,
      commit: c.env.OMZZA_GIT_COMMIT_SHA ? c.env.OMZZA_GIT_COMMIT_SHA.slice(0, 7) : null,
      time: new Date().toISOString(),
    }),
  );

  app.get("/api/diagnostics/env", (c) =>
    c.json({
      bindings: { DB: Boolean(c.env.DB), BUCKET: Boolean(c.env.BUCKET), REALTIME: Boolean(c.env.REALTIME) },
      keys: presentKeys(c.env), // பெயர்கள் மட்டும்
      config: (({ adminToken, ...rest }) => ({ ...rest, adminEnabled: Boolean(adminToken) }))(c.get("deps").config),
    }),
  );

  app.get("/api/diagnostics/db", async (c) => {
    const started = Date.now();
    const row = await c.env.DB.prepare(
      "SELECT (SELECT COUNT(*) FROM events) AS events, (SELECT COUNT(*) FROM holds) AS holds, (SELECT COUNT(*) FROM seat_locks) AS locks",
    ).first<Record<string, number>>();
    return c.json({ latencyMs: Date.now() - started, ...row });
  });

  // CPU வரம்புச் சோதனை: crypto.subtle.digest சுழற்சி (Cloudflare Workers-இல் Date.now() I/O/async-இல் மட்டுமே நகரும்)
  app.get("/api/diagnostics/cpu", async (c) => {
    const ms = clampInt(c.req.query("ms"), 50, 1, 5000);
    const started = Date.now();
    let buf = new TextEncoder().encode("omzza-cpu-probe");
    let rounds = 0;
    while (Date.now() - started < ms && rounds < ms * 20) {
      buf = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
      rounds++;
    }
    log(ms >= 500 ? "warn" : "info", "diagnostics.cpu", { ms, rounds });
    return c.json({ busyMs: Date.now() - started, rounds });
  });

  // Subrequest வரம்புச் சோதனை: வெளி URL (https://vmstaging-api.omzza.com/health) n முறை fetch
  app.get("/api/diagnostics/subrequests", async (c) => {
    const n = clampInt(c.req.query("n"), 5, 1, 100);
    const target = c.req.query("url") || "https://vmstaging-api.omzza.com/health";
    let ok = 0;
    const failures: string[] = [];
    for (let i = 0; i < n; i++) {
      try {
        const response = await fetch(target, { headers: { "x-request-id": `${c.get("requestId")}-sub${i}` } });
        if (response.ok) ok++;
        else failures.push(`HTTP ${response.status}`);
      } catch (error) {
        failures.push(errorMessage(error).slice(0, 120));
      }
    }
    if (failures.length) log("warn", "diagnostics.subrequests_failed", { n, ok, firstFailure: failures[0] });
    return c.json({ requested: n, ok, failed: failures.length, firstFailure: failures[0] ?? null });
  });

  app.get("/api/diagnostics/error", () => {
    throw new Error("Intentional test error from /api/diagnostics/error");
  });

  app.post("/api/diagnostics/log", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { level?: string; message?: string };
    const level = body.level === "error" || body.level === "warn" || body.level === "debug" ? body.level : "info";
    log(level, "diagnostics.manual", { message: String(body.message ?? "test log line").slice(0, 500), requestId: c.get("requestId") });
    return c.json({ logged: true, level });
  });

  // ── Events ─────────────────────────────────────────────────────────────────
  app.get("/api/events", async (c) => c.json({ events: await listEvents(c.env.DB) }));

  app.get("/api/events/:id", async (c) => {
    const event = await getEvent(c.env.DB, c.req.param("id"));
    return c.json({ event, seats: await seatStates(c.env.DB, event.id) });
  });

  app.get("/api/events/:id/seats", async (c) => {
    const event = await getEvent(c.env.DB, c.req.param("id"));
    return c.json(await seatStates(c.env.DB, event.id));
  });

  app.get("/api/events/:id/poster", async (c) => {
    const event = await getEvent(c.env.DB, c.req.param("id"));
    const object = event.poster_key && c.env.BUCKET ? await c.env.BUCKET.get(event.poster_key) : null;
    if (!object) return c.body(null, 404, { "cache-control": "public, max-age=120" });
    const ext = event.poster_key!.split(".").pop() ?? "";
    const type = Object.entries(POSTER_TYPES).find(([, e]) => e === ext)?.[0] ?? "application/octet-stream";
    return new Response(object.body, {
      headers: { "content-type": type, "cache-control": "public, max-age=600", "x-content-type-options": "nosniff" },
    });
  });

  // Realtime: browser-க்கான WebSocket URL (குறுகிய கால token). இல்லையெனில் polling.
  app.get("/api/events/:id/live", async (c) => {
    const event = await getEvent(c.env.DB, c.req.param("id"));
    if (!c.env.REALTIME) return c.json({ mode: "poll", intervalMs: 4000 });
    const channel = eventChannel(event.id);
    const token = await c.env.REALTIME.token(channel, 1800);
    return c.json({ mode: "realtime", url: c.env.REALTIME.url(channel, token) });
  });

  // ── Holds / payment / tickets ──────────────────────────────────────────────
  app.post("/api/events/:id/holds", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new BookingError(400, "invalid_json", "Request body must be JSON.");
    });
    const hold = await createHold(c.get("deps"), c.req.param("id"), body);
    return c.json({ hold: publicHold(hold) }, 201);
  });

  app.get("/api/holds/:id", async (c) => {
    const hold = await getHold(c.env.DB, c.req.param("id"));
    const event = await getEvent(c.env.DB, hold.event_id);
    return c.json({ hold: publicHold(hold), event: { id: event.id, title: event.title, venue: event.venue, starts_at: event.starts_at } });
  });

  app.post("/api/holds/:id/pay", async (c) => c.json({ hold: publicHold(await payHold(c.get("deps"), c.req.param("id"))) }));

  app.delete("/api/holds/:id", async (c) => c.json({ hold: publicHold(await cancelHold(c.get("deps"), c.req.param("id"))) }));

  app.get("/api/holds/:id/ticket", async (c) => {
    const hold = await getHold(c.env.DB, c.req.param("id"));
    if (hold.status !== "booked") throw new BookingError(409, "not_booked", "Tickets are available after payment.");
    const headers = {
      "content-type": "image/svg+xml",
      "cache-control": "private, max-age=300",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
      "x-content-type-options": "nosniff",
    };
    const stored = c.env.BUCKET ? await c.env.BUCKET.get(ticketKey(hold.id)).catch(() => null) : null;
    if (stored) return new Response(stored.body, { headers: { ...headers, "x-ticket-source": "bucket" } });
    const event = await getEvent(c.env.DB, hold.event_id);
    return new Response(ticketSvg(event, hold), { headers: { ...headers, "x-ticket-source": "generated" } });
  });

  // ── Admin (ADMIN_TOKEN) ────────────────────────────────────────────────────
  app.post("/api/admin/events", async (c) => {
    requireAdmin(c);
    const body = await c.req.json().catch(() => {
      throw new BookingError(400, "invalid_json", "Request body must be JSON.");
    });
    return c.json({ event: await createEvent(c.env.DB, body) }, 201);
  });

  app.post("/api/admin/events/:id/poster", async (c) => {
    requireAdmin(c);
    if (!c.env.BUCKET) throw new BookingError(409, "bucket_missing", "Connect a bucket to this project to upload posters.");
    const event = await getEvent(c.env.DB, c.req.param("id"));
    const form = await c.req.formData().catch(() => {
      throw new BookingError(400, "invalid_form", "Send the poster as multipart/form-data (field: file).");
    });
    const file = form.get("file");
    if (!(file instanceof File)) throw new BookingError(400, "invalid_form", "Missing file field.");
    const ext = POSTER_TYPES[file.type];
    if (!ext) throw new BookingError(415, "unsupported_type", "Posters must be PNG, JPEG or WebP.");
    if (file.size > MAX_POSTER_BYTES) throw new BookingError(413, "too_large", "Posters must be 5 MB or smaller.");
    const key = `posters/${event.id}.${ext}`;
    await c.env.BUCKET.put(key, await file.arrayBuffer(), { contentType: file.type });
    await c.env.DB.prepare("UPDATE events SET poster_key = ? WHERE id = ?").bind(key, event.id).run();
    log("info", "poster.uploaded", { eventId: event.id, bytes: file.size, type: file.type });
    return c.json({ posterKey: key }, 201);
  });

  return app;
}
