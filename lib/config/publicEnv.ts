/** Explicit allowlist of values that Next.js can inline into browser bundles. */
const publicEnv = {
  get stellarNetwork()   { return process.env.NEXT_PUBLIC_STELLAR_NETWORK; },
  get stellarAssets()    { return process.env.NEXT_PUBLIC_STELLAR_ASSETS; },
  get supabaseUrl()      { return process.env.NEXT_PUBLIC_SUPABASE_URL; },
  get supabaseAnonKey()  { return process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; },
  get contractId()       { return process.env.NEXT_PUBLIC_CONTRACT_ID; },
  get settlementContractId() { return process.env.NEXT_PUBLIC_SETTLEMENT_CONTRACT_ID; },
  get poolContractId()   { return process.env.NEXT_PUBLIC_POOL_CONTRACT_ID; },
  get verifyContractRelease() { return process.env.NEXT_PUBLIC_VERIFY_CONTRACT_RELEASE; },
  get expectedWasmSha256() { return process.env.NEXT_PUBLIC_EXPECTED_WASM_SHA256; },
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
};

export type PublicEnv = {
  [K in keyof typeof publicEnv]: (typeof publicEnv)[K];
};
export { publicEnv };

export type StellarAssetConfig = Readonly<Pick<PublicEnv, "stellarNetwork" | "stellarAssets" | "usdcIssuer">>;

/**
 * Reads one snapshot for the asset registry. Next.js inlines these three
 * public values at build time. Changing the network, USDC issuer or custom
 * list requires rebuilding and redeploying the browser bundle. On the server,
 * the deployment snapshot is captured when the asset module loads.
 */
export function snapshotStellarAssetConfig(): StellarAssetConfig {
  return Object.freeze({
    stellarNetwork: publicEnv.stellarNetwork,
    stellarAssets: publicEnv.stellarAssets,
    usdcIssuer: publicEnv.usdcIssuer,
  });
}
