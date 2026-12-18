#!/usr/bin/env node
/**
 * scripts/recovery-drill.mjs
 *
 * Automated disaster recovery rehearsal drill for Supabase database,
 * encrypted storage inventory, tamper-evident audits, transactional outbox,
 * and leased reconciliation jobs (Issues #308, #447, #480).
 *
 * Isolation & Verification Scope:
 *   - Runs in an ephemeral sandbox directory (os.tmpdir()) with zero live
 *     Supabase/production mutations.
 *   - Phase 1: Encrypted verification (AES-256-GCM auth tag, SHA-256 manifest
 *     checksums, wrong-key rejection, ciphertext & manifest tamper detection).
 *   - Phase 2: Point-in-time DB restore (base snapshot + encrypted WAL replay
 *     up to target cutoff timestamp, excluding post-cutoff corruption).
 *   - Phase 3: Object inventory restore in isolation (rebuilds private bucket
 *     objects, verifies ciphertext/plaintext SHA-256 + AAD decryption, and
 *     enforces crypto-erasure tombstones).
 *   - Phase 4: Outbox recovery in isolation (reclaims expired leases, retries
 *     failed rows, skips already-delivered rows via deduplication, preserves
 *     dead-letter rows, and recovers webhook outbox items).
 *   - Phase 5: Reconciliation across sampled trips, receipts, hash-chained
 *     audits (+ Merkle anchors), and leased reconciliation jobs, while
 *     measuring RPO and RTO.
 *
 * Usage:
 *   node scripts/recovery-drill.mjs
 *   node scripts/recovery-drill.mjs --evidence-out release/evidence/restore-drill.json
 *   node scripts/recovery-drill.mjs --json
 */

import assert from "node:assert";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildBackupManifest,
  decryptPayload,
  encryptPayload,
  sha256Hex,
  verifyBackupArchive,
  verifyEncryptedBackupFile,
} from "./backup-supabase.mjs";

// ─── Colors ───────────────────────────────────────────────────────────────────

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

export const GENESIS_HASH = "0".repeat(64);
export const RPO_TARGET_MS = 300_000; // 5 minutes for PITR WAL
export const RTO_TARGET_MS = 1_800_000; // 30 minutes per BAK-01 / docs/BACKUP_AND_RECOVERY.md

// ─── Audit & Object Encryption Helpers (parity with lib/audit & lib/security) ─

export function computeAuditEntryHash(payload) {
  const sortedMetadata = Object.keys(payload.metadata || {})
    .sort()
    .reduce((acc, key) => {
      acc[key] = payload.metadata[key];
      return acc;
    }, {});

  const canonical = JSON.stringify({
    sequenceId: payload.sequenceId,
    id: payload.id,
    actorWallet: payload.actorWallet.trim().toUpperCase(),
    actorRole: payload.actorRole,
    action: payload.action,
    decision: payload.decision,
    targetType: payload.targetType,
    targetId: payload.targetId,
    requestId: payload.requestId ?? null,
    causationId: payload.causationId ?? null,
    ipAddress: payload.ipAddress ?? null,
    metadata: sortedMetadata,
    prevEntryHash: payload.prevEntryHash,
    createdAt: payload.createdAt,
  });

  return crypto.createHash("sha256").update(canonical).digest("hex");
}

export function computeAuditMerkleRoot(hashes) {
  if (hashes.length === 0) return GENESIS_HASH;
  if (hashes.length === 1) return hashes[0];

  let level = [...hashes];
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : level[i];
      next.push(crypto.createHash("sha256").update(left + right).digest("hex"));
    }
    level = next;
  }
  return level[0];
}

function normalizeObjectKey(keyMaterial) {
  if (/^[0-9a-fA-F]{64}$/.test(keyMaterial)) {
    return Buffer.from(keyMaterial, "hex");
  }
  return crypto.createHash("sha256").update(keyMaterial, "utf8").digest();
}

export function encryptStorageObject({ bytes, keyMaterial, keyId, storagePath }) {
  const keyBuf = normalizeObjectKey(keyMaterial);
  const ivBuf = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBuf, ivBuf);
  cipher.setAAD(Buffer.from(`${storagePath}:${keyId}`, "utf8"));

  const plainBuf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const ciphertext = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext,
    iv: ivBuf.toString("hex"),
    authTag: authTag.toString("hex"),
    plaintextSha256: crypto.createHash("sha256").update(plainBuf).digest("hex"),
    ciphertextSha256: crypto.createHash("sha256").update(ciphertext).digest("hex"),
    byteSize: plainBuf.length,
  };
}

export function decryptStorageObject({ ciphertext, keyMaterial, keyId, storagePath, iv, authTag }) {
  if (!keyMaterial) {
    throw new Error(`Key material missing/erased for ${storagePath}`);
  }
  const keyBuf = normalizeObjectKey(keyMaterial);
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyBuf, Buffer.from(iv, "hex"));
  decipher.setAAD(Buffer.from(`${storagePath}:${keyId}`, "utf8"));
  decipher.setAuthTag(Buffer.from(authTag, "hex"));
  const cipherBuf = Buffer.isBuffer(ciphertext) ? ciphertext : Buffer.from(ciphertext);
  return Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
}

// ─── Canonical Sample Fixtures ────────────────────────────────────────────────

