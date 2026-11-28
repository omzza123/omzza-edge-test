// உள்ளூர் emulator — Omzza Edge bindings-இன் அதே API (development, tests மட்டும்; edge bundle-இல் சேராது).
//   DB       → node:sqlite (Edge Database-இன் அதே SQLite dialect; batch = transaction)
//   BUCKET   → உள்ளூர் கோப்புறை
//   REALTIME → இதே dev server-இல் WebSocket (/__realtime/<channel>?token=…), அதே token வடிவம், அதே செய்தி வடிவம்
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { dirname, join, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { WebSocketServer, type WebSocket } from "ws";
import type { Bucket, D1Prepared, EdgeDatabase, Realtime } from "../src/env.js";

type Value = string | number | null;

// ── Edge Database ────────────────────────────────────────────────────────────
export function localDatabase(path: string): EdgeDatabase & { close(): void } {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");

  const statement = (sql: string, params: Value[] = []): D1Prepared & { exec(): unknown } => ({
    bind: (...values) => statement(sql, values),
    all: async <T>() => ({ results: db.prepare(sql).all(...params) as T[] }),
    first: async <T>() => (db.prepare(sql).get(...params) as T | undefined) ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
    exec: () => (/^\s*select/i.test(sql) ? db.prepare(sql).all(...params) : db.prepare(sql).run(...params)),
  });

  return {
    prepare: (sql) => statement(sql),
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => (s as ReturnType<typeof statement>).exec());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close: () => db.close(),
  };
}

// ── Bucket ───────────────────────────────────────────────────────────────────
export function localBucket(root: string): Bucket {
  const base = resolve(root);
  const pathFor = (key: string) => {
    const full = resolve(base, key);
    if (!full.startsWith(base + sep)) throw new Error("Invalid bucket key");
    return full;
  };
  return {
    async get(key) {
      const file = pathFor(key);
      if (!existsSync(file)) return null;
      const meta = existsSync(file + ".meta.json") ? JSON.parse(readFileSync(file + ".meta.json", "utf8")) : {};
      return new Response(readFileSync(file), { headers: { "content-type": meta.contentType ?? "application/octet-stream" } });
    },
    async put(key, body, options = {}) {
      const file = pathFor(key);
      mkdirSync(dirname(file), { recursive: true });
      const bytes = typeof body === "string" ? Buffer.from(body) : Buffer.from(body instanceof Blob ? await body.arrayBuffer() : body);
      writeFileSync(file, bytes);
      writeFileSync(file + ".meta.json", JSON.stringify({ contentType: options.contentType ?? "application/octet-stream" }));
      return { key, size: bytes.length };
    },
    async delete(key) {
      rmSync(pathFor(key), { force: true });
      rmSync(pathFor(key) + ".meta.json", { force: true });
    },
  };
}

// ── Realtime ─────────────────────────────────────────────────────────────────
const CHANNEL = /^[A-Za-z0-9:_.-]{1,100}$/;

export interface LocalRealtime extends Realtime {
  /** http server 'upgrade' handler. */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  published: { channel: string; data: unknown }[];
  connections(channel: string): number;
}

export function localRealtime(key: string, publicBase: string): LocalRealtime {
  const channels = new Map<string, Set<WebSocket>>();
  const wss = new WebSocketServer({ noServer: true });
  const sign = (channel: string, exp: number) => createHmac("sha256", key).update(`${channel}:${exp}`).digest("hex");
  const verify = (channel: string, token: string) => {
    const [expText = "", signature = ""] = token.split(".");
    const exp = Number(expText);
    if (!Number.isInteger(exp) || exp < Date.now() / 1000) return false;
    const expected = Buffer.from(sign(channel, exp));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  };
  const published: { channel: string; data: unknown }[] = [];

  return {
    published,
    connections: (channel) => channels.get(channel)?.size ?? 0,
    async publish(channel, data) {
      published.push({ channel, data });
      const message = JSON.stringify({ channel, data, at: Date.now() });
      let delivered = 0;
      for (const socket of channels.get(channel) ?? []) {
        if (socket.readyState === socket.OPEN) {
          socket.send(message);
          delivered++;
        }
      }
      return { delivered };
    },
    async token(channel, ttlSeconds = 3600) {
      const exp = Math.floor(Date.now() / 1000) + Math.min(Math.max(60, ttlSeconds), 86400);
      return `${exp}.${sign(channel, exp)}`;
    },
    url: (channel, token) => `${publicBase.replace(/^http/, "ws")}/__realtime/${encodeURIComponent(channel)}?token=${encodeURIComponent(token)}`,
    handleUpgrade(request, socket, head) {
      const url = new URL(request.url ?? "/", "http://local");
      const match = url.pathname.match(/^\/__realtime\/([^/]+)$/);
      if (!match) return false;
      const channel = decodeURIComponent(match[1]!);
      if (!CHANNEL.test(channel) || !verify(channel, url.searchParams.get("token") ?? "")) {
        socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
        return true;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        const set = channels.get(channel) ?? new Set<WebSocket>();
        set.add(ws);
        channels.set(channel, set);
        ws.on("message", (raw) => raw.toString() === "ping" && ws.send("pong"));
        ws.on("close", () => set.delete(ws));
      });
      return true;
    },
  };
}

export const localDataDir = (...parts: string[]) => join(process.cwd(), ".local", ...parts);
