/**
 * lib/stellar/releaseGovernance.ts
 *
 * Soroban Release Governance & Runtime Compatibility Gate (Issue #482).
 *
 * Enforces:
 *   1. Interface (ABI) and storage layout versioning & breaking-change detection
 *      (breaking ABI/storage changes require an explicit, simulated migration).
 *   2. Cryptographic M-of-N multisig + timelock approval verification for releases.
 *   3. Isolated upgrade & revert simulation verifying zero balance/state loss.
 *   4. Deployed WASM SHA-256, contract ID, pool ID, and version verification
 *      against release metadata, blocking unsafe payments on any mismatch.
 */

import crypto from "node:crypto";
import { canonicalJson, sha256 } from "@/lib/release/scorecard";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ContractAbiMethod {
  name: string;
  params: string[];
  returnType: string;
}

export interface ContractAbiSpec {
  abiVersion: number;
  methods: ContractAbiMethod[];
  errorCodes: Record<string, number>;
}

export interface StorageLayoutSpec {
  storageVersion: number;
  minCompatibleVersion: number;
  keys: string[];
  structs: Record<string, string[]>;
}

export interface MigrationPlan {
  required: boolean;
  entrypoint: string;
  idempotent: boolean;
  forwardCompatible: boolean;
  revertSupported: boolean;
  revertProcedure?: string;
}

export interface ContractReleaseSpec {
  releaseId: string;
  network: "TESTNET" | "PUBLIC";
  contractId: string;
  poolContractId: string;
  settlementAssetId: string;
  wasmSha256: string;
  abi: ContractAbiSpec;
  storage: StorageLayoutSpec;
  migration?: MigrationPlan;
}

export interface MultisigApproval {
  signerId: string;
  publicKeyPem: string;
  signature: string;
  signedAt: string;
}

export interface GovernanceProposal {
  release: ContractReleaseSpec;
  proposedAt: string;
  minDelaySeconds: number;
  executableAt: string;
  expiresAt?: string;
  threshold: number;
  approvals: MultisigApproval[];
}

export interface GovernancePolicyConfig {
  authorizedSigners: Array<{ signerId: string; publicKeyPem: string }>;
  minThreshold: number;
  minTimelockSeconds: number;
}

export interface CompatibilityReport {
  compatible: boolean;
  breakingAbiChanges: string[];
  breakingStorageChanges: string[];
  migrationRequired: boolean;
  errors: string[];
}

export interface GovernanceApprovalReport {
  approved: boolean;
  validSigners: string[];
  timelockSatisfied: boolean;
  errors: string[];
}

export interface SimulatedLedgerState {
  storageVersion: number;
  abiVersion: number;
  admin: string;
  poolContract: string;
  settlementAsset: string;
  oracleThreshold: number;
  paymentsCount: number;
  poolBalances: Record<string, bigint>;
  migratedMembers: string[];
}

export interface UpgradeRevertSimulationResult {
  passed: boolean;
  upgradeSucceeded: boolean;
  revertSucceeded: boolean;
  postUpgradeState: SimulatedLedgerState;
  postRevertState: SimulatedLedgerState | null;
  errors: string[];
}

export interface DeployedReleaseExpectation {
  contractId?: string;
  poolContractId?: string;
  settlementAssetId?: string;
  wasmSha256?: string;
  abiVersion?: number;
  storageVersion?: number;
  minCompatibleStorageVersion?: number;
}

export interface ObservedContractState {
  contractId: string;
  poolContractId?: string;
  settlementAssetId?: string;
  wasmSha256?: string;
  abiVersion?: number;
  storageVersion?: number;
}

export interface ReleaseMismatch {
  code:
    | "CONTRACT_ID_MISMATCH"
    | "POOL_CONTRACT_ID_MISMATCH"
    | "SETTLEMENT_ASSET_MISMATCH"
    | "WASM_SHA256_MISMATCH"
    | "ABI_VERSION_MISMATCH"
    | "STORAGE_VERSION_MISMATCH"
    | "MIGRATION_REQUIRED";
  field: string;
  expected: string;
  actual: string;
  message: string;
}

export interface ReleaseVerificationResult {
  safe: boolean;
  mismatches: ReleaseMismatch[];
  error?: string;
}

export class ContractReleaseMismatchError extends Error {
  readonly mismatches: ReleaseMismatch[];
  constructor(mismatches: ReleaseMismatch[]) {
    super(
      `Unsafe Soroban contract release mismatch detected (${mismatches.map((m) => m.code).join(", ")}): ${mismatches.map((m) => m.message).join("; ")}`,
    );
    this.name = "ContractReleaseMismatchError";
    this.mismatches = mismatches;
  }
}