export function generateSampleDataset() {
  const baseSnapshotAt = "2026-06-01T11:30:00.000Z";
  const lastCommittedAt = "2026-06-01T11:54:00.000Z";
  const pitrTargetAt = "2026-06-01T11:55:00.000Z";
  const postTargetIncidentAt = "2026-06-01T11:56:00.000Z";

  const tripId = "c0a80101-0000-4000-8000-000000000001";
  const expenseId1 = "e0a80101-0000-4000-8000-000000000001";
  const expenseId2 = "e0a80101-0000-4000-8000-000000000002";
  const inviteId = "i0a80101-0000-4000-8000-000000000001";
  const intentId = "s0a80101-0000-4000-8000-000000000001";
  const intentIdPending = "s0a80101-0000-4000-8000-000000000002";
  const correlationRequestId = "3b9a11ef-7a91-4c12-9c3f-c672b1156e72";

  const walletAlice = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVWAC";
  const walletBob = "GB5VHG25N4O7O22N37F467W52EUXJOU4T67Y526Z6644K7O4QO3Z2245";
  const walletCharlie = "GCX627WJ3OGW6247Z23635S42N4O7O22N37F467W52EUXJOU4T67Y526";

  const members = [
    { id: "m-alice", name: "Alice (Organizer)", walletAddress: walletAlice },
    { id: "m-bob", name: "Bob", walletAddress: walletBob },
    { id: "m-charlie", name: "Charlie", walletAddress: walletCharlie },
  ];

  const baseTrip = {
    id: tripId,
    name: "Tokyo Summer Voyage 2026",
    description: "Annual team offsite in Shibuya",
    created_by_wallet: walletAlice,
    member_wallets: [walletAlice, walletBob, walletCharlie],
    members,
    expense_ids: [expenseId1],
    settled: false,
    created_at: "2026-06-01T10:00:00.000Z",
    updated_at: "2026-06-01T11:00:00.000Z",
  };

  const sampleExpense1 = {
    id: expenseId1,
    trip_id: tripId,
    title: "Hotel Shibuya Suites",
    description: "3 nights group accommodation",
    total_amount: "300.0000000",
    currency: "XLM",
    split_mode: "equal",
    paid_by_member_id: "m-alice",
    members,
    shares: [
      { memberId: "m-alice", amount: "100.0000000", paid: true },
      { memberId: "m-bob", amount: "100.0000000", paid: false },
      { memberId: "m-charlie", amount: "100.0000000", paid: false },
    ],
    settled: false,
    version: 1,
    created_by_wallet: walletAlice,
    member_wallets: [walletAlice, walletBob, walletCharlie],
    created_at: "2026-06-01T11:00:00.000Z",
    updated_at: "2026-06-01T11:00:00.000Z",
  };

  const sampleExpense2 = {
    id: expenseId2,
    trip_id: tripId,
    title: "Welcome Dinner Izakaya",
    description: "Multi-course group dinner",
    total_amount: "150.0000000",
    currency: "XLM",
    split_mode: "custom",
    paid_by_member_id: "m-alice",
    members,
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
    created_by_wallet: walletAlice,
    member_wallets: [walletAlice, walletBob, walletCharlie],
    created_at: "2026-06-01T11:30:00.000Z",
    updated_at: "2026-06-01T11:40:00.000Z",
  };

  const sampleInvite = {
    id: inviteId,
    trip_id: tripId,
    token_hash: crypto.createHash("sha256").update("secret-invite-token-drill-2026").digest("hex"),
    role: "member",
    invited_by_wallet: walletAlice,
    invitee_wallet: walletBob,
    status: "accepted",
    expires_at: "2026-07-01T00:00:00.000Z",
    created_at: "2026-06-01T10:15:00.000Z",
  };

  const sampleIntent = {
    id: intentId,
    request_id: correlationRequestId,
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
    created_at: "2026-06-01T11:45:00.000Z",
    updated_at: "2026-06-01T11:45:00.000Z",
  };

  // ── Storage Encryption Keys & Receipts ──
  const keyId = "k-2026-v1";
  const keyMaterial = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const encryptionKeyRow = {
    key_id: keyId,
    algorithm: "aes-256-gcm",
    status: "active",
    key_material: keyMaterial,
    created_at: "2026-01-01T00:00:00.000Z",
    activated_at: "2026-01-01T00:00:00.000Z",
    revoked_at: null,
    erased_at: null,
  };

  const receipt1Id = "r0a80101-0000-4000-8000-000000000001";
  const receipt2Id = "r0a80101-0000-4000-8000-000000000002";
  const receipt3Id = "r0a80101-0000-4000-8000-000000000003";

  const receipt1Path = `receipts/${expenseId1}/${receipt1Id}.jpg`;
  const receipt2Path = `quarantine/${expenseId2}/${receipt2Id}.png`;
  const receipt3Path = `receipts/${expenseId1}/${receipt3Id}.pdf`;

  const receipt1Plaintext = Buffer.from("JFIF-HOTEL-SHIBUYA-RECEIPT-300XLM-2026", "utf8");
  const receipt2Plaintext = Buffer.from("PNG-IZAKAYA-RECEIPT-QUARANTINED-150XLM", "utf8");
  const receipt3ErasedSha = crypto.createHash("sha256").update("ERASED-RETENTION-RECEIPT").digest("hex");

  const receipt1Enc = encryptStorageObject({
    bytes: receipt1Plaintext,
    keyMaterial,
    keyId,
    storagePath: receipt1Path,
  });
  const receipt2Enc = encryptStorageObject({
    bytes: receipt2Plaintext,
    keyMaterial,
    keyId,
    storagePath: receipt2Path,
  });

  const receipt1Row = {
    id: receipt1Id,
    expense_id: expenseId1,
    storage_path: receipt1Path,
    file_name: "hotel-shibuya.jpg",
    content_type: "image/jpeg",
    size_bytes: receipt1Enc.byteSize,
    checksum_sha256: receipt1Enc.plaintextSha256,
    caption: "Hotel Shibuya check-in folio",
    status: "active",
    scan_result: { verdict: "clean", scanner: "drill-av" },
    uploaded_by_wallet: walletAlice,
    created_at: "2026-06-01T11:05:00.000Z",
    retain_until: "2028-06-01T11:05:00.000Z",
    removed_at: null,
    removed_by_wallet: null,
    removal_reason: null,
  };

  const receipt2Row = {
    id: receipt2Id,
    expense_id: expenseId2,
    storage_path: receipt2Path,
    file_name: "izakaya-bill.png",
    content_type: "image/png",
    size_bytes: receipt2Enc.byteSize,
    checksum_sha256: receipt2Enc.plaintextSha256,
    caption: "Quarantined scan pending review",
    status: "quarantined",
    scan_result: { verdict: "quarantine", scanner: "drill-av" },
    uploaded_by_wallet: walletAlice,
    created_at: "2026-06-01T11:35:00.000Z",
    retain_until: "2028-06-01T11:35:00.000Z",
    removed_at: null,
    removed_by_wallet: null,
    removal_reason: null,
  };

  const receipt3Row = {
    id: receipt3Id,
    expense_id: expenseId1,
    storage_path: receipt3Path,
    file_name: null,
    content_type: "application/pdf",
    size_bytes: 128,
    checksum_sha256: receipt3ErasedSha,
    caption: null,
    status: "removed",
    scan_result: { verdict: "clean" },
    uploaded_by_wallet: walletAlice,
    created_at: "2026-06-01T11:10:00.000Z",
    retain_until: "2026-06-01T11:34:00.000Z",
    removed_at: "2026-06-01T11:35:00.000Z",
    removed_by_wallet: null,
    removal_reason: "retention",
  };

  const objMeta1 = {
    id: "m0a80101-0000-4000-8000-000000000001",
    bucket: "expense-receipts",
    storage_path: receipt1Path,
    owner_wallet: walletAlice,
    expense_id: expenseId1,
    key_id: keyId,
    algorithm: "aes-256-gcm",
    iv: receipt1Enc.iv,
    auth_tag: receipt1Enc.authTag,
    ciphertext_sha256: receipt1Enc.ciphertextSha256,
    plaintext_sha256: receipt1Enc.plaintextSha256,
    byte_size: receipt1Enc.byteSize,
    status: "active",
    created_at: "2026-06-01T11:05:00.000Z",
    updated_at: "2026-06-01T11:05:00.000Z",
    last_rotated_at: null,
  };

  const objMeta2 = {
    id: "m0a80101-0000-4000-8000-000000000002",
    bucket: "expense-receipts",
    storage_path: receipt2Path,
    owner_wallet: walletAlice,
    expense_id: expenseId2,
    key_id: keyId,
    algorithm: "aes-256-gcm",
    iv: receipt2Enc.iv,
    auth_tag: receipt2Enc.authTag,
    ciphertext_sha256: receipt2Enc.ciphertextSha256,
    plaintext_sha256: receipt2Enc.plaintextSha256,
    byte_size: receipt2Enc.byteSize,
    status: "quarantined",
    created_at: "2026-06-01T11:35:00.000Z",
    updated_at: "2026-06-01T11:35:00.000Z",
    last_rotated_at: null,
  };

  const objMeta3 = {
    id: "m0a80101-0000-4000-8000-000000000003",
    bucket: "expense-receipts",
    storage_path: receipt3Path,
    owner_wallet: walletAlice,
    expense_id: expenseId1,
    key_id: keyId,
    algorithm: "aes-256-gcm",
    iv: "0".repeat(24),
    auth_tag: "0".repeat(32),
    ciphertext_sha256: "0".repeat(64),
    plaintext_sha256: receipt3ErasedSha,
    byte_size: 128,
    status: "erased",
    created_at: "2026-06-01T11:10:00.000Z",
    updated_at: "2026-06-01T11:35:00.000Z",
    last_rotated_at: null,
  };

  const accessLog1 = {
    id: "l0a80101-0000-4000-8000-000000000001",
    bucket: "expense-receipts",
    storage_path: receipt1Path,
    actor_wallet: walletAlice,
    action: "encrypt",
    status: "success",
    key_id: keyId,
    old_key_id: null,
    request_id: "req-receipt-001",
    created_at: "2026-06-01T11:05:00.000Z",
  };
  const accessLog2 = {
    id: "l0a80101-0000-4000-8000-000000000002",
    bucket: "expense-receipts",
    storage_path: receipt2Path,
    actor_wallet: walletAlice,
    action: "encrypt",
    status: "success",
    key_id: keyId,
    old_key_id: null,
    request_id: "req-receipt-002",
    created_at: "2026-06-01T11:35:00.000Z",
  };
  const accessLog3 = {
    id: "l0a80101-0000-4000-8000-000000000003",
    bucket: "expense-receipts",
    storage_path: receipt3Path,
    actor_wallet: "system:retention",
    action: "crypto_erase",
    status: "erased",
    key_id: keyId,
    old_key_id: null,
    request_id: `remove-${receipt3Id}`,
    created_at: "2026-06-01T11:35:00.000Z",
  };

  // ── Tamper-Evident Privileged Audits & Integrity Anchor ──
  const audit1Id = "a0a80101-0000-4000-8000-000000000001";
  const audit2Id = "a0a80101-0000-4000-8000-000000000002";
  const audit3Id = "a0a80101-0000-4000-8000-000000000003";

  const audit1Base = {
    sequenceId: 1,
    id: audit1Id,
    actorWallet: walletAlice,
    actorRole: "organizer",
    action: "trip.role.grant",
    decision: "allow",
    targetType: "role",
    targetId: `${tripId}:${walletBob}`,
    requestId: "req-audit-001",
    causationId: null,
    ipAddress: "10.0.0.1",
    metadata: { role: "member", tripId },
    prevEntryHash: GENESIS_HASH,
    createdAt: "2026-06-01T10:15:00.000Z",
  };
  const audit1Hash = computeAuditEntryHash(audit1Base);

  const audit2Base = {
    sequenceId: 2,
    id: audit2Id,
    actorWallet: "system:retention",
    actorRole: "system",
    action: "storage.crypto_erase",
    decision: "execute",
    targetType: "storage_object",
    targetId: receipt3Path,
    requestId: `remove-${receipt3Id}`,
    causationId: "req-audit-001",
    ipAddress: null,
    metadata: { reason: "retention", receiptId: receipt3Id },
    prevEntryHash: audit1Hash,
    createdAt: "2026-06-01T11:50:00.000Z",
  };
  const audit2Hash = computeAuditEntryHash(audit2Base);

  const audit3Base = {
    sequenceId: 3,
    id: audit3Id,
    actorWallet: walletAlice,
    actorRole: "admin",
    action: "export.trip_archive",
    decision: "approve",
    targetType: "export",
    targetId: tripId,
    requestId: correlationRequestId,
    causationId: "req-audit-001",
    ipAddress: "10.0.0.2",
    metadata: { format: "json", includeReceipts: true },
    prevEntryHash: audit2Hash,
    createdAt: "2026-06-01T11:50:05.000Z",
  };
  const audit3Hash = computeAuditEntryHash(audit3Base);

  const toAuditRow = (base, entryHash) => ({
    sequence_id: base.sequenceId,
    id: base.id,
    actor_wallet: base.actorWallet,
    actor_role: base.actorRole,
    action: base.action,
    decision: base.decision,
    target_type: base.targetType,
    target_id: base.targetId,
    request_id: base.requestId,
    causation_id: base.causationId,
    ip_address: base.ipAddress,
    metadata: base.metadata,
    prev_entry_hash: base.prevEntryHash,
    entry_hash: entryHash,
    created_at: base.createdAt,
  });

  const auditRow1 = toAuditRow(audit1Base, audit1Hash);
  const auditRow2 = toAuditRow(audit2Base, audit2Hash);
  const auditRow3 = toAuditRow(audit3Base, audit3Hash);

  const merkleRoot = computeAuditMerkleRoot([audit1Hash, audit2Hash, audit3Hash]);
  const anchorHash = crypto
    .createHash("sha256")
    .update(`1:3:3:${merkleRoot}`)
    .digest("hex");

  const auditAnchor = {
    id: "aa080101-0000-4000-8000-000000000001",
    start_sequence_id: 1,
    end_sequence_id: 3,
    entries_count: 3,
    merkle_root: merkleRoot,
    anchor_hash: anchorHash,
    anchored_by: "system",
    metadata: { checkpoint: "pre-pitr" },
    created_at: "2026-06-01T11:50:10.000Z",
  };

  // ── Transactional Outbox & Webhook Outbox ──
  const outboxDelivered = {
    id: "o0a80101-0000-4000-8000-000000000001",
    aggregate_type: "trip",
    aggregate_id: tripId,
    event_type: "trip.created",
    channel: "webhook",
    payload: { tripId, name: "Tokyo Summer Voyage 2026" },
    headers: { "x-trace-id": "00-1111-1111-01" },
    trace_id: "00-1111-1111-01",
    deduplication_key: `outbox:webhook:trip:${tripId}:created`,
    status: "delivered",
    attempts: 1,
    max_attempts: 5,
    backoff_ms: 1000,
    lease_id: null,
    leased_at: null,
    lease_expires_at: null,
    next_attempt_at: "2026-06-01T10:00:00.000Z",
    last_attempt_at: "2026-06-01T10:00:02.000Z",
    delivered_at: "2026-06-01T10:00:02.000Z",
    error_message: null,
    created_by_wallet: walletAlice,
    created_at: "2026-06-01T10:00:00.000Z",
    updated_at: "2026-06-01T10:00:02.000Z",
  };

  const outboxPending = {
    id: "o0a80101-0000-4000-8000-000000000002",
    aggregate_type: "expense",
    aggregate_id: expenseId2,
    event_type: "expense.settled",
    channel: "webhook",
    payload: { tripId, expenseId: expenseId2 },
    headers: { "x-trace-id": "00-2222-2222-01" },
    trace_id: "00-2222-2222-01",
    deduplication_key: `outbox:webhook:expense:${expenseId2}:settled`,
    status: "pending",
    attempts: 0,
    max_attempts: 5,
    backoff_ms: 1000,
    lease_id: null,
    leased_at: null,
    lease_expires_at: null,
    next_attempt_at: "2026-06-01T11:50:00.000Z",
    last_attempt_at: null,
    delivered_at: null,
    error_message: null,
    created_by_wallet: walletAlice,
    created_at: "2026-06-01T11:50:00.000Z",
    updated_at: "2026-06-01T11:50:00.000Z",
  };

  const outboxExpiredLease = {
    id: "o0a80101-0000-4000-8000-000000000003",
    aggregate_type: "settlement",
    aggregate_id: intentId,
    event_type: "settlement.recorded",
    channel: "reminder",
    payload: { tripId, intentId, memberId: "m-bob" },
    headers: { "x-trace-id": "00-3333-3333-01" },
    trace_id: "00-3333-3333-01",
    deduplication_key: `outbox:reminder:settlement:${intentId}:recorded`,
    status: "leased",
    attempts: 1,
    max_attempts: 5,
    backoff_ms: 1000,
    lease_id: "crashed-worker-node-9",
    leased_at: "2026-06-01T11:51:00.000Z",
    lease_expires_at: "2026-06-01T11:52:00.000Z", // expired before pitrTargetAt (11:55:00Z)
    next_attempt_at: "2026-06-01T11:51:00.000Z",
    last_attempt_at: "2026-06-01T11:51:00.000Z",
    delivered_at: null,
    error_message: null,
    created_by_wallet: walletAlice,
    created_at: "2026-06-01T11:50:30.000Z",
    updated_at: "2026-06-01T11:51:00.000Z",
  };

  const outboxFailedRetryable = {
    id: "o0a80101-0000-4000-8000-000000000004",
    aggregate_type: "expense",
    aggregate_id: expenseId1,
    event_type: "expense.created",
    channel: "analytics",
    payload: { tripId, expenseId: expenseId1 },
    headers: { "x-trace-id": "00-4444-4444-01" },
    trace_id: "00-4444-4444-01",
    deduplication_key: `outbox:analytics:expense:${expenseId1}:created`,
    status: "failed",
    attempts: 2,
    max_attempts: 5,
    backoff_ms: 1000,
    lease_id: null,
    leased_at: null,
    lease_expires_at: null,
    next_attempt_at: "2026-06-01T11:53:00.000Z",
    last_attempt_at: "2026-06-01T11:52:00.000Z",
    delivered_at: null,
    error_message: "503 upstream timeout",
    created_by_wallet: walletAlice,
    created_at: "2026-06-01T11:50:45.000Z",
    updated_at: "2026-06-01T11:52:00.000Z",
  };

  const outboxDeadLetter = {
    id: "o0a80101-0000-4000-8000-000000000005",
    aggregate_type: "expense",
    aggregate_id: expenseId1,
    event_type: "webhook.legacy_sink",
    channel: "webhook",
    payload: { tripId, deprecated: true },
    headers: { "x-trace-id": "00-5555-5555-01" },
    trace_id: "00-5555-5555-01",
    deduplication_key: `outbox:webhook:legacy:${expenseId1}`,
    status: "dead_letter",
    attempts: 5,
    max_attempts: 5,
    backoff_ms: 1000,
    lease_id: null,
    leased_at: null,
    lease_expires_at: null,
    next_attempt_at: "2026-06-01T11:52:00.000Z",
    last_attempt_at: "2026-06-01T11:52:00.000Z",
    delivered_at: null,
    error_message: "410 endpoint permanently gone",
    created_by_wallet: walletAlice,
    created_at: "2026-06-01T11:50:50.000Z",
    updated_at: "2026-06-01T11:52:00.000Z",
  };

  const webhookOutboxRow = {
    id: "w0a80101-0000-4000-8000-000000000001",
    endpoint_id: "ep-01",
    event_type: "settlement.recorded",
    payload: { tripId, intentId },
    status: "pending",
    attempts: 0,
    next_attempt_at: "2026-06-01T11:51:00.000Z",
    delivered_at: null,
    created_at: "2026-06-01T11:50:55.000Z",
    updated_at: "2026-06-01T11:50:55.000Z",
  };

  // ── Leased Reconciliation Queue & Worker Runs ──
  const reconJobRecorded = {
    id: "j0a80101-0000-4000-8000-000000000001",
    intent_id: intentId,
    trip_id: tripId,
    expense_id: expenseId2,
    member_id: "m-bob",
    payer_wallet: walletAlice,
    member_wallet: walletBob,
    asset: "XLM",
    amount: "70.0000000",
    amount_stroops: "700000000",
    expected_memo: `exp:${expenseId2}:m-bob`,
    request_id: correlationRequestId,
    tx_hash: sampleIntent.tx_hash,
    ledger: 5432198,
    status: "recorded",
    attempts: 1,
    max_attempts: 10,
    backoff_ms: 5000,
    dedupe_key: `intent:${intentId}`,
    lease_owner: null,
    lease_token: null,
    leased_at: null,
    lease_expires_at: null,
    claim_count: 1,
    lease_recoveries: 0,
    max_lease_recoveries: 3,
    verified_at: "2026-06-01T11:45:30.000Z",
    recorded_at: "2026-06-01T11:45:31.000Z",
    next_attempt_at: "2026-06-01T11:45:00.000Z",
    created_at: "2026-06-01T11:45:00.000Z",
    updated_at: "2026-06-01T11:45:31.000Z",
  };

  const crashedLeaseToken = "f0a80101-0000-4000-8000-000000000099";
  const pendingTxHash = "7d34ef567890abcdef0123456789abcdef0123456789abcdef0123456789abcd";
  const reconJobExpiredLease = {
    id: "j0a80101-0000-4000-8000-000000000002",
    intent_id: intentIdPending,
    trip_id: tripId,
    expense_id: expenseId1,
    member_id: "m-bob",
    payer_wallet: walletAlice,
    member_wallet: walletBob,
    asset: "XLM",
    amount: "100.0000000",
    amount_stroops: "1000000000",
    expected_memo: `exp:${expenseId1}:m-bob`,
    request_id: "req-settle-hotel-bob",
    tx_hash: pendingTxHash,
    ledger: 5432250,
    status: "confirmed_not_recorded",
    attempts: 1,
    max_attempts: 10,
    backoff_ms: 5000,
    dedupe_key: `intent:${intentIdPending}`,
    lease_owner: "crashed-recon-worker-1",
    lease_token: crashedLeaseToken,
    leased_at: "2026-06-01T11:51:00.000Z",
    lease_expires_at: "2026-06-01T11:52:30.000Z", // expired before pitrTargetAt
    claim_count: 1,
    lease_recoveries: 0,
    max_lease_recoveries: 3,
    verified_at: "2026-06-01T11:51:05.000Z",
    recorded_at: null,
    next_attempt_at: "2026-06-01T11:51:00.000Z",
    created_at: "2026-06-01T11:46:00.000Z",
    updated_at: "2026-06-01T11:51:05.000Z",
  };

  const reconJobDeadLetter = {
    id: "j0a80101-0000-4000-8000-000000000003",
    intent_id: null,
    trip_id: tripId,
    expense_id: expenseId1,
    member_id: "m-charlie",
    payer_wallet: walletAlice,
    member_wallet: walletCharlie,
    asset: "XLM",
    amount: "100.0000000",
    amount_stroops: "1000000000",
    expected_memo: `exp:${expenseId1}:m-charlie`,
    request_id: "req-settle-hotel-charlie-dlq",
    tx_hash: null,
    ledger: null,
    status: "dead_letter",
    attempts: 10,
    max_attempts: 10,
    backoff_ms: 5000,
    dedupe_key: `share:${expenseId1}:m-charlie:req-settle-hotel-charlie-dlq`,
    lease_owner: null,
    lease_token: null,
    leased_at: null,
    lease_expires_at: null,
    claim_count: 10,
    lease_recoveries: 0,
    max_lease_recoveries: 3,
    dead_lettered_at: "2026-06-01T11:52:00.000Z",
    dead_lettered_from: "not_submitted",
    dead_letter_reason: "MAX_ATTEMPTS_EXHAUSTED",
    verified_at: null,
    recorded_at: null,
    next_attempt_at: "2026-06-01T11:52:00.000Z",
    created_at: "2026-06-01T11:46:30.000Z",
    updated_at: "2026-06-01T11:52:00.000Z",
  };

  const pendingIntentRow = {
    id: intentIdPending,
    request_id: "req-settle-hotel-bob",
    trip_id: tripId,
    expense_id: expenseId1,
    member_id: "m-bob",
    payer_wallet: walletAlice,
    member_wallet: walletBob,
    amount: "100.0000000",
    currency: "XLM",
    status: "confirmed",
    tx_hash: pendingTxHash,
    ledger: 5432250,
    on_chain: false,
    idempotency_key: `${tripId}:${expenseId1}:m-bob:100.0000000`,
    created_at: "2026-06-01T11:46:00.000Z",
    updated_at: "2026-06-01T11:51:05.000Z",
  };

  const initialWorkerRun = {
    id: "run-0001",
    worker_id: "reconciliation-initial-worker",
    processed: 1,
    recorded: 1,
    escalated: 0,
    failed: 0,
    dead_lettered: 0,
    lease_lost: 0,
    started_at: "2026-06-01T11:45:00.000Z",
    finished_at: "2026-06-01T11:45:31.000Z",
  };

  const users = [
    { id: "u-1", wallet_address: walletAlice, display_name: "Alice" },
    { id: "u-2", wallet_address: walletBob, display_name: "Bob" },
    { id: "u-3", wallet_address: walletCharlie, display_name: "Charlie" },
  ];

  // Base snapshot at T_base (11:30:00Z)
  const baseTables = {
    schema_migrations: [{ version: "0033", name: "0033_reconciliation_claim_ownership" }],
    users,
    trips: [structuredClone(baseTrip)],
    expenses: [structuredClone(sampleExpense1)],
    trip_invites: [structuredClone(sampleInvite)],
    settlement_intents: [],
    expense_receipts: [structuredClone(receipt1Row)],
    object_encryption_keys: [structuredClone(encryptionKeyRow)],
    private_object_metadata: [structuredClone(objMeta1)],
    object_access_logs: [structuredClone(accessLog1)],
    privileged_audit_log: [structuredClone(auditRow1)],
    audit_integrity_anchors: [],
    transactional_outbox: [structuredClone(outboxDelivered)],
    webhook_outbox: [],
    reconciliation_queue: [],
    reconciliation_worker_runs: [],
    auth_challenges: [],
    auth_rate_limits: [],
  };

  // WAL entries from T_base through post-cutoff incident
  const walEntries = [
    {
      lsn: 101,
      timestamp: "2026-06-01T11:35:00.000Z",
      operations: [
        { table: "expense_receipts", op: "upsert", key: "id", row: structuredClone(receipt2Row) },
        { table: "expense_receipts", op: "upsert", key: "id", row: structuredClone(receipt3Row) },
        { table: "private_object_metadata", op: "upsert", key: "id", row: structuredClone(objMeta2) },
        { table: "private_object_metadata", op: "upsert", key: "id", row: structuredClone(objMeta3) },
        { table: "object_access_logs", op: "upsert", key: "id", row: structuredClone(accessLog2) },
        { table: "object_access_logs", op: "upsert", key: "id", row: structuredClone(accessLog3) },
      ],
    },
    {
      lsn: 102,
      timestamp: "2026-06-01T11:40:00.000Z",
      operations: [
        { table: "expenses", op: "upsert", key: "id", row: structuredClone(sampleExpense2) },
        {
          table: "trips",
          op: "upsert",
          key: "id",
          row: { ...structuredClone(baseTrip), expense_ids: [expenseId1, expenseId2], updated_at: "2026-06-01T11:40:00.000Z" },
        },
      ],
    },
    {
      lsn: 103,
      timestamp: "2026-06-01T11:45:00.000Z",
      operations: [
        { table: "settlement_intents", op: "upsert", key: "id", row: structuredClone(sampleIntent) },
        { table: "settlement_intents", op: "upsert", key: "id", row: structuredClone(pendingIntentRow) },
        { table: "reconciliation_queue", op: "upsert", key: "id", row: structuredClone(reconJobRecorded) },
        { table: "reconciliation_queue", op: "upsert", key: "id", row: structuredClone(reconJobExpiredLease) },
        { table: "reconciliation_queue", op: "upsert", key: "id", row: structuredClone(reconJobDeadLetter) },
        { table: "reconciliation_worker_runs", op: "upsert", key: "id", row: structuredClone(initialWorkerRun) },
      ],
    },
    {
      lsn: 104,
      timestamp: "2026-06-01T11:50:00.000Z",
      operations: [
        { table: "transactional_outbox", op: "upsert", key: "id", row: structuredClone(outboxPending) },
        { table: "transactional_outbox", op: "upsert", key: "id", row: structuredClone(outboxExpiredLease) },
        { table: "transactional_outbox", op: "upsert", key: "id", row: structuredClone(outboxFailedRetryable) },
        { table: "transactional_outbox", op: "upsert", key: "id", row: structuredClone(outboxDeadLetter) },
        { table: "webhook_outbox", op: "upsert", key: "id", row: structuredClone(webhookOutboxRow) },
        { table: "privileged_audit_log", op: "upsert", key: "id", row: structuredClone(auditRow2) },
        { table: "privileged_audit_log", op: "upsert", key: "id", row: structuredClone(auditRow3) },
        { table: "audit_integrity_anchors", op: "upsert", key: "id", row: structuredClone(auditAnchor) },
      ],
    },
    {
      lsn: 105,
      timestamp: lastCommittedAt,
      operations: [
        {
          table: "trips",
          op: "upsert",
          key: "id",
          row: { ...structuredClone(baseTrip), expense_ids: [expenseId1, expenseId2], updated_at: lastCommittedAt },
        },
      ],
    },
    {
      lsn: 106,
      timestamp: postTargetIncidentAt, // Post-PITR target corruption; MUST be excluded
      operations: [
        {
          table: "trips",
          op: "upsert",
          key: "id",
          row: { ...structuredClone(baseTrip), name: "CORRUPTED_TRIP_AFTER_TARGET", updated_at: postTargetIncidentAt },
        },
        {
          table: "expenses",
          op: "upsert",
          key: "id",
          row: {
            ...structuredClone(sampleExpense1),
            id: "e0a80101-0000-4000-8000-999999999999",
            title: "Spurious Post-Incident Expense",
          },
        },
      ],
    },
  ];

  // Expected canonical state at PITR target (for reconciliation comparisons)
  const expectedAtPitr = {
    trips: [{ ...structuredClone(baseTrip), expense_ids: [expenseId1, expenseId2], updated_at: lastCommittedAt }],
    expenses: [structuredClone(sampleExpense1), structuredClone(sampleExpense2)],
    trip_invites: [structuredClone(sampleInvite)],
    settlement_intents: [structuredClone(sampleIntent), structuredClone(pendingIntentRow)],
    expense_receipts: [structuredClone(receipt1Row), structuredClone(receipt2Row), structuredClone(receipt3Row)],
    object_encryption_keys: [structuredClone(encryptionKeyRow)],
    private_object_metadata: [structuredClone(objMeta1), structuredClone(objMeta2), structuredClone(objMeta3)],
    object_access_logs: [structuredClone(accessLog1), structuredClone(accessLog2), structuredClone(accessLog3)],
    privileged_audit_log: [structuredClone(auditRow1), structuredClone(auditRow2), structuredClone(auditRow3)],
    audit_integrity_anchors: [structuredClone(auditAnchor)],
    transactional_outbox: [
      structuredClone(outboxDelivered),
      structuredClone(outboxPending),
      structuredClone(outboxExpiredLease),
      structuredClone(outboxFailedRetryable),
      structuredClone(outboxDeadLetter),
    ],
    webhook_outbox: [structuredClone(webhookOutboxRow)],
    reconciliation_queue: [
      structuredClone(reconJobRecorded),
      structuredClone(reconJobExpiredLease),
      structuredClone(reconJobDeadLetter),
    ],
    reconciliation_worker_runs: [structuredClone(initialWorkerRun)],
    users,
  };

  const storageInventory = [
    {
      bucket: "expense-receipts",
      storagePath: receipt1Path,
      keyId,
      byteSize: receipt1Enc.byteSize,
      ciphertextSha256: receipt1Enc.ciphertextSha256,
      plaintextSha256: receipt1Enc.plaintextSha256,
      status: "active",
    },
    {
      bucket: "expense-receipts",
      storagePath: receipt2Path,
      keyId,
      byteSize: receipt2Enc.byteSize,
      ciphertextSha256: receipt2Enc.ciphertextSha256,
      plaintextSha256: receipt2Enc.plaintextSha256,
      status: "quarantined",
    },
  ];

  const storageBlobs = {
    [receipt1Path]: receipt1Enc.ciphertext,
    [receipt2Path]: receipt2Enc.ciphertext,
  };

  const simulatedHorizonTxs = {
    [sampleIntent.tx_hash]: { txHash: sampleIntent.tx_hash, ledger: 5432198, confirmed: true },
    [pendingTxHash]: { txHash: pendingTxHash, ledger: 5432250, confirmed: true },
  };

  return {
    baseSnapshotAt,
    lastCommittedAt,
    pitrTargetAt,
    postTargetIncidentAt,
    baseTables,
    walEntries,
    storageInventory,
    storageBlobs,
    simulatedHorizonTxs,
    expectedAtPitr,
    // Keep #308 compatibility properties at top level too
    trips: expectedAtPitr.trips,
    expenses: expectedAtPitr.expenses,
    trip_invites: expectedAtPitr.trip_invites,
    settlement_intents: expectedAtPitr.settlement_intents,
    users,
  };
}

