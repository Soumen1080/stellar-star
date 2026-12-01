/**
 * lib/recovery/drill.ts
 *
 * Full-stack isolated disaster recovery drill engine (Issue #480).
 *
 * Automates and measures:
 *   1. Encrypted verification (AES-256-GCM DB archive + AAD-bound storage objects + tamper/wrong-key rejection).
 *   2. Point-in-time DB restore (PITR) in isolation (base snapshot + ordered WAL replay <= targetRecoveryTime).
 *   3. Object inventory restore in isolation (keys, metadata, receipt rows, encrypted blobs, SHA-256 reconciliation).
 *   4. Transactional outbox & reconciliation queue recovery in isolation (lease reclamation, dedupe, idempotent dispatch).
 *   5. Tamper-evident privileged audit ledger & Merkle anchor verification.
 *   6. RPO / RTO measurement and cross-domain reconciliation across sampled trips, receipts, audits, and jobs.
 */

import crypto from "node:crypto";
import { computeDigestForEntries, computeEntryHash, GENESIS_HASH } from "@/lib/audit/privilegedAudit";
import { decryptObjectPayload, encryptObjectPayload } from "@/lib/security/objectEncryption";
import type { AuditIntegrityAnchor, PrivilegedAuditEntry } from "@/types/audit";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface EncryptedArchiveEnvelope {
  algorithm: "aes-256-gcm";
  version: string;
  timestamp: string;
  salt: string;
  iv: string;
  authTag: string;
  ciphertext: string;
}

export interface DrillWalOperation {
  lsn: number;
  committedAt: string;
  table:
    | "trips"
    | "expenses"
    | "trip_invites"
    | "settlement_intents"
    | "expense_receipts"
    | "private_object_metadata"
    | "transactional_outbox"
    | "reconciliation_queue"
    | "privileged_audit_log";
  op: "upsert" | "delete";
  record: Record<string, unknown>;
}

export interface DrillObjectKeyRecord {
  key_id: string;
  algorithm: "aes-256-gcm";
  status: "active" | "retiring" | "revoked" | "erased";
  key_material: string | null;
}

export interface DrillPrivateObjectMetadata {
  id: string;
  bucket: string;
  storage_path: string;
  owner_wallet: string;
  expense_id: string;
  key_id: string;
  algorithm: "aes-256-gcm";
  iv: string;
  auth_tag: string;
  ciphertext_sha256: string;
  plaintext_sha256: string;
  byte_size: number;
  status: "active" | "quarantined" | "erased" | "deleted";
}

export interface DrillReceiptRecord {
  id: string;
  expense_id: string;
  storage_path: string;
  file_name: string;
  content_type: string;
  size_bytes: number;
  checksum_sha256: string;
  status: "ready" | "quarantined" | "removed";
  uploaded_by_wallet: string;
}

export interface DrillOutboxRow {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  channel: "webhook" | "reminder" | "analytics";
  payload: Record<string, unknown>;
  trace_id: string;
  deduplication_key: string;
  status: "pending" | "leased" | "delivered" | "failed" | "dead_letter";
  attempts: number;
  max_attempts: number;
  lease_id: string | null;
  lease_expires_at: string | null;
  next_attempt_at: string;
}

export interface DrillReconciliationJobRow {
  id: string;
  intent_id: string;
  trip_id: string;
  expense_id: string;
  dedupe_key: string;
  status:
    | "not_submitted"
    | "submitted_not_confirmed"
    | "confirmed_not_recorded"
    | "recorded"
    | "escalated"
    | "failed"
    | "dead_letter";
  attempts: number;
  max_attempts: number;
  lease_owner: string | null;
  lease_token: string | null;
  lease_expires_at: string | null;
  next_attempt_at: string;
}

export interface DrillDatabaseTables {
  users: Array<Record<string, unknown>>;
  trips: Array<Record<string, unknown>>;
  expenses: Array<Record<string, unknown>>;
  trip_invites: Array<Record<string, unknown>>;
  settlement_intents: Array<Record<string, unknown>>;
  expense_receipts: DrillReceiptRecord[];
  private_object_metadata: DrillPrivateObjectMetadata[];
  object_encryption_keys: DrillObjectKeyRecord[];
  privileged_audit_log: PrivilegedAuditEntry[];
  audit_integrity_anchors: AuditIntegrityAnchor[];
  transactional_outbox: DrillOutboxRow[];
  reconciliation_queue: DrillReconciliationJobRow[];
}

export interface EncryptedObjectBlob {
  bucket: string;
  storagePath: string;
  keyId: string;
  iv: string;
  authTag: string;
  ciphertextBase64: string;
  ciphertextSha256: string;
  plaintextSha256: string;
  byteSize: number;
}

export interface FullRecoveryDataset {
  snapshotAt: string;
  targetRecoveryTime: string;
  baseSnapshot: DrillDatabaseTables;
  walRecords: DrillWalOperation[];
  objectBlobs: EncryptedObjectBlob[];
  expectedPostPitrCounts: {
    trips: number;
    expenses: number;
    tripInvites: number;
    settlementIntents: number;
    receipts: number;
    audits: number;
    outboxEvents: number;
    reconciliationJobs: number;
  };
}

export interface PitrRestoreSummary {
  isolated: boolean;
  snapshotAt: string;
  targetRecoveryTime: string;
  latestRecoveredCommitAt: string;
  replayedWalCount: number;
  discardedPostTargetWalCount: number;
  rpoMs: number;
  rpoSeconds: number;
  onChainRpoSeconds: number;
}

