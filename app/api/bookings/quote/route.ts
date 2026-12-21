import { authenticateWalletRequest } from "@/lib/api/routeGuard";
import { parseJsonBody } from "@/lib/api/bodyLimits";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { quote } from "@/lib/bookings/quote";

const fail = (error: string, status = 409) => Response.json({ error }, { status });

export async function POST(request: Request) {
  const auth = authenticateWalletRequest(request);
  if (!auth.ok) return auth.response;
  const parsed = await parseJsonBody<{ departure: string; party: number; extras?: string[] }>(
    request, { route: "/api/bookings/quote" });
  if (!parsed.ok) return parsed.response;
  const { departure, party, extras = [] } = parsed.value ?? {};
  if (typeof departure !== "string" || !Number.isSafeInteger(party) || party < 1 ||
    !Array.isArray(extras)) return fail("Check departure and travelers.", 400);
  const db = createServiceRoleClient();
  const unavailable = () => fail("Unable to verify inventory or price. Retry.", 503);
  if (!db) return unavailable();
  const date = await db.from("live_departures").select("*").eq("id", departure).maybeSingle();
  if (date.error) return unavailable();
  if (!date.data) return fail("Departure unavailable. Choose another date.");
  const now = Date.now();
  const at = new Date(now).toISOString();
  const rule = await db.from("booking_prices").select("*").eq("package_id", date.data.package_id)
    .eq("state", "active").lte("starts_at", at).gt("ends_at", at).maybeSingle();
  if (rule.error) return unavailable();
  if (!rule.data) return fail("No active price. Try later or choose another package.");
  let offer;
  try {
    offer = quote(date.data, rule.data, party, extras, now);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Review your choices.");
  }
  const saved = await db.rpc("save_booking_quote", { wallet: auth.ctx.actor.wallet, offer });
  if (saved.error) return unavailable();
  if (!saved.data) return fail("Availability or price changed. Refresh your quote.");
  return Response.json(offer, { headers: { "Cache-Control": "private, no-store" } });
}