// ─── Core Trip/Expense/Invite/Intent Assertions (#308 Compatibility) ──────────

export function runRecoveryAssertions(original, recovered) {
  const origTrip = original.trips[0];
  const recTrip = recovered.trips[0];
  assert.strictEqual(recTrip.id, origTrip.id, "Trip ID must recover identically");
  assert.strictEqual(recTrip.name, origTrip.name, "Trip name must recover identically");
  assert.strictEqual(recTrip.created_by_wallet, origTrip.created_by_wallet);
  assert.deepStrictEqual(recTrip.member_wallets, origTrip.member_wallets, "Member wallets array must match");
  assert.deepStrictEqual(recTrip.members, origTrip.members, "Members JSONB payload must match");
  assert.strictEqual(recTrip.settled, origTrip.settled);

  assert.strictEqual(recovered.expenses.length, original.expenses.length, "All expenses must recover");
  for (let i = 0; i < original.expenses.length; i++) {
    const origExp = original.expenses[i];
    const recExp = recovered.expenses.find((e) => e.id === origExp.id);
    assert.ok(recExp, `Expense [${origExp.id}] must exist after recovery`);
    assert.strictEqual(recExp.title, origExp.title, `Expense [${i}] title must match`);
    assert.strictEqual(recExp.total_amount, origExp.total_amount);
    assert.strictEqual(recExp.split_mode, origExp.split_mode);
    assert.strictEqual(recExp.version, origExp.version, `Expense [${i}] version must match`);
    assert.strictEqual(recExp.settled, origExp.settled);
    assert.deepStrictEqual(recExp.shares, origExp.shares, `Expense [${i}] share allocations must match`);
  }

  const origInvite = original.trip_invites[0];
  const recInvite = recovered.trip_invites[0];
  assert.strictEqual(recInvite.id, origInvite.id, "Invite ID must match");
  assert.strictEqual(recInvite.token_hash, origInvite.token_hash, "Token hash must match");
  assert.strictEqual(recInvite.role, origInvite.role);
  assert.strictEqual(recInvite.status, origInvite.status);
  assert.strictEqual(recInvite.expires_at, origInvite.expires_at);

  const origIntent = original.settlement_intents[0];
  const recIntent = recovered.settlement_intents.find((s) => s.id === origIntent.id);
  assert.ok(recIntent, "Primary settlement intent must recover");
  assert.strictEqual(recIntent.request_id, origIntent.request_id, "Correlation request ID must match");
  assert.strictEqual(recIntent.status, "recorded", "Settlement status must be recorded");
  assert.strictEqual(recIntent.tx_hash, origIntent.tx_hash, "Transaction hash must match");
  assert.strictEqual(recIntent.ledger, origIntent.ledger, "Ledger sequence must match");
  assert.strictEqual(recIntent.on_chain, true, "On-chain verification status must match");
  assert.strictEqual(recIntent.idempotency_key, origIntent.idempotency_key);

  const exp1 = recovered.expenses.find((e) => e.title === "Hotel Shibuya Suites");
  const exp2 = recovered.expenses.find((e) => e.title === "Welcome Dinner Izakaya");
  assert.ok(exp1 && exp2, "Expected sampled expenses must be present");
  assert.strictEqual(recIntent.expense_id, exp2.id, "Intent must reference recovered expense");
  assert.strictEqual(recIntent.trip_id, recTrip.id, "Intent must reference recovered trip");
  assert.strictEqual(recInvite.trip_id, recTrip.id, "Invite must reference recovered trip");
  assert.strictEqual(exp1.trip_id, recTrip.id, "Expense must reference recovered trip");
}