// ─── Digests ─────────────────────────────────────────────────────────────────

export function computeAbiDigest(abi: ContractAbiSpec): string {
  const sortedMethods = [...abi.methods]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((m) => ({ name: m.name, params: m.params, returnType: m.returnType }));
  const sortedErrors = Object.keys(abi.errorCodes)
    .sort()
    .reduce<Record<string, number>>((acc, k) => {
      acc[k] = abi.errorCodes[k];
      return acc;
    }, {});

  return sha256(
    canonicalJson({
      abiVersion: abi.abiVersion,
      methods: sortedMethods,
      errorCodes: sortedErrors,
    }),
  );
}

export function computeStorageDigest(storage: StorageLayoutSpec): string {
  const sortedStructs = Object.keys(storage.structs)
    .sort()
    .reduce<Record<string, string[]>>((acc, k) => {
      acc[k] = storage.structs[k];
      return acc;
    }, {});

  return sha256(
    canonicalJson({
      storageVersion: storage.storageVersion,
      minCompatibleVersion: storage.minCompatibleVersion,
      keys: [...storage.keys].sort(),
      structs: sortedStructs,
    }),
  );
}

export function computeReleaseProposalDigest(proposal: {
  release: ContractReleaseSpec;
  proposedAt: string;
  minDelaySeconds: number;
  executableAt: string;
}): string {
  return sha256(
    canonicalJson({
      releaseId: proposal.release.releaseId,
      network: proposal.release.network,
      contractId: proposal.release.contractId,
      poolContractId: proposal.release.poolContractId,
      settlementAssetId: proposal.release.settlementAssetId,
      wasmSha256: proposal.release.wasmSha256,
      abiDigest: computeAbiDigest(proposal.release.abi),
      storageDigest: computeStorageDigest(proposal.release.storage),
      proposedAt: proposal.proposedAt,
      minDelaySeconds: proposal.minDelaySeconds,
      executableAt: proposal.executableAt,
    }),
  );
}

export function signReleaseProposal(
  proposal: {
    release: ContractReleaseSpec;
    proposedAt: string;
    minDelaySeconds: number;
    executableAt: string;
  },
  signerId: string,
  privateKeyPem: string,
  publicKeyPem?: string,
  signedAt = new Date(),
): MultisigApproval {
  const digest = computeReleaseProposalDigest(proposal);
  const resolvedPub =
    publicKeyPem ??
    crypto.createPublicKey(privateKeyPem).export({ type: "spki", format: "pem" }).toString();
  const signature = crypto.sign(null, Buffer.from(digest, "utf8"), privateKeyPem).toString("base64");
  return {
    signerId,
    publicKeyPem: resolvedPub,
    signature,
    signedAt: signedAt.toISOString(),
  };
}

// ─── 1. Breaking ABI & Storage Compatibility Check ───────────────────────────

