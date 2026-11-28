// src/index.ts-இன் அதே fetch / scheduled handlers — emulated bindings மீது.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, it } from "node:test";
import { localBucket, localDatabase, localRealtime, type LocalRealtime } from "../dev/emulator.js";
import type { Env } from "../src/env.js";
import worker from "../src/index.js";

const ADMIN = "test-admin-token-0123456789";
let env: Env & { REALTIME: LocalRealtime };
let tasks: Promise<unknown>[];
const ctx = { waitUntil: (task: Promise<unknown>) => void tasks.push(task) };

function setup(extra: Partial<Env> = {}) {
  tasks = [];
  env = {
    DB: localDatabase(":memory:"),
    BUCKET: localBucket(mkdtempSync(join(tmpdir(), "edge-bucket-"))),
    REALTIME: localRealtime("test-realtime-key", "http://edge.test"),
    PAYMENT_DELAY_MS: "0",
    PAYMENT_DECLINE_RATE: "0",
    ADMIN_TOKEN: ADMIN,
    ...extra,
  } as Env & { REALTIME: LocalRealtime };
}

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const init: RequestInit = { method, headers: { ...headers } };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["content-type"] = "application/json";
  }
  const response = await worker.fetch(new Request(`http://edge.test${path}`, init), env, ctx);
  await Promise.all(tasks);
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* SVG / binary */
  }
  return { status: response.status, json, text, headers: response.headers };
}

const hold = (seats: string[], email = "fan+approve@example.com", event = "carnatic-evening") =>
  call("POST", `/api/events/${event}/holds`, { seats, customer: { name: "Test Fan", email } });
const seats = async (event = "carnatic-evening") => (await call("GET", `/api/events/${event}/seats`)).json;