// ─── Isolated Drill Phase Implementations ─────────────────────────────────────

function applyWalOperation(tables, operation) {
  const { table, op, key, row } = operation;
  if (!Array.isArray(tables[table])) {
    tables[table] = [];
  }
  const rows = tables[table];
  if (op === "upsert") {
    const idx = rows.findIndex((r) => r[key] === row[key]);
    if (idx >= 0) {
      rows[idx] = structuredClone(row);
    } else {
      rows.push(structuredClone(row));
    }
  } else if (op === "delete") {
    tables[table] = rows.filter((r) => r[key] !== row[key]);
  }
}

function verifyAuditChainAndAnchors(auditRows, anchorRows) {
  const sorted = [...auditRows].sort((a, b) => a.sequence_id - b.sequence_id);
  let expectedPrev = GENESIS_HASH;
  let expectedSeq = 1;

  for (const row of sorted) {
    assert.strictEqual(row.sequence_id, expectedSeq, `Audit sequence gap at ${row.sequence_id}`);
    assert.strictEqual(row.prev_entry_hash, expectedPrev, `Broken audit chain at seq ${row.sequence_id}`);
    const recomputed = computeAuditEntryHash({
      sequenceId: row.sequence_id,
      id: row.id,
      actorWallet: row.actor_wallet,
      actorRole: row.actor_role,
      action: row.action,
      decision: row.decision,
      targetType: row.target_type,
      targetId: row.target_id,
      requestId: row.request_id,
      causationId: row.causation_id,
      ipAddress: row.ip_address,
      metadata: row.metadata || {},
      prevEntryHash: row.prev_entry_hash,
      createdAt: row.created_at,
    });
    assert.strictEqual(row.entry_hash, recomputed, `Audit entry hash mismatch at seq ${row.sequence_id}`);
    expectedPrev = row.entry_hash;
    expectedSeq += 1;
  }

  for (const anchor of anchorRows) {
    const covered = sorted.filter(
      (r) => r.sequence_id >= anchor.start_sequence_id && r.sequence_id <= anchor.end_sequence_id,
    );
    assert.strictEqual(covered.length, anchor.entries_count, `Anchor ${anchor.id} entry count mismatch`);
    const root = computeAuditMerkleRoot(covered.map((r) => r.entry_hash));
    assert.strictEqual(root, anchor.merkle_root, `Anchor ${anchor.id} Merkle root mismatch`);
    const expectedAnchorHash = crypto
      .createHash("sha256")
      .update(`${anchor.start_sequence_id}:${anchor.end_sequence_id}:${anchor.entries_count}:${root}`)
      .digest("hex");
    assert.strictEqual(expectedAnchorHash, anchor.anchor_hash, `Anchor ${anchor.id} digest mismatch`);
  }

  return { verifiedEntries: sorted.length, verifiedAnchors: anchorRows.length };
}

