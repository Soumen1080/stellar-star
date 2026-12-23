/**
 * Shape of the `public` schema created by supabase-setup.sql.
 *
 * Kept hand-written (rather than generated) so it stays reviewable alongside
 * the SQL file. When you change supabase-setup.sql, change this too — the whole
 * data layer is typed through it.
 *
 * Everything here is a `type` alias rather than an `interface`: supabase-js
 * constrains the schema to `Record<string, GenericTable>`, and only type
 * aliases get the implicit index signature that satisfies it. An interface
 * silently resolves every query to `never`.
 */

import type { Action, Destination, Edition } from "@/lib/catalog/publishing";
import type { CatalogDestination, CatalogPackage, CatalogDeparture } from "./catalog";
import type { AllowedImageMime, CropPreset, ImageState, ImageVariantMap } from "@/lib/catalog/images";
import type { Rule } from "@/lib/bookings/feeRules";
import type {
  HouseholdChoreCompletionRow,
  HouseholdChorePreferenceRow,
  HouseholdChoreRow,
} from "./householdChore";

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

/** Columns the database owns. Clients never send them on insert or update. */
type ServerManaged = "id" | "created_at" | "updated_at" | "member_wallets";

export type CatalogAssetRow = {
  id: string;
  sha256: string;
  storage_key: string;
  mime_type: AllowedImageMime;
  byte_size: number;
  width: number;
  height: number;
  metadata_stripped: boolean;
  status: "staged" | "ready" | "failed" | "retired";
  variants: ImageVariantMap;
  created_by: string;
  created_at: string;
};