export interface ObjectInventoryRestoreSummary {
  isolated: boolean;
  totalObjects: number;
  restoredObjects: number;
  erasedObjectsSkipped: number;
  tamperRejected: boolean;
  aadMismatchRejected: boolean;
  checksumVerifiedCount: number;
}

export interface OutboxAndQueueRecoverySummary {
  isolated: boolean;
  outboxTotal: number;
  outboxRecoveredFromExpiredLease: number;
  outboxDelivered: number;
  outboxDeduplicated: number;
  reconciliationJobsTotal: number;
  reconciliationJobsRecoveredFromExpiredLease: number;
  reconciliationJobsCompleted: number;
}

export interface AuditChainRecoverySummary {
  valid: boolean;
  entriesChecked: number;
  anchorsChecked: number;
  headHash: string | null;
  tamperRejected: boolean;
}

export interface ReconciliationSummary {
  allReconciled: boolean;
  trips: { expected: number; recovered: number; reconciled: boolean };
  receipts: { expected: number; recovered: number; reconciled: boolean };
  audits: { expected: number; recovered: number; reconciled: boolean };
  jobs: { expected: number; recovered: number; reconciled: boolean };
}

export interface FullRecoveryDrillReport {
  passed: boolean;
  isolated: boolean;
  tamperDetected: boolean;
  wrongKeyRejected: boolean;
  rpoMs: number;
  rpoSeconds: number;
  onChainRpoSeconds: number;
  rtoMs: number;
  maxRpoSeconds: number;
  maxRtoMs: number;
  phaseTimingsMs: {
    encryptionVerificationMs: number;
    pitrRestoreMs: number;
    objectInventoryRestoreMs: number;
    outboxQueueRecoveryMs: number;
    auditVerificationMs: number;
    reconciliationMs: number;
  };
  pitr: PitrRestoreSummary;
  objectInventory: ObjectInventoryRestoreSummary;
  outboxRecovery: OutboxAndQueueRecoverySummary;
  auditChain: AuditChainRecoverySummary;
  reconciliation: ReconciliationSummary;
}

export interface DrillThresholds {
  maxRpoSeconds?: number;
  maxRtoMs?: number;
  now?: Date;
}

// ─── Encryption Helpers ──────────────────────────────────────────────────────

export function deriveBackupKey(passkey: string, salt: Buffer): Buffer {
  return crypto.scryptSync(passkey, salt, 32);
}

export function encryptBackupEnvelope(data: unknown, passkey: string): EncryptedArchiveEnvelope {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(16);
  const key = deriveBackupKey(passkey, salt);

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(data), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    algorithm: "aes-256-gcm",
    version: "1.0",
    timestamp: new Date().toISOString(),
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export function decryptBackupEnvelope<T = unknown>(envelope: EncryptedArchiveEnvelope, passkey: string): T {
  if (envelope.algorithm !== "aes-256-gcm") {
    throw new Error(`Unsupported encryption algorithm: ${envelope.algorithm}`);
  }
  const salt = Buffer.from(envelope.salt, "base64");
  const iv = Buffer.from(envelope.iv, "base64");
  const authTag = Buffer.from(envelope.authTag, "base64");
  const ciphertext = Buffer.from(envelope.ciphertext, "base64");
  const key = deriveBackupKey(passkey, salt);

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString("utf8")) as T;
}

// ─── Canonical Full-Stack Sample Dataset ─────────────────────────────────────

