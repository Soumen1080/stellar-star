/**
 * __tests__/stellar/releaseGovernance.test.ts
 *
 * Soroban release governance test suite (Issue #482):
 *   - Interface (ABI) and storage versioning & breaking-change detection
 *   - Mandatory migration enforcement on breaking ABI/storage changes
 *   - Ed25519 multisig quorum & timelock approval verification
 *   - Isolated upgrade and revert simulation
 *   - Deployed WASM/contract ID verification & blocking unsafe payments on mismatch
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Keypair, nativeToScVal, Address } from "@stellar/stellar-sdk";
import type { Attestation } from "@/lib/settlement/attest";
import {
  computeAbiDigest,
  computeStorageDigest,
  evaluateReleaseCompatibility,
  signReleaseProposal,
  simulateUpgradeAndRevert,
  verifyDeployedContractRelease,
  verifyMultisigAndTimelock,
  type ContractReleaseSpec,
  type GovernancePolicyConfig,
} from "@/lib/stellar/releaseGovernance";
import {
  depositPoolBalance,
  recordNetSettlementOnChain,
  recordPaymentOnChain,
  verifyActiveContractRelease,
} from "@/lib/stellar/contract";
import { sorobanServer } from "@/lib/stellar/soroban";
import { server } from "@/lib/stellar/client";

jest.mock("@/lib/utils/constants", () => {
  const actual = jest.requireActual("@/lib/utils/constants");
  return {
    ...actual,
    CONTRACT_ID: "CBS2BJQ4ZC2ZSAZ5XS47BGC6Q7VTMJA4SE2PVHFXGXAZI5ES6H645WHO",
    SETTLEMENT_ASSET_ID: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  };
});

jest.mock("@/lib/stellar/soroban", () => ({
  sorobanServer: {
    simulateTransaction: jest.fn(),
    sendTransaction: jest.fn(),
    getTransaction: jest.fn(),
  },
}));

jest.mock("@/lib/stellar/client", () => ({
  server: {
    loadAccount: jest.fn(),
  },
}));

jest.mock("@/lib/freighter", () => ({
  signXDR: jest.fn(),
}));

const ROOT = path.resolve(__dirname, "../..");

function makeKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

function baseRelease(overrides: Partial<ContractReleaseSpec> = {}): ContractReleaseSpec {
  return {
    releaseId: "settlex-v2",
    network: "TESTNET",
    contractId: "CBS2BJQ4ZC2ZSAZ5XS47BGC6Q7VTMJA4SE2PVHFXGXAZI5ES6H645WHO",
    poolContractId: "CB3Q76LAK4F7FZZ47ZMSQ5OEBW4I2O4F373K7N6EWW6GEXC5GZ26K7L7",
    settlementAssetId: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    wasmSha256: "d4b8e2194c776fa3528b17cebf33df0175b902eb7483842cbb105e165463f109",
    abi: {
      abiVersion: 2,
      methods: [
        { name: "record_payment", params: ["String", "String", "Address", "Address", "i128", "String", "Attestation"], returnType: "void" },
        { name: "get_version", params: [], returnType: "u32" },
      ],
      errorCodes: { InvalidAmount: 1, AlreadyPaid: 2, VersionMismatch: 9 },
    },
    storage: {
      storageVersion: 2,
      minCompatibleVersion: 2,
      keys: ["Admin", "PoolContract", "Version", "SettlementAsset"],
      structs: {
        PaymentRecord: ["expense_id", "payer", "member", "amount", "tx_hash", "timestamp"],
      },
    },
    ...overrides,
  };
}

describe("Soroban Release Governance (Issue #482)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("computes deterministic ABI and storage digests", () => {
    const rel = baseRelease();
    const reversedMethods = {
      ...rel.abi,
      methods: [...rel.abi.methods].reverse(),
    };
    expect(computeAbiDigest(rel.abi)).toBe(computeAbiDigest(reversedMethods));
    expect(computeStorageDigest(rel.storage)).toBe(
      computeStorageDigest({ ...rel.storage, keys: [...rel.storage.keys].reverse() }),
    );
  });

  it("blocks breaking ABI/storage changes without a migration plan and allows them with an idempotent migration", () => {
    const prev = baseRelease();

    // Breaking ABI change without migration or version bump
    const breakingAbiNoMigration = baseRelease({
      abi: {
        abiVersion: 2,
        methods: [
          { name: "record_payment", params: ["String", "i128"], returnType: "void" },
          { name: "get_version", params: [], returnType: "u32" },
        ],
        errorCodes: { InvalidAmount: 1, AlreadyPaid: 99 },
      },
    });
    const blocked = evaluateReleaseCompatibility(prev, breakingAbiNoMigration);
    expect(blocked.compatible).toBe(false);
    expect(blocked.migrationRequired).toBe(true);
    expect(blocked.errors.join("\n")).toMatch(/Breaking ABI changes require incrementing abiVersion/);
    expect(blocked.errors.join("\n")).toMatch(/without a declared migration plan/);

    // Breaking ABI + storage bump WITH explicit idempotent migration
    const validUpgrade = baseRelease({
      releaseId: "settlex-v3",
      abi: {
        abiVersion: 3,
        methods: [
          { name: "record_payment", params: ["String", "String", "Address", "Address", "i128", "String", "Attestation"], returnType: "void" },
          { name: "get_version", params: [], returnType: "u32" },
          { name: "get_abi_version", params: [], returnType: "u32" },
        ],
        errorCodes: { InvalidAmount: 1, AlreadyPaid: 2, VersionMismatch: 9, UnknownStorageVersion: 15 },
      },
      storage: {
        storageVersion: 3,
        minCompatibleVersion: 2,
        keys: ["Admin", "PoolContract", "Version", "SettlementAsset", "OracleSigners"],
        structs: prev.storage.structs,
      },
      migration: {
        required: true,
        entrypoint: "migrate_storage",
        idempotent: true,
        forwardCompatible: true,
        revertSupported: true,
      },
    });
    const allowed = evaluateReleaseCompatibility(prev, validUpgrade);
    expect(allowed.compatible).toBe(true);
    expect(allowed.errors).toEqual([]);
  });

  it("requires valid M-of-N multisig approvals and elapsed timelock delay", () => {
    const k1 = makeKeyPair();
    const k2 = makeKeyPair();
    const k3 = makeKeyPair();
    const rogue = makeKeyPair();

    const policy: GovernancePolicyConfig = {
      authorizedSigners: [
        { signerId: "contracts-lead", publicKeyPem: k1.publicKeyPem },
        { signerId: "security-lead", publicKeyPem: k2.publicKeyPem },
        { signerId: "release-mgmt", publicKeyPem: k3.publicKeyPem },
      ],
      minThreshold: 2,
      minTimelockSeconds: 3600,
    };

    const release = baseRelease();
    const proposedAt = "2026-11-20T10:00:00.000Z";
    const executableAt = "2026-11-20T11:30:00.000Z";
    const draft = { release, minDelaySeconds: 3600, proposedAt, executableAt };

    const sig1 = signReleaseProposal(draft, "contracts-lead", k1.privateKeyPem, k1.publicKeyPem);
    const sig2 = signReleaseProposal(draft, "security-lead", k2.privateKeyPem, k2.publicKeyPem);
    const rogueSig = signReleaseProposal(draft, "rogue", rogue.privateKeyPem, rogue.publicKeyPem);

    // 1. Before timelock expires -> rejected
    const early = verifyMultisigAndTimelock(
      { ...draft, threshold: 2, approvals: [sig1, sig2] },
      policy,
      new Date("2026-11-20T10:30:00.000Z"),
    );
    expect(early.approved).toBe(false);
    expect(early.timelockSatisfied).toBe(false);

    // 2. Duplicate / unauthorized signer -> rejected
    const badQuorum = verifyMultisigAndTimelock(
      { ...draft, threshold: 2, approvals: [sig1, sig1, rogueSig] },
      policy,
      new Date("2026-11-20T12:00:00.000Z"),
    );
    expect(badQuorum.approved).toBe(false);
    expect(badQuorum.errors.join("\n")).toMatch(/Duplicate multisig approval/);
    expect(badQuorum.errors.join("\n")).toMatch(/not in the authorized governance signer set/);

    // 3. Valid 2-of-3 quorum after timelock -> approved
    const ok = verifyMultisigAndTimelock(
      { ...draft, threshold: 2, approvals: [sig1, sig2] },
      policy,
      new Date("2026-11-20T12:00:00.000Z"),
    );
    expect(ok.approved).toBe(true);
    expect(ok.timelockSatisfied).toBe(true);
    expect(ok.validSigners).toEqual(["contracts-lead", "security-lead"]);
  });

  it("simulates contract upgrade and revert preserving balances and invariants", () => {
    const prev = baseRelease();
    const next = baseRelease({
      releaseId: "settlex-v3",
      abi: { ...prev.abi, abiVersion: 3 },
      storage: { ...prev.storage, storageVersion: 3, minCompatibleVersion: 2 },
      migration: {
        required: true,
        entrypoint: "migrate_storage",
        idempotent: true,
        forwardCompatible: true,
        revertSupported: true,
      },
    });

    const sim = simulateUpgradeAndRevert({
      previous: prev,
      next,
      initialState: {
        storageVersion: 2,
        abiVersion: 2,
        admin: "GADMIN",
        poolContract: prev.poolContractId,
        settlementAsset: prev.settlementAssetId,
        oracleThreshold: 2,
        paymentsCount: 12,
        poolBalances: { GUSER1: 50_000_000n },
        migratedMembers: ["GUSER1"],
      },
    });

    expect(sim.passed).toBe(true);
    expect(sim.upgradeSucceeded).toBe(true);
    expect(sim.revertSucceeded).toBe(true);
    expect(sim.postUpgradeState.storageVersion).toBe(3);
    expect(sim.postUpgradeState.poolBalances.GUSER1).toBe(50_000_000n);
    expect(sim.postRevertState?.storageVersion).toBe(2);

    // Irreversible upgrade blocks revert simulation
    const noRevert = simulateUpgradeAndRevert({
      previous: prev,
      next: { ...next, migration: { ...next.migration!, revertSupported: false } },
      initialState: {
        storageVersion: 2,
        abiVersion: 2,
        admin: "GADMIN",
        poolContract: prev.poolContractId,
        settlementAsset: prev.settlementAssetId,
        oracleThreshold: 2,
        paymentsCount: 12,
        poolBalances: { GUSER1: 50_000_000n },
        migratedMembers: ["GUSER1"],
      },
    });
    expect(noRevert.passed).toBe(false);
    expect(noRevert.revertSucceeded).toBe(false);
  });

  it("blocks unsafe payments when deployed contract ID, WASM digest, or ABI/storage versions mismatch", async () => {
    const member = Keypair.random().publicKey();
    const payer = Keypair.random().publicKey();
    const assetId = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
    const attestation: Attestation = {
      claim: {
        contractId: "CBS2BJQ4ZC2ZSAZ5XS47BGC6Q7VTMJA4SE2PVHFXGXAZI5ES6H645WHO",
        tripId: "trip-1",
        expenseId: "exp-1",
        payer,
        member,
        amountStroops: "10000000",
        txHash: "abc123",
        asset: assetId,
        nonce: "01".repeat(32),
        expiresAt: Math.floor(Date.now() / 1000) + 300,
      },
      signatures: [{ signer: Keypair.random().publicKey(), signature: "ab".repeat(64) }],
    };

    // 1. WASM digest mismatch blocks recordPaymentOnChain before any network/signing call
    const payRes = await recordPaymentOnChain({
      memberPublicKey: member,
      tripId: "trip-1",
      expenseId: "exp-1",
      payerPublicKey: payer,
      amountXlm: "1",
      txHash: "abc123",
      attestation,
      releaseGuard: {
        expected: {
          contractId: "CBS2BJQ4ZC2ZSAZ5XS47BGC6Q7VTMJA4SE2PVHFXGXAZI5ES6H645WHO",
          wasmSha256: "d4b8e2194c776fa3528b17cebf33df0175b902eb7483842cbb105e165463f109",
          abiVersion: 3,
          storageVersion: 3,
        },
        observed: {
          wasmSha256: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
          abiVersion: 3,
          storageVersion: 2,
        },
      },
    });
    expect(payRes.success).toBe(false);
    expect(payRes.error).toMatch(/WASM_SHA256_MISMATCH/);
    expect(payRes.error).toMatch(/MIGRATION_REQUIRED/);
    expect(sorobanServer.simulateTransaction).not.toHaveBeenCalled();

    // 2. Contract ID mismatch blocks recordNetSettlementOnChain
    const netRes = await recordNetSettlementOnChain({
      memberPublicKey: member,
      tripId: "trip-1",
      payerPublicKey: payer,
      txHash: "abc123",
      debts: [{ expenseId: "exp-1", amountXlm: "1", attestation }],
      releaseGuard: {
        expected: {
          contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        },
      },
    });
    expect(netRes.success).toBe(false);
    expect(netRes.error).toMatch(/CONTRACT_ID_MISMATCH/);
    expect(sorobanServer.simulateTransaction).not.toHaveBeenCalled();

    // 3. Asset mismatch blocks depositPoolBalance
    const depRes = await depositPoolBalance(member, "1", undefined, assetId, {
      expected: {
        settlementAssetId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
      },
    });
    expect(depRes.success).toBe(false);
    expect(depRes.error).toMatch(/SETTLEMENT_ASSET_MISMATCH/);
    expect(sorobanServer.simulateTransaction).not.toHaveBeenCalled();
  });

  it("queries active contract metadata via verifyActiveContractRelease and detects mismatches", async () => {
    const { StrKey } = await import("@stellar/stellar-sdk");
    const caller = Keypair.random().publicKey();
    const poolId = StrKey.encodeContract(Buffer.alloc(32, 1));
    const assetId = StrKey.encodeContract(Buffer.alloc(32, 2));

    const simSuccess = (retval: ReturnType<typeof nativeToScVal>) => ({
      id: "sim-gov-1",
      latestLedger: 100,
      events: [],
      results: [],
      transactionData: "",
      minResourceFee: "0",
      cost: { cpuInsns: "0", memBytes: "0" },
      result: { auth: [], retval },
    });

    const fetchSpy = jest.spyOn(global, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/fee_stats")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ fee_charged: { p50: "100", mode: "100" }, last_ledger_base_fee: "100" }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ sequence: "10" }),
      } as Response;
    });

    try {
      jest.mocked(server.loadAccount).mockResolvedValue({ sequenceNumber: () => "10" } as never);
      jest.mocked(sorobanServer.simulateTransaction).mockImplementation(async (tx: unknown) => {
        const rawXdr = Buffer.from((tx as { toXDR: () => string }).toXDR(), "base64");
        if (rawXdr.includes("get_abi_version") || rawXdr.includes("get_version")) {
          return simSuccess(nativeToScVal(3, { type: "u32" })) as never;
        }
        if (rawXdr.includes("get_pool_contract")) {
          return simSuccess(new Address(poolId).toScVal()) as never;
        }
        return simSuccess(new Address(assetId).toScVal()) as never;
      });

      const ok = await verifyActiveContractRelease(
        caller,
        {
          contractId: "CBS2BJQ4ZC2ZSAZ5XS47BGC6Q7VTMJA4SE2PVHFXGXAZI5ES6H645WHO",
          poolContractId: poolId,
          settlementAssetId: assetId,
          abiVersion: 3,
          storageVersion: 3,
          wasmSha256: "d4b8e2194c776fa3528b17cebf33df0175b902eb7483842cbb105e165463f109",
        },
        "d4b8e2194c776fa3528b17cebf33df0175b902eb7483842cbb105e165463f109",
      );
      expect(ok.safe).toBe(true);
      expect(ok.mismatches).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }

    const mismatch = verifyDeployedContractRelease(
      {
        contractId: "CBS2BJQ4ZC2ZSAZ5XS47BGC6Q7VTMJA4SE2PVHFXGXAZI5ES6H645WHO",
        poolContractId: poolId,
        settlementAssetId: assetId,
        abiVersion: 2,
        storageVersion: 3,
        wasmSha256: "0".repeat(64),
      },
      {
        contractId: "CBS2BJQ4ZC2ZSAZ5XS47BGC6Q7VTMJA4SE2PVHFXGXAZI5ES6H645WHO",
        abiVersion: 3,
        storageVersion: 3,
        wasmSha256: "d4b8e2194c776fa3528b17cebf33df0175b902eb7483842cbb105e165463f109",
      },
    );
    expect(mismatch.safe).toBe(false);
    expect(mismatch.mismatches.map((m) => m.code)).toEqual([
      "WASM_SHA256_MISMATCH",
      "ABI_VERSION_MISMATCH",
    ]);
  });

  it("runs scripts/govern-soroban-release.ts CLI cleanly against release/soroban-releases.json", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-star-gov-cli-"));
    const evPath = path.join(tmpDir, "soroban-governance.json");
    try {
      execFileSync(
        "npx",
        [
          "tsx",
          path.join(ROOT, "scripts/govern-soroban-release.ts"),
          "--network",
          "TESTNET",
          "--evidence-out",
          evPath,
        ],
        { cwd: ROOT, stdio: "pipe" },
      );

      const ev = JSON.parse(fs.readFileSync(evPath, "utf8"));
      expect(ev.name).toBe("soroban-governance");
      expect(ev.data.passed).toBe(true);
      expect(ev.data.abiVersion).toBe(3);
      expect(ev.data.storageVersion).toBe(3);
      expect(ev.data.upgradeRevertSimulated).toBe(true);
      expect(ev.data.timelockSatisfied).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
