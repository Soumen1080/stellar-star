/**
 * __tests__/database/fullRecoveryDrill.test.ts
 *
 * Full-stack isolated recovery drill verification suite (Issue #480):
 *   - Encrypted DB archive + AAD-bound object payload verification
 *   - Point-in-time DB restore (PITR) in isolation (excluding post-target WAL mutations)
 *   - Object inventory restore with SHA-256 checksum & crypto-erasure handling
 *   - Transactional outbox & reconciliation queue lease recovery & deduplication
 *   - Tamper-evident privileged audit hash-chain & Merkle anchor verification
 *   - RPO / RTO threshold measurement and cross-entity reconciliation
 *   - CLI execution of scripts/recovery-drill.mjs with --evidence-out
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildFullRecoveryDataset,
  decryptBackupEnvelope,
  encryptBackupEnvelope,
  executeFullRecoveryDrill,
  performIsolatedPitrRestore,
  reconcileSampledEntities,
  recoverIsolatedOutboxAndJobs,
  restoreIsolatedObjectInventory,
  verifyRecoveredAuditLedger,
} from "@/lib/recovery/drill";

describe("Full-Stack Isolated Recovery Drill (Issue #480)", () => {
  const ROOT = path.resolve(__dirname, "../..");

  it("executes full isolated recovery drill, measures RPO/RTO, and reconciles trips, receipts, audits, and jobs", () => {
    const dataset = buildFullRecoveryDataset();
    const report = executeFullRecoveryDrill(dataset);

    expect(report.passed).toBe(true);
    expect(report.isolated).toBe(true);
    expect(report.tamperDetected).toBe(true);
    expect(report.wrongKeyRejected).toBe(true);
    expect(report.rpoSeconds).toBe(15);
    expect(report.onChainRpoSeconds).toBe(0);
    expect(report.rtoMs).toBeGreaterThanOrEqual(0);
    expect(report.rtoMs).toBeLessThanOrEqual(report.maxRtoMs);

    expect(report.pitr.replayedWalCount).toBe(7);
    expect(report.pitr.discardedPostTargetWalCount).toBe(1);
    expect(report.objectInventory.restoredObjects).toBe(2);
    expect(report.objectInventory.tamperRejected).toBe(true);
    expect(report.objectInventory.aadMismatchRejected).toBe(true);
    expect(report.outboxRecovery.outboxRecoveredFromExpiredLease).toBe(1);
    expect(report.outboxRecovery.outboxDelivered).toBe(2);
    expect(report.outboxRecovery.outboxDeduplicated).toBeGreaterThanOrEqual(1);
    expect(report.outboxRecovery.reconciliationJobsRecoveredFromExpiredLease).toBe(1);
    expect(report.outboxRecovery.reconciliationJobsCompleted).toBe(1);
    expect(report.auditChain.valid).toBe(true);
    expect(report.auditChain.entriesChecked).toBe(2);
    expect(report.auditChain.anchorsChecked).toBe(1);

    expect(report.reconciliation).toEqual({
      allReconciled: true,
      trips: { expected: 1, recovered: 1, reconciled: true },
      receipts: { expected: 2, recovered: 2, reconciled: true },
      audits: { expected: 2, recovered: 2, reconciled: true },
      jobs: { expected: 3, recovered: 3, reconciled: true },
    });
  });

  it("enforces PITR boundary and discards post-target mutations in isolation without mutating source dataset", () => {
    const dataset = buildFullRecoveryDataset();
    const originalWalLength = dataset.walRecords.length;
    const { db, summary } = performIsolatedPitrRestore(dataset);

    expect(summary.discardedPostTargetWalCount).toBe(1);
    expect(db.trips).toHaveLength(1);
    expect(db.expenses).toHaveLength(2);
    expect(dataset.baseSnapshot.expenses).toHaveLength(1);
    expect(dataset.walRecords).toHaveLength(originalWalLength);
  });

  it("rejects missing object blobs or corrupted ciphertext during object inventory restore", () => {
    const dataset = buildFullRecoveryDataset();
    const { db } = performIsolatedPitrRestore(dataset);

    expect(() => restoreIsolatedObjectInventory(db, dataset.objectBlobs.slice(0, 1))).toThrow(
      /Missing object blob/,
    );

    const raw = Buffer.from(dataset.objectBlobs[0].ciphertextBase64, "base64");
    raw[0] ^= 0xff;
    const tamperedBlobs = dataset.objectBlobs.map((b, idx) =>
      idx === 0 ? { ...b, ciphertextBase64: raw.toString("base64") } : b,
    );
    expect(() => restoreIsolatedObjectInventory(db, tamperedBlobs)).toThrow(/Ciphertext SHA-256 mismatch/);
  });

  it("detects broken audit hash chain or Merkle anchor mismatch after restore", () => {
    const dataset = buildFullRecoveryDataset();
    const { db } = performIsolatedPitrRestore(dataset);

    const brokenChainDb = structuredClone(db);
    brokenChainDb.privileged_audit_log[1].prevEntryHash = "f".repeat(64);
    expect(() => verifyRecoveredAuditLedger(brokenChainDb)).toThrow(/Audit chain broken/);

    const brokenAnchorDb = structuredClone(db);
    brokenAnchorDb.audit_integrity_anchors[0].merkleRoot = "a".repeat(64);
    expect(() => verifyRecoveredAuditLedger(brokenAnchorDb)).toThrow(/Merkle root mismatch/);
  });

  it("rejects encrypted backup tampering and wrong passkeys, and fails reconciliation if receipt is missing", () => {
    const dataset = buildFullRecoveryDataset();
    const envelope = encryptBackupEnvelope(dataset, "drill-key-123");
    const decrypted = decryptBackupEnvelope<typeof dataset>(envelope, "drill-key-123");
    expect(decrypted.expectedPostPitrCounts.trips).toBe(1);
    expect(() => decryptBackupEnvelope(envelope, "wrong-key")).toThrow();

    const { db } = performIsolatedPitrRestore(dataset);
    const { restoredBlobs } = restoreIsolatedObjectInventory(db, dataset.objectBlobs);
    recoverIsolatedOutboxAndJobs(db, new Date(Date.parse(dataset.targetRecoveryTime) + 5_000));
    restoredBlobs.delete(db.expense_receipts[0].storage_path);
    const recon = reconcileSampledEntities(db, restoredBlobs, dataset.expectedPostPitrCounts);
    expect(recon.receipts.reconciled).toBe(false);
    expect(recon.allReconciled).toBe(false);
  });

  it("runs scripts/recovery-drill.mjs CLI and emits BAK-01 + RPO/RTO/reconciliation evidence", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-star-drill-cli-"));
    const evidencePath = path.join(tmpDir, "restore-drill.json");
    try {
      execFileSync(
        process.execPath,
        [path.join(ROOT, "scripts/recovery-drill.mjs"), "--evidence-out", evidencePath],
        { cwd: ROOT, stdio: "pipe" },
      );
      const envelope = JSON.parse(fs.readFileSync(evidencePath, "utf8"));
      expect(envelope.name).toBe("restore-drill");
      expect(envelope.source).toBe("scripts/recovery-drill.mjs");
      expect(envelope.data.passed).toBe(true);
      expect(envelope.data.isolated).toBe(true);
      expect(envelope.data.tamperDetected).toBe(true);
      expect(typeof envelope.data.rtoMs).toBe("number");
      expect(envelope.data.rpoSeconds).toBeLessThanOrEqual(300);
      expect(envelope.data.reconciliation.allReconciled).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