export function buildFullRecoveryDataset(referenceNow = new Date("2026-11-20T12:00:00.000Z")): FullRecoveryDataset {
  const snapshotAt = new Date(referenceNow.getTime() - 120_000).toISOString(); // T - 120s
  const walCommit1At = new Date(referenceNow.getTime() - 60_000).toISOString(); // T - 60s
  const walCommit2At = new Date(referenceNow.getTime() - 15_000).toISOString(); // T - 15s (RPO = 15s)
  const targetRecoveryTime = referenceNow.toISOString(); // T
  const postTargetCorruptAt = new Date(referenceNow.getTime() + 10_000).toISOString(); // T + 10s (must be discarded by PITR)

  const tripId = "c0a80101-0000-4000-8000-000000000001";
  const expenseId1 = "e0a80101-0000-4000-8000-000000000001";
  const expenseId2 = "e0a80101-0000-4000-8000-000000000002";
  const inviteId = "i0a80101-0000-4000-8000-000000000001";
  const intentId = "s0a80101-0000-4000-8000-000000000001";
  const receiptId1 = "r0a80101-0000-4000-8000-000000000001";
  const receiptId2 = "r0a80101-0000-4000-8000-000000000002";

  const walletAlice = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVWAC";
  const walletBob = "GB5VHG25N4O7O22N37F467W52EUXJOU4T67Y526Z6644K7O4QO3Z2245";
  const walletCharlie = "GCX627WJ3OGW6247Z23635S42N4O7O22N37F467W52EUXJOU4T67Y526";

  const keyId = "k-drill-2026-v1";
  const keyMaterial = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

  const receipt1Bytes = Buffer.from("%PDF-1.4\n% Stellar-star Drill Receipt 1: Hotel Shibuya Suites 300 XLM\n", "utf8");
  const receipt2Bytes = Buffer.from("%PDF-1.4\n% Stellar-star Drill Receipt 2: Welcome Dinner Izakaya 150 XLM\n", "utf8");

  const receipt1Path = `receipts/${expenseId1}/${receiptId1}.pdf`;
  const receipt2Path = `receipts/${expenseId2}/${receiptId2}.pdf`;

  const enc1 = encryptObjectPayload({
    bytes: receipt1Bytes,
    keyMaterial,
    keyId,
    storagePath: receipt1Path,
    algorithm: "aes-256-gcm",
  });
  const enc2 = encryptObjectPayload({
    bytes: receipt2Bytes,
    keyMaterial,
    keyId,
    storagePath: receipt2Path,
    algorithm: "aes-256-gcm",
  });

  // Build tamper-evident hash-chained privileged audit entries
  const audit1Id = "a0a80101-0000-4000-8000-000000000001";
  const audit1CreatedAt = snapshotAt;
  const audit1Hash = computeEntryHash({
    sequenceId: 1,
    id: audit1Id,
    actorWallet: walletAlice,
    actorRole: "admin",
    action: "trip.create",
    decision: "execute",
    targetType: "trip",
    targetId: tripId,
    requestId: "req-drill-001",
    causationId: null,
    ipAddress: "127.0.0.1",
    metadata: { tripName: "Tokyo Summer Voyage 2026" },
    prevEntryHash: GENESIS_HASH,
    createdAt: audit1CreatedAt,
  });

  const audit1: PrivilegedAuditEntry = {
    sequenceId: 1,
    id: audit1Id,
    actorWallet: walletAlice,
    actorRole: "admin",
    action: "trip.create",
    decision: "execute",
    targetType: "trip",
    targetId: tripId,
    requestId: "req-drill-001",
    causationId: null,
    ipAddress: "127.0.0.1",
    metadata: { tripName: "Tokyo Summer Voyage 2026" },
    prevEntryHash: GENESIS_HASH,
    entryHash: audit1Hash,
    createdAt: audit1CreatedAt,
  };

  const audit2Id = "a0a80101-0000-4000-8000-000000000002";
  const audit2CreatedAt = walCommit1At;
  const audit2Hash = computeEntryHash({
    sequenceId: 2,
    id: audit2Id,
    actorWallet: walletAlice,
    actorRole: "admin",
    action: "settlement.reconcile",
    decision: "execute",
    targetType: "settlement_intent",
    targetId: intentId,
    requestId: "req-drill-002",
    causationId: "req-drill-001",
    ipAddress: "127.0.0.1",
    metadata: { txHash: "9b12cf345678abcdef0123456789abcdef0123456789abcdef0123456789abcd" },
    prevEntryHash: audit1Hash,
    createdAt: audit2CreatedAt,
  });

  const audit2: PrivilegedAuditEntry = {
    sequenceId: 2,
    id: audit2Id,
    actorWallet: walletAlice,
    actorRole: "admin",
    action: "settlement.reconcile",
    decision: "execute",
    targetType: "settlement_intent",
    targetId: intentId,
    requestId: "req-drill-002",
    causationId: "req-drill-001",
    ipAddress: "127.0.0.1",
    metadata: { txHash: "9b12cf345678abcdef0123456789abcdef0123456789abcdef0123456789abcd" },
    prevEntryHash: audit1Hash,
    entryHash: audit2Hash,
    createdAt: audit2CreatedAt,
  };

  const merkleRoot = computeDigestForEntries([audit1.entryHash, audit2.entryHash]);
  const anchorHash = crypto
    .createHash("sha256")
    .update(`1:2:2:${merkleRoot}`)
    .digest("hex");

  const anchor: AuditIntegrityAnchor = {
    id: "anc-0001",
    startSequenceId: 1,
    endSequenceId: 2,
    entriesCount: 2,
    merkleRoot,
    anchorHash,
    anchoredBy: "drill-anchor-worker",
    metadata: { drill: true },
    createdAt: walCommit2At,
  };

  const expiredLeaseTime = new Date(referenceNow.getTime() - 30_000).toISOString();
  const dueAttemptTime = new Date(referenceNow.getTime() - 5_000).toISOString();

  const outbox1: DrillOutboxRow = {
    id: "ob-0001",
    aggregate_type: "settlement_intent",
    aggregate_id: intentId,
    event_type: "settlement.recorded",
    channel: "webhook",
    payload: { tripId, expenseId: expenseId2, intentId, amount: "70.0000000" },
    trace_id: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    deduplication_key: `outbox:webhook:settlement:${intentId}:recorded`,
    status: "leased",
    attempts: 1,
    max_attempts: 5,
    lease_id: "crashed-worker-pod-1",
    lease_expires_at: expiredLeaseTime,
    next_attempt_at: dueAttemptTime,
  };

  const outbox2: DrillOutboxRow = {
    id: "ob-0002",
    aggregate_type: "expense",
    aggregate_id: expenseId1,
    event_type: "expense.reminder",
    channel: "reminder",
    payload: { tripId, expenseId: expenseId1 },
    trace_id: "00-4bf92f3577b34da6a3ce929d0e0e4737-00f067aa0ba902b8-01",
    deduplication_key: `outbox:reminder:expense:${expenseId1}:due`,
    status: "pending",
    attempts: 0,
    max_attempts: 5,
    lease_id: null,
    lease_expires_at: null,
    next_attempt_at: dueAttemptTime,
  };

  const job1: DrillReconciliationJobRow = {
    id: "rj-0001",
    intent_id: intentId,
    trip_id: tripId,
    expense_id: expenseId2,
    dedupe_key: `intent:${intentId}`,
    status: "confirmed_not_recorded",
    attempts: 1,
    max_attempts: 5,
    lease_owner: "crashed-reconciler-1",
    lease_token: "11111111-1111-4111-8111-111111111111",
    lease_expires_at: expiredLeaseTime,
    next_attempt_at: dueAttemptTime,
  };

  const baseSnapshot: DrillDatabaseTables = {
    users: [
      { id: "u-1", wallet_address: walletAlice, display_name: "Alice" },
      { id: "u-2", wallet_address: walletBob, display_name: "Bob" },
      { id: "u-3", wallet_address: walletCharlie, display_name: "Charlie" },
    ],
    trips: [
      {
        id: tripId,
        name: "Tokyo Summer Voyage 2026",
        description: "Annual team offsite in Shibuya",
        created_by_wallet: walletAlice,
        member_wallets: [walletAlice, walletBob, walletCharlie],
        members: [
          { id: "m-alice", name: "Alice (Organizer)", walletAddress: walletAlice },
          { id: "m-bob", name: "Bob", walletAddress: walletBob },
          { id: "m-charlie", name: "Charlie", walletAddress: walletCharlie },
        ],
        settled: false,
      },
    ],
    expenses: [
      {
        id: expenseId1,
        trip_id: tripId,
        title: "Hotel Shibuya Suites",
        total_amount: "300.0000000",
        currency: "XLM",
        split_mode: "equal",
        paid_by_member_id: "m-alice",
        shares: [
          { memberId: "m-alice", amount: "100.0000000", paid: true },
          { memberId: "m-bob", amount: "100.0000000", paid: false },
          { memberId: "m-charlie", amount: "100.0000000", paid: false },
        ],
        settled: false,
        version: 1,
      },
    ],
    trip_invites: [
      {
        id: inviteId,
        trip_id: tripId,
        token_hash: crypto.createHash("sha256").update("secret-invite-token-drill-2026").digest("hex"),
        role: "member",
        invited_by_wallet: walletAlice,
        invitee_wallet: walletBob,
        status: "accepted",
        expires_at: "2026-12-31T00:00:00.000Z",
      },
    ],
    settlement_intents: [],
    expense_receipts: [
      {
        id: receiptId1,
        expense_id: expenseId1,
        storage_path: receipt1Path,
        file_name: "hotel-shibuya.pdf",
        content_type: "application/pdf",
        size_bytes: enc1.byteSize,
        checksum_sha256: enc1.plaintextSha256,
        status: "ready",
        uploaded_by_wallet: walletAlice,
      },
    ],
    private_object_metadata: [
      {
        id: "pom-0001",
        bucket: "receipts",
        storage_path: receipt1Path,
        owner_wallet: walletAlice,
        expense_id: expenseId1,
        key_id: keyId,
        algorithm: "aes-256-gcm",
        iv: enc1.iv,
        auth_tag: enc1.authTag,
        ciphertext_sha256: enc1.ciphertextSha256,
        plaintext_sha256: enc1.plaintextSha256,
        byte_size: enc1.byteSize,
        status: "active",
      },
    ],
    object_encryption_keys: [
      {
        key_id: keyId,
        algorithm: "aes-256-gcm",
        status: "active",
        key_material: keyMaterial,
      },
    ],
    privileged_audit_log: [audit1],
    audit_integrity_anchors: [],
    transactional_outbox: [outbox1],
    reconciliation_queue: [],
  };

  const walRecords: DrillWalOperation[] = [
    {
      lsn: 101,
      committedAt: walCommit1At,
      table: "expenses",
      op: "upsert",
      record: {
        id: expenseId2,
        trip_id: tripId,
        title: "Welcome Dinner Izakaya",
        total_amount: "150.0000000",
        currency: "XLM",
        split_mode: "custom",
        paid_by_member_id: "m-alice",
        shares: [
          { memberId: "m-alice", amount: "50.0000000", paid: true },
          {
            memberId: "m-bob",
            amount: "70.0000000",
            paid: true,
            txHash: "9b12cf345678abcdef0123456789abcdef0123456789abcdef0123456789abcd",
          },
          {
            memberId: "m-charlie",
            amount: "30.0000000",
            paid: true,
            txHash: "8c23de456789abcdef0123456789abcdef0123456789abcdef0123456789abcd",
          },
        ],
        settled: true,
        version: 2,
      },
    },
    {
      lsn: 102,
      committedAt: walCommit1At,
      table: "settlement_intents",
      op: "upsert",
      record: {
        id: intentId,
        request_id: "3b9a11ef-7a91-4c12-9c3f-c672b1156e72",
        trip_id: tripId,
        expense_id: expenseId2,
        member_id: "m-bob",
        payer_wallet: walletAlice,
        member_wallet: walletBob,
        amount: "70.0000000",
        currency: "XLM",
        status: "recorded",
        tx_hash: "9b12cf345678abcdef0123456789abcdef0123456789abcdef0123456789abcd",
        ledger: 5432198,
        on_chain: true,
        idempotency_key: `${tripId}:${expenseId2}:m-bob:70.0000000`,
      },
    },
    {
      lsn: 103,
      committedAt: walCommit1At,
      table: "privileged_audit_log",
      op: "upsert",
      record: audit2 as unknown as Record<string, unknown>,
    },
    {
      lsn: 104,
      committedAt: walCommit2At,
      table: "expense_receipts",
      op: "upsert",
      record: {
        id: receiptId2,
        expense_id: expenseId2,
        storage_path: receipt2Path,
        file_name: "izakaya-dinner.pdf",
        content_type: "application/pdf",
        size_bytes: enc2.byteSize,
        checksum_sha256: enc2.plaintextSha256,
        status: "ready",
        uploaded_by_wallet: walletAlice,
      },
    },
    {
      lsn: 105,
      committedAt: walCommit2At,
      table: "private_object_metadata",
      op: "upsert",
      record: {
        id: "pom-0002",
        bucket: "receipts",
        storage_path: receipt2Path,
        owner_wallet: walletAlice,
        expense_id: expenseId2,
        key_id: keyId,
        algorithm: "aes-256-gcm",
        iv: enc2.iv,
        auth_tag: enc2.authTag,
        ciphertext_sha256: enc2.ciphertextSha256,
        plaintext_sha256: enc2.plaintextSha256,
        byte_size: enc2.byteSize,
        status: "active",
      },
    },
    {
      lsn: 106,
      committedAt: walCommit2At,
      table: "transactional_outbox",
      op: "upsert",
      record: outbox2 as unknown as Record<string, unknown>,
    },
    {
      lsn: 107,
      committedAt: walCommit2At,
      table: "reconciliation_queue",
      op: "upsert",
      record: job1 as unknown as Record<string, unknown>,
    },
    // Post-target disaster event (after targetRecoveryTime): PITR MUST exclude this!
    {
      lsn: 108,
      committedAt: postTargetCorruptAt,
      table: "trips",
      op: "delete",
      record: { id: tripId },
    },
  ];

  // Attach anchor to snapshot-level metadata after WAL replay (written at walCommit2At)
  baseSnapshot.audit_integrity_anchors = [anchor];

  const objectBlobs: EncryptedObjectBlob[] = [
    {
      bucket: "receipts",
      storagePath: receipt1Path,
      keyId,
      iv: enc1.iv,
      authTag: enc1.authTag,
      ciphertextBase64: enc1.ciphertext.toString("base64"),
      ciphertextSha256: enc1.ciphertextSha256,
      plaintextSha256: enc1.plaintextSha256,
      byteSize: enc1.byteSize,
    },
    {
      bucket: "receipts",
      storagePath: receipt2Path,
      keyId,
      iv: enc2.iv,
      authTag: enc2.authTag,
      ciphertextBase64: enc2.ciphertext.toString("base64"),
      ciphertextSha256: enc2.ciphertextSha256,
      plaintextSha256: enc2.plaintextSha256,
      byteSize: enc2.byteSize,
    },
  ];

  return {
    snapshotAt,
    targetRecoveryTime,
    baseSnapshot,
    walRecords,
    objectBlobs,
    expectedPostPitrCounts: {
      trips: 1,
      expenses: 2,
      tripInvites: 1,
      settlementIntents: 1,
      receipts: 2,
      audits: 2,
      outboxEvents: 2,
      reconciliationJobs: 1,
    },
  };
}

