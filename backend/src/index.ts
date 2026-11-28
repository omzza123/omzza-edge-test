// Omzza Edge Full Stack entry — OmzzaCloud build இதைத் தானாகக் கண்டறியும் (src/index.ts).
// Cron: OmzzaCloud-இல் cron job (path காலியாக) → scheduled() → காலாவதியான seat holds விடுவிப்பு.
import { createApp } from "./app.js";
import { expireHolds } from "./booking.js";
import { readConfig, type Env, type ExecutionContext } from "./env.js";
import { errorMessage, log } from "./log.js";
import { ensureSchema } from "./schema.js";

const app = createApp();

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx as never),

  async scheduled(event: { cron: string }, env: Env, ctx: ExecutionContext) {
    const started = Date.now();
    try {
      await ensureSchema(env.DB);
      const released = await expireHolds({
        db: env.DB,
        config: readConfig(env),
        realtime: env.REALTIME,
        bucket: env.BUCKET,
        defer: (task) => ctx.waitUntil(task),
      });
      log("info", "cron.release_expired", { schedule: event.cron, released, durationMs: Date.now() - started });
    } catch (error) {
      log("error", "cron.failed", { schedule: event.cron, message: errorMessage(error) });
      throw error;
    }
  },
};
