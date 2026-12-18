/**
 * scripts/govern-soroban-release.ts
 *
 * Soroban release governance verification CLI (Issue #482).
 *
 * Verifies:
 *   1. release/soroban-releases.json matches contract/src/lib.rs & contract/src/pool.rs
 *      ABI_VERSION and CONTRACT_VERSION constants.
 *   2. Testnet release contract ID and WASM SHA-256 digest match docs/SECURITY_AUDIT_REPORT.md.
 *   3. Breaking ABI/storage changes have an idempotent migration plan declared.
 *   4. Multisig quorum & timelock delay requirements are satisfied.
 *   5. Isolated upgrade + revert simulation passes with zero state/balance loss.
 *   6. Optional live WASM artifact (--wasm <path>) matches recorded wasmSha256.
 *
 * Usage:
 *   npx tsx scripts/govern-soroban-release.ts [--network TESTNET] [--wasm <path>] [--evidence-out release/evidence/soroban-governance.json]
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { makeEvidenceEnvelope } from "../lib/release/scorecard";
import {
  computeAbiDigest,
  computeStorageDigest,
  evaluateReleaseCompatibility,
  simulateUpgradeAndRevert,
  verifyDeployedContractRelease,
  type ContractReleaseSpec,
} from "../lib/stellar/releaseGovernance";

const ROOT = path.resolve(__dirname, "..");

function arg(args: string[], name: string): string | undefined {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function readRepo(rel: string): string {
  return fs.readFileSync(path.resolve(ROOT, rel), "utf8");
}

function parseRustConst(source: string, name: string): number {
  const match = source.match(new RegExp(`const\\s+${name}\\s*:\\s*u32\\s*=\\s*(\\d+)\\s*;`));
  if (!match) throw new Error(`Could not parse Rust constant ${name}`);
  return Number(match[1]);
}

function main(): number {
  const args = process.argv.slice(2);
  const network = (arg(args, "network") ?? "TESTNET").toUpperCase() as "TESTNET" | "PUBLIC";
  const wasmPath = arg(args, "wasm");
  const evidenceOut = arg(args, "evidence-out");

  const manifest = JSON.parse(readRepo("release/soroban-releases.json")) as {
    governancePolicy: { minThreshold: number; minTimelockSeconds: number; requiredSigners: string[] };
    releases: Record<
      string,
      ContractReleaseSpec & {
        pool: { abiVersion: number; storageVersion: number; minCompatibleVersion: number };
        timelock: { minDelaySeconds: number; proposedAt: string; executableAt: string };
        multisig: { threshold: number; approvals: Array<{ signer: string; signature: string; signedAt: string }> };
      }
    >;
  };

  const release = manifest.releases[network];
  if (!release) {
    console.error(`✗ No Soroban release entry found for network '${network}' in release/soroban-releases.json.`);
    return 1;
  }

  const libRs = readRepo("contract/src/lib.rs");
  const poolRs = readRepo("contract/src/pool.rs");
  const auditDoc = readRepo("docs/SECURITY_AUDIT_REPORT.md");

  const rustStorageVersion = parseRustConst(libRs, "CONTRACT_VERSION");
  const rustAbiVersion = parseRustConst(libRs, "ABI_VERSION");
  const poolStorageVersion = parseRustConst(poolRs, "CONTRACT_VERSION");
  const poolAbiVersion = parseRustConst(poolRs, "ABI_VERSION");

  const errors: string[] = [];

  if (release.abi.abiVersion !== rustAbiVersion) {
    errors.push(`Manifest ABI version (${release.abi.abiVersion}) != contract/src/lib.rs ABI_VERSION (${rustAbiVersion}).`);
  }
  if (release.storage.storageVersion !== rustStorageVersion) {
    errors.push(
      `Manifest storage version (${release.storage.storageVersion}) != contract/src/lib.rs CONTRACT_VERSION (${rustStorageVersion}).`,
    );
  }
  if (release.pool.abiVersion !== poolAbiVersion || release.pool.storageVersion !== poolStorageVersion) {
    errors.push(
      `Manifest pool version (${release.pool.abiVersion}/${release.pool.storageVersion}) != contract/src/pool.rs (${poolAbiVersion}/${poolStorageVersion}).`,
    );
  }

  // Verify audit report digest/ID alignment on TESTNET
  if (network === "TESTNET") {
    if (!auditDoc.includes(release.wasmSha256)) {
      errors.push(`Audit report docs/SECURITY_AUDIT_REPORT.md missing WASM SHA-256 ${release.wasmSha256}.`);
    }
    if (!auditDoc.includes(release.contractId)) {
      errors.push(`Audit report docs/SECURITY_AUDIT_REPORT.md missing contract ID ${release.contractId}.`);
    }
  }

  // Verify governance policy (multisig threshold + timelock delay)
  if (release.multisig.threshold < manifest.governancePolicy.minThreshold) {
    errors.push(
      `Multisig threshold ${release.multisig.threshold} < policy minimum ${manifest.governancePolicy.minThreshold}.`,
    );
  }
  const distinctApprovers = new Set(release.multisig.approvals.map((a) => a.signer));
  if (distinctApprovers.size < release.multisig.threshold) {
    errors.push(`Insufficient distinct multisig approvals (${distinctApprovers.size} < ${release.multisig.threshold}).`);
  }
  const delayMs = Date.parse(release.timelock.executableAt) - Date.parse(release.timelock.proposedAt);
  if (release.timelock.minDelaySeconds < manifest.governancePolicy.minTimelockSeconds || delayMs < release.timelock.minDelaySeconds * 1000) {
    errors.push("Timelock delay requirement violated.");
  }

  // Simulate v2 -> v3 upgrade & revert
  const previousRelease: ContractReleaseSpec = {
    ...release,
    releaseId: `${release.releaseId}-prev`,
    abi: { ...release.abi, abiVersion: release.abi.abiVersion },
    storage: { ...release.storage, storageVersion: Math.max(release.storage.minCompatibleVersion, release.storage.storageVersion - 1) },
  };
  const compat = evaluateReleaseCompatibility(previousRelease, release);
  if (!compat.compatible) {
    errors.push(...compat.errors);
  }

  const sim = simulateUpgradeAndRevert({
    previous: previousRelease,
    next: release,
    initialState: {
      storageVersion: previousRelease.storage.storageVersion,
      abiVersion: previousRelease.abi.abiVersion,
      admin: "GADMIN",
      poolContract: release.poolContractId,
      settlementAsset: release.settlementAssetId,
      oracleThreshold: 2,
      paymentsCount: 5,
      poolBalances: { GMEMBER1: 10_000_000n },
      migratedMembers: ["GMEMBER1"],
    },
  });
  if (!sim.passed) {
    errors.push(...sim.errors);
  }

  // Optional live WASM artifact check
  let liveWasmSha256: string | undefined;
  if (wasmPath) {
    const absWasm = path.resolve(ROOT, wasmPath);
    if (!fs.existsSync(absWasm)) {
      errors.push(`WASM file not found: ${wasmPath}`);
    } else {
      liveWasmSha256 = createHash("sha256").update(fs.readFileSync(absWasm)).digest("hex");
      const check = verifyDeployedContractRelease(
        {
          contractId: release.contractId,
          poolContractId: release.poolContractId,
          settlementAssetId: release.settlementAssetId,
          wasmSha256: liveWasmSha256,
          abiVersion: rustAbiVersion,
          storageVersion: rustStorageVersion,
        },
        {
          contractId: release.contractId,
          poolContractId: release.poolContractId,
          settlementAssetId: release.settlementAssetId,
          wasmSha256: release.wasmSha256,
          abiVersion: release.abi.abiVersion,
          storageVersion: release.storage.storageVersion,
        },
      );
      if (!check.safe) {
        errors.push(...check.mismatches.map((m) => m.message));
      }
    }
  }

  const passed = errors.length === 0;
  const abiDigest = computeAbiDigest(release.abi);
  const storageDigest = computeStorageDigest(release.storage);

  if (evidenceOut) {
    const envelope = makeEvidenceEnvelope(
      "soroban-governance",
      "scripts/govern-soroban-release.ts",
      {
        passed,
        network,
        releaseId: release.releaseId,
        contractId: release.contractId,
        poolContractId: release.poolContractId,
        wasmSha256: liveWasmSha256 ?? release.wasmSha256,
        abiVersion: release.abi.abiVersion,
        storageVersion: release.storage.storageVersion,
        abiDigest,
        storageDigest,
        multisigApprovals: distinctApprovers.size,
        timelockSatisfied: delayMs >= release.timelock.minDelaySeconds * 1000,
        upgradeRevertSimulated: sim.passed,
      },
      new Date(),
      process.env.GITHUB_SHA,
    );
    const absOut = path.resolve(ROOT, evidenceOut);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, JSON.stringify(envelope, null, 2) + "\n", "utf8");
    console.log(`✓ Soroban governance evidence written to ${evidenceOut}`);
  }

  if (!passed) {
    console.error("✗ Soroban release governance check FAILED:");
    errors.forEach((e) => console.error(`  - ${e}`));
    return 1;
  }

  console.log(
    `✓ Soroban release governance PASSED (${release.releaseId}, ABI v${release.abi.abiVersion}, Storage v${release.storage.storageVersion}, upgrade+revert simulated).`,
  );
  return 0;
}

process.exit(main());