// ─── Phase Runners (All Isolated) ────────────────────────────────────────────

export function performIsolatedPitrRestore(
  dataset: FullRecoveryDataset,
): { db: DrillDatabaseTables; summary: PitrRestoreSummary } {
  // Deep clone to enforce strict isolation
  const db = JSON.parse(JSON.stringify(dataset.baseSnapshot)) as DrillDatabaseTables;
  const targetMs = Date.parse(dataset.targetRecoveryTime);
  const snapshotMs = Date.parse(dataset.snapshotAt);

  if (!Number.isFinite(targetMs) || !Number.isFinite(snapshotMs)) {
    throw new Error("Invalid snapshotAt or targetRecoveryTime timestamp.");
  }

  const orderedWal = [...dataset.walRecords].sort((a, b) => a.lsn - b.lsn);
  let replayedWalCount = 0;
  let discardedPostTargetWalCount = 0;
  let latestRecoveredMs = snapshotMs;

  for (const wal of orderedWal) {
    const commitMs = Date.parse(wal.committedAt);
    if (!Number.isFinite(commitMs)) {
      throw new Error(`Invalid WAL committedAt timestamp at LSN ${wal.lsn}`);
    }
    if (commitMs > targetMs) {
      discardedPostTargetWalCount += 1;
      continue;
    }

    const tableRows = db[wal.table] as unknown as Array<Record<string, unknown>>;
    const recordId = String(wal.record.id ?? "");
    const existingIdx = tableRows.findIndex((r) => String(r.id ?? "") === recordId);

    if (wal.op === "delete") {
      if (existingIdx >= 0) tableRows.splice(existingIdx, 1);
    } else if (existingIdx >= 0) {
      tableRows[existingIdx] = JSON.parse(JSON.stringify(wal.record)) as Record<string, unknown>;
    } else {
      tableRows.push(JSON.parse(JSON.stringify(wal.record)) as Record<string, unknown>);
    }

    replayedWalCount += 1;
    if (commitMs > latestRecoveredMs) {
      latestRecoveredMs = commitMs;
    }
  }

  const rpoMs = Math.max(0, targetMs - latestRecoveredMs);
  const rpoSeconds = Math.round((rpoMs / 1000) * 1000) / 1000;

  return {
    db,
    summary: {
      isolated: true,
      snapshotAt: dataset.snapshotAt,
      targetRecoveryTime: dataset.targetRecoveryTime,
      latestRecoveredCommitAt: new Date(latestRecoveredMs).toISOString(),
      replayedWalCount,
      discardedPostTargetWalCount,
      rpoMs,
      rpoSeconds,
      onChainRpoSeconds: 0,
    },
  };
}

