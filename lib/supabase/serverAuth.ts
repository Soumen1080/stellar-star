import crypto from "crypto";
import { publicEnv } from "@/lib/config/publicEnv";

/**
 * Mints the session JWTs that PostgREST and Realtime verify.
 *
 * The signing key is the Supabase project's JWT secret, so a token minted here
 * is indistinguishable to Postgres from one issued by Supabase Auth, and
 * `current_setting('request.jwt.claims')` inside an RLS policy sees the
 * `wallet_address` claim put there below.
 */

/** How long a wallet session lasts before the user must sign again. */
export const SESSION_TTL_SECONDS = 24 * 60 * 60;

/** How long a signing challenge stays valid. */
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/**
 * Resolved per call rather than cached at module load, so a missing secret
 * fails the request that needs it instead of silently falling back to a value
 * that is public in this repo's history — a shared fallback would let anyone
 * forge a session JWT with an arbitrary wallet_address claim.
 */
type JwtKey = { id: string; secret: string; verifyUntil?: number };

/** Keys are JSON `{ "key-id": "secret" }`; retired keys are removed after
 * their configured overlap. No ambient/static secret fallback is accepted. */
function getJwtKeys(): { active: JwtKey; verify: JwtKey[] } {
  // Read at the point of use. Besides making key rotation safe in long-lived
  // server processes, this prevents import-time environment snapshots from
  // selecting an obsolete signing key after a deployment configuration change.
  const activeId = process.env.JWT_ACTIVE_KEY_ID?.trim();
  const configured = process.env.JWT_SIGNING_KEYS?.trim();
  const legacy = process.env.SUPABASE_JWT_SECRET || process.env.JWT_SECRET;
  if (!activeId && legacy && process.env.NODE_ENV !== "production") {
    return { active: { id: "legacy", secret: legacy }, verify: [{ id: "legacy", secret: legacy }] };
  }
  if (!activeId || !configured) {
    throw new Error("JWT_ACTIVE_KEY_ID and JWT_SIGNING_KEYS must be configured (SUPABASE_JWT_SECRET is not a production fallback).");
  }
  let map: Record<string, string>;
  try { map = JSON.parse(configured); } catch { throw new Error("JWT_SIGNING_KEYS must be a JSON object of key IDs to secrets."); }
  if (!map || typeof map !== "object" || Array.isArray(map) || Object.values(map).some((secret) => typeof secret !== "string" || secret.length < 32)) {
    throw new Error("JWT_SIGNING_KEYS must contain signing secrets with at least 32 characters.");
  }
  const keys = Object.entries(map).map(([id, secret]) => ({ id, secret }));
  const active = keys.find((key) => key.id === activeId);
  if (!active || !active.secret || active.id.length > 128) throw new Error("The active JWT key ID must identify a configured signing key.");
  const overlapUntil = Number(process.env.JWT_PREVIOUS_KEYS_UNTIL);
  const verify = keys.filter((key) => key.id === activeId || (Number.isFinite(overlapUntil) && overlapUntil > Date.now()));
  return { active, verify: verify.map((key) => key.id === activeId ? key : { ...key, verifyUntil: overlapUntil }) };
}

function getJwtSecret(): string { return getJwtKeys().active.secret; }

/** The Supabase project ref, parsed from the project URL. Used as the `ref` claim. */
function getProjectRef(): string | null {
  const url = publicEnv.supabaseUrl;
  if (!url) return null;
  const match = /^https?:\/\/([a-z0-9-]+)\.supabase\.(co|in|net)/i.exec(url.trim());
  return match ? match[1] : null;
}

export function generateChallengeSignature(
  address: string,
  nonce: string,
  expiration: number
): string {
  const data = `${address}:${nonce}:${expiration}`;
  return crypto.createHmac("sha256", getJwtSecret()).update(data).digest("hex");
}

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export interface WalletSessionClaims {
  sub: string;
  wallet_address: string;
  exp?: number;
  iat?: number;
  [key: string]: unknown;
}

export function signSupabaseJwt(
  payload: object,
  expiresInSeconds: number = 3600
): string {
  const { active } = getJwtKeys();
  const header = { alg: "HS256", typ: "JWT", kid: active.id };

  const now = Math.floor(Date.now() / 1000);
  const ref = getProjectRef();

  const fullPayload = {
    // `iss` and `ref` match what Supabase Auth puts on its own tokens; Realtime
    // is stricter than PostgREST about their presence.
    iss: "supabase",
    ...(ref ? { ref } : {}),
    aud: "authenticated",
    role: "authenticated",
    ...payload,
    iat: now,
    exp: now + expiresInSeconds,
  };

  const encodedHeader = base64url(Buffer.from(JSON.stringify(header)));
  const encodedPayload = base64url(Buffer.from(JSON.stringify(fullPayload)));

  const signatureInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto.createHmac("sha256", active.secret).update(signatureInput).digest();

  return `${signatureInput}.${base64url(signature)}`;
}

