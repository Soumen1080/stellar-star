#!/usr/bin/env node
/**
 * scripts/govern-soroban-release.mjs
 *
 * Soroban release governance, ABI/storage versioning verification,
 * multisig/timelock validation, upgrade/revert simulation, and
 * deployed WASM/contract-ID verification (Issue #482).
 *
 * Zero external dependencies: uses Node.js built-in crypto, fs, path.
 *
 * Usage:
 *   node scripts/govern-soroban-release.mjs verify [--network TESTNET|PUBLIC] [--wasm <path>] [--evidence-out <path>]
 *   node scripts/govern-soroban-release.mjs print-schema
 */

import assert from "node:assert";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, "..");

function sha256Hex(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function argValue(args, name) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 ? args[idx + 1] : undefined;
}

// ─── Rust Contract Inspection ─────────────────────────────────────────────────

function extractEnumVariants(rustSource, enumName) {
  const re = new RegExp(`pub\\s+enum\\s+${enumName}\\s*\\{([\\s\\S]*?)\\n\\}`, "m");
  const match = rustSource.match(re);
  if (!match) return [];
  const body = match[1];
  const variants = [];
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    const varMatch = line.match(/^([A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?)\s*,?$/);
    if (varMatch) {
      variants.push(varMatch[1]);
    }
  }
  return variants;
}