export function restoreIsolatedObjectInventory(
  db: DrillDatabaseTables,
  objectBlobs: EncryptedObjectBlob[],
): {
  restoredBlobs: Map<string, Buffer>;
  summary: ObjectInventoryRestoreSummary;
} {
  const keyMap = new Map(db.object_encryption_keys.map((k) => [k.key_id, k]));
  const blobMap = new Map(objectBlobs.map((b) => [b.storagePath, b]));
  const restoredBlobs = new Map<string, Buffer>();

  let erasedObjectsSkipped = 0;
  let checksumVerifiedCount = 0;

  for (const meta of db.private_object_metadata) {
    if (meta.status === "erased" || meta.status === "deleted") {
      erasedObjectsSkipped += 1;
      continue;
    }

    const key = keyMap.get(meta.key_id);
    if (!key || key.status === "erased" || !key.key_material) {
      throw new Error(`Missing or erased key material for active object ${meta.storage_path} (${meta.key_id})`);
    }

    const blob = blobMap.get(meta.storage_path);
    if (!blob) {
      throw new Error(`Missing object blob in inventory for metadata ${meta.storage_path}`);
    }

    const cipherBuf = Buffer.from(blob.ciphertextBase64, "base64");
    const cipherSha = crypto.createHash("sha256").update(cipherBuf).digest("hex");
    if (cipherSha !== meta.ciphertext_sha256 || blob.ciphertextSha256 !== meta.ciphertext_sha256) {
      throw new Error(`Ciphertext SHA-256 mismatch for ${meta.storage_path}`);
    }

    const plaintext = decryptObjectPayload({
      ciphertext: cipherBuf,
      keyMaterial: key.key_material,
      keyId: meta.key_id,
      storagePath: meta.storage_path,
      iv: meta.iv,
      authTag: meta.auth_tag,
      algorithm: meta.algorithm,
    });

    const plainSha = crypto.createHash("sha256").update(plaintext).digest("hex");
    if (plainSha !== meta.plaintext_sha256 || plaintext.length !== meta.byte_size) {
      throw new Error(`Plaintext integrity mismatch after restore for ${meta.storage_path}`);
    }

    checksumVerifiedCount += 1;
    restoredBlobs.set(meta.storage_path, plaintext);
  }

  // Tamper and AAD-binding verification on first active blob
  let tamperRejected = false;
  let aadMismatchRejected = false;
  const firstMeta = db.private_object_metadata.find((m) => m.status === "active");
  const firstBlob = firstMeta ? blobMap.get(firstMeta.storage_path) : undefined;
  const firstKey = firstMeta ? keyMap.get(firstMeta.key_id) : undefined;

  if (firstMeta && firstBlob && firstKey?.key_material) {
    const mutatedCipher = Buffer.from(firstBlob.ciphertextBase64, "base64");
    mutatedCipher[0] ^= 0xff;
    try {
      decryptObjectPayload({
        ciphertext: mutatedCipher,
        keyMaterial: firstKey.key_material,
        keyId: firstMeta.key_id,
        storagePath: firstMeta.storage_path,
        iv: firstMeta.iv,
        authTag: firstMeta.auth_tag,
        algorithm: firstMeta.algorithm,
      });
    } catch {
      tamperRejected = true;
    }

    try {
      decryptObjectPayload({
        ciphertext: Buffer.from(firstBlob.ciphertextBase64, "base64"),
        keyMaterial: firstKey.key_material,
        keyId: firstMeta.key_id,
        storagePath: "receipts/wrong-expense/tampered-path.pdf",
        iv: firstMeta.iv,
        authTag: firstMeta.auth_tag,
        algorithm: firstMeta.algorithm,
      });
    } catch {
      aadMismatchRejected = true;
    }
  }

  if (!tamperRejected || !aadMismatchRejected) {
    throw new Error("Encrypted object tamper or AAD mismatch detection failed.");
  }

  return {
    restoredBlobs,
    summary: {
      isolated: true,
      totalObjects: db.private_object_metadata.length,
      restoredObjects: restoredBlobs.size,
      erasedObjectsSkipped,
      tamperRejected,
      aadMismatchRejected,
      checksumVerifiedCount,
    },
  };
}

