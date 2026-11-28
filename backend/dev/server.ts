// உள்ளூர் dev server: src/index.ts-இன் அதே fetch / scheduled handlers + emulated bindings.
//   npm run dev:backend   → http://127.0.0.1:8787   (frontend Vite /api, /__realtime-ஐ இங்கே proxy செய்யும்)
//   Cron: ஒவ்வொரு நிமிடமும் scheduled();  உடனே ஓட்ட: POST http://127.0.0.1:8787/__dev/cron
import { serve } from "@hono/node-server";
import type { Env } from "../src/env.js";
import worker from "../src/index.js";
import { localBucket, localDataDir, localDatabase, localRealtime } from "./emulator.js";

const port = Number(process.env.PORT || 8787);
const base = `http://127.0.0.1:${port}`;
const realtime = localRealtime("local-dev-realtime-key-not-a-secret-000", base);

const env: Env = {
  DB: localDatabase(process.env.SQLITE_PATH || localDataDir("dev.sqlite")),
  BUCKET: localBucket(localDataDir("bucket")),
  REALTIME: realtime,
  HOLD_MINUTES: process.env.HOLD_MINUTES ?? "10",
  PAYMENT_DELAY_MS: process.env.PAYMENT_DELAY_MS ?? "800",
  PAYMENT_DECLINE_RATE: process.env.PAYMENT_DECLINE_RATE ?? "0.1",
  // உள்ளூர் மட்டும்; உண்மையான deployment-இல் OmzzaCloud secret-ஆக அமைக்கவும்
  ADMIN_TOKEN: process.env.ADMIN_TOKEN ?? "local-dev-admin-token",
};

const pending = new Set<Promise<unknown>>();
const ctx = {
  waitUntil(task: Promise<unknown>) {
    pending.add(task);
    void task.finally(() => pending.delete(task));
  },
};

const runCron = () => worker.scheduled({ cron: "* * * * *" }, env, ctx).catch(() => {});

const server = serve(
  {
    port,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      if (new URL(request.url).pathname === "/__dev/cron" && request.method === "POST") {
        await runCron();
        return Response.json({ ran: true });
      }
      return worker.fetch(request, env, ctx);
    },
  },
  () => console.log(`Edge test backend (local emulator) on ${base} — admin token: ${env.ADMIN_TOKEN}`),
);

server.on("upgrade", (request, socket, head) => {
  if (!realtime.handleUpgrade(request, socket, head)) socket.destroy();
});

setInterval(runCron, 60_000).unref();
