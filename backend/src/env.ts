// Omzza Edge bindings + config. Binding வகைகளை இங்கே குறைந்தபட்சமாக வரையறுக்கிறோம்.

export interface D1Prepared {
  bind(...values: (string | number | null)[]): D1Prepared;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta?: { changes?: number } }>;
}

/** Edge Database (`env.DB`) — SQLite dialect. batch() = ஒரே transaction. */
export interface EdgeDatabase {
  prepare(sql: string): D1Prepared;
  batch(statements: D1Prepared[]): Promise<unknown[]>;
}

/** Omzza Bucket (`env.BUCKET`). */
export interface Bucket {
  get(key: string): Promise<Response | null>;
  put(key: string, body: Blob | ArrayBuffer | string, options?: { contentType?: string; upsert?: boolean }): Promise<unknown>;
  delete(key: string): Promise<void>;
}

/** Omzza Realtime (`env.REALTIME`). Clients பெறுவது: {"channel", "data", "at"}. */
export interface Realtime {
  publish(channel: string, data: unknown): Promise<unknown>;
  token(channel: string, ttlSeconds?: number): Promise<string>;
  url(channel: string, token: string): string;
}

export interface Env {
  DB: EdgeDatabase;
  BUCKET?: Bucket;
  REALTIME?: Realtime;
  HOLD_MINUTES?: string;
  PAYMENT_DELAY_MS?: string;
  PAYMENT_DECLINE_RATE?: string;
  ADMIN_TOKEN?: string;
  OMZZA_DEPLOYMENT_ID?: string;
  OMZZA_GIT_COMMIT_SHA?: string;
  OMZZA_GIT_BRANCH?: string;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface Config {
  holdMinutes: number;
  paymentDelayMs: number;
  paymentDeclineRate: number;
  /** ≥ 16 எழுத்துகள் இல்லையெனில் admin endpoints அணைப்பு. */
  adminToken: string;
}

const KNOWN_KEYS = [
  "HOLD_MINUTES",
  "PAYMENT_DELAY_MS",
  "PAYMENT_DECLINE_RATE",
  "ADMIN_TOKEN",
  "OMZZA_DEPLOYMENT_ID",
  "OMZZA_GIT_COMMIT_SHA",
  "OMZZA_GIT_BRANCH",
] as const;

export function readConfig(env: Env): Config {
  const num = (raw: string | undefined, fallback: number, min: number, max: number) => {
    const value = Number(raw);
    return raw && raw.trim() !== "" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  };
  const admin = (env.ADMIN_TOKEN ?? "").trim();
  return {
    holdMinutes: num(env.HOLD_MINUTES, 10, 1, 60),
    paymentDelayMs: num(env.PAYMENT_DELAY_MS, 800, 0, 30_000),
    paymentDeclineRate: num(env.PAYMENT_DECLINE_RATE, 0.1, 0, 1),
    adminToken: admin.length >= 16 ? admin : "",
  };
}

/** Key பெயர்கள் → உள்ளதா. மதிப்புகள் ஒருபோதும் இல்லை. */
export function presentKeys(env: Env): Record<string, boolean> {
  return Object.fromEntries(KNOWN_KEYS.map((key) => [key, typeof env[key] === "string" && env[key]!.trim() !== ""]));
}
