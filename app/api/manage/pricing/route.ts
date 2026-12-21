import { parseJsonBody } from "@/lib/api/bodyLimits";
import { calculate, units, type Terms } from "@/lib/bookings/feeRules";
import { destinationStaff } from "@/lib/catalog/staff";
import { createServiceRoleClient } from "@/lib/supabase/server";

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  const staff = destinationStaff(request);
  if (!staff.ok) return staff.response;
  const db = createServiceRoleClient();
  if (!db) return json({ error: "Pricing unavailable" }, 503);
  const [rules, dates] = await Promise.all([
    db.from("booking_prices").select("*").order("starts_at"),
    db.from("live_departures").select("*").order("starts_on"),
  ]);
  if (rules.error || dates.error) return json({ error: "Pricing unavailable" }, 503);
  return json({ rules: rules.data, dates: dates.data, publisher: staff.canPublish });
}

export async function POST(request: Request) {
  const staff = destinationStaff(request);
  if (!staff.ok) return staff.response;
  const parsed = await parseJsonBody<{ action: string; id: string; package: string; reason: string;
    zone: string; start: string; end: string; terms: Terms }>(request, { route: "/api/manage/pricing" });
  if (!parsed.ok) return parsed.response;
  const input = parsed.value;
  if (!input || !["draft", "activate", "retire"].includes(input.action) ||
    typeof input.reason !== "string" || !input.reason.trim()) return json({ error: "Action and reason required" }, 400);
  if (input.action !== "draft" && !staff.canPublish) return json({ error: "Publisher permission required" }, 403);
  if (input.action === "draft") {
    try {
      calculate(input.terms, 1);
      const charges = input.terms.charges ?? [];
      if (!Array.isArray(charges) || new Set(charges.map(c => c.label)).size !== charges.length ||
          charges.some(c => typeof c.label !== "string" || !c.label.trim() || typeof c.mandatory !== "boolean") ||
          typeof input.terms.cancellation !== "string" || !input.terms.cancellation.trim()) throw new Error();
      for (const charge of charges) units(charge.amount, input.terms.currency);
      if (typeof input.zone !== "string" || !/^\d{4}-\d\d-\d\d$/.test(input.start) ||
          !/^\d{4}-\d\d-\d\d$/.test(input.end) || input.start >= input.end) throw new Error();
      new Intl.DateTimeFormat("en", { timeZone: input.zone });
    } catch { return json({ error: "Check currency, amounts, dates and time zone." }, 422); }
  }
  const db = createServiceRoleClient();
  if (!db) return json({ error: "Pricing unavailable" }, 503);
  const { data, error } = await db.rpc("change_price", { input, actor_wallet: staff.wallet });
  return error ? json({ error: "Check for overlapping dates or a changed version. Reload and retry." }, 409) : json(data);
}