export type CatalogImageRow = {
  id: string;
  destination_id: string;
  asset_id: string;
  replaces_id: string | null;
  position: number;
  is_cover: boolean;
  focal_x: number;
  focal_y: number;
  crop_preset: CropPreset;
  alt_text: string;
  credit: string;
  usage_permission: string;
  caption: string;
  state: ImageState;
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type DestinationAliasRow = {
  id: string;
  destination_id: string;
  alias: string;
  normalized: string;
  locale: string | null;
  created_by: string | null;
  created_at: string;
};

export type SubscriptionRow = {
  id: string;
  provider: string;
  renewal_cadence: string;
  next_renewal_at: string;
  owner_id: string;
  share_rule: string;
  expected_amount: number;
  currency: string;
  cancellation_notes: string | null;
  created_at: string;
  updated_at: string;
};

export type SubscriptionPriceRow = {
  id: string;
  subscription_id: string;
  amount: number;
  currency: string;
  effective_at: string;
  recorded_at: string;
};

export type DestinationRevisionRow = {
  slug: string;
  revision: number;
  action: Action;
  content: Destination;
  actor_wallet: string;
  created_at: string;
};

export type UserRow = {
  id: string;
  wallet_address: string;
  display_name: string;
  created_at: string;
  updated_at: string;
  last_login_at: string;
};

export type ExpenseRow = {
  category?: string | null;
  tags?: string[];
  id: string;
  title: string;
  description: string | null;
  total_amount: string;
  currency: string;
  exchange_rate: string | null;
  exchange_rate_timestamp: string | null;
  /** Provenance columns from migration 0010; frozen after insert. */
  exchange_rate_source: string | null;
  entered_amount: string | null;
  settlement_asset: string;
  split_mode: "equal" | "custom";
  paid_by_member_id: string;
  members: Json;
  shares: Json;
  settled: boolean;
  version: number;
  created_by_wallet: string;
  /** Derived by the `sync_member_wallets` trigger — read-only from the client. */
  member_wallets: string[];
  created_at: string;
  updated_at: string;
  voided?: boolean;
  voided_at?: string | null;
  voided_by_wallet?: string | null;
  void_reason?: string | null;
  correction_of_expense_id?: string | null;
  correction_type?: 'reversal' | 'adjustment' | 'offset' | null;
  correction_reason?: string | null;
};

export type ExpenseAuditEventRow = {
  id: string;
  expense_id: string;
  action: 'voided' | 'correction_created' | 'reversal_created' | 'adjustment_created';
  actor_wallet: string;
  reason: string;
  metadata: Json;
  created_at: string;
};

export type TripRow = {
  id: string;
  name: string;
  description: string | null;
  members: Json;
  expense_ids: string[];
  settled: boolean;
  created_by_wallet: string;
  /** Derived by the `sync_member_wallets` trigger — read-only from the client. */
  member_wallets: string[];
  /** `date` columns (migration 0008); ISO YYYY-MM-DD strings. */
  starts_on: string | null;
  ends_on: string | null;
  recurring_rules: Json;
  permissions: Json;
  source_template_id: string | null;
  copied_from_trip_id: string | null;
  workspace?: Json | null;
  household_coordination_enabled: boolean;
  created_at: string;
  updated_at: string;
};

export type TripTemplateRow = {
  id: string; owner_wallet: string; name: string; description: string | null;
  members: Json; recurring_rules: Json; permissions: Json; duration_days: number | null;
  source_trip_id: string | null; created_at: string; updated_at: string;
};
export type TripCopyEventRow = {
  id: string; idempotency_key: string; operation: "trip_to_template" | "template_to_trip" | "trip_to_trip";
  actor_wallet: string; source_kind: "template" | "trip"; source_id: string;
  target_kind: "template" | "trip"; target_id: string; summary: Json; created_at: string;
};
export type TripTemplateUpdate = Partial<Omit<TripTemplateRow, "id" | "owner_wallet" | "created_at" | "updated_at">>;
export type ContactRow = {
  id: string; owner_wallet: string; display_name: string; wallet_address: string | null;
  wallet_verified: boolean; claimed_by_wallet: string | null; verified_at: string | null;
  invite_destination: string | null; invite_channel: "email" | "phone" | "other" | null;
  claim_token_hash: string | null; claim_expires_at: string | null; created_at: string; updated_at: string;
};
export type ContactWalletChangeRow = {
  id: string; contact_id: string; owner_wallet: string; contact_name: string;
  old_wallet: string | null; new_wallet: string; status: "pending_notice" | "applied" | "cancelled";
  affected_trip_ids: string[]; notice_until: string; verified: boolean; created_at: string; applied_at: string | null;
};


export type PaymentReminderRow = {
  id: string;
  trip_id: string;
  expense_id: string;
  member_id: string;
  recipient_wallet: string;
  sender_wallet: string;
  amount: string;
  asset: string;
  note: string | null;
  trigger: "manual" | "schedule";
  schedule_id: string | null;
  state: "delivered" | "read" | "dismissed" | "cancelled" | "muted";
  channels: string[];
  created_at: string;
  updated_at: string;
  read_at: string | null;
};

export type ReminderEventRow = {
  id: string;
  reminder_id: string | null;
  actor_wallet: string;
  kind: string;
  channel: "in_app" | "email" | "push" | null;
  detail: string | null;
  created_at: string;
};

export type ReminderPreferencesRow = {
  wallet: string;
  email_opt_in: boolean;
  email_address: string | null;
  push_opt_in: boolean;
  push_endpoint: string | null;
  muted_trip_ids: string[];
  muted_sender_wallets: string[];
  created_at: string;
  updated_at: string;
};

export type ReminderScheduleRow = {
  id: string;
  trip_id: string;
  owner_wallet: string;
  interval_days: number;
  next_run_at: string;
  active: boolean;
  created_at: string;
  updated_at: string;
};
export type ExportAuditEventRow = {
  id: string;
  actor_wallet: string;
  export_kind: "archive";
  status: "served" | "rate_limited" | "forbidden" | "failed";
  trip_ids: string[];
  trip_count: number;
  expense_count: number;
  byte_size: number;
  content_sha256: string | null;
  request_id: string | null;
  client_ip_hash: string | null;
  created_at: string;
};

export type SettlementProposalRow = {
  id: string;
  trip_id: string;
  creator_wallet: string;
  content_hash: string;
  snapshot: Json;
  status: "open" | "revoked" | "superseded" | "invalidated";
  expires_at: string;
  revoked_reason: string | null;
  created_at: string;
  updated_at: string;
};

export type SettlementProposalResponseRow = {
  id: string;
  proposal_id: string;
  member_id: string;
  wallet: string;
  decision: "approve" | "reject" | "request_edit";
  reason: string | null;
  content_hash: string;
  created_at: string;
};

export type ExpenseDisputeRow = {
  id: string; trip_id: string; expense_id: string; share_member_id: string;
  opened_by_wallet: string; category: "incorrect_amount" | "incorrect_split" | "not_shared" | "duplicate" | "already_paid" | "missing_context" | "other"; comment: string; evidence_receipt_ids: string[];
  status: "open" | "upheld" | "resolved"; created_at: string; resolved_at: string | null;
};

export type ExpenseDisputeEventRow = {
  id: string; dispute_id: string; actor_wallet: string;
  action: "opened" | "upheld" | "dismissed" | "adjusted";
  reason: string; created_at: string;
};

export type TripRoleAuditRow = {
  id: string;
  trip_id: string;
  member_id: string;
  previous_role: "owner" | "organizer" | "contributor" | "viewer" | "custom";
  next_role: "owner" | "organizer" | "contributor" | "viewer" | "custom";
  previous_custom_permissions: string[];
  next_custom_permissions: string[];
  changed_by_wallet: string;
  created_at: string;
};

export type AuthChallengeRow = {
  nonce: string;
  address: string;
  expiration: number;
  created_at: string;
};

export type AuthRateLimitRow = {
  key: string;
  count: number;
  window_start: number;
  updated_at: string;
};

export type TripInviteRow = {
  id: string;
  trip_id: string;
  token_hash: string;
  member_id: string | null;
  created_by_wallet: string;
  expires_at: string;
  max_uses: number;
  uses: number;
  revoked: boolean;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

export type SettlementIntentRow = {
  id: string;
  idempotency_key: string;
  request_id: string;
  trip_id: string;
  expense_id: string;
  member_id: string;
  payer_wallet: string;
  member_wallet: string;
  amount: string;
  currency: string;
  status: "pending" | "submitting" | "submitted" | "recorded" | "failed" | "cancelled";
  tx_hash: string | null;
  /** `bigint` in Postgres; supabase-js returns it as a number. */
  ledger: number | null;
  on_chain: boolean;
  error_message: string | null;
  quote_metadata: Json | null;
  created_by_wallet: string;
  created_at: string;
  updated_at: string;
  expires_at: string;
};

export type SettlementAttestationRow = {
  id: string;
  tx_hash: string;
  expense_id: string;
  member: string;
  /** `numeric(30)` — carried as a string so large values keep full precision. */
  amount_stroops: string;
  nonce: string;
  expires_at: number;
  signature: string;
  created_at: string;
};

export type ReconciliationJobStatusValue =
  | "not_submitted"
  | "submitted_not_confirmed"
  | "confirmed_not_recorded"
  | "recorded"
  | "escalated"
  | "failed"
  | "dead_letter";

export type ReconciliationJobRow = {
  id: string;
  intent_id: string | null;
  trip_id: string;
  expense_id: string;
  member_id: string;
  payer_wallet: string;
  member_wallet: string;
  asset: string;
  amount: string;
  amount_stroops: string;
  expected_memo: string | null;
  request_id: string | null;
  tx_hash: string | null;
  ledger: number | null;
  status: ReconciliationJobStatusValue;
  attempts: number;
  max_attempts: number;
  backoff_ms: number;
  last_attempt_at: string | null;
  next_attempt_at: string;
  escalation_reason: string | null;
  error_message: string | null;
  verified_at: string | null;
  recorded_at: string | null;
  created_at: string;
  updated_at: string;
  /** Leased queue (migration 0026, #416). */
  dedupe_key: string | null;
  lease_owner: string | null;
  lease_token: string | null;
  leased_at: string | null;
  lease_expires_at: string | null;
  heartbeat_at: string | null;
  claim_count: number;
  lease_recoveries: number;
  max_lease_recoveries: number;
  dead_lettered_at: string | null;
  dead_lettered_from: string | null;
  dead_letter_reason: string | null;
};

export type TransactionalOutboxRow = {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  channel: "webhook" | "reminder" | "analytics";
  payload: Json;
  headers: Json;
  trace_id: string;
  deduplication_key: string;
  status: "pending" | "leased" | "delivered" | "failed" | "dead_letter";
  attempts: number;
  max_attempts: number;
  backoff_ms: number;
  lease_id: string | null;
  leased_at: string | null;
  lease_expires_at: string | null;
  next_attempt_at: string;
  last_attempt_at: string | null;
  delivered_at: string | null;
  error_message: string | null;
  created_by_wallet: string | null;
  created_at: string;
  updated_at: string;
};

export type DeletedAccountRow = {
  wallet_address: string;
  deleted_at: string;
  reason: string;
};

export type AccountDeletionEvidenceRow = {
  id: string;
  request_id: string;
  step: string;
  outcome: string;
  counts: Json;
  created_at: string;
};

export type AccountDeletionRequestsRow = {
  id: string;
  wallet_address: string;
  state: string;
  current_step: string | null;
  completed_steps: string[];
  requested_at: string;
  updated_at: string;
  completed_at: string | null;
};

export type AccountLegalHoldsRow = {
  wallet_address: string;
  hold_reference: string;
  created_at: string;
  released_at: string | null;
};

export type AuditIntegrityAnchorsRow = {
  id: string;
  start_sequence_id: number;
  end_sequence_id: number;
  entries_count: number;
  merkle_root: string;
  anchor_hash: string;
  anchored_by: string;
  metadata: Json;
  created_at: string;
};

export type FinancialTransitionEventsRow = {
  id: number;
  expense_id: string;
  actor_wallet: string | null;
  transition: string;
  reason: string;
  before_state: Json;
  after_state: Json;
  created_at: string;
};

export type PrivilegedAuditLogRow = {
  sequence_id: number;
  id: string;
  actor_wallet: string;
  actor_role: string;
  action: string;
  decision: string;
  target_type: string;
  target_id: string;
  request_id: string | null;
  causation_id: string | null;
  ip_address: string | null;
  metadata: Json;
  prev_entry_hash: string;
  entry_hash: string;
  created_at: string;
};

export type SettlementIntentEventsRow = {
  id: number;
  intent_id: string;
  actor_wallet: string | null;
  from_status: string | null;
  to_status: string;
  tx_hash: string | null;
  created_at: string;
};

export type TenantQuotaLimitsRow = {
  wallet_address: string;
  objects_limit: number;
  bytes_limit: number;
  jobs_per_minute: number;
  events_per_minute: number;
  requests_per_minute: number;
  updated_at: string;
};

export type TenantQuotaObjectsRow = {
  resource_id: string;
  wallet_address: string;
  byte_count: number;
  created_at: string;
};

export type TenantQuotaUsageRow = {
  wallet_address: string;
  metric: string;
  window_start: number;
  used: number;
};

export type WebhookEndpointsRow = {
  id: string;
  wallet_address: string;
  url: string;
  secret: string;
  events: string[];
  description: string | null;
  active: boolean;
  consecutive_failures: number;
  disabled_at: string | null;
  created_at: string;
  updated_at: string;
};

export type WebhookOutboxRow = {
  id: string;
  endpoint_id: string;
  event: string;
  payload: Json;
  status: string;
  attempts: number;
  next_attempt_at: string;
  locked_until: string | null;
  status_code: number | null;
  last_error: string | null;
  created_at: string;
  delivered_at: string | null;
};

export type DatabaseQueryTraceRow = {
  id: string;
  route: string;
  request_id: string;
  operation: string;
  table_name: string | null;
  duration_ms: number;
  query_count: number;
  rows_count: number;
  status: "ok" | "slow" | "chatty" | "timeout" | "error";
  error_code: string | null;
  created_at: string;
};

export type SponsoredAccountRow = {
  operation_id?: string | null;
  account: string;
  /** `numeric(30)` — carried as a string so large values keep full precision. */
  locked_stroops: string;
  status: "active" | "revoked" | "reclaimed";
  created_at_ms: number;
  last_active_at_ms: number;
  sponsored_by: string;
  revoked_at_ms: number | null;
  created_at: string;
};

export type SponsorshipInviteRow = {
  id: string;
  inviter: string;
  invitee: string;
  created_at_ms: number;
  created_at: string;
};

export type ExpenseReceiptRow = {
  id: string;
  /** NULL once the expense is deleted; the retention sweep then purges the file. */
  expense_id: string | null;
  storage_path: string;
  file_name: string | null;
  content_type: string;
  size_bytes: number;
  checksum_sha256: string;
  caption: string | null;
  status: "active" | "quarantined" | "removed";
  scan_result: Json;
  uploaded_by_wallet: string;
  created_at: string;
  retain_until: string;
  removed_at: string | null;
  removed_by_wallet: string | null;
  removal_reason: "user" | "retention" | "expense_deleted" | null;
};

/** Issue #452: OCR job queue row. */
export type OcrJobRow = {
  id: string;
  receipt_id: string;
  expense_id: string | null;
  trip_id: string | null;
  wallet: string;
  status: "pending" | "leased" | "completed" | "failed" | "cancelled";
  priority: number;
  leased_at: string | null;
  leased_by: string | null;
  lease_expires_at: string | null;
  timeout_ms: number;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
};

/** Issue #452: OCR result with confidence and provenance. */
export type OcrResultRow = {
  id: string;
  job_id: string;
  receipt_id: string;
  raw_text: string | null;
  confidence: number | null;
  parsed_fields: Json;
  line_items: Json;
  engine: string;
  engine_version: string | null;
  worker_id: string | null;
  processing_ms: number | null;
  reviewed: boolean;
  reviewed_at: string | null;
  reviewed_by: string | null;
  created_at: string;
};

/** Issue #452: OCR quota configuration. */
export type OcrQuotaConfigRow = {
  id: string;
  scope: "global" | "user" | "trip";
  max_jobs: number;
  window_seconds: number;
  max_file_bytes: number;
  max_concurrent: number;
  created_at: string;
  updated_at: string;
};

/** Issue #451: Receipt upload intent row. */
export type ReceiptUploadIntentRow = {
  id: string;
  expense_id: string;
  wallet: string;
  idempotency_key: string;
  status: "pending" | "quarantined" | "promoted" | "rejected" | "abandoned";
  file_name: string | null;
  content_type: string | null;
  size_bytes: number | null;
  checksum_sha256: string | null;
  caption: string | null;
  storage_path: string | null;
  promoted_path: string | null;
  scan_result: Json;
  receipt_id: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
};

/** Issue #453: Managed object encryption key row. */
export type ObjectEncryptionKeyRow = {
  key_id: string;
  algorithm: "aes-256-gcm" | "chacha20-poly1305";
  status: "active" | "retiring" | "revoked" | "erased";
  key_material: string | null;
  created_at: string;
  activated_at: string;
  revoked_at: string | null;
  erased_at: string | null;
};

/** Issue #453: Private object encryption metadata row. */
export type PrivateObjectMetadataRow = {
  id: string;
  bucket: string;
  storage_path: string;
  owner_wallet: string;
  expense_id: string | null;
  key_id: string;
  algorithm: "aes-256-gcm" | "chacha20-poly1305";
  iv: string;
  auth_tag: string;
  ciphertext_sha256: string;
  plaintext_sha256: string;
  byte_size: number;
  status: "active" | "quarantined" | "erased" | "deleted";
  created_at: string;
  updated_at: string;
  last_rotated_at: string | null;
};

/** Issue #453: Object access log row. */
export type ObjectAccessLogRow = {
  id: string;
  bucket: string;
  storage_path: string;
  actor_wallet: string;
  action: "encrypt" | "decrypt" | "read_metadata" | "rotate" | "delete" | "crypto_erase";
  status: "success" | "forbidden" | "failed" | "erased";
  key_id: string | null;
  old_key_id: string | null;
  request_id: string;
  client_ip_hash: string | null;
  error_message: string | null;
  created_at: string;
};

export type RecurringTemplateRow = {
  id: string;
  trip_id: string | null;
  title: string;
  description: string | null;
  category: string | null;
  tags: string[];
  currency: string;
  amount_kind: "fixed" | "variable";
  /** Fixed amount, or the pre-fill estimate for a variable one. */
  amount: string | null;
  split_mode: "equal" | "custom";
  paid_by_member_id: string;
  members: Json;
  cadence_unit: "day" | "week" | "month" | "year";
  cadence_interval: number;
  start_date: string;
  end_date: string | null;
  generate_from: string;
  reminder_lead_days: number | null;
  status: "active" | "paused" | "ended";
  version: number;
  created_by_wallet: string;
  /** Derived by the `sync_member_wallets` trigger — read-only from the client. */
  member_wallets: string[];
  created_at: string;
  updated_at: string;
};

export type RecurringExceptionRow = {
  id: string;
  template_id: string;
  occurrence_date: string;
  action: "skip" | "override";
  overrides: Json;
  created_by_wallet: string;
  created_at: string;
};

export type ExpenseDraftRow = {
  id: string;
  template_id: string;
  template_version: number;
  /** Copied from the template by trigger. */
  trip_id: string | null;
  occurrence_date: string;
  payload: Json;
  status: "pending" | "saved" | "dismissed";
  expense_id: string | null;
  /** Copied from the template by trigger — read-only from the client. */
  member_wallets: string[];
  created_at: string;
  resolved_at: string | null;
  resolved_by_wallet: string | null;
};

export type TripBudgetRow = {
  trip_id: string;
  currency: string;
  total_amount: string | null;
  category_caps: Json;
  thresholds: number[];
  version: number;
  created_by_wallet: string;
  created_at: string;
  updated_at: string;
};

export type BudgetAlertRow = {
  id: string;
  trip_id: string;
  scope: string;
  threshold: number;
  spent_at_crossing: string;
  fired_at: string;
  cleared_at: string | null;
};

export type BudgetAlertMuteRow = {
  trip_id: string;
  member_wallet: string;
  created_at: string;
};

export type SchemaMigrationRow = {
  version: string;
  name: string;
  applied_at: string;
  checksum: string;
  migration_id?: string | null;
  sequence?: number | null;
  manifest_checksum?: string | null;
};

export type SupportAuditLogRow = {
  id: string;
  staff_identifier: string;
  query_type: string;
  query_value: string;
  results_count: number;
  ip_address: string;
  user_agent: string | null;
  created_at: string;
};

export type SupportCorrectiveActionRow = {
  id: string;
  action_type: string;
  target_id: string;
  target_type: string;
  ticket_ref: string;
  reason: string;
  details: Json;
  proposed_by: string;
  proposed_at: string;
  approved_by: string | null;
  approved_at: string | null;
  status: "pending_approval" | "approved" | "executed" | "rejected" | "expired";
  execution_result: Json | null;
  created_at: string;
};

export type IdempotencyRecordRow = {
  key: string;
  wallet_address: string;
  endpoint: string;
  request_fingerprint: string;
  status: "pending" | "completed" | "failed";
  response_status: number | null;
  /** Allowlisted replay summary (#414); NULL once redacted or omitted for size. */
  response_body: Json;
  created_at: string;
  locked_until: string;
  response_digest: string | null;
  response_bytes: number | null;
  replay_omitted: boolean;
  completed_at: string | null;
  replay_expires_at: string | null;
  redacted_at: string | null;
};

export type ReconciliationWorkerRunRow = {
  id: string;
  request_id: string;
  actor_kind: "cron" | "staff";
  actor_id: string;
  trigger: "schedule" | "manual";
  batch_size: number;
  batches: number;
  wallet_filter: string | null;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  outcome: "succeeded" | "failed";
  processed: number;
  recorded: number;
  escalated: number;
  pending: number;
  failed: number;
  error_count: number;
  errored_job_ids: string[];
  failure_code: string | null;
  created_at: string;
  /** Migration 0026 (#416): lease owner used for the run's claims. */
  worker_id: string | null;
  dead_lettered: number;
  lease_lost: number;
};

export type Database = {
  public: {
    Tables: {
      booking_prices: { Row: Rule; Insert: never; Update: never; Relationships: [] };
      catalog_destinations: {
        Row: CatalogDestination;
        Insert: Omit<CatalogDestination, "id"> & { id?: string };
        Update: Partial<Omit<CatalogDestination, "id">>;
        Relationships: [];
      };
      catalog_packages: {
        Row: CatalogPackage;
        Insert: Omit<CatalogPackage, "id"> & { id?: string };
        Update: Partial<Omit<CatalogPackage, "id" | "destination_id">>;
        Relationships: [];
      };
      catalog_departures: {
        Row: CatalogDeparture;
        Insert: Omit<CatalogDeparture, "id" | "reserved_seats">;
        Update: Partial<Omit<CatalogDeparture, "id" | "package_id" | "reserved_seats">>;
        Relationships: [];
      };
      catalog_media_assets: {
        Row: CatalogAssetRow;
        Insert: Omit<CatalogAssetRow, "created_at">;
        Update: Partial<Omit<CatalogAssetRow, ServerManaged>>;
        Relationships: [];
      };
      catalog_destination_images: {
        Row: CatalogImageRow;
        Insert: Omit<CatalogImageRow, "created_at" | "updated_at">;
        Update: Partial<Omit<CatalogImageRow, "id" | "created_at">>;
        Relationships: [{
          foreignKeyName: "catalog_destination_images_asset_id_fkey";
          columns: ["asset_id"];
          isOneToOne: false;
          referencedRelation: "catalog_media_assets";
          referencedColumns: ["id"];
        }];
      };
      destination_aliases: {
        Row: DestinationAliasRow;
        Insert: Omit<DestinationAliasRow, ServerManaged | "normalized">;
        Update: Partial<Omit<DestinationAliasRow, ServerManaged | "normalized">>;
        Relationships: [];
      };
      subscriptions: {
        Row: SubscriptionRow;
        Insert: Omit<SubscriptionRow, "created_at" | "updated_at">;
        Update: Partial<Omit<SubscriptionRow, ServerManaged>>;
        Relationships: [];
      };
      subscription_price_history: {
        Row: SubscriptionPriceRow;
        Insert: Omit<SubscriptionPriceRow, "recorded_at">;
        Update: never;
        Relationships: [];
      };
      destination_revisions: {
        Row: DestinationRevisionRow;
        Insert: Omit<DestinationRevisionRow, "created_at">;
        Update: never;
        Relationships: [];
      };
      users: {
        Row: UserRow;
        Insert: {
          id?: string;
          wallet_address: string;
          display_name: string;
          created_at?: string;
          updated_at?: string;
          last_login_at?: string;
        };
        Update: {
          wallet_address?: string;
          display_name?: string;
          last_login_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      expenses: {
        Row: ExpenseRow;
        Insert: Omit<
          ExpenseRow,
          ServerManaged | "version" | "exchange_rate_source" | "entered_amount" | "settlement_asset"
        > & {
          id?: string;
          created_at?: string;
          currency?: string;
          settled?: boolean;
          version?: number;
          exchange_rate_source?: string | null;
          entered_amount?: string | null;
          settlement_asset?: string;
        };
        // `created_by_wallet` and the amount/rate/provenance fields are absent
        // by design: the database freezes them on update.
        Update: Partial<
          Omit<
            ExpenseRow,
            | ServerManaged
            | "created_by_wallet"
            | "total_amount"
            | "currency"
            | "exchange_rate"
            | "exchange_rate_timestamp"
            | "exchange_rate_source"
            | "entered_amount"
            | "settlement_asset"
          >
        >;
        Relationships: [];
      };
      trips: {
        Row: TripRow;
        // The structure columns from migration 0008 all have database defaults.
        Insert: Omit<
          TripRow,
          | ServerManaged
          | "starts_on"
          | "ends_on"
          | "recurring_rules"
          | "permissions"
          | "source_template_id"
          | "copied_from_trip_id"
          | "household_coordination_enabled"
        > & {
          id?: string;
          created_at?: string;
          expense_ids?: string[];
          settled?: boolean;
          starts_on?: string | null;
          ends_on?: string | null;
          recurring_rules?: Json;
          permissions?: Json;
          source_template_id?: string | null;
          copied_from_trip_id?: string | null;
          household_coordination_enabled?: boolean;
        };
        // Copy provenance is written once, by create_trip_from_copy.
        Update: Partial<
          Omit<TripRow, ServerManaged | "created_by_wallet" | "source_template_id" | "copied_from_trip_id">
        >;
        Relationships: [];
      };
      trip_role_audit: {
        Row: TripRoleAuditRow;
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      household_chores: {
        Row: HouseholdChoreRow;
        Insert: Omit<HouseholdChoreRow, "id" | "rotation_cursor" | "active" | "created_at" | "updated_at"> & {
          id?: string;
          rotation_cursor?: number;
          active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Pick<HouseholdChoreRow, "active">>;
        Relationships: [];
      };
      household_chore_completions: {
        Row: HouseholdChoreCompletionRow;
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      household_chore_preferences: {
        Row: HouseholdChorePreferenceRow;
        Insert: Pick<HouseholdChorePreferenceRow, "trip_id" | "wallet_address"> &
          Partial<Pick<HouseholdChorePreferenceRow, "opted_out" | "updated_at">>;
        Update: Partial<Pick<HouseholdChorePreferenceRow, "opted_out" | "updated_at">>;
        Relationships: [];
      };
      trip_templates: {
        Row: TripTemplateRow;
        Insert: Omit<TripTemplateRow, "id" | "created_at" | "updated_at"> & {
          id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Omit<TripTemplateRow, "id" | "owner_wallet" | "created_at" | "updated_at">>;
        Relationships: [];
      };
      trip_copy_events: {
        Row: TripCopyEventRow;
        Insert: Omit<TripCopyEventRow, "id" | "created_at"> & { id?: string; created_at?: string };
        // Append-only: no UPDATE policy exists, so there is no update shape.
        Update: Record<string, never>;
        Relationships: [];
      };
      contacts: {
        Row: ContactRow;
        // Verification columns are set only by claim_contact_profile; the
        // guard trigger resets them on any direct write.
        Insert: Pick<ContactRow, "owner_wallet" | "display_name"> &
          Partial<
            Pick<
              ContactRow,
              "id" | "wallet_address" | "invite_destination" | "invite_channel" | "claim_token_hash" | "claim_expires_at"
            >
          >;
        Update: Partial<
          Pick<
            ContactRow,
            "display_name" | "wallet_address" | "invite_destination" | "invite_channel" | "claim_token_hash" | "claim_expires_at"
          >
        >;
        Relationships: [];
      };
      contact_wallet_changes: {
        Row: ContactWalletChangeRow;
        // Written only by the SECURITY DEFINER functions.
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      settlement_proposals: {
        Row: SettlementProposalRow;
        Insert: Pick<SettlementProposalRow, "trip_id" | "creator_wallet" | "content_hash" | "snapshot" | "expires_at"> &
          Partial<Pick<SettlementProposalRow, "status">>;
        // The snapshot is frozen by a trigger; only the lifecycle moves.
        Update: Partial<Pick<SettlementProposalRow, "status" | "revoked_reason">>;
        Relationships: [];
      };
      settlement_proposal_responses: {
        Row: SettlementProposalResponseRow;
        Insert: Omit<SettlementProposalResponseRow, "id" | "created_at">;
        // Append-only.
        Update: Record<string, never>;
        Relationships: [];
      };
      expense_audit_events: {
        Row: ExpenseAuditEventRow;
        Insert: Omit<ExpenseAuditEventRow, "id" | "created_at">;
        Update: Record<string, never>;
        Relationships: [];
      };
      expense_disputes: {
        Row: ExpenseDisputeRow;
        Insert: Pick<ExpenseDisputeRow, "trip_id" | "expense_id" | "share_member_id" | "opened_by_wallet" | "category" | "comment" | "evidence_receipt_ids">;
        Update: Partial<Pick<ExpenseDisputeRow, "status" | "resolved_at">>;
        Relationships: [];
      };
      expense_dispute_events: {
        Row: ExpenseDisputeEventRow;
        Insert: Omit<ExpenseDisputeEventRow, "id" | "created_at">;
        Update: Record<string, never>;
        Relationships: [];
      };

      payment_reminders: {
        Row: PaymentReminderRow;
        Insert: Omit<
          PaymentReminderRow,
          "id" | "state" | "created_at" | "updated_at" | "read_at"
        > &
          Partial<Omit<PaymentReminderRow, "id" | "created_at" | "updated_at">>;
        Update: Partial<Pick<PaymentReminderRow, "state" | "read_at" | "channels">>;
        Relationships: [];
      };
      reminder_events: {
        Row: ReminderEventRow;
        Insert: Omit<ReminderEventRow, "id" | "created_at">;
        Update: Record<string, never>;
        Relationships: [];
      };
      reminder_preferences: {
        Row: ReminderPreferencesRow;
        Insert: Pick<ReminderPreferencesRow, "wallet"> &
          Partial<Omit<ReminderPreferencesRow, "wallet" | "created_at" | "updated_at">>;
        Update: Partial<Omit<ReminderPreferencesRow, "wallet" | "created_at">>;
        Relationships: [];
      };
      reminder_schedules: {
        Row: ReminderScheduleRow;
        Insert: Pick<ReminderScheduleRow, "trip_id" | "owner_wallet" | "interval_days" | "next_run_at"> &
          Partial<Pick<ReminderScheduleRow, "active">>;
        Update: Partial<Pick<ReminderScheduleRow, "interval_days" | "next_run_at" | "active">>;
        Relationships: [];
      };
      export_audit_events: {
        Row: ExportAuditEventRow;
        Insert: Pick<ExportAuditEventRow, "actor_wallet" | "export_kind" | "status"> &
          Partial<Omit<ExportAuditEventRow, "id" | "created_at" | "actor_wallet" | "export_kind" | "status">>;
        // Append-only: no UPDATE policy exists.
        Update: Record<string, never>;
        Relationships: [];
      };
      trip_invites: {
        Row: TripInviteRow;
        Insert: {
          id?: string;
          trip_id: string;
          token_hash: string;
          member_id?: string | null;
          created_by_wallet: string;
          expires_at?: string;
          max_uses?: number;
          uses?: number;
          revoked?: boolean;
          revoked_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<TripInviteRow>;
        Relationships: [];
      };
      deleted_accounts: {
        Row: DeletedAccountRow;
        Insert: {
          wallet_address: string;
          deleted_at?: string;
          reason?: string;
        };
        Update: Partial<DeletedAccountRow>;
        Relationships: [];
      };
      expense_search_documents: {
        Row: {
          expense_id: string;
          member_wallets: string[];
          created_at: string;
          search_vector: string;
          updated_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      reconciliation_worker_runs: {
        Row: ReconciliationWorkerRunRow;
        Insert: Omit<ReconciliationWorkerRunRow, "created_at" | "worker_id" | "dead_lettered" | "lease_lost"> & {
          created_at?: string;
          worker_id?: string | null;
          dead_lettered?: number;
          lease_lost?: number;
        };
        Update: never;
        Relationships: [];
      };
      reconciliation_queue: {
        Row: ReconciliationJobRow;
        Insert: {
          id?: string;
          intent_id?: string | null;
          trip_id: string;
          expense_id: string;
          member_id: string;
          payer_wallet: string;
          member_wallet: string;
          asset?: string;
          amount: string;
          amount_stroops: string;
          expected_memo?: string | null;
          request_id?: string | null;
          tx_hash?: string | null;
          ledger?: number | null;
          status?: ReconciliationJobStatusValue;
          attempts?: number;
          max_attempts?: number;
          backoff_ms?: number;
          last_attempt_at?: string | null;
          next_attempt_at?: string;
          escalation_reason?: string | null;
          error_message?: string | null;
          verified_at?: string | null;
          recorded_at?: string | null;
          created_at?: string;
          updated_at?: string;
          dedupe_key?: string | null;
          claim_count?: number;
          lease_recoveries?: number;
          max_lease_recoveries?: number;
        };
        Update: Partial<Omit<ReconciliationJobRow, "id" | "created_at">>;
        Relationships: [];
      };
      database_query_traces: {
        Row: DatabaseQueryTraceRow;
        Insert: {
          id?: string;
          route: string;
          request_id: string;
          operation: string;
          table_name?: string | null;
          duration_ms: number;
          query_count?: number;
          rows_count?: number;
          status: "ok" | "slow" | "chatty" | "timeout" | "error";
          error_code?: string | null;
          created_at?: string;
        };
        Update: Partial<Omit<DatabaseQueryTraceRow, "id" | "created_at">>;
        Relationships: [];
      };
      transactional_outbox: {
        Row: TransactionalOutboxRow;
        Insert: {
          id?: string;
          aggregate_type: string;
          aggregate_id: string;
          event_type: string;
          channel: "webhook" | "reminder" | "analytics";
          payload: Json;
          headers?: Json;
          trace_id: string;
          deduplication_key: string;
          status?: "pending" | "leased" | "delivered" | "failed" | "dead_letter";
          attempts?: number;
          max_attempts?: number;
          backoff_ms?: number;
          lease_id?: string | null;
          leased_at?: string | null;
          lease_expires_at?: string | null;
          next_attempt_at?: string;
          last_attempt_at?: string | null;
          delivered_at?: string | null;
          error_message?: string | null;
          created_by_wallet?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Omit<TransactionalOutboxRow, "id" | "created_at">>;
        Relationships: [];
      };
      settlement_intents: {
        Row: SettlementIntentRow;
        // Only the identifying/settlement fields are required. Everything the
        // database defaults (status, on_chain) or that is filled in later as the
        // transaction progresses (tx_hash, ledger, error_message) is optional.
        Insert: Pick<
          SettlementIntentRow,
          | "idempotency_key"
          | "request_id"
          | "trip_id"
          | "expense_id"
          | "member_id"
          | "payer_wallet"
          | "member_wallet"
          | "amount"
          | "created_by_wallet"
        > &
          Partial<Omit<SettlementIntentRow, "created_at" | "updated_at">> & {
            created_at?: string;
            updated_at?: string;
          };
        // `idempotency_key` is absent by design: it is the deduplication key,
        // so rewriting it would let one settlement be claimed twice.
        Update: Partial<Omit<SettlementIntentRow, "id" | "idempotency_key" | "created_at">>;
        Relationships: [];
      };
      settlement_attestations: {
        Row: SettlementAttestationRow;
        Insert: Omit<SettlementAttestationRow, "id" | "created_at"> & {
          id?: string;
          created_at?: string;
        };
        Update: Partial<Omit<SettlementAttestationRow, "id" | "created_at">>;
        Relationships: [];
      };
      sponsored_accounts: {
        Row: SponsoredAccountRow;
        Insert: Omit<SponsoredAccountRow, "status" | "revoked_at_ms" | "created_at"> & {
          status?: SponsoredAccountRow["status"];
          revoked_at_ms?: number | null;
          created_at?: string;
        };
        Update: Partial<Omit<SponsoredAccountRow, "account" | "created_at">>;
        Relationships: [];
      };
      sponsorship_invites: {
        Row: SponsorshipInviteRow;
        Insert: Omit<SponsorshipInviteRow, "id" | "created_at"> & {
          id?: string;
          created_at?: string;
        };
        Update: Partial<Omit<SponsorshipInviteRow, "id" | "created_at">>;
        Relationships: [];
      };
      expense_receipts: {
        Row: ExpenseReceiptRow;
        Insert: Omit<
          ExpenseReceiptRow,
          "id" | "created_at" | "status" | "scan_result" | "removed_at" | "removed_by_wallet" | "removal_reason"
        > & {
          id?: string;
          created_at?: string;
          status?: ExpenseReceiptRow["status"];
          scan_result?: Json;
        };
        // Only the lifecycle fields change after upload; the bytes, checksum
        // and uploader are fixed for the life of the row.
        Update: Partial<
          Pick<ExpenseReceiptRow, "status" | "file_name" | "caption" | "removed_at" | "removed_by_wallet" | "removal_reason">
        >;
        Relationships: [];
      };
      ocr_jobs: {
        Row: OcrJobRow;
        Insert: Omit<OcrJobRow, "id" | "created_at" | "status" | "leased_at" | "leased_by" | "lease_expires_at" | "attempts" | "max_attempts" | "started_at" | "completed_at" | "last_error"> & {
          id?: string;
          created_at?: string;
          status?: OcrJobRow["status"];
          attempts?: number;
          max_attempts?: number;
        };
        Update: Partial<Pick<OcrJobRow, "status" | "leased_at" | "leased_by" | "lease_expires_at" | "attempts" | "started_at" | "completed_at" | "last_error">>;
        Relationships: [];
      };
      ocr_results: {
        Row: OcrResultRow;
        Insert: Omit<OcrResultRow, "id" | "created_at" | "reviewed" | "reviewed_at" | "reviewed_by"> & {
          id?: string;
          created_at?: string;
          reviewed?: boolean;
        };
        Update: Partial<Pick<OcrResultRow, "reviewed" | "reviewed_at" | "reviewed_by">>;
        Relationships: [];
      };
      ocr_quota_config: {
        Row: OcrQuotaConfigRow;
        Insert: Omit<OcrQuotaConfigRow, "id" | "created_at" | "updated_at"> & { id?: string };
        Update: Partial<Omit<OcrQuotaConfigRow, "id" | "created_at">>;
        Relationships: [];
      };
      receipt_upload_intents: {
        Row: ReceiptUploadIntentRow;
        Insert: Pick<ReceiptUploadIntentRow, "expense_id" | "wallet" | "idempotency_key" | "expires_at"> & Partial<Pick<ReceiptUploadIntentRow, "file_name" | "content_type" | "size_bytes" | "checksum_sha256" | "caption" | "storage_path" | "promoted_path" | "scan_result" | "receipt_id">> & {
          id?: string;
          status?: ReceiptUploadIntentRow["status"];
          receipt_id?: string | null;
          promoted_path?: string | null;
        };
        Update: Partial<Pick<ReceiptUploadIntentRow, "status" | "file_name" | "content_type" | "size_bytes" | "checksum_sha256" | "caption" | "storage_path" | "promoted_path" | "scan_result" | "receipt_id" | "updated_at">>;
        Relationships: [];
      };
      object_encryption_keys: {
        Row: ObjectEncryptionKeyRow;
        Insert: ObjectEncryptionKeyRow;
        Update: Partial<ObjectEncryptionKeyRow>;
        Relationships: [];
      };
      private_object_metadata: {
        Row: PrivateObjectMetadataRow;
        Insert: Omit<PrivateObjectMetadataRow, "id" | "created_at" | "updated_at"> & { id?: string };
        Update: Partial<Omit<PrivateObjectMetadataRow, "id" | "created_at">>;
        Relationships: [];
      };
      object_access_logs: {
        Row: ObjectAccessLogRow;
        Insert: Omit<ObjectAccessLogRow, "id" | "created_at"> & { id?: string };
        Update: Partial<ObjectAccessLogRow>;
        Relationships: [];
      };
      recurring_expense_templates: {
        Row: RecurringTemplateRow;
        Insert: Omit<
          RecurringTemplateRow,
          ServerManaged | "version" | "status" | "tags" | "generate_from"
        > & {
          id?: string;
          version?: number;
          status?: RecurringTemplateRow["status"];
          tags?: string[];
          generate_from?: string;
        };
        Update: Partial<Omit<RecurringTemplateRow, ServerManaged | "created_by_wallet" | "trip_id">>;
        Relationships: [];
      };
      recurring_expense_exceptions: {
        Row: RecurringExceptionRow;
        Insert: Omit<RecurringExceptionRow, "id" | "created_at" | "overrides"> & {
          id?: string;
          overrides?: Json;
        };
        Update: Partial<Pick<RecurringExceptionRow, "action" | "overrides">>;
        Relationships: [];
      };
      expense_drafts: {
        Row: ExpenseDraftRow;
        Insert: Pick<ExpenseDraftRow, "template_id" | "template_version" | "occurrence_date" | "payload"> & {
          id?: string;
        };
        // Only the resolution changes; the frozen payload and source never do.
        Update: Partial<Pick<ExpenseDraftRow, "status" | "expense_id" | "resolved_at" | "resolved_by_wallet">>;
        Relationships: [];
      };
      trip_budgets: {
        Row: TripBudgetRow;
        Insert: Omit<TripBudgetRow, "created_at" | "updated_at" | "version"> & { version?: number };
        Update: Partial<Omit<TripBudgetRow, "trip_id" | "created_at" | "updated_at" | "created_by_wallet">>;
        Relationships: [];
      };
      budget_alerts: {
        Row: BudgetAlertRow;
        Insert: Pick<BudgetAlertRow, "trip_id" | "scope" | "threshold" | "spent_at_crossing">;
        Update: Partial<Pick<BudgetAlertRow, "cleared_at">>;
        Relationships: [];
      };
      budget_alert_mutes: {
        Row: BudgetAlertMuteRow;
        Insert: Pick<BudgetAlertMuteRow, "trip_id" | "member_wallet">;
        Update: Record<string, never>;
        Relationships: [];
      };
      schema_migrations: {
        Row: SchemaMigrationRow;
        Insert: Omit<SchemaMigrationRow, "applied_at"> & { applied_at?: string };
        Update: Partial<Omit<SchemaMigrationRow, "version">>;
        Relationships: [];
      };
      idempotency_records: {
        Row: IdempotencyRecordRow;
        Insert: {
          key: string;
          wallet_address: string;
          endpoint: string;
          request_fingerprint: string;
          status: "pending" | "completed" | "failed";
          response_status?: number | null;
          response_body?: Json;
          created_at?: string;
          locked_until?: string;
          response_digest?: string | null;
          response_bytes?: number | null;
          replay_omitted?: boolean;
          completed_at?: string | null;
          replay_expires_at?: string | null;
          redacted_at?: string | null;
        };
        Update: Partial<IdempotencyRecordRow>;
        Relationships: [];
      };
      auth_challenges: {
        Row: AuthChallengeRow;
        Insert: {
          nonce: string;
          address: string;
          expiration: number;
          created_at?: string;
        };
        Update: Partial<AuthChallengeRow>;
        Relationships: [];
      };

      support_audit_logs: {
        Row: SupportAuditLogRow;
        Insert: Omit<SupportAuditLogRow, "id" | "created_at"> & {
          id?: string;
          created_at?: string;
        };
        Update: Partial<SupportAuditLogRow>;
        Relationships: [];
      };
      support_corrective_actions: {
        Row: SupportCorrectiveActionRow;
        Insert: Omit<SupportCorrectiveActionRow, "id" | "created_at"> & {
          id?: string;
          created_at?: string;
        };
        Update: Partial<SupportCorrectiveActionRow>;
        Relationships: [];
      };
      auth_rate_limits: {
        Row: AuthRateLimitRow;
        Insert: {
          key: string;
          count?: number;
          window_start: number;
          updated_at?: string;
        };
        Update: Partial<AuthRateLimitRow>;
        Relationships: [];
      };
      account_deletion_evidence: {
        Row: AccountDeletionEvidenceRow;
        Insert: Omit<AccountDeletionEvidenceRow, "id" | "counts" | "created_at"> &
          Partial<Pick<AccountDeletionEvidenceRow, "id" | "counts" | "created_at">>;
        Update: Partial<AccountDeletionEvidenceRow>;
        Relationships: [];
      };
      account_deletion_requests: {
        Row: AccountDeletionRequestsRow;
        Insert: Omit<AccountDeletionRequestsRow, "id" | "state" | "current_step" | "completed_steps" | "requested_at" | "updated_at" | "completed_at"> &
          Partial<Pick<AccountDeletionRequestsRow, "id" | "state" | "current_step" | "completed_steps" | "requested_at" | "updated_at" | "completed_at">>;
        Update: Partial<AccountDeletionRequestsRow>;
        Relationships: [];
      };
      account_legal_holds: {
        Row: AccountLegalHoldsRow;
        Insert: Omit<AccountLegalHoldsRow, "created_at" | "released_at"> &
          Partial<Pick<AccountLegalHoldsRow, "created_at" | "released_at">>;
        Update: Partial<AccountLegalHoldsRow>;
        Relationships: [];
      };
      audit_integrity_anchors: {
        Row: AuditIntegrityAnchorsRow;
        Insert: Omit<AuditIntegrityAnchorsRow, "id" | "anchored_by" | "metadata" | "created_at"> &
          Partial<Pick<AuditIntegrityAnchorsRow, "id" | "anchored_by" | "metadata" | "created_at">>;
        Update: Partial<AuditIntegrityAnchorsRow>;
        Relationships: [];
      };
      financial_transition_events: {
        Row: FinancialTransitionEventsRow;
        Insert: Omit<FinancialTransitionEventsRow, "actor_wallet" | "created_at"> &
          Partial<Pick<FinancialTransitionEventsRow, "actor_wallet" | "created_at">>;
        Update: Partial<FinancialTransitionEventsRow>;
        Relationships: [];
      };
      privileged_audit_log: {
        Row: PrivilegedAuditLogRow;
        Insert: Omit<PrivilegedAuditLogRow, "sequence_id" | "id" | "actor_role" | "request_id" | "causation_id" | "ip_address" | "metadata" | "created_at"> &
          Partial<Pick<PrivilegedAuditLogRow, "sequence_id" | "id" | "actor_role" | "request_id" | "causation_id" | "ip_address" | "metadata" | "created_at">>;
        Update: Partial<PrivilegedAuditLogRow>;
        Relationships: [];
      };
      settlement_intent_events: {
        Row: SettlementIntentEventsRow;
        Insert: Omit<SettlementIntentEventsRow, "actor_wallet" | "from_status" | "tx_hash" | "created_at"> &
          Partial<Pick<SettlementIntentEventsRow, "actor_wallet" | "from_status" | "tx_hash" | "created_at">>;
        Update: Partial<SettlementIntentEventsRow>;
        Relationships: [];
      };
      tenant_quota_limits: {
        Row: TenantQuotaLimitsRow;
        Insert: Omit<TenantQuotaLimitsRow, "objects_limit" | "bytes_limit" | "jobs_per_minute" | "events_per_minute" | "requests_per_minute" | "updated_at"> &
          Partial<Pick<TenantQuotaLimitsRow, "objects_limit" | "bytes_limit" | "jobs_per_minute" | "events_per_minute" | "requests_per_minute" | "updated_at">>;
        Update: Partial<TenantQuotaLimitsRow>;
        Relationships: [];
      };
      tenant_quota_objects: {
        Row: TenantQuotaObjectsRow;
        Insert: Omit<TenantQuotaObjectsRow, "created_at"> &
          Partial<Pick<TenantQuotaObjectsRow, "created_at">>;
        Update: Partial<TenantQuotaObjectsRow>;
        Relationships: [];
      };
      tenant_quota_usage: {
        Row: TenantQuotaUsageRow;
        Insert: TenantQuotaUsageRow;
        Update: Partial<TenantQuotaUsageRow>;
        Relationships: [];
      };
      webhook_endpoints: {
        Row: WebhookEndpointsRow;
        Insert: Omit<WebhookEndpointsRow, "id" | "description" | "active" | "consecutive_failures" | "disabled_at" | "created_at" | "updated_at"> &
          Partial<Pick<WebhookEndpointsRow, "id" | "description" | "active" | "consecutive_failures" | "disabled_at" | "created_at" | "updated_at">>;
        Update: Partial<WebhookEndpointsRow>;
        Relationships: [];
      };
      webhook_outbox: {
        Row: WebhookOutboxRow;
        Insert: Omit<WebhookOutboxRow, "status" | "attempts" | "next_attempt_at" | "locked_until" | "status_code" | "last_error" | "created_at" | "delivered_at"> &
          Partial<Pick<WebhookOutboxRow, "status" | "attempts" | "next_attempt_at" | "locked_until" | "status_code" | "last_error" | "created_at" | "delivered_at">>;
        Update: Partial<WebhookOutboxRow>;
        Relationships: [];
      };
    };
    Views: {
      destination_links: { Row: import("@/lib/catalog/links").Release; Relationships: [] };
      live_departures: { Row: import("@/lib/catalog/availability").Departure; Relationships: [] };
      destination_heads: { Row: Edition; Relationships: [] };
      published_destinations: {
        Row: Pick<DestinationRevisionRow, "slug" | "revision" | "content">;
        Relationships: [];
      };
    };
    Functions: {
      manage_booking: {
        Args: { command: Json; actor_wallet: string; actor_role: string };
        Returns: import("@/types/booking").BookingView & { conflict: boolean };
      };
      save_booking_quote: { Args: { wallet: string; offer: Json }; Returns: boolean };
      change_price: { Args: { input: Json; actor_wallet: string }; Returns: Json };
      resolve_expense_dispute: {
        Args: { p_dispute_id: string; p_action: "upheld" | "dismissed" | "adjusted"; p_reason: string };
        Returns: undefined;
      };
      search_expense_ids: {
        Args: { p_terms: string[]; p_trip_id?: string | null; p_category?: string | null;
          p_tags?: string[] | null; p_payer?: string | null; p_status?: string | null; p_asset?: string | null;
          p_from?: string | null; p_to?: string | null; p_cursor_rank?: number | null;
          p_cursor_created_at?: string | null; p_cursor_id?: string | null; p_limit?: number };
        Returns: { id: string; created_at: string; search_rank: number }[];
      };
      search_expenses: {
        Args: { p_trip_id: string | null; p_terms: string[] | null; p_category: string | null;
          p_tags: string[] | null; p_payer: string | null; p_status: string | null; p_asset: string | null;
          p_from: string | null; p_to: string | null; p_cursor_created_at: string | null; p_cursor_id: string | null; p_limit: number };
        Returns: ExpenseRow[];
      };
      complete_household_chore: {
        Args: { p_chore_id: string; p_due_on: string; p_supply_expense_id: string | null };
        Returns: string;
      };
      save_trip_template: {
        Args: { p_idempotency_key: string; p_source_trip_id: string; p_template: Json };
        Returns: TripTemplateRow[];
      };
      create_trip_from_copy: {
        Args: { p_idempotency_key: string; p_source_kind: string; p_source_id: string; p_trip: Json };
        Returns: TripRow[];
      };
      current_wallet: {
        Args: Record<string, never>;
        Returns: string;
      };
      trip_member_role: {
        Args: { p_trip_id: string; p_wallet: string };
        Returns: string;
      };
      trip_has_permission: {
        Args: { p_trip_id: string; p_permission: string };
        Returns: boolean;
      };
      trips_with_permission: {
        Args: { p_trip_ids: string[]; p_permission: string };
        Returns: string[];
      };
      expense_has_permission: {
        Args: { p_expense_id: string; p_permission: string };
        Returns: boolean;
      };
      set_trip_member_role: {
        Args: {
          p_trip_id: string;
          p_member_id: string;
          p_role: string;
          p_custom_permissions?: string[];
        };
        Returns: TripRow;
      };
      transfer_trip_ownership: {
        Args: { p_trip_id: string; p_new_owner_member_id: string };
        Returns: TripRow;
      };
      add_expense_to_trip: {
        Args: { p_trip_id: string; p_expense_id: string };
        Returns: string[];
      };
      consume_auth_challenge: {
        Args: {
          p_address: string;
          p_nonce: string;
          p_expiration: number;
          p_now: number;
        };
        Returns: boolean;
      };
      record_auth_challenge: {
        Args: {
          p_address: string;
          p_nonce: string;
          p_expiration: number;
          p_max_pending?: number;
        };
        Returns: boolean;
      };
      check_auth_rate_limit: {
        Args: {
          p_key: string;
          p_limit: number;
          p_window_ms: number;
          p_now: number;
        };
        Returns: {
          allowed: boolean;
          remaining: number;
          resetMs: number;
          count: number;
        };
      };
      claim_idempotency_key: {
        Args: {
          p_wallet_address: string;
          p_key: string;
          p_endpoint: string;
          p_request_fingerprint: string;
          p_lease_seconds?: number;
          p_now?: string;
        };
        Returns: {
          outcome: string;
          status?: string;
          response_status?: number;
          response_body?: Json;
          response_digest?: string | null;
          replay_omitted?: boolean;
          locked_until?: string;
          retry_after_seconds?: number;
          recovered?: boolean;
          error?: string;
        };
      };
      complete_idempotency_key: {
        Args: {
          p_wallet_address: string;
          p_key: string;
          p_request_fingerprint: string;
          p_response_status: number;
          p_response_body: Json;
          p_response_digest?: string | null;
          p_response_bytes?: number | null;
          p_replay_omitted?: boolean;
          p_replay_seconds?: number;
          p_now?: string;
        };
        Returns: void;
      };
      purge_idempotency_records: {
        Args: {
          p_now?: string;
          p_batch_size?: number;
          p_audit_retention_days?: number;
          p_stale_pending_hours?: number;
        };
        Returns: {
          redacted: number;
          deleted: number;
          stale_pending_deleted: number;
          batch_size: number;
        };
      };
      release_idempotency_key: {
        Args: {
          p_wallet_address: string;
          p_key: string;
        };
        Returns: void;
      };
      check_rate_limit: {
        Args: {
          p_key: string;
          p_limit: number;
          p_window_ms: number;
          p_now: number;
        };
        Returns: {
          allowed: boolean;
          remaining: number;
          resetMs: number;
          count: number;
        };
      };
      consume_tenant_quotas: {
        Args: {
          p_wallet_address: string;
          p_objects?: number;
          p_bytes?: number;
          p_jobs?: number;
          p_events?: number;
          p_requests?: number;
          p_resource_id?: string | null;
        };
        Returns: Json;
      };
      release_tenant_storage_quota: {
        Args: { p_resource_id: string };
        Returns: boolean;
      };
      claim_trip_invite: {
        Args: {
          p_token_hash: string;
          p_claiming_wallet: string;
          p_selected_member_id?: string;
          p_expected_trip_id?: string;
        };
        Returns: {
          success: boolean;
          trip_id: string;
          trip_name: string;
          member_id: string;
          member_name: string;
        };
      };
      verify_trip_invite: {
        Args: {
          p_token_hash: string;
        };
        Returns: {
          invite_id: string;
          trip_id: string;
          trip_name: string;
          trip_description: string | null;
          member_id: string | null;
          member_name: string | null;
          inviter_wallet: string;
          expires_at: string;
          unclaimed_members: Array<{ id: string; name: string }> | null;
        };
      };
      update_expense_versioned: {
        Args: {
          p_id: string;
          p_expected_version: number;
          p_title: string | null;
          p_description: string | null;
          p_total_amount: string | null;
          p_currency: string | null;
          p_split_mode: string | null;
          p_paid_by_member_id: string | null;
          p_members: Json | null;
          p_shares: Json | null;
          p_settled: boolean | null;
        };
        Returns: ExpenseRow[];
      };
      mark_share_paid: {
        Args: {
          p_expense_id: string;
          p_member_id: string;
          p_tx_hash: string;
          p_on_chain?: boolean;
        };
        Returns: ExpenseRow[];
      };
      mark_shares_paid_batch: {
        Args: {
          p_updates: Json;
          p_tx_hash: string;
        };
        Returns: ExpenseRow[];
      };
      void_expense: {
        Args: {
          p_expense_id: string;
          p_reason: string;
        };
        Returns: ExpenseRow[];
      };
      record_share_installment: {
        Args: {
          p_expense_id: string;
          p_member_id: string;
          p_installment: Json;
        };
        Returns: ExpenseRow[];
      };
      request_contact_wallet_change: {
        Args: { p_contact_id: string; p_new_wallet: string };
        Returns: ContactWalletChangeRow[];
      };
      apply_contact_wallet_change: {
        Args: { p_change_id: string };
        Returns: ContactRow[];
      };
      cancel_contact_wallet_change: {
        Args: { p_change_id: string };
        Returns: ContactWalletChangeRow[];
      };
      claim_contact_profile: {
        Args: { p_token_hash: string };
        Returns: {
          status: "verified" | "pending_notice";
          contact_name: string;
          owner_wallet: string;
          notice_until?: string | null;
        };
      };
      delete_user_account: {
        Args: { p_wallet_address: string };
        Returns: {
          success: boolean;
          wallet_address: string;
          deleted_at: string;
        };
      };
      record_migration_v2: {
        Args: {
          p_version: string;
          p_name: string;
          p_migration_id: string;
          p_sequence: number;
          p_manifest_checksum: string;
        };
        Returns: undefined;
      };
      create_monthly_partition: {
        Args: { p_table: string; p_year: number; p_month: number };
        Returns: string;
      };
      archive_partition: {
        Args: { p_parent_table: string; p_partition_name: string };
        Returns: undefined;
      };
      prune_old_partitions: {
        Args: { p_parent_table: string; p_cutoff_date: string };
        Returns: number;
      };
      enqueue_reconciliation_job: {
        Args: {
          p_dedupe_key: string;
          p_intent_id: string | null;
          p_trip_id: string;
          p_expense_id: string;
          p_member_id: string;
          p_payer_wallet: string;
          p_member_wallet: string;
          p_asset: string;
          p_amount: string;
          p_amount_stroops: string;
          p_expected_memo?: string | null;
          p_request_id?: string | null;
          p_tx_hash?: string | null;
          p_max_attempts?: number;
          p_backoff_ms?: number;
        };
        Returns: ReconciliationJobRow[];
      };
      claim_reconciliation_jobs: {
        Args: { p_worker_id: string; p_batch_size?: number; p_lease_seconds?: number }
          | { p_worker_id: string; p_batch_size: number; p_lease_seconds: number; p_wallet_address: string };
        Returns: ReconciliationJobRow[];
      };
      finish_reconciliation_job: {
        Args: { p_id: string; p_lease_token: string; p_ledger: number | null; p_on_chain: boolean };
        Returns: boolean;
      };
      heartbeat_reconciliation_job: {
        Args: { p_id: string; p_lease_token: string; p_lease_seconds?: number };
        Returns: boolean;
      };
      fail_reconciliation_job: {
        Args: { p_id: string; p_lease_token: string; p_error_code: string; p_backoff_ms?: number };
        Returns: "retry" | "dead_letter" | "lease_lost";
      };
      release_reconciliation_job: {
        Args: { p_id: string; p_lease_token: string };
        Returns: boolean;
      };
      requeue_reconciliation_job: {
        Args: { p_id: string };
        Returns: boolean;
      };
      claim_outbox_batch: {
        Args: {
          p_worker_id: string;
          p_batch_size?: number;
          p_lease_duration_seconds?: number;
        };
        Returns: TransactionalOutboxRow[];
      };
      complete_outbox_event: {
        Args: {
          p_id: string;
          p_lease_id: string;
        };
        Returns: boolean;
      };
      fail_outbox_event: {
        Args: {
          p_id: string;
          p_lease_id: string;
          p_error_message: string;
          p_backoff_ms?: number;
        };
        Returns: boolean;
      };
      enqueue_outbox_event: {
        Args: {
          p_aggregate_type: string;
          p_aggregate_id: string;
          p_event_type: string;
          p_channel: string;
          p_payload: Json;
          p_trace_id: string;
          p_deduplication_key: string;
          p_headers?: Json;
          p_created_by_wallet?: string | null;
          p_max_attempts?: number;
          p_backoff_ms?: number;
        };
        Returns: string;
      };
      append_trip_chore_completion: {
        Args: { p_trip_id: string; p_chore_id: string };
        Returns: TripRow[];
      };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};

export type ExpenseInsert = Database["public"]["Tables"]["expenses"]["Insert"];
export type ExpenseUpdate = Database["public"]["Tables"]["expenses"]["Update"];
export type TripInsert = Database["public"]["Tables"]["trips"]["Insert"];
export type TripUpdate = Database["public"]["Tables"]["trips"]["Update"];
export type UserInsert = Database["public"]["Tables"]["users"]["Insert"];
export type UserUpdate = Database["public"]["Tables"]["users"]["Update"];
export type AuthChallengeInsert = Database["public"]["Tables"]["auth_challenges"]["Insert"];

export type SettlementIntentInsert = Database["public"]["Tables"]["settlement_intents"]["Insert"];
export type SettlementIntentUpdate = Database["public"]["Tables"]["settlement_intents"]["Update"];
export type ReconciliationJobInsert = Database["public"]["Tables"]["reconciliation_queue"]["Insert"];
export type ReconciliationJobUpdate = Database["public"]["Tables"]["reconciliation_queue"]["Update"];
export type SettlementAttestationInsert =
  Database["public"]["Tables"]["settlement_attestations"]["Insert"];
export type SponsoredAccountInsert = Database["public"]["Tables"]["sponsored_accounts"]["Insert"];
export type SponsoredAccountUpdate = Database["public"]["Tables"]["sponsored_accounts"]["Update"];
export type SponsorshipInviteInsert = Database["public"]["Tables"]["sponsorship_invites"]["Insert"];
export type TripInviteInsert = Database["public"]["Tables"]["trip_invites"]["Insert"];
export type ContactInsert = Database["public"]["Tables"]["contacts"]["Insert"];
export type ContactUpdate = Database["public"]["Tables"]["contacts"]["Update"];
export type DatabaseQueryTraceInsert = Database["public"]["Tables"]["database_query_traces"]["Insert"];
export type DatabaseQueryTraceUpdate = Database["public"]["Tables"]["database_query_traces"]["Update"];
export type TransactionalOutboxInsert = Database["public"]["Tables"]["transactional_outbox"]["Insert"];
export type TransactionalOutboxUpdate = Database["public"]["Tables"]["transactional_outbox"]["Update"];
