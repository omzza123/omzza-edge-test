// ஒரு வரிக்கு ஒரு JSON object (OmzzaCloud runtime logs → admin-core analysis).
// Secrets, முழு email முகவரிகள் கூடாது — maskEmail.

type Level = "debug" | "info" | "warn" | "error";

export function log(level: Level, event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ level, event, ...fields, at: new Date().toISOString() });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export function maskEmail(email: string): string {
  const [user = "", domain = ""] = email.split("@");
  return `${user.slice(0, 1)}***@${domain}`;
}

export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