export function evaluateReleaseCompatibility(
  previous: ContractReleaseSpec,
  next: ContractReleaseSpec,
): CompatibilityReport {
  const breakingAbiChanges: string[] = [];
  const breakingStorageChanges: string[] = [];
  const errors: string[] = [];

  if (next.abi.abiVersion < previous.abi.abiVersion) {
    breakingAbiChanges.push(
      `ABI version regressed from v${previous.abi.abiVersion} to v${next.abi.abiVersion}.`,
    );
  }

  const nextMethods = new Map(next.abi.methods.map((m) => [m.name, m]));
  for (const prevMethod of previous.abi.methods) {
    const candidate = nextMethods.get(prevMethod.name);
    if (!candidate) {
      breakingAbiChanges.push(`ABI method '${prevMethod.name}' was removed.`);
      continue;
    }
    if (
      JSON.stringify(candidate.params) !== JSON.stringify(prevMethod.params) ||
      candidate.returnType !== prevMethod.returnType
    ) {
      breakingAbiChanges.push(
        `ABI signature changed for '${prevMethod.name}': (${prevMethod.params.join(",")})->${prevMethod.returnType} vs (${candidate.params.join(",")})->${candidate.returnType}.`,
      );
    }
  }

  for (const [errName, code] of Object.entries(previous.abi.errorCodes)) {
    if (next.abi.errorCodes[errName] === undefined) {
      breakingAbiChanges.push(`Contract error code '${errName}' (#${code}) was removed.`);
    } else if (next.abi.errorCodes[errName] !== code) {
      breakingAbiChanges.push(
        `Contract error code '${errName}' renumbered from #${code} to #${next.abi.errorCodes[errName]}.`,
      );
    }
  }

  if (next.storage.storageVersion < previous.storage.storageVersion) {
    breakingStorageChanges.push(
      `Storage version regressed from v${previous.storage.storageVersion} to v${next.storage.storageVersion}.`,
    );
  } else if (next.storage.storageVersion > previous.storage.storageVersion) {
    breakingStorageChanges.push(
      `Storage schema bumped from v${previous.storage.storageVersion} to v${next.storage.storageVersion}.`,
    );
  }

  const nextKeys = new Set(next.storage.keys);
  for (const key of previous.storage.keys) {
    if (!nextKeys.has(key)) {
      breakingStorageChanges.push(`Storage DataKey '${key}' was removed or renamed.`);
    }
  }

  for (const [structName, prevFields] of Object.entries(previous.storage.structs)) {
    const nextFields = next.storage.structs[structName];
    if (!nextFields) {
      breakingStorageChanges.push(`Contract struct '${structName}' was removed.`);
      continue;
    }
    for (const field of prevFields) {
      if (!nextFields.includes(field)) {
        breakingStorageChanges.push(`Contract struct '${structName}' removed or renamed field '${field}'.`);
      }
    }
  }

  const hasBreakingChange = breakingAbiChanges.length > 0 || breakingStorageChanges.length > 0;
  const migrationRequired = hasBreakingChange;

  if (breakingAbiChanges.length > 0 && next.abi.abiVersion <= previous.abi.abiVersion) {
    errors.push("Breaking ABI changes require incrementing abiVersion.");
  }
  if (
    breakingStorageChanges.some((c) => !c.startsWith("Storage schema bumped")) &&
    next.storage.storageVersion <= previous.storage.storageVersion
  ) {
    errors.push("Breaking storage layout changes require incrementing storageVersion.");
  }

  if (migrationRequired) {
    if (!next.migration || !next.migration.required || !next.migration.entrypoint.trim()) {
      errors.push(
        "Breaking ABI/storage change detected without a declared migration plan (migration.required + migration.entrypoint).",
      );
    } else if (!next.migration.idempotent) {
      errors.push("Declared contract storage migration must be idempotent.");
    }
  }

  return {
    compatible: errors.length === 0,
    breakingAbiChanges,
    breakingStorageChanges,
    migrationRequired,
    errors,
  };
}

// ─── 2. Multisig & Timelock Governance Verification ──────────────────────────

export function verifyMultisigAndTimelock(
  proposal: GovernanceProposal,
  policy: GovernancePolicyConfig,
  now = new Date(),
): GovernanceApprovalReport {
  const errors: string[] = [];
  const validSigners: string[] = [];
  const seenSigners = new Set<string>();

  const signerLookup = new Map(
    policy.authorizedSigners.map((s) => [s.signerId, s.publicKeyPem.trim()]),
  );

  const effectiveThreshold = Math.max(proposal.threshold, policy.minThreshold);
  const digest = computeReleaseProposalDigest(proposal);

  for (const approval of proposal.approvals) {
    if (seenSigners.has(approval.signerId)) {
      errors.push(`Duplicate multisig approval from signer '${approval.signerId}'.`);
      continue;
    }
    seenSigners.add(approval.signerId);

    const expectedPub = signerLookup.get(approval.signerId);
    if (!expectedPub) {
      errors.push(`Signer '${approval.signerId}' is not in the authorized governance signer set.`);
      continue;
    }
    if (expectedPub !== approval.publicKeyPem.trim()) {
      errors.push(`Public key mismatch for governance signer '${approval.signerId}'.`);
      continue;
    }

    try {
      const ok = crypto.verify(
        null,
        Buffer.from(digest, "utf8"),
        expectedPub,
        Buffer.from(approval.signature, "base64"),
      );
      if (!ok) {
        errors.push(`Invalid Ed25519 signature from governance signer '${approval.signerId}'.`);
      } else {
        validSigners.push(approval.signerId);
      }
    } catch {
      errors.push(`Malformed signature from governance signer '${approval.signerId}'.`);
    }
  }

  if (validSigners.length < effectiveThreshold) {
    errors.push(
      `Insufficient multisig approvals: ${validSigners.length} valid, ${effectiveThreshold} required.`,
    );
  }

  // Timelock checks
  let timelockSatisfied = true;
  const proposedMs = Date.parse(proposal.proposedAt);
  const executableMs = Date.parse(proposal.executableAt);
  const nowMs = now.getTime();

  if (!Number.isFinite(proposedMs) || !Number.isFinite(executableMs)) {
    timelockSatisfied = false;
    errors.push("Timelock timestamps (proposedAt / executableAt) must be valid ISO dates.");
  } else {
    if (proposal.minDelaySeconds < policy.minTimelockSeconds) {
      timelockSatisfied = false;
      errors.push(
        `Timelock delay ${proposal.minDelaySeconds}s is below policy minimum ${policy.minTimelockSeconds}s.`,
      );
    }
    if (executableMs - proposedMs < proposal.minDelaySeconds * 1000) {
      timelockSatisfied = false;
      errors.push("executableAt violates the configured timelock minDelaySeconds window.");
    }
    if (nowMs < executableMs) {
      timelockSatisfied = false;
      errors.push(`Timelock has not elapsed yet (executable at ${proposal.executableAt}).`);
    }
    if (proposal.expiresAt) {
      const expiresMs = Date.parse(proposal.expiresAt);
      if (Number.isFinite(expiresMs) && nowMs > expiresMs) {
        timelockSatisfied = false;
        errors.push(`Governance proposal expired at ${proposal.expiresAt}.`);
      }
    }
  }

  return {
    approved: errors.length === 0,
    validSigners,
    timelockSatisfied,
    errors,
  };
}