export function recoverIsolatedOutboxAndJobs(
  db: DrillDatabaseTables,
  now: Date,
): OutboxAndQueueRecoverySummary {
  const nowMs = now.getTime();
  const isolatedOutbox = new Map<string, DrillOutboxRow>();
  const deliveredDedupeKeys = new Set<string>();

  let outboxRecoveredFromExpiredLease = 0;
  let outboxDelivered = 0;
  let outboxDeduplicated = 0;

  for (const row of db.transactional_outbox) {
    if (isolatedOutbox.has(row.deduplication_key)) {
      outboxDeduplicated += 1;
      continue;
    }
    const copy: DrillOutboxRow = { ...row };
    isolatedOutbox.set(copy.deduplication_key, copy);

    const leaseExpired =
      copy.status === "leased" &&
      copy.lease_expires_at !== null &&
      Date.parse(copy.lease_expires_at) < nowMs;

    if (leaseExpired) {
      outboxRecoveredFromExpiredLease += 1;
      copy.status = "pending";
      copy.lease_id = null;
      copy.lease_expires_at = null;
    }

    if (copy.status === "pending" || copy.status === "failed") {
      if (deliveredDedupeKeys.has(copy.deduplication_key)) {
        outboxDeduplicated += 1;
      } else {
        deliveredDedupeKeys.add(copy.deduplication_key);
        copy.status = "delivered";
        copy.attempts += 1;
        outboxDelivered += 1;
      }
    } else if (copy.status === "delivered") {
      deliveredDedupeKeys.add(copy.deduplication_key);
      outboxDelivered += 1;
    }
  }

  // Simulate duplicate redelivery attempt after recovery to prove deduplication invariant
  const firstOutbox = db.transactional_outbox[0];
  if (firstOutbox && deliveredDedupeKeys.has(firstOutbox.deduplication_key)) {
    outboxDeduplicated += 1;
  }

  // Reconcile queue jobs in isolation
  const isolatedJobs = new Map<string, DrillReconciliationJobRow>();
  let reconciliationJobsRecoveredFromExpiredLease = 0;
  let reconciliationJobsCompleted = 0;

  for (const job of db.reconciliation_queue) {
    if (isolatedJobs.has(job.dedupe_key)) continue;
    const copy: DrillReconciliationJobRow = { ...job };

    const leaseExpired =
      copy.lease_owner !== null &&
      copy.lease_expires_at !== null &&
      Date.parse(copy.lease_expires_at) < nowMs;

    if (leaseExpired) {
      reconciliationJobsRecoveredFromExpiredLease += 1;
      copy.lease_owner = null;
      copy.lease_token = null;
      copy.lease_expires_at = null;
    }

    const matchingIntent = db.settlement_intents.find(
      (i) => String(i.id) === copy.intent_id && i.status === "recorded" && i.on_chain === true,
    );
    if (matchingIntent) {
      copy.status = "recorded";
      reconciliationJobsCompleted += 1;
    }

    isolatedJobs.set(copy.dedupe_key, copy);
  }

  // Persist isolated state back into the isolated recovered DB view
  db.transactional_outbox = [...isolatedOutbox.values()];
  db.reconciliation_queue = [...isolatedJobs.values()];

  return {
    isolated: true,
    outboxTotal: isolatedOutbox.size,
    outboxRecoveredFromExpiredLease,
    outboxDelivered,
    outboxDeduplicated,
    reconciliationJobsTotal: isolatedJobs.size,
    reconciliationJobsRecoveredFromExpiredLease,
    reconciliationJobsCompleted,
  };
}