function recoverOutboxInIsolation(tables, restoreNowIso) {
  const restoreNowMs = Date.parse(restoreNowIso);
  const workerId = `isolated-outbox-${crypto.randomUUID().slice(0, 8)}`;
  const dispatchedKeys = new Set();
  let duplicateDispatches = 0;
  let recoveredCount = 0;
  let preservedDeliveredCount = 0;
  let preservedDeadLetterCount = 0;

  for (const row of tables.transactional_outbox) {
    if (row.status === "delivered") {
      preservedDeliveredCount += 1;
      continue;
    }
    if (row.status === "dead_letter") {
      preservedDeadLetterCount += 1;
      continue;
    }

    const leaseExpired =
      row.status === "leased" && row.lease_expires_at && Date.parse(row.lease_expires_at) < restoreNowMs;
    const retryDue =
      row.status === "failed" &&
      row.attempts < row.max_attempts &&
      Date.parse(row.next_attempt_at) <= restoreNowMs;
    const pendingDue = row.status === "pending" && Date.parse(row.next_attempt_at) <= restoreNowMs;

    if (!leaseExpired && !retryDue && !pendingDue) {
      continue;
    }

    // Claim with worker lease, deduplicate, and complete
    row.status = "leased";
    row.lease_id = workerId;
    row.leased_at = restoreNowIso;
    row.attempts += 1;

    if (dispatchedKeys.has(row.deduplication_key)) {
      duplicateDispatches += 1;
    } else {
      dispatchedKeys.add(row.deduplication_key);
      recoveredCount += 1;
    }

    row.status = "delivered";
    row.delivered_at = restoreNowIso;
    row.lease_id = null;
    row.lease_expires_at = null;
    row.error_message = null;
    row.updated_at = restoreNowIso;
  }

  // Also recover due webhook_outbox entries
  for (const row of tables.webhook_outbox || []) {
    if (row.status === "delivered") continue;
    if (Date.parse(row.next_attempt_at) <= restoreNowMs) {
      row.status = "delivered";
      row.attempts += 1;
      row.delivered_at = restoreNowIso;
      row.updated_at = restoreNowIso;
      recoveredCount += 1;
    }
  }

  assert.strictEqual(duplicateDispatches, 0, "Outbox deduplication must prevent duplicate dispatches");
  assert.strictEqual(preservedDeliveredCount, 1, "Pre-existing delivered event must remain untouched");
  assert.strictEqual(preservedDeadLetterCount, 1, "Dead-letter outbox event must be preserved");
  assert.strictEqual(recoveredCount, 4, "All 4 recoverable outbox/webhook events must deliver in isolation");

  return { recoveredCount, preservedDeliveredCount, preservedDeadLetterCount, duplicateDispatches };
}