// ─── 3. Upgrade & Revert Simulation ──────────────────────────────────────────

export function simulateUpgradeAndRevert(input: {
  previous: ContractReleaseSpec;
  next: ContractReleaseSpec;
  initialState: SimulatedLedgerState;
}): UpgradeRevertSimulationResult {
  const errors: string[] = [];
  const { previous, next, initialState } = input;

  const compat = evaluateReleaseCompatibility(previous, next);
  if (!compat.compatible) {
    errors.push(...compat.errors);
  }

  // Clone initial state for isolated simulation
  const upgraded: SimulatedLedgerState = {
    ...initialState,
    poolBalances: { ...initialState.poolBalances },
    migratedMembers: [...initialState.migratedMembers],
  };

  let upgradeSucceeded = false;
  if (upgraded.storageVersion > next.storage.storageVersion) {
    errors.push(
      `UnknownStorageVersion: on-chain storage v${upgraded.storageVersion} is newer than release v${next.storage.storageVersion}.`,
    );
  } else if (upgraded.storageVersion < next.storage.minCompatibleVersion) {
    errors.push(
      `VersionMismatch: on-chain storage v${upgraded.storageVersion} is below minCompatibleVersion v${next.storage.minCompatibleVersion}.`,
    );
  } else if (compat.compatible) {
    // Apply simulated migration when upgrading storage version
    if (upgraded.storageVersion < next.storage.storageVersion) {
      if (!next.migration?.required) {
        errors.push("Upgrade skipped required storage migration.");
      } else {
        upgraded.storageVersion = next.storage.storageVersion;
      }
    }
    upgraded.abiVersion = next.abi.abiVersion;
    upgradeSucceeded = errors.length === 0;
  }

  // Verify zero data loss across balances & configuration after upgrade
  if (upgradeSucceeded) {
    for (const [acct, bal] of Object.entries(initialState.poolBalances)) {
      if (upgraded.poolBalances[acct] !== bal) {
        errors.push(`Balance mismatch for ${acct} during upgrade simulation.`);
        upgradeSucceeded = false;
      }
    }
    if (
      upgraded.paymentsCount !== initialState.paymentsCount ||
      upgraded.settlementAsset !== initialState.settlementAsset
    ) {
      errors.push("Settlement invariants diverged during upgrade simulation.");
      upgradeSucceeded = false;
    }
  }

  // Simulate revert to previous release
  let revertSucceeded = false;
  let postRevertState: SimulatedLedgerState | null = null;

  if (upgradeSucceeded) {
    const canRevertStorage =
      upgraded.storageVersion === previous.storage.storageVersion ||
      (Boolean(next.migration?.revertSupported) &&
        upgraded.storageVersion >= previous.storage.minCompatibleVersion);

    if (!canRevertStorage) {
      errors.push(
        `Revert simulation failed: release v${next.storage.storageVersion} cannot safely revert to v${previous.storage.storageVersion} without migration.revertSupported.`,
      );
    } else {
      postRevertState = {
        ...upgraded,
        poolBalances: { ...upgraded.poolBalances },
        migratedMembers: [...upgraded.migratedMembers],
        storageVersion: previous.storage.storageVersion,
        abiVersion: previous.abi.abiVersion,
      };
      revertSucceeded = true;
    }
  }

  return {
    passed: upgradeSucceeded && revertSucceeded && errors.length === 0,
    upgradeSucceeded,
    revertSucceeded,
    postUpgradeState: upgraded,
    postRevertState,
    errors,
  };
}

