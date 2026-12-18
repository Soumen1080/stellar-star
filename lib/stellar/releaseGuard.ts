/**
 * lib/stellar/releaseGuard.ts
 *
 * Runtime contract release & ABI/storage compatibility guard (#482).
 *
 * Ensures that settlement payments and pool deposits are blocked whenever:
 *  - The configured settlement or pool contract ID mismatches the verified
 *    release metadata for the active network (e.g. testnet ID on mainnet).
 *  - The on-chain contract's ABI interface version or storage layout version
 *    disagrees with what this client expects (unmigrated storage or breaking ABI).
 *  - The deployed contract WASM SHA-256 digest mismatches release metadata.
 */

import releaseMetadata from "@/contract/release-metadata.json";
import {
  CONTRACT_ID,
  POOL_CONTRACT_ID,
  STELLAR_NETWORK,
  type StellarNetwork,
} from "@/lib/utils/constants";

export const EXPECTED_SETTLEMENT_INTERFACE_VERSION =
  releaseMetadata.contracts.settlement.interfaceVersion;
export const EXPECTED_SETTLEMENT_STORAGE_VERSION =
  releaseMetadata.contracts.settlement.storageVersion;
export const EXPECTED_POOL_INTERFACE_VERSION =
  releaseMetadata.contracts.pool.interfaceVersion;
export const EXPECTED_POOL_STORAGE_VERSION =
  releaseMetadata.contracts.pool.storageVersion;
export const EXPECTED_ATTESTATION_DOMAIN =
  releaseMetadata.contracts.settlement.attestationDomain;

export interface OnChainReleaseInfo {
  interfaceVersion: number;
  storageVersion: number;
  minSupportedStorageVersion?: number;
  activeWasmHash?: string | null;
}

export type ReleaseGuardFailureCode =
  | "CONTRACT_ID_MISMATCH"
  | "POOL_CONTRACT_MISMATCH"
  | "ABI_MISMATCH"
  | "STORAGE_MIGRATION_REQUIRED"
  | "STORAGE_VERSION_UNKNOWN"
  | "WASM_HASH_MISMATCH";

export type ReleaseGuardResult =
  | { ok: true }
  | { ok: false; code: ReleaseGuardFailureCode; reason: string };

export interface ReleaseGuardInput {
  network?: StellarNetwork;
  settlementContractId?: string;
  poolContractId?: string;
  onChainPoolContractId?: string;
  expectedWasmSha256?: string;
  settlementReleaseInfo?: OnChainReleaseInfo;
  poolReleaseInfo?: OnChainReleaseInfo;
}

const ZERO_HASH_HEX = "0".repeat(64);

function normalizeHex(hex: string | null | undefined): string {
  return (hex ?? "").trim().toLowerCase();
}

/**
 * Validates configured contract IDs, WASM digests, and on-chain ABI/storage versions
 * against `contract/release-metadata.json`. Returns `{ ok: false, ... }` to block
 * unsafe payments on any mismatch.
 */