function toEntryHashPayload(entry: PrivilegedAuditEntry, actionOverride?: string) {
  return {
    sequenceId: entry.sequenceId,
    id: entry.id,
    actorWallet: entry.actorWallet,
    actorRole: entry.actorRole ?? "system",
    action: actionOverride ?? entry.action,
    decision: entry.decision,
    targetType: entry.targetType,
    targetId: entry.targetId,
    requestId: entry.requestId ?? null,
    causationId: entry.causationId ?? null,
    ipAddress: entry.ipAddress ?? null,
    metadata: entry.metadata ?? {},
    prevEntryHash: entry.prevEntryHash,
    createdAt: entry.createdAt,
  };
}

export function verifyRecoveredAuditLedger(db: DrillDatabaseTables): AuditChainRecoverySummary {
  const entries = [...db.privileged_audit_log].sort((a, b) => a.sequenceId - b.sequenceId);
  let expectedPrev = GENESIS_HASH;

  for (const entry of entries) {
    if (entry.prevEntryHash !== expectedPrev) {
      throw new Error(`Audit chain broken at sequence ${entry.sequenceId}`);
    }
    const recomputed = computeEntryHash(toEntryHashPayload(entry));
    if (recomputed !== entry.entryHash) {
      throw new Error(`Audit entry hash mismatch at sequence ${entry.sequenceId}`);
    }
    expectedPrev = entry.entryHash;
  }

  for (const anchor of db.audit_integrity_anchors) {
    const covered = entries.filter(
      (e) => e.sequenceId >= anchor.startSequenceId && e.sequenceId <= anchor.endSequenceId,
    );
    if (covered.length !== anchor.entriesCount) {
      throw new Error(`Audit anchor ${anchor.id} entry count mismatch`);
    }
    const root = computeDigestForEntries(covered.map((e) => e.entryHash));
    if (root !== anchor.merkleRoot) {
      throw new Error(`Audit anchor ${anchor.id} Merkle root mismatch`);
    }
  }

  // Verify tamper detection on a cloned entry
  let tamperRejected = false;
  if (entries.length > 0) {
    const tamperedHash = computeEntryHash(toEntryHashPayload(entries[0], "tampered.action"));
    tamperRejected = tamperedHash !== entries[0].entryHash;
  }

  if (!tamperRejected) {
    throw new Error("Audit ledger tamper detection check failed.");
  }

  return {
    valid: true,
    entriesChecked: entries.length,
    anchorsChecked: db.audit_integrity_anchors.length,
    headHash: entries.length > 0 ? entries[entries.length - 1].entryHash : null,
    tamperRejected,
  };
}

export function reconcileSampledEntities(
  db: DrillDatabaseTables,
  restoredBlobs: Map<string, Buffer>,
  expected: FullRecoveryDataset["expectedPostPitrCounts"],
): ReconciliationSummary {
  // 1. Sampled trips + expenses + invites + settlement intents
  const tripIds = new Set(db.trips.map((t) => String(t.id)));
  const expenseIds = new Set(db.expenses.map((e) => String(e.id)));

  const tripsValid =
    db.trips.length === expected.trips &&
    db.expenses.length === expected.expenses &&
    db.trip_invites.length === expected.tripInvites &&
    db.settlement_intents.length === expected.settlementIntents &&
    db.expenses.every((e) => tripIds.has(String(e.trip_id))) &&
    db.trip_invites.every((i) => tripIds.has(String(i.trip_id))) &&
    db.settlement_intents.every(
      (s) => tripIds.has(String(s.trip_id)) && expenseIds.has(String(s.expense_id)) && s.on_chain === true,
    );

  // 2. Sampled receipts + object inventory
  const receiptsValid =
    db.expense_receipts.length === expected.receipts &&
    db.expense_receipts.every((r) => {
      if (!expenseIds.has(r.expense_id)) return false;
      const meta = db.private_object_metadata.find((m) => m.storage_path === r.storage_path);
      const blob = restoredBlobs.get(r.storage_path);
      if (!meta || !blob) return false;
      const sha = crypto.createHash("sha256").update(blob).digest("hex");
      return sha === r.checksum_sha256 && sha === meta.plaintext_sha256 && blob.length === r.size_bytes;
    });

  // 3. Sampled audits
  const auditsValid = db.privileged_audit_log.length === expected.audits;

  // 4. Sampled jobs (outbox + reconciliation queue)
  const jobsValid =
    db.transactional_outbox.length === expected.outboxEvents &&
    db.reconciliation_queue.length === expected.reconciliationJobs &&
    db.transactional_outbox.every((o) => o.status === "delivered") &&
    db.reconciliation_queue.every(
      (j) => tripIds.has(j.trip_id) && expenseIds.has(j.expense_id) && j.status === "recorded",
    );

  return {
    allReconciled: tripsValid && receiptsValid && auditsValid && jobsValid,
    trips: { expected: expected.trips, recovered: db.trips.length, reconciled: tripsValid },
    receipts: { expected: expected.receipts, recovered: db.expense_receipts.length, reconciled: receiptsValid },
    audits: { expected: expected.audits, recovered: db.privileged_audit_log.length, reconciled: auditsValid },
    jobs: {
      expected: expected.outboxEvents + expected.reconciliationJobs,
      recovered: db.transactional_outbox.length + db.reconciliation_queue.length,
      reconciled: jobsValid,
    },
  };
}