/**
 * Verifies a session token this server minted and returns its claims.
 *
 * Returns null for anything that does not verify — bad signature, wrong
 * algorithm, expired, or malformed — so callers can treat "no claims" as "not
 * authenticated" without distinguishing failure modes to the client.
 *
 * The `alg` check matters: accepting the header's algorithm at face value is
 * how JWT verifiers get talked into `none`, or into verifying an HMAC against
 * a public key.
 */
export function verifyWalletSession(token: string): WalletSessionClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [encodedHeader, encodedPayload, encodedSignature] = parts;

  let header: { alg?: string; kid?: string };
  let payload: WalletSessionClaims & { exp?: number };
  try {
    header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  if (header.alg !== "HS256" || typeof header.kid !== "string") return null;

  const provided = Buffer.from(encodedSignature, "base64url");
  const key = getJwtKeys().verify.find((candidate) => candidate.id === header.kid);
  if (!key || (key.verifyUntil !== undefined && key.verifyUntil <= Date.now())) return null;
  const expected = crypto.createHmac("sha256", key.secret).update(`${encodedHeader}.${encodedPayload}`).digest();
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) return null;

  if (typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) return null;
  if (typeof payload.wallet_address !== "string" || !payload.wallet_address) return null;

  return payload;
}

/** Mints the session token for a wallet whose signature has been verified. */
export function signWalletSession(
  walletAddress: string,
  subject: string = walletAddress,
  ttlSeconds: number = SESSION_TTL_SECONDS
): string {
  return signSupabaseJwt(
    {
      sub: subject,
      wallet_address: walletAddress,
    } satisfies WalletSessionClaims,
    ttlSeconds
  );
}

/**
 * Expiry skew window (in seconds) within which an unexpired session can be renewed.
 * Sessions with less than this much lifetime remaining can be refreshed without
 * requiring a new wallet signature (1 hour).
 */
export const SESSION_REFRESH_WINDOW_SECONDS = 60 * 60;

export interface RefreshSessionSuccess {
  success: true;
  token: string;
  claims: WalletSessionClaims;
  expiresIn: number;
}

export interface RefreshSessionFailure {
  success: false;
  error: string;
  status: number;
  code: string;
  remainingSeconds?: number;
}

export type RefreshSessionResult = RefreshSessionSuccess | RefreshSessionFailure;

/**
 * Validates an unexpired session token and issues an extended session token
 * if requested within the expiry skew window.
 */
export function refreshWalletSession(
  token: string,
  options?: {
    refreshWindowSeconds?: number;
    ttlSeconds?: number;
    force?: boolean;
  }
): RefreshSessionResult {
  const refreshWindow = options?.refreshWindowSeconds ?? SESSION_REFRESH_WINDOW_SECONDS;
  const ttl = options?.ttlSeconds ?? SESSION_TTL_SECONDS;
  const force = options?.force ?? false;

  const claims = verifyWalletSession(token);
  if (!claims) {
    return {
      success: false,
      error: "Session has expired or is invalid. Please sign in with your wallet again.",
      status: 401,
      code: "SESSION_EXPIRED",
    };
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const exp = typeof claims.exp === "number" ? claims.exp : nowSeconds;
  const remainingSeconds = exp - nowSeconds;

  if (remainingSeconds <= 0) {
    return {
      success: false,
      error: "Session has expired. Please sign in with your wallet again.",
      status: 401,
      code: "SESSION_EXPIRED",
      remainingSeconds: 0,
    };
  }

  if (!force && remainingSeconds > refreshWindow) {
    return {
      success: false,
      error: `Session is not eligible for renewal yet. Remaining: ${remainingSeconds}s, skew window: ${refreshWindow}s.`,
      status: 400,
      code: "NOT_IN_REFRESH_WINDOW",
      remainingSeconds,
    };
  }

  const subject = typeof claims.sub === "string" ? claims.sub : claims.wallet_address;
  const refreshedToken = signWalletSession(claims.wallet_address, subject, ttl);
  const refreshedClaims = verifyWalletSession(refreshedToken);

  return {
    success: true,
    token: refreshedToken,
    claims: refreshedClaims ?? claims,
    expiresIn: ttl,
  };
}
