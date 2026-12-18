/**
 * __tests__/stellar/sorobanReleaseGovernance.test.ts
 *
 * Tests Soroban release governance: ABI/storage versioning, multisig/timelock
 * metadata verification, upgrade/revert simulation, and payment blocking on
 * contract/ABI/storage/WASM mismatches (Issue #482).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  EXPECTED_SETTLEMENT_INTERFACE_VERSION,
  EXPECTED_SETTLEMENT_STORAGE_VERSION,
  EXPECTED_POOL_INTERFACE_VERSION,
  EXPECTED_POOL_STORAGE_VERSION,
  checkContractReleaseConfig,
} from "@/lib/stellar/releaseGuard";
import { decodeContractError } from "@/lib/stellar/contract";
import { ContractErrorCode } from "@/types/contract";

const ROOT = path.resolve(__dirname, "../..");
const GOVERN_SCRIPT = path.join(ROOT, "scripts/govern-soroban-release.mjs");

describe("Soroban Release Governance & Compatibility Guard (Issue #482)", () => {
  it("verifies release metadata against live Rust contracts, simulates upgrade/revert, and emits CON-03 evidence", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-gov-"));
    const evidencePath = path.join(tmpDir, "soroban-governance.json");
    try {
      const stdout = execFileSync(
        process.execPath,
        [GOVERN_SCRIPT, "verify", "--evidence-out", evidencePath, "--json"],
        { cwd: ROOT, encoding: "utf8", timeout: 15_000 },
      );

      const res = JSON.parse(stdout);
      expect(res.passed).toBe(true);
      expect(res.interfaceVersion).toBe(EXPECTED_SETTLEMENT_INTERFACE_VERSION);
      expect(res.storageVersion).toBe(EXPECTED_SETTLEMENT_STORAGE_VERSION);
      expect(res.poolInterfaceVersion).toBe(EXPECTED_POOL_INTERFACE_VERSION);
      expect(res.poolStorageVersion).toBe(EXPECTED_POOL_STORAGE_VERSION);
      expect(res.multisigVerified).toBe(true);
      expect(res.simulation.upgradeSucceeded).toBe(true);
      expect(res.simulation.revertSucceeded).toBe(true);

      const envelope = JSON.parse(fs.readFileSync(evidencePath, "utf8"));
      expect(envelope.name).toBe("soroban-governance");
      expect(envelope.data.passed).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks unsafe release when ABI/storage checksums drift or multisig quorum is missing", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-gov-fail-"));
    try {
      fs.mkdirSync(path.join(tmpRoot, "contract/src"), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, "docs"), { recursive: true });
      fs.copyFileSync(path.join(ROOT, "contract/src/lib.rs"), path.join(tmpRoot, "contract/src/lib.rs"));
      fs.copyFileSync(path.join(ROOT, "contract/src/pool.rs"), path.join(tmpRoot, "contract/src/pool.rs"));
      fs.copyFileSync(path.join(ROOT, "contract/src/attest.rs"), path.join(tmpRoot, "contract/src/attest.rs"));
      fs.copyFileSync(path.join(ROOT, "docs/SECURITY_AUDIT_REPORT.md"), path.join(tmpRoot, "docs/SECURITY_AUDIT_REPORT.md"));
      fs.copyFileSync(
        path.join(ROOT, "docs/MULTI_ASSET_SETTLEMENT_MIGRATION.md"),
        path.join(tmpRoot, "docs/MULTI_ASSET_SETTLEMENT_MIGRATION.md"),
      );

      const metadata = JSON.parse(fs.readFileSync(path.join(ROOT, "contract/release-metadata.json"), "utf8"));
      metadata.contracts.settlement.abiChecksum = "0".repeat(64);
      metadata.governance.multisig.approvals = metadata.governance.multisig.approvals.slice(0, 1);
      fs.writeFileSync(path.join(tmpRoot, "contract/release-metadata.json"), JSON.stringify(metadata, null, 2));

      expect(() =>
        execFileSync(process.execPath, [GOVERN_SCRIPT, "verify", "--root", tmpRoot], {
          cwd: ROOT,
          encoding: "utf8",
          timeout: 15_000,
        }),
      ).toThrow();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("blocks unsafe payments when contract ID, pool ID, ABI, storage version, or WASM hash mismatches", () => {
    // Valid TESTNET configuration passes
    expect(
      checkContractReleaseConfig({
        network: "TESTNET",
        settlementContractId: "CBS2BJQ4ZC2ZSAZ5XS47BGC6Q7VTMJA4SE2PVHFXGXAZI5ES6H645WHO",
        poolContractId: "CB3Q76LAK4F7FZZ47ZMSQ5OEBW4I2O4F373K7N6EWW6GEXC5GZ26K7L7",
        settlementReleaseInfo: {
          interfaceVersion: EXPECTED_SETTLEMENT_INTERFACE_VERSION,
          storageVersion: EXPECTED_SETTLEMENT_STORAGE_VERSION,
          activeWasmHash: "d4b8e2194c776fa3528b17cebf33df0175b902eb7483842cbb105e165463f109",
        },
        poolReleaseInfo: {
          interfaceVersion: EXPECTED_POOL_INTERFACE_VERSION,
          storageVersion: EXPECTED_POOL_STORAGE_VERSION,
        },
      }),
    ).toEqual({ ok: true });

    // 1. Testnet contract ID on PUBLIC mainnet is blocked
    const mainnetWithTestnetId = checkContractReleaseConfig({
      network: "PUBLIC",
      settlementContractId: "CBS2BJQ4ZC2ZSAZ5XS47BGC6Q7VTMJA4SE2PVHFXGXAZI5ES6H645WHO",
    });
    expect(mainnetWithTestnetId.ok).toBe(false);
    if (!mainnetWithTestnetId.ok) expect(mainnetWithTestnetId.code).toBe("CONTRACT_ID_MISMATCH");

    // 2. Unknown settlement contract ID for TESTNET is blocked
    const wrongTestnetId = checkContractReleaseConfig({
      network: "TESTNET",
      settlementContractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
    });
    expect(wrongTestnetId.ok).toBe(false);
    if (!wrongTestnetId.ok) expect(wrongTestnetId.code).toBe("CONTRACT_ID_MISMATCH");

    // 3. On-chain pool contract drift is blocked
    const poolDrift = checkContractReleaseConfig({
      network: "TESTNET",
      poolContractId: "CB3Q76LAK4F7FZZ47ZMSQ5OEBW4I2O4F373K7N6EWW6GEXC5GZ26K7L7",
      onChainPoolContractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
    });
    expect(poolDrift.ok).toBe(false);
    if (!poolDrift.ok) expect(poolDrift.code).toBe("POOL_CONTRACT_MISMATCH");

    // 4. Unmigrated storage blocks unsafe payment
    const needsMigration = checkContractReleaseConfig({
      network: "TESTNET",
      settlementReleaseInfo: {
        interfaceVersion: EXPECTED_SETTLEMENT_INTERFACE_VERSION,
        storageVersion: EXPECTED_SETTLEMENT_STORAGE_VERSION - 1,
      },
    });
    expect(needsMigration.ok).toBe(false);
    if (!needsMigration.ok) expect(needsMigration.code).toBe("STORAGE_MIGRATION_REQUIRED");

    // 5. Breaking ABI mismatch blocks unsafe payment
    const abiMismatch = checkContractReleaseConfig({
      network: "TESTNET",
      settlementReleaseInfo: {
        interfaceVersion: EXPECTED_SETTLEMENT_INTERFACE_VERSION + 1,
        storageVersion: EXPECTED_SETTLEMENT_STORAGE_VERSION,
      },
    });
    expect(abiMismatch.ok).toBe(false);
    if (!abiMismatch.ok) expect(abiMismatch.code).toBe("ABI_MISMATCH");

    // 6. WASM hash mismatch blocks unsafe payment
    const wasmMismatch = checkContractReleaseConfig({
      network: "TESTNET",
      settlementReleaseInfo: {
        interfaceVersion: EXPECTED_SETTLEMENT_INTERFACE_VERSION,
        storageVersion: EXPECTED_SETTLEMENT_STORAGE_VERSION,
        activeWasmHash: "f".repeat(64),
      },
    });
    expect(wasmMismatch.ok).toBe(false);
    if (!wasmMismatch.ok) expect(wasmMismatch.code).toBe("WASM_HASH_MISMATCH");
  });

  it("decodes new governance contract errors cleanly", () => {
    expect(decodeContractError(`Error(Contract, #${ContractErrorCode.TimelockNotElapsed})`)).toMatch(/timelock/i);
    expect(decodeContractError(`Error(Contract, #${ContractErrorCode.MigrationRequired})`)).toMatch(/migration/i);
    expect(decodeContractError(`Error(Contract, #${ContractErrorCode.InsufficientApprovals})`)).toMatch(/multisig/i);
  });
});
