import { authenticateWalletRequest } from "@/lib/api/routeGuard";
import { limitedJson } from "@/lib/api/bodyLimits";
import { serverEnv } from "@/lib/config/serverEnv";

export function destinationStaff(request: Request) {
  const auth = authenticateWalletRequest(request);
  if (!auth.ok) return auth;
  const wallet = auth.ctx.actor.wallet.trim().toUpperCase();
  const allowed = (list?: string) => !!wallet && !!list?.split(",").some(entry => entry.trim().toUpperCase() === wallet);
  const canPublish = allowed(serverEnv.destinationPublishers);
  if (!canPublish && !allowed(serverEnv.destinationEditors)) {
    return {
      ok: false as const,
      response: limitedJson({ error: "Destination staff access required." }, { status: 403, headers: { "Cache-Control": "no-store" } }),
    };
  }
  return { ok: true as const, wallet, canPublish, requestId: auth.ctx.requestId };
}