function reconcileJobsInIsolation(tables, simulatedHorizonTxs, restoreNowIso) {
  const restoreNowMs = Date.parse(restoreNowIso);
  const workerId = `isolated-recon-${crypto.randomUUID().slice(0, 8)}`;

  // 1. Verify lease fencing: a stale token from a crashed worker cannot modify a job once reclaimed
  const jobToReclaim = tables.reconciliation_queue.find((j) => j.status === "confirmed_not_recorded");
  assert.ok(jobToReclaim, "Expected an in-flight reconciliation job with an expired lease");
  const staleLeaseToken = jobToReclaim.lease_token;
  assert.ok(
    jobToReclaim.lease_expires_at && Date.parse(jobToReclaim.lease_expires_at) < restoreNowMs,
    "Expired lease must be older than restore timestamp",
  );

  const freshLeaseToken = crypto.randomUUID();
  jobToReclaim.lease_owner = workerId;
  jobToReclaim.lease_token = freshLeaseToken;
  jobToReclaim.leased_at = restoreNowIso;
  jobToReclaim.lease_expires_at = new Date(restoreNowMs + 90_000).toISOString();
  jobToReclaim.claim_count += 1;
  jobToReclaim.lease_recoveries += 1;

  // Attempt fenced write with stale token (must be discarded)
  const applyFencedFinish = (jobId, token, ledger) => {
    const job = tables.reconciliation_queue.find((j) => j.id === jobId && j.lease_token === token);
    if (!job) return false;
    job.status = "recorded";
    job.ledger = ledger;
    job.recorded_at = restoreNowIso;
    job.lease_owner = null;
    job.lease_token = null;
    job.lease_expires_at = null;
    job.updated_at = restoreNowIso;
    return true;
  };

  const staleAccepted = applyFencedFinish(jobToReclaim.id, staleLeaseToken, 9999999);
  assert.strictEqual(staleAccepted, false, "Stale lease token write must be rejected by fencing");

  // 2. Verify on-chain tx proof and finish with fresh token
  const chainTx = simulatedHorizonTxs[jobToReclaim.tx_hash];
  assert.ok(chainTx && chainTx.confirmed, "On-chain Horizon proof must exist for reclaimed job");
  const freshAccepted = applyFencedFinish(jobToReclaim.id, freshLeaseToken, chainTx.ledger);
  assert.strictEqual(freshAccepted, true, "Fresh lease token finish must succeed");

  // Update matching settlement intent and expense share
  const intent = tables.settlement_intents.find((s) => s.id === jobToReclaim.intent_id);
  assert.ok(intent, "Reclaimed job must link to a recovered settlement intent");
  intent.status = "recorded";
  intent.on_chain = true;
  intent.ledger = chainTx.ledger;
  intent.updated_at = restoreNowIso;

  const expense = tables.expenses.find((e) => e.id === jobToReclaim.expense_id);
  assert.ok(expense, "Reclaimed job must link to a recovered expense");
  const share = expense.shares.find((s) => s.memberId === jobToReclaim.member_id);
  assert.ok(share, "Reclaimed job must link to a recovered expense share");
  share.paid = true;
  share.txHash = jobToReclaim.tx_hash;

  tables.reconciliation_worker_runs.push({
    id: "run-0002-recovery",
    worker_id: workerId,
    processed: 1,
    recorded: 1,
    escalated: 0,
    failed: 0,
    dead_lettered: 0,
    lease_lost: 0,
    started_at: restoreNowIso,
    finished_at: restoreNowIso,
  });

  // 3. Reconcile all jobs against settlement_intents & expenses
  const recordedJobs = tables.reconciliation_queue.filter((j) => j.status === "recorded");
  const deadLetterJobs = tables.reconciliation_queue.filter((j) => j.status === "dead_letter");
  assert.strictEqual(recordedJobs.length, 2, "Both valid settlement jobs must reconcile to recorded");
  assert.strictEqual(deadLetterJobs.length, 1, "Dead-letter job must remain preserved");

  for (const job of recordedJobs) {
    assert.strictEqual(job.lease_token, null, "Recorded jobs must have released lease tokens");
    const linkedIntent = tables.settlement_intents.find((s) => s.id === job.intent_id);
    assert.ok(linkedIntent && linkedIntent.status === "recorded" && linkedIntent.on_chain === true);
    assert.strictEqual(linkedIntent.tx_hash, job.tx_hash);
  }

  return {
    totalJobs: tables.reconciliation_queue.length,
    recordedJobs: recordedJobs.length,
    deadLetterJobs: deadLetterJobs.length,
    fencedStaleWriteRejected: !staleAccepted,
  };
}

// ─── Main Drill Execution ────────────────────────────────────────────────────

