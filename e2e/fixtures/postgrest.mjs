// Loopback-only PostgREST subset for server requests that page.route cannot see.
// The Next routes still verify actual signatures and issue the wallet sessions.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const challenges = new Map();
const profiles = new Map();
const expenses = new Map();
const claims = new Map();

createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const send = (data, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (url.pathname === "/health") return send({ ready: true });
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  const now = new Date().toISOString();
  const key = JSON.stringify([body.p_wallet_address, body.p_key]);
  const auth = req.headers.authorization?.split(".")[1];
  const wallet = auth ? JSON.parse(Buffer.from(auth, "base64url")).wallet_address : null;
  const single = req.headers.accept?.includes("vnd.pgrst.object");
  const rows = (data) => send(single ? data[0] ?? null : data);
  switch (url.pathname) {
    case "/rest/v1/rpc/check_auth_rate_limit":
      return send({ allowed: true, remaining: body.p_limit - 1, reset_ms: body.p_window_ms });
    case "/rest/v1/rpc/record_auth_challenge":
      challenges.set(body.p_nonce, body);
      return send(true);
    case "/rest/v1/rpc/consume_auth_challenge": {
      const challenge = challenges.get(body.p_nonce);
      if (!challenge || challenge.p_address !== body.p_address ||
          challenge.p_expiration !== body.p_expiration || body.p_now >= challenge.p_expiration) return send(false);
      return send(challenges.delete(body.p_nonce));
    }
    case "/rest/v1/payment_reminders":
    case "/rest/v1/reminder_schedules":
    case "/rest/v1/deleted_accounts":
    case "/rest/v1/catalog_destinations":
      return rows([]);
    case "/rest/v1/users": {
      const address = url.searchParams.get("wallet_address")?.replace(/^eq\./, "") ?? body.wallet_address;
      const user = profiles.get(address);
      if (req.method === "GET") return rows(user ? [user] : []);
      const saved = { id: randomUUID(), created_at: now, ...user, ...body, updated_at: now };
      profiles.set(address, saved);
      return send(saved, 201);
    }
    case "/rest/v1/rpc/claim_idempotency_key": {
      const previous = claims.get(key);
      if (previous) return send(previous);
      claims.set(key, { outcome: "temporarily_locked" });
      return send({ outcome: "new_claim" });
    }
    case "/rest/v1/rpc/complete_idempotency_key":
      claims.set(key, { outcome: "completed_replay", response_status: body.p_response_status,
        response_body: body.p_response_body });
      return send(true);
    case "/rest/v1/rpc/release_idempotency_key":
      return send(claims.delete(key));
    case "/rest/v1/rpc/search_expenses":
    case "/rest/v1/expenses": {
      if (!wallet) return send({ message: "Missing wallet" }, 401);
      const saved = expenses.get(wallet) ?? [];
      if (req.method === "GET" || url.pathname.includes("/rpc/")) return rows(saved);
      const row = { version: 1, created_at: now, updated_at: now, ...body };
      expenses.set(wallet, [row, ...saved]);
      return send(row, 201);
    }
    default:
      return send({ message: "Unknown fixture endpoint " + url.pathname }, 404);
  }
}).listen(47123, "127.0.0.1");
