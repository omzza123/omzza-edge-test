// Backend API — Edge Full Stack-இல் அதே origin (/api/*).

export interface EventSummary {
  id: string;
  title: string;
  venue: string;
  starts_at: string;
  seat_rows: number;
  seat_cols: number;
  price_paise: number;
  poster_key: string | null;
  booked_count?: number;
}

export interface SeatStates {
  booked: string[];
  held: string[];
}

export type HoldStatus = "active" | "paying" | "booked" | "payment_failed" | "error" | "cancelled" | "expired";

export interface Hold {
  id: string;
  event_id: string;
  customer_name: string;
  customer_email: string;
  seats: string[];
  total_paise: number;
  status: HoldStatus;
  payment_ref: string | null;
  failure_reason: string | null;
  expires_at: string;
  created_at: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { ...((init?.headers as Record<string, string>) ?? {}) };
  if (init?.body && typeof init.body === "string") headers["content-type"] = "application/json";
  const response = await fetch(path, { ...init, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, body.error ?? "http_error", body.message ?? `Request failed (HTTP ${response.status}).`, body);
  return body as T;
}

export const rupees = (paise: number) =>
  paise === 0 ? "Free" : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);

export const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export const rowLetter = (index: number) => String.fromCharCode(65 + index);