export async function executeRestoreDrill(options = {}) {
  const startTime = Date.now();
  const quiet = Boolean(options.jsonOnly);
  const log = (...args) => {
    if (!quiet) console.log(...args);
  };

  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-recovery-drill-"));
  const backupsDir = path.join(sandboxDir, "backups");
  const backupObjectsDir = path.join(backupsDir, "objects");
  const isolatedDbDir = path.join(sandboxDir, "isolated-db");
  const isolatedStorageDir = path.join(sandboxDir, "isolated-storage", "expense-receipts");

  fs.mkdirSync(backupObjectsDir, { recursive: true });
  fs.mkdirSync(isolatedDbDir, { recursive: true });
  fs.mkdirSync(isolatedStorageDir, { recursive: true });

  const passkey = "rehearsal-drill-aes-gcm-master-key-32b!";
  const sampleData = generateSampleDataset();
  const pitrTargetAt = options.targetTime || sampleData.pitrTargetAt;

  try {
    log(`\n${BOLD}=== Stellar-star Full Disaster Recovery Rehearsal Drill (#480) ===${RESET}`);
    log(`Isolated Sandbox: ${sandboxDir}\n`);

    // ── Phase 1: Encrypted Backup Creation & Automated Verification ──
    log(`[Drill Phase 1] Creating & verifying encrypted backup artifacts in isolation...`);
    const baseArchivePath = path.join(backupsDir, "base-snapshot.enc.json");
    const walArchivePath = path.join(backupsDir, "pitr-wal.enc.json");
    const inventoryArchivePath = path.join(backupsDir, "storage-inventory.enc.json");

    const baseDump = {
      metadata: {
        exportedAt: sampleData.baseSnapshotAt,
        supabaseUrl: "isolated-drill-sandbox",
        tables: Object.fromEntries(
          Object.entries(sampleData.baseTables).map(([table, rows]) => [table, rows.length]),
        ),
      },
      tables: sampleData.baseTables,
      storageInventory: sampleData.storageInventory.filter((o) => o.status === "active"),
      manifest: buildBackupManifest(
        sampleData.baseTables,
        sampleData.storageInventory.filter((o) => o.status === "active"),
        { exportedAt: sampleData.baseSnapshotAt, pitrCheckpointAt: sampleData.baseSnapshotAt, walLsn: 100 },
      ),
    };

    const walBundle = {
      metadata: {
        exportedAt: sampleData.postTargetIncidentAt,
        walStartLsn: 101,
        walEndLsn: 106,
      },
      entries: sampleData.walEntries,
      walChecksum: sha256Hex(sampleData.walEntries),
    };

    const inventoryBundle = {
      metadata: {
        exportedAt: sampleData.lastCommittedAt,
        bucket: "expense-receipts",
      },
      objects: sampleData.storageInventory,
      inventoryChecksum: sha256Hex(sampleData.storageInventory),
    };

    fs.writeFileSync(baseArchivePath, JSON.stringify(encryptPayload(baseDump, passkey), null, 2), "utf8");
    fs.writeFileSync(walArchivePath, JSON.stringify(encryptPayload(walBundle, passkey), null, 2), "utf8");
    fs.writeFileSync(inventoryArchivePath, JSON.stringify(encryptPayload(inventoryBundle, passkey), null, 2), "utf8");

    for (const [storagePath, blob] of Object.entries(sampleData.storageBlobs)) {
      const dest = path.join(backupObjectsDir, storagePath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, blob);
    }

    // Verify encrypted base archive via backup-supabase.mjs verification logic
    const verifiedBase = verifyEncryptedBackupFile(baseArchivePath, passkey);
    assert.strictEqual(verifiedBase.verified, true);
    assert.strictEqual(verifiedBase.manifestValid, true);

    const verifiedWal = decryptPayload(JSON.parse(fs.readFileSync(walArchivePath, "utf8")), passkey);
    assert.strictEqual(sha256Hex(verifiedWal.entries), verifiedWal.walChecksum, "WAL archive checksum must match");

    const verifiedInv = decryptPayload(JSON.parse(fs.readFileSync(inventoryArchivePath, "utf8")), passkey);
    assert.strictEqual(
      sha256Hex(verifiedInv.objects),
      verifiedInv.inventoryChecksum,
      "Storage inventory archive checksum must match",
    );

    // Negative verification checks: wrong key, ciphertext tampering, manifest checksum tampering
    let wrongKeyRejected = false;
    try {
      verifyEncryptedBackupFile(baseArchivePath, "wrong-encryption-passkey-should-fail");
    } catch {
      wrongKeyRejected = true;
    }
    assert.strictEqual(wrongKeyRejected, true, "Wrong encryption key must fail verification");

    const tamperedEnvelope = JSON.parse(fs.readFileSync(baseArchivePath, "utf8"));
    const cipherBuf = Buffer.from(tamperedEnvelope.ciphertext, "base64");
    cipherBuf[10] ^= 0xff;
    tamperedEnvelope.ciphertext = cipherBuf.toString("base64");
    let tamperDetected = false;
    try {
      decryptPayload(tamperedEnvelope, passkey);
    } catch {
      tamperDetected = true;
    }
    assert.strictEqual(tamperDetected, true, "Tampered ciphertext must be rejected by GCM auth tag");

    const manifestTamperedDump = structuredClone(baseDump);
    manifestTamperedDump.tables.trips.push({ id: "forged-trip" });
    let manifestTamperDetected = false;
    try {
      verifyBackupArchive(manifestTamperedDump);
    } catch {
      manifestTamperDetected = true;
    }
    assert.strictEqual(manifestTamperDetected, true, "Manifest tampering must be detected");

    log(`${GREEN}  ✓ Encrypted archives & manifest checksums verified (tamper & wrong-key defenses active).${RESET}`);

    // ── Phase 2: Point-in-Time DB Restore in Isolation ──
    log(`\n[Drill Phase 2] Executing point-in-time DB restore in isolation (target: ${pitrTargetAt})...`);
    const restoredTables = structuredClone(verifiedBase.data.tables);
    const pitrCutoffMs = Date.parse(pitrTargetAt);
    let walEntriesReplayed = 0;
    let walEntriesExcludedAfterTarget = 0;
    let lastReplayedTimestamp = sampleData.baseSnapshotAt;

    const sortedWal = [...verifiedWal.entries].sort((a, b) => a.lsn - b.lsn);
    for (const entry of sortedWal) {
      if (Date.parse(entry.timestamp) <= pitrCutoffMs) {
        for (const op of entry.operations) {
          applyWalOperation(restoredTables, op);
        }
        walEntriesReplayed += 1;
        lastReplayedTimestamp = entry.timestamp;
      } else {
        walEntriesExcludedAfterTarget += 1;
      }
    }

    assert.strictEqual(walEntriesReplayed, 5, "Pre-cutoff WAL entries (LSN 101..105) must replay");
    assert.strictEqual(walEntriesExcludedAfterTarget, 1, "Post-cutoff WAL entry (LSN 106) must be excluded");
    assert.strictEqual(restoredTables.trips[0].name, "Tokyo Summer Voyage 2026", "Post-cutoff corruption must not appear");
    assert.strictEqual(
      restoredTables.expenses.some((e) => e.title === "Spurious Post-Incident Expense"),
      false,
      "Post-cutoff spurious expense must not appear",
    );

    const restoredDbStateFile = path.join(isolatedDbDir, "restored-db.json");
    fs.writeFileSync(restoredDbStateFile, JSON.stringify(restoredTables, null, 2), "utf8");

    const rpoMs = pitrCutoffMs - Date.parse(lastReplayedTimestamp);
    assert.ok(rpoMs >= 0 && rpoMs <= RPO_TARGET_MS, `Measured RPO ${rpoMs}ms exceeds target ${RPO_TARGET_MS}ms`);
    log(
      `${GREEN}  ✓ PITR restore replayed ${walEntriesReplayed} WAL entries, excluded ${walEntriesExcludedAfterTarget} post-cutoff entry (RPO: ${rpoMs}ms).${RESET}`,
    );

    // ── Phase 3: Object Inventory Restore in Isolation ──
    log(`\n[Drill Phase 3] Restoring private storage object inventory in isolation...`);
    const keyMap = new Map(
      restoredTables.object_encryption_keys.map((k) => [k.key_id, k]),
    );
    let restoredObjectsCount = 0;

    for (const invObj of verifiedInv.objects) {
      const srcBlobPath = path.join(backupObjectsDir, invObj.storagePath);
      const destBlobPath = path.join(isolatedStorageDir, invObj.storagePath);
      assert.ok(fs.existsSync(srcBlobPath), `Missing backup blob for ${invObj.storagePath}`);
      fs.mkdirSync(path.dirname(destBlobPath), { recursive: true });
      fs.copyFileSync(srcBlobPath, destBlobPath);

      const diskCipher = fs.readFileSync(destBlobPath);
      const diskCipherSha = sha256Hex(diskCipher);
      assert.strictEqual(diskCipherSha, invObj.ciphertextSha256, `Ciphertext digest mismatch for ${invObj.storagePath}`);

      const metaRow = restoredTables.private_object_metadata.find((m) => m.storage_path === invObj.storagePath);
      assert.ok(metaRow, `Metadata row missing for ${invObj.storagePath}`);
      assert.strictEqual(metaRow.ciphertext_sha256, diskCipherSha);

      const keyRow = keyMap.get(metaRow.key_id);
      assert.ok(keyRow && keyRow.key_material, `Encryption key ${metaRow.key_id} missing`);

      const decryptedBytes = decryptStorageObject({
        ciphertext: diskCipher,
        keyMaterial: keyRow.key_material,
        keyId: metaRow.key_id,
        storagePath: metaRow.storage_path,
        iv: metaRow.iv,
        authTag: metaRow.auth_tag,
      });
      const plainSha = sha256Hex(decryptedBytes);
      assert.strictEqual(plainSha, metaRow.plaintext_sha256, `Plaintext digest mismatch for ${invObj.storagePath}`);
      assert.strictEqual(decryptedBytes.length, metaRow.byte_size, `Byte size mismatch for ${invObj.storagePath}`);

      // Verify AAD binding rejects path replanting
      assert.throws(
        () =>
          decryptStorageObject({
            ciphertext: diskCipher,
            keyMaterial: keyRow.key_material,
            keyId: metaRow.key_id,
            storagePath: "receipts/wrong/path.jpg",
            iv: metaRow.iv,
            authTag: metaRow.auth_tag,
          }),
        /unable to authenticate|Unsupported state/i,
      );

      restoredObjectsCount += 1;
    }

    // Verify crypto-erased receipt has no restored object on disk and zeroed encryption metadata
    const removedReceipts = restoredTables.expense_receipts.filter((r) => r.status === "removed");
    for (const removed of removedReceipts) {
      assert.strictEqual(
        fs.existsSync(path.join(isolatedStorageDir, removed.storage_path)),
        false,
        `Crypto-erased receipt ${removed.storage_path} must not be restored to storage`,
      );
      const erasedMeta = restoredTables.private_object_metadata.find((m) => m.storage_path === removed.storage_path);
      assert.ok(erasedMeta && erasedMeta.status === "erased" && erasedMeta.iv === "0".repeat(24));
    }

    log(
      `${GREEN}  ✓ Restored & verified ${restoredObjectsCount} encrypted storage objects + ${removedReceipts.length} crypto-erased tombstone.${RESET}`,
    );

    // ── Phase 4: Outbox Recovery in Isolation ──
    log(`\n[Drill Phase 4] Executing outbox recovery & deduplication in isolation...`);
    const outboxStats = recoverOutboxInIsolation(restoredTables, pitrTargetAt);
    log(
      `${GREEN}  ✓ Recovered ${outboxStats.recoveredCount} due/expired-lease outbox events (0 duplicate dispatches, ${outboxStats.preservedDeadLetterCount} dead-letter preserved).${RESET}`,
    );

    // ── Phase 5: Reconcile Sampled Trips, Receipts, Audits, and Jobs ──
    log(`\n[Drill Phase 5] Reconciling sampled trips, receipts, audits, and jobs...`);

    // 5a. Trips, expenses, invites, primary settlement intent
    runRecoveryAssertions(sampleData.expectedAtPitr, restoredTables);
    log(`${GREEN}  ✓ Trips, expenses, invites, and primary settlement intent reconciled.${RESET}`);

    // 5b. Receipts reconciliation (DB metadata <-> encryption metadata <-> access logs <-> disk objects)
    assert.strictEqual(restoredTables.expense_receipts.length, sampleData.expectedAtPitr.expense_receipts.length);
    for (const receipt of restoredTables.expense_receipts) {
      const parentExpense = restoredTables.expenses.find((e) => e.id === receipt.expense_id);
      assert.ok(parentExpense, `Receipt ${receipt.id} must link to a recovered expense`);
      const encMeta = restoredTables.private_object_metadata.find((m) => m.storage_path === receipt.storage_path);
      assert.ok(encMeta, `Receipt ${receipt.id} must have private_object_metadata`);
      assert.strictEqual(encMeta.plaintext_sha256, receipt.checksum_sha256);
      assert.strictEqual(encMeta.byte_size, receipt.size_bytes);
      const accessLog = restoredTables.object_access_logs.find((l) => l.storage_path === receipt.storage_path);
      assert.ok(accessLog && accessLog.request_id, `Receipt ${receipt.id} must have correlated object_access_logs`);
      if (receipt.status !== "removed") {
        assert.ok(fs.existsSync(path.join(isolatedStorageDir, receipt.storage_path)));
      }
    }
    log(`${GREEN}  ✓ Receipts (${restoredTables.expense_receipts.length}) reconciled across DB, encryption metadata, logs, and disk.${RESET}`);

    // 5c. Audits reconciliation (hash chain + Merkle integrity anchors)
    const auditStats = verifyAuditChainAndAnchors(
      restoredTables.privileged_audit_log,
      restoredTables.audit_integrity_anchors,
    );
    assert.strictEqual(auditStats.verifiedEntries, 3);
    assert.strictEqual(auditStats.verifiedAnchors, 1);
    log(
      `${GREEN}  ✓ Audits reconciled (${auditStats.verifiedEntries} chained entries, ${auditStats.verifiedAnchors} Merkle integrity anchor).${RESET}`,
    );

    // 5d. Jobs reconciliation (fencing, lease recovery, Horizon proof, intent + share update)
    const jobStats = reconcileJobsInIsolation(restoredTables, sampleData.simulatedHorizonTxs, pitrTargetAt);
    assert.strictEqual(jobStats.fencedStaleWriteRejected, true);
    assert.strictEqual(jobStats.recordedJobs, 2);
    log(
      `${GREEN}  ✓ Jobs reconciled (${jobStats.recordedJobs} recorded, ${jobStats.deadLetterJobs} dead-letter, stale lease fenced).${RESET}`,
    );

    // Persist final reconciled isolated state
    fs.writeFileSync(restoredDbStateFile, JSON.stringify(restoredTables, null, 2), "utf8");

    const rtoMs = Date.now() - startTime;
    assert.ok(rtoMs <= RTO_TARGET_MS, `Measured RTO ${rtoMs}ms exceeds target ${RTO_TARGET_MS}ms`);

    const result = {
      passed: true,
      encryptedVerified: true,
      tamperDetected,
      wrongKeyRejected,
      manifestTamperDetected,
      pitrRestored: true,
      pitrTargetAt,
      lastCommittedAt: lastReplayedTimestamp,
      walEntriesReplayed,
      walEntriesExcludedAfterTarget,
      objectInventoryRestored: true,
      outboxRecovered: true,
      reconciled: {
        trips: true,
        receipts: true,
        audits: true,
        jobs: true,
      },
      counts: {
        trips: restoredTables.trips.length,
        expenses: restoredTables.expenses.length,
        receipts: restoredTables.expense_receipts.length,
        restoredObjects: restoredObjectsCount,
        audits: auditStats.verifiedEntries,
        auditAnchors: auditStats.verifiedAnchors,
        outboxEvents: restoredTables.transactional_outbox.length + restoredTables.webhook_outbox.length,
        outboxRecovered: outboxStats.recoveredCount,
        reconciliationJobs: jobStats.totalJobs,
        jobsReconciled: jobStats.recordedJobs,
      },
      rpoMs,
      rpoTargetMs: RPO_TARGET_MS,
      onChainRpoMs: 0,
      rtoMs,
      rtoTargetMs: RTO_TARGET_MS,
    };

    lastDrillResult = result;

    log("\n" + "═".repeat(65));
    log(`${GREEN}${BOLD}✓ FULL RECOVERY DRILL COMPLETED SUCCESSFULLY!${RESET}`);
    log(`Measured RPO (PITR WAL lag): ${rpoMs}ms (target <= ${RPO_TARGET_MS}ms, on-chain RPO: 0ms)`);
    log(`Measured RTO (isolated end-to-end): ${rtoMs}ms (target <= ${RTO_TARGET_MS}ms)`);
    log(`Reconciled: trips=${result.counts.trips}, receipts=${result.counts.receipts}, audits=${result.counts.audits}, jobs=${result.counts.jobsReconciled}/${result.counts.reconciliationJobs}`);
    log("═".repeat(65) + "\n");

    return result;
  } finally {
    if (!options.keepSandbox) {
      fs.rmSync(sandboxDir, { recursive: true, force: true });
    }
  }
}

