// போலிக் கட்டணம் — உண்மையான payment சேவை இல்லை.
// Customer email-இல்: +approve (ஏற்பு), +decline (மறுப்பு), +slow (6 விநாடி), +crash (exception).

export type PaymentResult = { ok: true; reference: string } | { ok: false; reason: string };

const REASONS = ["card_declined", "insufficient_funds", "gateway_timeout"];

function randomUnit(): number {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return buffer[0]! / 2 ** 32;
}

function reference(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return "sim_" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function charge(email: string, delayMs: number, declineRate: number): Promise<PaymentResult> {
  const tag = email.toLowerCase().split("@")[0] ?? "";
  await new Promise((resolve) => setTimeout(resolve, tag.includes("+slow") ? 6000 : delayMs));
  if (tag.includes("+crash")) throw new Error("Simulated payment gateway crash");
  if (tag.includes("+approve")) return { ok: true, reference: reference() };
  if (tag.includes("+decline") || randomUnit() < declineRate) {
    return { ok: false, reason: REASONS[Math.floor(randomUnit() * REASONS.length)]! };
  }
  return { ok: true, reference: reference() };
}