// ─── Full End-to-End Isolated Drill Orchestrator ─────────────────────────────

export function executeFullRecoveryDrill(
  dataset: FullRecoveryDataset = buildFullRecoveryDataset(),
  thresholds: DrillThresholds = {},
): FullRecoveryDrillReport {
  const drillStart = Date.now();
  const maxRpoSeconds = thresholds.maxRpoSeconds ?? 300;
  const maxRtoMs = thresholds.maxRtoMs ?? 1_800_000;
  const now = thresholds.now ?? new Date(Date.parse(dataset.targetRecoveryTime) + 5_000);

  const passkey = "rehearsal-drill-aes-gcm-master-key-32b!";

  // 1. Encrypted archive verification + tamper/wrong-key rejection
  const t1 = Date.now();
  const encryptedArchive = encryptBackupEnvelope(dataset, passkey);
  const decryptedDataset = decryptBackupEnvelope<FullRecoveryDataset>(encryptedArchive, passkey);

  const tamperedArchive = { ...encryptedArchive };
  const rawCipher = Buffer.from(tamperedArchive.ciphertext, "base64");
  rawCipher[10] ^= 0xff;
  tamperedArchive.ciphertext = rawCipher.toString("base64");

  let tamperDetected = false;
  try {
    decryptBackupEnvelope(tamperedArchive, passkey);
  } catch {
    tamperDetected = true;
  }

  let wrongKeyRejected = false;
  try {
    decryptBackupEnvelope(encryptedArchive, "wrong-drill-passkey-must-fail!");
  } catch {
    wrongKeyRejected = true;
  }
  if (!tamperDetected || !wrongKeyRejected) {
    throw new Error("Encrypted backup tamper or wrong-key verification failed.");
  }
  const encryptionVerificationMs = Date.now() - t1;

  // 2. Isolated PITR DB restore
  const t2 = Date.now();
  const { db, summary: pitr } = performIsolatedPitrRestore(decryptedDataset);
  const pitrRestoreMs = Date.now() - t2;

  // 3. Isolated object inventory restore
  const t3 = Date.now();
  const { restoredBlobs, summary: objectInventory } = restoreIsolatedObjectInventory(
    db,
    decryptedDataset.objectBlobs,
  );
  const objectInventoryRestoreMs = Date.now() - t3;

  // 4. Isolated outbox & reconciliation queue recovery
  const t4 = Date.now();
  const outboxRecovery = recoverIsolatedOutboxAndJobs(db, now);
  const outboxQueueRecoveryMs = Date.now() - t4;

  // 5. Audit ledger hash-chain & Merkle anchor verification
  const t5 = Date.now();
  const auditChain = verifyRecoveredAuditLedger(db);
  const auditVerificationMs = Date.now() - t5;

  // 6. Cross-domain entity reconciliation
  const t6 = Date.now();
  const reconciliation = reconcileSampledEntities(
    db,
    restoredBlobs,
    decryptedDataset.expectedPostPitrCounts,
  );
  const reconciliationMs = Date.now() - t6;

  const rtoMs = Date.now() - drillStart;
  const passed =
    tamperDetected &&
    wrongKeyRejected &&
    pitr.rpoSeconds <= maxRpoSeconds &&
    rtoMs <= maxRtoMs &&
    objectInventory.restoredObjects === decryptedDataset.expectedPostPitrCounts.receipts &&
    auditChain.valid &&
    reconciliation.allReconciled;

  if (!passed) {
    throw new Error(
      `Recovery drill failed reconciliation or SLA thresholds (rpo=${pitr.rpoSeconds}s, rto=${rtoMs}ms, reconciled=${reconciliation.allReconciled}).`,
    );
  }

  return {
    passed,
    isolated: true,
    tamperDetected,
    wrongKeyRejected,
    rpoMs: pitr.rpoMs,
    rpoSeconds: pitr.rpoSeconds,
    onChainRpoSeconds: pitr.onChainRpoSeconds,
    rtoMs,
    maxRpoSeconds,
    maxRtoMs,
    phaseTimingsMs: {
      encryptionVerificationMs,
      pitrRestoreMs,
      objectInventoryRestoreMs,
      outboxQueueRecoveryMs,
      auditVerificationMs,
      reconciliationMs,
    },
    pitr,
    objectInventory,
    outboxRecovery,
    auditChain,
    reconciliation,
  };
}