describe("edge seat booking", () => {
  beforeEach(() => setup());

  it("seeds three events including a 2,080-seat map", async () => {
    const { json } = await call("GET", "/api/events");
    assert.equal(json.events.length, 3);
    const big = json.events.find((e: any) => e.id === "tech-meetup");
    assert.equal(big.seat_rows * big.seat_cols, 2080);
  });

  it("hold reserves seats and announces them in realtime", async () => {
    const res = await hold(["A1", "A2"]);
    assert.equal(res.status, 201);
    assert.deepEqual(res.json.hold.seats, ["A1", "A2"]);
    assert.equal(res.json.hold.total_paise, 100000);
    assert.equal(res.json.hold.customer_email, "f***@example.com");
    assert.deepEqual((await seats()).held, ["A1", "A2"]);
    assert.deepEqual(env.REALTIME.published.at(-1), { channel: "event-carnatic-evening", data: { type: "held", seats: ["A1", "A2"] } });
  });

  it("overlapping hold fails atomically with the taken seats", async () => {
    await hold(["B5"]);
    const res = await hold(["B4", "B5", "B6"]);
    assert.equal(res.status, 409);
    assert.equal(res.json.error, "seats_taken");
    assert.deepEqual(res.json.seats, ["B5"]);
    assert.deepEqual((await seats()).held, ["B5"]); // B4, B6 ஒதுக்கப்படவில்லை
  });

  it("20 concurrent holds for the same seat: exactly one wins", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => hold(["C7"], `u${i}@example.com`)));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal(results.filter((r) => r.status === 409).length, 19);
  });

  it("paid hold books seats and stores an escaped ticket in the bucket", async () => {
    const created = await call("POST", "/api/events/film-premiere/holds", {
      seats: ["D3"],
      customer: { name: "<script>alert(1)</script>", email: "x+approve@example.com" },
    });
    const id = created.json.hold.id;
    const paid = await call("POST", `/api/holds/${id}/pay`);
    assert.equal(paid.status, 200);
    assert.equal(paid.json.hold.status, "booked");
    assert.match(paid.json.hold.payment_ref, /^sim_[0-9a-f]{32}$/);
    assert.deepEqual((await seats("film-premiere")).booked, ["D3"]);
    const ticket = await call("GET", `/api/holds/${id}/ticket`);
    assert.equal(ticket.status, 200);
    assert.equal(ticket.headers.get("x-ticket-source"), "bucket");
    assert.ok(!ticket.text.includes("<script>"));
    assert.ok(ticket.text.includes("&lt;script&gt;"));
    assert.equal((await call("POST", `/api/holds/${id}/pay`)).json.hold.status, "booked"); // idempotent
  });

  it("declined payment releases seats", async () => {
    const id = (await hold(["E1", "E2"], "fan+decline@example.com")).json.hold.id;
    const res = await call("POST", `/api/holds/${id}/pay`);
    assert.equal(res.status, 402);
    assert.equal(res.json.error, "payment_declined");
    assert.deepEqual(await seats(), { booked: [], held: [] });
    assert.equal((await call("GET", `/api/holds/${id}`)).json.hold.status, "payment_failed");
    assert.equal((await hold(["E1"])).status, 201); // மீண்டும் கிடைக்கிறது
  });

  it("payment exception marks the hold as error and releases seats", async () => {
    const id = (await hold(["F1"], "fan+crash@example.com")).json.hold.id;
    assert.equal((await call("POST", `/api/holds/${id}/pay`)).status, 502);
    assert.equal((await call("GET", `/api/holds/${id}`)).json.hold.status, "error");
    assert.deepEqual((await seats()).held, []);
  });

  it("cancel releases seats once", async () => {
    const id = (await hold(["G1"])).json.hold.id;
    assert.equal((await call("DELETE", `/api/holds/${id}`)).json.hold.status, "cancelled");
    assert.deepEqual((await seats()).held, []);
    assert.equal((await call("DELETE", `/api/holds/${id}`)).status, 409);
  });

  it("expired holds: seats show free, pay is refused, cron releases them", async () => {
    const id = (await hold(["H1", "H2"])).json.hold.id;
    await env.DB.prepare("UPDATE holds SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), id).run();
    assert.deepEqual((await seats()).held, []);
    await worker.scheduled({ cron: "*/5 * * * *" }, env, ctx);
    await Promise.all(tasks);
    assert.equal((await call("GET", `/api/holds/${id}`)).json.hold.status, "expired");
    assert.deepEqual(env.REALTIME.published.at(-1)?.data, { type: "released", seats: ["H1", "H2"] });
    assert.equal((await call("POST", `/api/holds/${id}/pay`)).status, 409);

    const second = (await hold(["H3"])).json.hold.id;
    await env.DB.prepare("UPDATE holds SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), second).run();
    assert.equal((await call("POST", `/api/holds/${second}/pay`)).status, 410);
  });

  it("validates seats and customer", async () => {
    assert.equal((await hold(["K1"])).status, 400); // carnatic-evening: 10 rows (A-J)
    assert.equal((await hold(["A21"])).status, 400); // 20 columns
    assert.equal((await hold(["A1", "A1"])).status, 400);
    assert.equal((await hold(Array.from({ length: 11 }, (_, i) => `B${i + 1}`))).status, 400);
    assert.equal((await hold(["A1"], "not-an-email")).status, 400);
    assert.equal((await hold(["Z80"], "a@example.com", "tech-meetup")).status, 201);
    assert.equal((await hold(["Z81"], "a@example.com", "tech-meetup")).status, 400);
  });

  it("admin: token required, create event, poster upload (PNG only)", async () => {
    const body = { title: "Test Night", venue: "Hall 1", startsAt: "2027-01-10T14:00:00Z", rows: 5, cols: 10, pricePaise: 1000 };
    assert.equal((await call("POST", "/api/admin/events", body)).status, 401);
    const created = await call("POST", "/api/admin/events", body, { authorization: `Bearer ${ADMIN}` });
    assert.equal(created.status, 201);
    const id = created.json.event.id;
    assert.match(id, /^test-night-[0-9a-f]{8}$/);

    const png = new FormData();
    png.append("file", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], "p.png", { type: "image/png" }));
    assert.equal((await call("POST", `/api/admin/events/${id}/poster`, png, { authorization: `Bearer ${ADMIN}` })).status, 201);
    const poster = await call("GET", `/api/events/${id}/poster`);
    assert.equal(poster.status, 200);
    assert.equal(poster.headers.get("content-type"), "image/png");

    const svg = new FormData();
    svg.append("file", new File(["<svg/>"], "x.svg", { type: "image/svg+xml" }));
    assert.equal((await call("POST", `/api/admin/events/${id}/poster`, svg, { authorization: `Bearer ${ADMIN}` })).status, 415);
  });

  it("admin disabled when ADMIN_TOKEN is short or missing", async () => {
    setup({ ADMIN_TOKEN: "short" });
    assert.equal((await call("POST", "/api/admin/events", {}, { authorization: "Bearer short" })).status, 403);
  });

  it("diagnostics never leak secret values", async () => {
    const { text, json } = await call("GET", "/api/diagnostics/env");
    assert.ok(!text.includes(ADMIN));
    assert.equal(json.keys.ADMIN_TOKEN, true);
    assert.equal(json.config.adminEnabled, true);
    assert.deepEqual(json.bindings, { DB: true, BUCKET: true, REALTIME: true });
  });

  it("unhandled errors return 500 with a request id; missing DB is reported", async () => {
    const res = await call("GET", "/api/diagnostics/error");
    assert.equal(res.status, 500);
    assert.ok(res.json.requestId);
    setup({ DB: undefined as never });
    const missing = await call("GET", "/api/events");
    assert.equal(missing.status, 502);
    assert.equal(missing.json.error, "db_missing");
  });

  it("live endpoint returns a signed realtime URL", async () => {
    const { json } = await call("GET", "/api/events/film-premiere/live");
    assert.equal(json.mode, "realtime");
    assert.match(json.url, /^ws:\/\/edge\.test\/__realtime\/event-film-premiere\?token=\d+\.[0-9a-f]{64}$/);
  });
});
