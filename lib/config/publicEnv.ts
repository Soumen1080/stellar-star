/**
 * Explicit allowlist of values that are safe to inline into browser bundles.
 *
 * Uses getters so server-side callers (and tests) always read the current
 * value of `process.env.*` rather than a one-time snapshot captured at
 * module-load time.  In the browser bundle Next.js statically replaces
 * `process.env.NEXT_PUBLIC_*` references at build time, so the getter
 * bodies are dead-code-eliminated and replaced with literals — no runtime
 * cost and identical behaviour to the previous `const` snapshot.
 */
const publicEnv = {
  get stellarNetwork()   { return process.env.NEXT_PUBLIC_STELLAR_NETWORK; },
  get stellarAssets()    { return process.env.NEXT_PUBLIC_STELLAR_ASSETS; },
  get supabaseUrl()      { return process.env.NEXT_PUBLIC_SUPABASE_URL; },
  get supabaseAnonKey()  { return process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; },
  get contractId()       { return process.env.NEXT_PUBLIC_CONTRACT_ID; },
  get settlementContractId() { return process.env.NEXT_PUBLIC_SETTLEMENT_CONTRACT_ID; },
  get poolContractId()   { return process.env.NEXT_PUBLIC_POOL_CONTRACT_ID; },
  get settlementAssetId() { return process.env.NEXT_PUBLIC_SETTLEMENT_ASSET_ID; },
  get poolTokenId()      { return process.env.NEXT_PUBLIC_POOL_TOKEN_ID; },
  get horizonUrl()       { return process.env.NEXT_PUBLIC_HORIZON_URL; },
  get sorobanRpcUrl()    { return process.env.NEXT_PUBLIC_SOROBAN_RPC_URL; },
  get stellarExplorer()  { return process.env.NEXT_PUBLIC_STELLAR_EXPLORER; },
  get usdcIssuer()       { return process.env.NEXT_PUBLIC_USDC_ISSUER; },
  get appName()          { return process.env.NEXT_PUBLIC_APP_NAME; },
  get appVersion()       { return process.env.NEXT_PUBLIC_APP_VERSION; },
  get siteUrl()          { return process.env.NEXT_PUBLIC_SITE_URL; },
  get receiptOcrEnabled() { return process.env.NEXT_PUBLIC_RECEIPT_OCR_ENABLED; },
  get e2eTestMode()      { return process.env.NEXT_PUBLIC_E2E_TEST_MODE; },
  get pathPriceImpactThresholdBps() { return process.env.NEXT_PUBLIC_PATH_PRICE_IMPACT_THRESHOLD_BPS; },
  get settlementOraclePublicKeys() { return process.env.NEXT_PUBLIC_SETTLEMENT_ORACLE_PUBLIC_KEYS; },
  get settlementOraclePublicKey()  { return process.env.NEXT_PUBLIC_SETTLEMENT_ORACLE_PUBLIC_KEY; },
  get settlementOracleThreshold()  { return process.env.NEXT_PUBLIC_SETTLEMENT_ORACLE_THRESHOLD; },
  get expectedContractId()     { return process.env.NEXT_PUBLIC_EXPECTED_CONTRACT_ID; },
  get expectedPoolContractId() { return process.env.NEXT_PUBLIC_EXPECTED_POOL_CONTRACT_ID; },
  get expectedWasmSha256()     { return process.env.NEXT_PUBLIC_EXPECTED_WASM_SHA256; },
  get expectedAbiVersion()     { return process.env.NEXT_PUBLIC_EXPECTED_ABI_VERSION; },
  get expectedStorageVersion() { return process.env.NEXT_PUBLIC_EXPECTED_STORAGE_VERSION; },
};

export type PublicEnv = {
  [K in keyof typeof publicEnv]: (typeof publicEnv)[K];
};
export { publicEnv };