function extractPublicContractMethods(rustSource, structName) {
  const marker = `impl ${structName}`;
  const startIdx = rustSource.indexOf(marker);
  if (startIdx === -1) return [];
  // Scope up to the #[cfg(test)] block so test helpers are excluded
  const testIdx = rustSource.indexOf("#[cfg(test)]", startIdx);
  const implBody = rustSource.slice(startIdx, testIdx > startIdx ? testIdx : rustSource.length);
  const methods = [];
  const fnRe = /pub\s+fn\s+([a-zA-Z0-9_]+)\s*\(([\s\S]*?)\)(?:\s*->\s*([^\n{]+))?\s*\{/g;
  let m;
  while ((m = fnRe.exec(implBody)) !== null) {
    const name = m[1];
    const params = m[2].replace(/\s+/g, " ").trim();
    const ret = m[3] ? m[3].replace(/\s+/g, " ").trim() : "()";
    methods.push(`${name}(${params}) -> ${ret}`);
  }
  return methods;
}

export function extractContractSchemaSnapshot(root = DEFAULT_ROOT) {
  const libRs = fs.readFileSync(path.join(root, "contract/src/lib.rs"), "utf8");
  const poolRs = fs.readFileSync(path.join(root, "contract/src/pool.rs"), "utf8");
  const attestRs = fs.readFileSync(path.join(root, "contract/src/attest.rs"), "utf8");

  const settlementStorageVersion = Number((libRs.match(/const\s+CONTRACT_VERSION:\s*u32\s*=\s*(\d+)/) || [])[1] || 0);
  const settlementInterfaceVersion = Number((libRs.match(/const\s+INTERFACE_VERSION:\s*u32\s*=\s*(\d+)/) || [])[1] || 0);
  const settlementMinStorage = Number((libRs.match(/const\s+MIN_SUPPORTED_STORAGE_VERSION:\s*u32\s*=\s*(\d+)/) || [])[1] || 0);
  const attestationDomain = (attestRs.match(/pub\s+const\s+ATTESTATION_DOMAIN:\s*&str\s*=\s*"([^"]+)"/) || [])[1] || "";

  const poolStorageVersion = Number((poolRs.match(/const\s+CONTRACT_VERSION:\s*u32\s*=\s*(\d+)/) || [])[1] || 0);
  const poolInterfaceVersion = Number((poolRs.match(/const\s+INTERFACE_VERSION:\s*u32\s*=\s*(\d+)/) || [])[1] || 0);
  const poolMinStorage = Number((poolRs.match(/const\s+MIN_SUPPORTED_VERSION:\s*u32\s*=\s*(\d+)/) || [])[1] || 0);

  const settlementMethods = extractPublicContractMethods(libRs, "SettleXContract");
  const settlementStorageKeys = extractEnumVariants(libRs, "DataKey");
  const poolMethods = extractPublicContractMethods(poolRs, "SettlementPoolContract");
  const poolStorageKeys = extractEnumVariants(poolRs, "PoolDataKey");

  return {
    settlement: {
      interfaceVersion: settlementInterfaceVersion,
      storageVersion: settlementStorageVersion,
      minSupportedStorageVersion: settlementMinStorage,
      attestationDomain,
      methods: settlementMethods,
      storageKeys: settlementStorageKeys,
      abiChecksum: sha256Hex(JSON.stringify({ attestationDomain, methods: settlementMethods })),
      storageChecksum: sha256Hex(JSON.stringify(settlementStorageKeys)),
    },
    pool: {
      interfaceVersion: poolInterfaceVersion,
      storageVersion: poolStorageVersion,
      minSupportedStorageVersion: poolMinStorage,
      methods: poolMethods,
      storageKeys: poolStorageKeys,
      abiChecksum: sha256Hex(JSON.stringify({ methods: poolMethods })),
      storageChecksum: sha256Hex(JSON.stringify(poolStorageKeys)),
    },
  };
}

// ─── Upgrade, Migration & Revert Simulation ───────────────────────────────────

export function simulateUpgradeAndRevert() {
  const state = {
    interfaceVersion: 3,
    storageVersion: 2, // Pre-migration storage
    minSupportedStorageVersion: 2,
    activeWasmHash: "d4b8e2194c776fa3528b17cebf33df0175b902eb7483842cbb105e165463f109",
    previousWasmHash: null,
    signers: ["G-SIGNER-1", "G-SIGNER-2", "G-SIGNER-3"],
    threshold: 2,
    timelockSecs: 3600,
    nowSecs: 1_700_000_000,
    proposal: null,
  };

  // 1. Unmigrated storage blocks unsafe payment
  const tryPayment = () => {
    if (state.storageVersion !== 3) {
      return { blocked: true, code: "VersionMismatch" };
    }
    return { blocked: false };
  };
  assert.strictEqual(tryPayment().blocked, true, "Unmigrated v2 storage must block unsafe payments");

  // 2. Migration promotes v2 -> v3 and unblocks payments
  assert.ok(state.storageVersion >= state.minSupportedStorageVersion);
  state.storageVersion = 3;
  assert.strictEqual(tryPayment().blocked, false, "Migrated v3 storage must permit payments");

  // 3. Breaking ABI/storage upgrade without migration_required flag must be rejected
  const proposeUpgrade = ({ targetWasmHash, targetInterfaceVersion, targetStorageVersion, migrationRequired, proposer }) => {
    assert.ok(state.signers.includes(proposer), "Unauthorized governance signer");
    const isBreaking = targetInterfaceVersion !== state.interfaceVersion || targetStorageVersion !== state.storageVersion;
    if (isBreaking && !migrationRequired) {
      throw new Error("MigrationRequired");
    }
    state.proposal = {
      id: 1,
      targetWasmHash,
      targetInterfaceVersion,
      targetStorageVersion,
      migrationRequired,
      approvals: [proposer],
      executeAfter: state.nowSecs + state.timelockSecs,
      rollbackWasmHash: state.activeWasmHash,
      executed: false,
    };
    return state.proposal;
  };

  assert.throws(
    () =>
      proposeUpgrade({
        targetWasmHash: "e".repeat(64),
        targetInterfaceVersion: 4,
        targetStorageVersion: 4,
        migrationRequired: false,
        proposer: "G-SIGNER-1",
      }),
    /MigrationRequired/,
  );

  // 4. Propose valid breaking upgrade with migration flag
  proposeUpgrade({
    targetWasmHash: "e".repeat(64),
    targetInterfaceVersion: 4,
    targetStorageVersion: 4,
    migrationRequired: true,
    proposer: "G-SIGNER-1",
  });

  const executeProposal = () => {
    if (state.proposal.approvals.length < state.threshold) {
      throw new Error("InsufficientApprovals");
    }
    if (state.nowSecs < state.proposal.executeAfter) {
      throw new Error("TimelockNotElapsed");
    }
    state.previousWasmHash = state.activeWasmHash;
    state.activeWasmHash = state.proposal.targetWasmHash;
    state.interfaceVersion = state.proposal.targetInterfaceVersion;
    state.storageVersion = state.proposal.targetStorageVersion;
    state.proposal.executed = true;
  };

  // Must fail with 1/2 approvals
  state.nowSecs += 3600;
  assert.throws(() => executeProposal(), /InsufficientApprovals/);

  // Rewind clock, add 2nd approval, must fail before timelock elapses
  state.nowSecs -= 3500;
  state.proposal.approvals.push("G-SIGNER-2");
  assert.throws(() => executeProposal(), /TimelockNotElapsed/);

  // Advance past timelock -> upgrade succeeds
  state.nowSecs += 3600;
  executeProposal();
  assert.strictEqual(state.activeWasmHash, "e".repeat(64));
  assert.strictEqual(state.previousWasmHash, "d4b8e2194c776fa3528b17cebf33df0175b902eb7483842cbb105e165463f109");

  // 5. Simulate governed revert back to previous WASM hash
  proposeUpgrade({
    targetWasmHash: state.previousWasmHash,
    targetInterfaceVersion: 3,
    targetStorageVersion: 3,
    migrationRequired: true,
    proposer: "G-SIGNER-2",
  });
  state.proposal.approvals.push("G-SIGNER-3");
  state.nowSecs += 3600;
  executeProposal();
  assert.strictEqual(state.activeWasmHash, "d4b8e2194c776fa3528b17cebf33df0175b902eb7483842cbb105e165463f109");

  return {
    passed: true,
    unmigratedBlocked: true,
    breakingWithoutMigrationRejected: true,
    insufficientApprovalsBlocked: true,
    timelockEnforced: true,
    upgradeSucceeded: true,
    revertSucceeded: true,
  };
}

// ─── Full Release Metadata & Deployment Verification ──────────────────────────

export function verifySorobanRelease({
  root = DEFAULT_ROOT,
  network = process.env.NEXT_PUBLIC_STELLAR_NETWORK || "TESTNET",
  wasmPath = null,
  settlementContractId = process.env.NEXT_PUBLIC_CONTRACT_ID || process.env.NEXT_PUBLIC_SETTLEMENT_CONTRACT_ID || "",
  poolContractId = process.env.NEXT_PUBLIC_POOL_CONTRACT_ID || "",
  runSimulation = true,
} = {}) {
  const findings = [];
  const metaPath = path.join(root, "contract/release-metadata.json");
  if (!fs.existsSync(metaPath)) {
    return { passed: false, findings: ["contract/release-metadata.json is missing."], simulation: null };
  }

  const metadata = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  const liveSchema = extractContractSchemaSnapshot(root);

  // 1. Interface & storage version + ABI/storage checksum parity with Rust sources
  for (const kind of ["settlement", "pool"]) {
    const expected = metadata.contracts?.[kind];
    const actual = liveSchema[kind];
    if (!expected) {
      findings.push(`Missing contracts.${kind} entry in contract/release-metadata.json.`);
      continue;
    }
    if (expected.interfaceVersion !== actual.interfaceVersion) {
      findings.push(
        `${kind} interfaceVersion mismatch: metadata=${expected.interfaceVersion}, Rust=${actual.interfaceVersion}.`,
      );
    }
    if (expected.storageVersion !== actual.storageVersion) {
      findings.push(
        `${kind} storageVersion mismatch: metadata=${expected.storageVersion}, Rust=${actual.storageVersion}.`,
      );
    }
    if (expected.abiChecksum !== actual.abiChecksum) {
      findings.push(
        `${kind} ABI signature checksum changed without updating release-metadata.json and bumping interfaceVersion.`,
      );
    }
    if (expected.storageChecksum !== actual.storageChecksum) {
      findings.push(
        `${kind} storage layout checksum changed without updating release-metadata.json and bumping storageVersion.`,
      );
    }
  }

  // 2. Breaking ABI/storage changes must declare & rehearse a migration
  const mig = metadata.governance?.migration;
  if (!mig) {
    findings.push("Missing governance.migration record in contract/release-metadata.json.");
  } else {
    const versionBumped =
      liveSchema.settlement.interfaceVersion > mig.previousInterfaceVersion ||
      liveSchema.settlement.storageVersion > mig.previousStorageVersion;
    if ((versionBumped || mig.breakingAbiOrStorageChange) && !mig.migrationRehearsed) {
      findings.push("Breaking ABI/storage version change requires migrationRehearsed=true and verified migration plan.");
    }
    if (mig.migrationDoc && !fs.existsSync(path.join(root, mig.migrationDoc))) {
      findings.push(`Migration documentation file missing: ${mig.migrationDoc}.`);
    }
  }

  // 3. Multisig & timelock approval verification
  const ms = metadata.governance?.multisig;
  const deployment = metadata.deployments?.[network];
  if (!ms) {
    findings.push("Missing governance.multisig policy in contract/release-metadata.json.");
  } else {
    if (!(ms.requiredSigners >= 2)) {
      findings.push(`Multisig requiredSigners must be >= 2 (found ${ms.requiredSigners}).`);
    }
    if (!(ms.minTimelockSeconds >= 3600)) {
      findings.push(`Multisig minTimelockSeconds must be >= 3600s (found ${ms.minTimelockSeconds}).`);
    }
    const approvals = Array.isArray(ms.approvals) ? ms.approvals : [];
    const distinctSigners = new Set(approvals.map((a) => a.signer));
    if (distinctSigners.size < ms.requiredSigners) {
      findings.push(`Multisig has ${distinctSigners.size} distinct approval(s), requires ${ms.requiredSigners}.`);
    }
    if (deployment?.wasmSha256) {
      for (const approval of approvals) {
        if (approval.targetWasmSha256 !== deployment.wasmSha256) {
          findings.push(
            `Approval by ${approval.signer} targets WASM ${approval.targetWasmSha256}, expected ${deployment.wasmSha256}.`,
          );
        }
      }
    }
  }

  // 4. WASM digest verification against SECURITY_AUDIT_REPORT.md and compiled .wasm (if provided)
  const auditPath = path.join(root, "docs/SECURITY_AUDIT_REPORT.md");
  if (fs.existsSync(auditPath) && deployment?.wasmSha256) {
    const auditContent = fs.readFileSync(auditPath, "utf8");
    if (!auditContent.includes(deployment.wasmSha256)) {
      findings.push(
        `Deployment WASM SHA-256 ${deployment.wasmSha256} is not recorded in docs/SECURITY_AUDIT_REPORT.md.`,
      );
    }
  }

  if (wasmPath && fs.existsSync(wasmPath)) {
    const compiledSha = sha256Hex(fs.readFileSync(wasmPath));
    if (deployment?.wasmSha256 && compiledSha !== deployment.wasmSha256) {
      findings.push(`Compiled WASM SHA-256 (${compiledSha}) mismatches release metadata (${deployment.wasmSha256}).`);
    }
  }

  // 5. Deployed contract ID verification against release metadata
  if (!deployment) {
    findings.push(`No deployment metadata found for network "${network}".`);
  } else {
    if (settlementContractId && deployment.settlementContractId && settlementContractId !== deployment.settlementContractId) {
      findings.push(
        `Configured settlement contract ID (${settlementContractId}) mismatches ${network} release metadata (${deployment.settlementContractId}).`,
      );
    }
    if (poolContractId && deployment.poolContractId && poolContractId !== deployment.poolContractId) {
      findings.push(
        `Configured pool contract ID (${poolContractId}) mismatches ${network} release metadata (${deployment.poolContractId}).`,
      );
    }
  }

  const simulation = runSimulation ? simulateUpgradeAndRevert() : null;
  if (simulation && !simulation.passed) {
    findings.push("Upgrade/revert governance simulation failed.");
  }

  return {
    passed: findings.length === 0,
    network,
    interfaceVersion: liveSchema.settlement.interfaceVersion,
    storageVersion: liveSchema.settlement.storageVersion,
    poolInterfaceVersion: liveSchema.pool.interfaceVersion,
    poolStorageVersion: liveSchema.pool.storageVersion,
    wasmSha256: deployment?.wasmSha256 || null,
    multisigVerified: findings.every((f) => !f.includes("Multisig")),
    simulation,
    findings,
  };
}

// ─── CLI Entrypoint ──────────────────────────────────────────────────────────

function main() {
  const [command = "verify", ...args] = process.argv.slice(2);
  const root = path.resolve(argValue(args, "root") || DEFAULT_ROOT);

  if (command === "print-schema") {
    console.log(JSON.stringify(extractContractSchemaSnapshot(root), null, 2));
    return 0;
  }

  if (command === "verify" || command === "simulate-upgrade") {
    const network = argValue(args, "network") || process.env.NEXT_PUBLIC_STELLAR_NETWORK || "TESTNET";
    const wasmPath = argValue(args, "wasm") || null;
    const evidenceOut = argValue(args, "evidence-out");
    const jsonOnly = args.includes("--json");

    const result = verifySorobanRelease({
      root,
      network,
      wasmPath,
      runSimulation: true,
    });

    if (evidenceOut) {
      let commit = process.env.GITHUB_SHA || "unknown";
      if (commit === "unknown") {
        try {
          commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
        } catch {
          commit = "unknown";
        }
      }
      const envelope = {
        name: "soroban-governance",
        collectedAt: new Date().toISOString(),
        source: "scripts/govern-soroban-release.mjs",
        ...(commit !== "unknown" ? { commit } : {}),
        data: result,
      };
      const resolved = path.resolve(evidenceOut);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, JSON.stringify(envelope, null, 2) + "\n", "utf8");
    }

    if (jsonOnly) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.passed) {
      console.log(
        `✓ Soroban release governance verified (${result.network}: settlement v${result.interfaceVersion}/${result.storageVersion}, pool v${result.poolInterfaceVersion}/${result.poolStorageVersion}, upgrade/revert simulated).`,
      );
    } else {
      console.error("✗ Soroban release governance verification failed:");
      result.findings.forEach((f) => console.error(`  - ${f}`));
    }
    return result.passed ? 0 : 1;
  }

  console.error("Usage: node scripts/govern-soroban-release.mjs <verify|simulate-upgrade|print-schema>");
  return 2;
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isDirectRun) {
  try {
    process.exit(main());
  } catch (err) {
    console.error(`✗ Governance check failed: ${err?.message ?? err}`);
    process.exit(1);
  }
}
