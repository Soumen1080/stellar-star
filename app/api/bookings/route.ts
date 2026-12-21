import { authenticateWalletRequest } from "@/lib/api/routeGuard";
import { parseJsonBody } from "@/lib/api/bodyLimits";
import { destinationStaff } from "@/lib/catalog/staff";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { availableActions, transition } from "@/lib/bookings/transitions";
import type { BookingState, BookingView } from "@/types/booking";
import type { Json } from "@/types/supabase";

type Command = {
  state: BookingState; id: string; quote: string; reason: string; version: number; supplierReference?: string;
};
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

async function handle(request: Request) {
  const auth = authenticateWalletRequest(request);
  if (!auth.ok) return auth.response;
  const params = new URL(request.url).searchParams;
  const actor = auth.ctx.actor.wallet;
  const role = params.get("as") === "operator" ? "operator" : "traveler";
  if (role === "operator") {
    const staff = destinationStaff(request);
    if (!staff.ok) return staff.response;
    if (!staff.canPublish) return json({ error: "Publisher access required." }, 403);
  }
  const db = createServiceRoleClient();
  if (!db) return json({ error: "Booking service unavailable." }, 503);
  const run = (command: Json) => db.rpc("manage_booking", { command, actor_wallet: actor, actor_role: role });
  const view = (booking: BookingView, conflict = false) => json({
    booking, actions: availableActions(booking, role, actor, Date.now()),
    ...(conflict && { error: "Booking changed. Review the latest status before acting again." }),
  }, conflict ? 409 : 200);

  let input: Command | undefined;
  if (request.method === "POST") {
    const parsed = await parseJsonBody<Command>(request, { route: "/api/bookings" });
    if (!parsed.ok) return parsed.response;
    input = parsed.value;
    if (!input || typeof input.state !== "string" || typeof input.reason !== "string" || !input.reason.trim())
      return json({ error: "State and reason required." }, 400);
  }
  if (input?.state === "requested") {
    if (role !== "traveler" || typeof input.quote !== "string") return json({ error: "Traveler quote required." }, 400);
    // Departure, party, totals and requester come exclusively from the stored quote.
    const { data, error } = await run({ state: "requested", quote: input.quote, reason: input.reason });
    if (error?.code === "23505") return json({ error: "This quote was already accepted." }, 409);
    return error || !data ? json({ error: "Refresh your quote or choose another date." }, 409) : view(data);
  }

  const id = input ? input.id : params.get("id");
  if (typeof id !== "string") return json({ error: "Booking ID required." }, 400);
  const current = await run({ id });
  if (current.error || !current.data) return json({ error: "Booking unavailable." }, 404);
  if (!input) return view(current.data);
  const { state, version, reason, supplierReference } = input;
  if (version !== current.data.version) return view(current.data, true);
  try {
    transition(current.data, { state, version, reason, actor, role }, Date.now(), { supplierReference });
  } catch {
    return json({ error: "Review permitted actions and required reservation details." }, 422);
  }
  const { data, error } = await run({ id, state, version, reason, supplierReference });
  if (error || !data) return json({ error: "Unable to change booking. Recheck seats and deadline." }, 409);
  return view(data, data.conflict);
}

export const GET = handle;
export const POST = handle;