export function checkContractReleaseConfig(
  input: ReleaseGuardInput = {},
): ReleaseGuardResult {
  const network = input.network ?? STELLAR_NETWORK;
  const deployment = releaseMetadata.deployments[network];

  const settlementId = (input.settlementContractId ?? CONTRACT_ID).trim();
  const poolId = (input.poolContractId ?? POOL_CONTRACT_ID).trim();

  // Never allow the testnet settlement/pool contract IDs on PUBLIC mainnet
  const testnetDeployment = releaseMetadata.deployments.TESTNET;
  if (network === "PUBLIC") {
    if (settlementId && settlementId === testnetDeployment.settlementContractId) {
      return {
        ok: false,
        code: "CONTRACT_ID_MISMATCH",
        reason:
          `Unsafe payment blocked: PUBLIC network cannot use TESTNET settlement contract (${settlementId}).`,
      };
    }
    if (poolId && poolId === testnetDeployment.poolContractId) {
      return {
        ok: false,
        code: "POOL_CONTRACT_MISMATCH",
        reason:
          `Unsafe payment blocked: PUBLIC network cannot use TESTNET pool contract (${poolId}).`,
      };
    }
  }

  // Verify against pinned release metadata when configured for the active network
  if (deployment?.settlementContractId && settlementId && settlementId !== deployment.settlementContractId) {
    return {
      ok: false,
      code: "CONTRACT_ID_MISMATCH",
      reason:
        `Unsafe payment blocked: configured settlement contract (${settlementId}) does not match ` +
        `verified ${network} release metadata (${deployment.settlementContractId}).`,
    };
  }

  if (deployment?.poolContractId && poolId && poolId !== deployment.poolContractId) {
    return {
      ok: false,
      code: "POOL_CONTRACT_MISMATCH",
      reason:
        `Unsafe payment blocked: configured pool contract (${poolId}) does not match ` +
        `verified ${network} release metadata (${deployment.poolContractId}).`,
    };
  }

  if (input.onChainPoolContractId && poolId && input.onChainPoolContractId.trim() !== poolId) {
    return {
      ok: false,
      code: "POOL_CONTRACT_MISMATCH",
      reason:
        `Unsafe payment blocked: on-chain pool contract (${input.onChainPoolContractId}) disagrees with ` +
        `configured pool contract (${poolId}).`,
    };
  }

  const expectedWasm = normalizeHex(input.expectedWasmSha256 ?? deployment?.wasmSha256);
  const envExpectedWasm = normalizeHex(process.env.NEXT_PUBLIC_EXPECTED_WASM_SHA256);
  if (envExpectedWasm && expectedWasm && envExpectedWasm !== expectedWasm) {
    return {
      ok: false,
      code: "WASM_HASH_MISMATCH",
      reason:
        `Unsafe payment blocked: NEXT_PUBLIC_EXPECTED_WASM_SHA256 (${envExpectedWasm}) does not match ` +
        `release metadata WASM digest (${expectedWasm}).`,
    };
  }

  if (input.settlementReleaseInfo) {
    const info = input.settlementReleaseInfo;
    if (info.storageVersion < EXPECTED_SETTLEMENT_STORAGE_VERSION) {
      return {
        ok: false,
        code: "STORAGE_MIGRATION_REQUIRED",
        reason:
          `Unsafe payment blocked: settlement contract storage is at v${info.storageVersion} and ` +
          `requires migration to v${EXPECTED_SETTLEMENT_STORAGE_VERSION}.`,
      };
    }
    if (info.storageVersion > EXPECTED_SETTLEMENT_STORAGE_VERSION) {
      return {
        ok: false,
        code: "STORAGE_VERSION_UNKNOWN",
        reason:
          `Unsafe payment blocked: settlement contract storage v${info.storageVersion} is newer than ` +
          `supported v${EXPECTED_SETTLEMENT_STORAGE_VERSION}. Update the app.`,
      };
    }
    if (info.interfaceVersion !== EXPECTED_SETTLEMENT_INTERFACE_VERSION) {
      return {
        ok: false,
        code: "ABI_MISMATCH",
        reason:
          `Unsafe payment blocked: settlement contract ABI v${info.interfaceVersion} mismatches ` +
          `expected v${EXPECTED_SETTLEMENT_INTERFACE_VERSION}.`,
      };
    }
    const activeWasm = normalizeHex(info.activeWasmHash);
    if (activeWasm && activeWasm !== ZERO_HASH_HEX && expectedWasm && activeWasm !== expectedWasm) {
      return {
        ok: false,
        code: "WASM_HASH_MISMATCH",
        reason:
          `Unsafe payment blocked: on-chain WASM hash (${activeWasm}) mismatches ` +
          `release metadata (${expectedWasm}).`,
      };
    }
  }

  if (input.poolReleaseInfo) {
    const info = input.poolReleaseInfo;
    if (info.storageVersion < EXPECTED_POOL_STORAGE_VERSION) {
      return {
        ok: false,
        code: "STORAGE_MIGRATION_REQUIRED",
        reason:
          `Unsafe payment blocked: pool contract storage is at v${info.storageVersion} and ` +
          `requires migration to v${EXPECTED_POOL_STORAGE_VERSION}.`,
      };
    }
    if (info.storageVersion > EXPECTED_POOL_STORAGE_VERSION) {
      return {
        ok: false,
        code: "STORAGE_VERSION_UNKNOWN",
        reason:
          `Unsafe payment blocked: pool contract storage v${info.storageVersion} is newer than ` +
          `supported v${EXPECTED_POOL_STORAGE_VERSION}.`,
      };
    }
    if (info.interfaceVersion !== EXPECTED_POOL_INTERFACE_VERSION) {
      return {
        ok: false,
        code: "ABI_MISMATCH",
        reason:
          `Unsafe payment blocked: pool contract ABI v${info.interfaceVersion} mismatches ` +
          `expected v${EXPECTED_POOL_INTERFACE_VERSION}.`,
      };
    }
  }

  return { ok: true };
}