// ─── 4. Deployed WASM / Contract ID Verification & Payment Gate ──────────────

export function verifyDeployedContractRelease(
  observed: ObservedContractState,
  expected: DeployedReleaseExpectation,
): ReleaseVerificationResult {
  const mismatches: ReleaseMismatch[] = [];

  if (expected.contractId && observed.contractId !== expected.contractId) {
    mismatches.push({
      code: "CONTRACT_ID_MISMATCH",
      field: "contractId",
      expected: expected.contractId,
      actual: observed.contractId,
      message: `Active contract ID '${observed.contractId}' does not match release metadata '${expected.contractId}'.`,
    });
  }

  if (
    expected.poolContractId &&
    observed.poolContractId &&
    observed.poolContractId !== expected.poolContractId
  ) {
    mismatches.push({
      code: "POOL_CONTRACT_ID_MISMATCH",
      field: "poolContractId",
      expected: expected.poolContractId,
      actual: observed.poolContractId,
      message: `Pool contract ID '${observed.poolContractId}' does not match release metadata '${expected.poolContractId}'.`,
    });
  }

  if (
    expected.settlementAssetId &&
    observed.settlementAssetId &&
    observed.settlementAssetId !== expected.settlementAssetId
  ) {
    mismatches.push({
      code: "SETTLEMENT_ASSET_MISMATCH",
      field: "settlementAssetId",
      expected: expected.settlementAssetId,
      actual: observed.settlementAssetId,
      message: `Settlement asset '${observed.settlementAssetId}' does not match release metadata '${expected.settlementAssetId}'.`,
    });
  }

  if (expected.wasmSha256) {
    if (!observed.wasmSha256) {
      mismatches.push({
        code: "WASM_SHA256_MISMATCH",
        field: "wasmSha256",
        expected: expected.wasmSha256,
        actual: "missing",
        message: `Deployed WASM digest is missing; expected '${expected.wasmSha256}'.`,
      });
    } else if (observed.wasmSha256.toLowerCase() !== expected.wasmSha256.toLowerCase()) {
      mismatches.push({
        code: "WASM_SHA256_MISMATCH",
        field: "wasmSha256",
        expected: expected.wasmSha256,
        actual: observed.wasmSha256,
        message: `Deployed WASM SHA-256 '${observed.wasmSha256}' does not match release metadata '${expected.wasmSha256}'.`,
      });
    }
  }

  if (expected.abiVersion !== undefined && observed.abiVersion !== undefined) {
    if (observed.abiVersion !== expected.abiVersion) {
      mismatches.push({
        code: "ABI_VERSION_MISMATCH",
        field: "abiVersion",
        expected: String(expected.abiVersion),
        actual: String(observed.abiVersion),
        message: `Contract ABI v${observed.abiVersion} does not match expected ABI v${expected.abiVersion}.`,
      });
    }
  }

  if (expected.storageVersion !== undefined && observed.storageVersion !== undefined) {
    if (observed.storageVersion < expected.storageVersion) {
      mismatches.push({
        code: "MIGRATION_REQUIRED",
        field: "storageVersion",
        expected: String(expected.storageVersion),
        actual: String(observed.storageVersion),
        message: `Contract storage is at v${observed.storageVersion} and requires migration to v${expected.storageVersion} before payments can execute.`,
      });
    } else if (observed.storageVersion > expected.storageVersion) {
      mismatches.push({
        code: "STORAGE_VERSION_MISMATCH",
        field: "storageVersion",
        expected: String(expected.storageVersion),
        actual: String(observed.storageVersion),
        message: `Contract storage v${observed.storageVersion} is newer than expected v${expected.storageVersion}.`,
      });
    }
  }

  if (mismatches.length > 0) {
    return {
      safe: false,
      mismatches,
      error: mismatches.map((m) => m.message).join(" "),
    };
  }

  return { safe: true, mismatches: [] };
}

export function assertSafeContractRelease(
  observed: ObservedContractState,
  expected: DeployedReleaseExpectation,
): void {
  const result = verifyDeployedContractRelease(observed, expected);
  if (!result.safe) {
    throw new ContractReleaseMismatchError(result.mismatches);
  }
}