let lastDrillResult = null;

/** Writes the drill outcome as a release-readiness evidence envelope (#447, #480). */
export function writeDrillEvidence(outPath, result, now = new Date()) {
  const envelope = {
    name: "restore-drill",
    collectedAt: now.toISOString(),
    source: "scripts/recovery-drill.mjs",
    ...(process.env.GITHUB_SHA ? { commit: process.env.GITHUB_SHA } : {}),
    data: result,
  };
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(path.resolve(outPath), JSON.stringify(envelope, null, 2) + "\n");
  return envelope;
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isDirectRun) {
  const evidenceIdx = process.argv.indexOf("--evidence-out");
  const evidenceOut = evidenceIdx >= 0 ? process.argv[evidenceIdx + 1] : null;
  const targetIdx = process.argv.indexOf("--target-time");
  const targetTime = targetIdx >= 0 ? process.argv[targetIdx + 1] : undefined;
  const jsonOnly = process.argv.includes("--json");

  executeRestoreDrill({ targetTime, jsonOnly })
    .then(
      (result) => ({ ok: Boolean(result?.passed), result }),
      (err) => {
        if (!jsonOnly) {
          console.error(`${RED}✗ Restore drill failed: ${err?.message ?? err}${RESET}`);
        }
        return {
          ok: false,
          result: {
            passed: false,
            encryptedVerified: false,
            tamperDetected: false,
            pitrRestored: false,
            objectInventoryRestored: false,
            outboxRecovered: false,
            reconciled: { trips: false, receipts: false, audits: false, jobs: false },
            rpoMs: null,
            rtoMs: null,
            error: err?.message ?? String(err),
          },
        };
      },
    )
    .then(({ ok, result }) => {
      if (jsonOnly) {
        console.log(JSON.stringify(result, null, 2));
      }
      if (evidenceOut) {
        writeDrillEvidence(evidenceOut, ok && lastDrillResult ? lastDrillResult : result);
        if (!jsonOnly) {
          console.log(`Evidence written to ${evidenceOut}.`);
        }
      }
      process.exit(ok ? 0 : 1);
    });
}
