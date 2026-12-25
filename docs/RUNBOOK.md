# Stellar-star Production Runbook

## 1. Prerequisites

- Node.js 18+
- npm 9+
- Rust toolchain (for contract work)
- Stellar CLI (for deployment operations)
- Funded Stellar testnet account
- Supabase project with schema from `supabase-setup.sql`

## 2. Environment Setup

Copy `.env.local.example` to `.env.local`:

```bash
cp .env.local.example .env.local
```

Ensure the following variables are configured:

- `NEXT_PUBLIC_STELLAR_NETWORK=TESTNET`
- `NEXT_PUBLIC_HORIZON_URL` (Horizon API URL)
- `NEXT_PUBLIC_STELLAR_EXPLORER` (Stellar Expert/Explorer URL)
- `NEXT_PUBLIC_SOROBAN_RPC_URL` (Soroban RPC URL)
- `NEXT_PUBLIC_CONTRACT_ID` (Deployed Soroban contract ID)
- `NEXT_PUBLIC_SUPABASE_URL` (Supabase Project URL)
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` (Supabase Anonymous Client Key)
- `SUPABASE_JWT_SECRET` (or `JWT_SECRET` matching the Supabase JWT signing secret)
- `NEXT_PUBLIC_APP_NAME` (App metadata name)
- `NEXT_PUBLIC_APP_VERSION` (App version)
- `NEXT_PUBLIC_SITE_URL` (Deployment or localhost URL)

## 3. Local Validation

Run in project root:

- `npm run lint`
- `npm test -- --runInBand`
- `npm run build`

Run contract tests:

- `cd contract && cargo test`

### 3.1 End-to-End Tests (Playwright)

Browser-level coverage for the main user journeys (landing, auth prompt,
dashboard, expenses, trips, trip detail, plus mobile viewports) lives in
`e2e/e2e.spec.ts`. Playwright starts the Next.js dev server itself, so no
manual `npm run dev` step is needed first.

- `npm run test:e2e` - headless run across all configured projects (desktop
  Chrome/Firefox/Safari plus Mobile Chrome/Mobile Safari device emulation)
- `npm run test:e2e:ui` - interactive UI mode for debugging a single test
- `npx playwright test --project=chromium` - fastest single-browser run
  (what CI runs)
- `npm run test:e2e:report` - open the HTML report from the last run

No real Supabase project or wallet extension is required to run this suite:
it only asserts unauthenticated-state UI (wallet-connect prompts, auth
guards, page structure) and responsive layout, using the placeholder
Supabase env vars already set in `playwright.config.ts`'s `webServer`.

## 4. Contract Deployment (Testnet)

Run the automated contract deployment script:

```bash
bash scripts/deploy-contract.sh <secret-key-or-stellar-cli-alias> <token-contract-id>
```

This script will:
1. Build the WASM contract package (`settlex_contract.wasm`).
2. Resolve the deployer's public key address (`G...`).
3. Deploy the Settlement Pool contract instance and get its `POOL_CONTRACT_ID`.
4. Deploy the Settlement contract instance and get its `SETTLEMENT_CONTRACT_ID`.
5. Cross-initialize both contracts by calling `init_pool` with the settlement and token contract IDs, then `init` on the settlement contract (referencing the pool contract).
6. Print the contract IDs and Stellar Expert explorer links.

After deployment:
1. Update `NEXT_PUBLIC_CONTRACT_ID` and `NEXT_PUBLIC_SETTLEMENT_CONTRACT_ID` with the printed settlement contract ID.
2. Update `NEXT_PUBLIC_POOL_CONTRACT_ID` and `NEXT_PUBLIC_POOL_TOKEN_ID` with the printed values.
3. Save the printed explorer links in `README.md` and documentation if needed.

## 5. CI/CD Verification

- Ensure workflow files exist and are valid:
  - `.github/workflows/ci.yml`
  - `.github/workflows/production-check.yml`
- Validate network configuration:
  - Development / Testnet validation: `npm run config:validate`
  - Mandatory production deployment gate: `npm run config:validate -- --production`
    - Validates selected network, Horizon, Soroban RPC, explorer, contract IDs, asset issuer values, and public app URL without printing secrets.
    - Rejects testnet endpoints or placeholder contract IDs before production deployment.
- Confirm CI badge resolves in README.
- Confirm repo settings enforce checks on PRs (manual GitHub setting).

### 5.1 Scheduled maintenance

Set `CRON_SECRET` and `SUPABASE_SERVICE_ROLE_KEY` on the production deployment. Vercel
sends an authenticated `GET` to the configured production path on the UTC schedule.
The production CI gate checks the paths, methods, cadences and authentication in
`__tests__/security/scheduledJobs.test.ts`. [Vercel Cron Jobs](https://vercel.com/docs/schedules/cron-jobs)

| Job | Purpose | Production path and cadence (UTC) | Methods and authentication | Completion evidence |
| --- | --- | --- | --- | --- |
| Idempotency retention cleanup | Redact expired replay data and purge expired audit records and stale claims | `/api/idempotency/cleanup`, daily at 04:15 (`15 4 * * *`) | `GET` for Cron, `POST` also supported. `Authorization: Bearer $CRON_SECRET` | Runtime log `[idempotency:cleanup]` with `event: run-succeeded`, request ID and purge counts |
| Settlement reconciliation | Verify due settlements and repair missing records under queue leases | `/api/settlement/reconciliation-worker/cron`, daily during the 06:00 UTC hour (`0 6 * * *`) | `GET` with `Authorization: Bearer $CRON_SECRET` | Scheduled row in `reconciliation_worker_runs` with `outcome = 'succeeded'`, or matching `[reconciliation:run]` log |
| Webhook dispatch | Process up to ten queued deliveries | `/api/webhooks/dispatch`, daily during the 07:00 UTC hour (`0 7 * * *`) | `GET` with `Authorization: Bearer $CRON_SECRET` when `WEBHOOK_DISPATCH_SECRET` is unset | HTTP 200 with a processed count |

#### Frequent worker runs

[Vercel Hobby](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) allows one invocation per job per day, anywhere in the specified UTC hour. Daily runs alone can leave a backlog and delay retries. For frequent processing, create two HTTP jobs in [Supabase Cron](https://supabase.com/docs/guides/cron) against the production HTTPS origin. Use Vault for secrets and disable redirects on the caller.

| Schedule | GET path | Authorization header |
| --- | --- | --- |
| `*/5 * * * *` | `/api/settlement/reconciliation-worker/cron` | `Bearer <CRON_SECRET>` |
| `* * * * *` | `/api/webhooks/dispatch` | `Bearer <WEBHOOK_DISPATCH_SECRET>` if configured, otherwise `Bearer <CRON_SECRET>` |

Verify HTTP 200 responses and check the worker records. If Vercel also runs webhook dispatch, leave `WEBHOOK_DISPATCH_SECRET` unset so the endpoint accepts Vercel's `CRON_SECRET`. A separate dispatch secret takes precedence and makes the daily Vercel request return 401.

To find the last successful cleanup, open the Vercel project's **Observability → Schedules → Cron Jobs**, select **View Logs** for the cleanup path, and find the latest `run-succeeded` event. Zero values for `redacted`, `deleted` and `stalePendingDeleted` indicate a successful sweep with no database work. A `run-failed` event or a non-2xx response requires investigation. [Vercel Cron Job logs](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs#cron-jobs-logs)

To find the last successful scheduled reconciliation, query Supabase as an operator.

```sql
SELECT request_id, worker_id, finished_at, processed, recorded, error_count
FROM public.reconciliation_worker_runs
WHERE trigger = 'schedule' AND outcome = 'succeeded'
ORDER BY finished_at DESC
LIMIT 1;
```

A completed row with `processed = 0` means the worker ran with no due jobs. Check
`error_count` even for successful runs, since individual jobs can fail and be retried.
If the run row is missing, look for `run-recorded` in the logs since persistence can fail
after the batch finishes. A missing start and completion for the expected slot, after
checking the correct production deployment and log window, suggests it never reached
the worker. A `run-started` event with no matching completion can indicate an active or
interrupted invocation.

#### Recover a missed run

For example, if the 12:05 UTC reconciliation has no start or completion by the next
scheduled slot, check the production Cron path, deployment, and runtime logs for a
miss or a 401, 404, or 5xx. Fix the schedule, credentials, or backend first. Check
for a newer successful run and confirm any remaining work before running a catch-up.

Before invoking either job, check its recent `run-started` events and match each
request ID against completion or failure (also check the manual worker route logs for
reconciliation). Wait for any active invocation to finish or reach its function
timeout. For reconciliation, also check for active claims.

```sql
SELECT lease_owner, count(*) AS active_claims, max(lease_expires_at) AS latest_expiry
FROM public.reconciliation_queue
WHERE lease_token IS NOT NULL AND lease_expires_at > now()
GROUP BY lease_owner;
```

Let live leases finish or expire. The next pass recovers expired claims automatically.
If work remains and no worker is active, wait for the next scheduled invocation or
send one authenticated `GET` to the affected production path. Use the production
secret from the operator's secret store and keep it out of logs and shell history.

```sh
curl --fail-with-body --silent --show-error \
  --header "Authorization: Bearer ${CRON_SECRET}" \
  "${PRODUCTION_URL}${JOB_PATH}"
```

Verify the new request ID and completion evidence. Both jobs process bounded batches.
After a cleanup rerun, verify the retention counts and repeat only if expired rows
remain and the preceding pass has finished. For reconciliation, leave outstanding
scheduled retries in the queue and let the normal worker recover them.

## 6. Release Documentation Pack

Before submission or mainnet promotion, verify:

- README is up to date
- `docs/MAINNET_READINESS.md` signed off and Go/No-Go gate evaluated
- Release readiness scorecard (`npm run release:scorecard`) returns PROMOTE, see `docs/RELEASE_READINESS_SCORECARD.md`
- `docs/RELEASE_CHECKLIST.md` current
- `docs/REQUIREMENT_PROOF_MATRIX.md` current
- `docs/ARCHITECTURE_AND_LIMITATIONS.md` current
- `docs/RUNBOOK.md` (specifically Section 9 Release Governance) reviewed

## 7. Incident / Rollback Basics

If a production or production-like issue occurs:

1. **Pause immediately**: Exercise pause authority (Section 9.2) to halt active releases or traffic.
2. Stop deployment changes and freeze configuration.
3. Re-run lint/test/build and contract tests.
4. Validate `.env.local` contract ID and network configuration consistency.
5. Compare README proof IDs/tx hashes against Stellar Expert explorer.
6. If contract ID is wrong or unrecoverable, follow the formal rollback procedure in Section 9.3.
7. **Tell users**: declare the incident on the public status page and keep to the update cadence for its severity. See [Incident communication](INCIDENT_COMMUNICATION.md).

## 8. Settlement Pool Credit Model

To prevent recording settlements without a valid proof on-chain, the Stellar-star contract interfaces with a `SettlementPoolContract`.
Before a payment record is accepted:
1. The user's share amount is checked against their balance in the pool contract.
2. If the user's pool balance is insufficient (shortfall > 0), they must deposit credits first using the "Deposit Shortfall" flow in their row. This invokes `deposit(member, amount)` on the pool contract with their signature.
3. When the payment is recorded via `record_payment`, the settlement contract performs an inter-contract call to the pool contract to `withdraw` the amount from the payer's pool balance.

## 9. Supabase Backup, Disaster Recovery & Customer Incident Communications

This section defines the operational procedures for database backup, retention, staging rebuilds, disaster recovery drills, recovery objectives, and customer-facing incident communications (Issue #308).

### 9.1 Backup Policy & Cryptographic Controls

- **Encryption**: All database backups are encrypted client-side using **AES-256-GCM** prior to export or storage.
- **Key Storage**: The 256-bit encryption key (`BACKUP_ENCRYPTION_KEY`) is stored in an isolated secret management system (e.g. AWS/GCP Secrets Manager), separate from operational database credentials.
- **Automated Backup Command**:
  ```bash
  npm run db:backup
  ```
- **Integrity Verification**:
  ```bash
  node scripts/backup-supabase.mjs --verify <backup-file.enc.json>
  ```
- **Retention Tiers**:
  - Daily snapshots: Retained 30 days.
  - Weekly snapshots: Retained 90 days.
  - Monthly archives: Retained 365 days.
  - Point-in-time recovery (PITR) WAL logs: Retained 7 days continuous.
- **Access Controls**:
  - Least-privilege IAM restricted to designated Disaster Recovery Engineers.
  - Multi-Factor Authentication (MFA) required for backup access and encryption key retrieval.
  - Immutable audit logging on all backup access and decryption operations.

### 9.2 Staging Rebuild & Schema Provisioning

To rebuild a clean staging or recovery environment from migration files and configuration:
```bash
npm run db:staging:rebuild
```
1. Verifies sequential ordering and checksums of all migration files in `migrations/`.
2. Validates cumulative schema and Row Level Security (RLS) policies in `supabase-setup.sql`.
3. Asserts deterministic trigger pipeline (`trg_01` to `trg_04`) on `public.expenses`.
4. Checks staging environment configuration against `.env.local.example`.

### 9.3 Recovery Rehearsal Drill

To rehearse disaster recovery and prove data recovery fidelity:
```bash
npm run db:drill
```
The drill executes an isolated end-to-end recovery sequence on a canonical production slice (Issues #308, #480):
1. Verifies AES-256-GCM encryption, SHA-256 manifest checksums, wrong-key rejection, and ciphertext/manifest tamper resistance.
2. Executes point-in-time DB restore in isolation (base snapshot + WAL replay up to target cutoff, excluding post-cutoff mutations).
3. Restores private storage object inventory (`expense-receipts`) in isolation and verifies AAD-bound decryption, SHA-256 digests, and crypto-erasure tombstones.
4. Executes isolated outbox recovery (expired-lease reclaim, retry, deduplication against already-delivered events, dead-letter preservation).
5. Reconciles sampled trips, receipts, hash-chained audits (+ Merkle anchors), and leased reconciliation jobs while measuring RPO and RTO.

### 9.4 Recovery Objectives (RPO & RTO)

| Metric | Target | Rationale & Procedure |
|--------|--------|-----------------------|
| **Database RPO** | $\le 1$ hour | Automated snapshots every hour; $\le 5$ minutes with continuous PITR WAL streaming. |
| **On-Chain RPO** | **0 seconds** | All financial payments and Soroban contract attestations are permanently recorded on the Stellar ledger. Following database restoration, `lib/settlement/reconcile.ts` restores any in-flight settlement intents directly from blockchain truth. |
| **Target RTO** | $\le 30$ minutes | Full restoration from disaster declaration to staging/production recovery, integrity validation, and traffic cutover. |

### 9.5 Customer-Facing Incident Communication Templates

In the event of an unscheduled outage requiring database recovery, the on-call team utilizes the following pre-approved communication templates.

#### Phase 1: Initial Outage Notification (< 15 Minutes)

> **Headline:** Stellar-star Service Degradation & Maintenance
>
> **Status:** Investigating
>
> **Customer Message:**
> We are currently investigating an issue impacting access to trip and expense history. During this time, creating new expenses and signing settlements are temporarily paused.
>
> **Important Note on User Funds:**
> All settled payments and wallet balances are stored directly on the Stellar blockchain and remain completely safe and untouched. No funds are at risk.
>
> Our engineering team is actively working on restoring full service. Next update in 30 minutes.

#### Phase 2: Restoration In Progress (T + 30 Minutes)

> **Headline:** Database Maintenance and Data Restoration in Progress
>
> **Status:** Identified & Restoring
>
> **Customer Message:**
> We have identified a database service disruption and have initiated our automated recovery process.
>
> **Progress:**
> - Secure, encrypted database backups have been verified.
> - Data restoration to our standby environment is underway.
> - On-chain transaction state on the Stellar network is intact.
>
> We anticipate completing restoration and running consistency checks within the next 20 minutes. Next update at [Insert Time UTC].

#### Phase 3: Service Restored & Reconciled (T + 45 Minutes)

> **Headline:** All Systems Operational — Data Synchronized
>
> **Status:** Resolved
>
> **Customer Message:**
> Database services have been fully restored and verified.
>
> **What Was Done:**
> - Database state was restored from our latest authenticated backup.
> - Automated reconciliation verified all recent settlements against the Stellar blockchain to ensure 100% accuracy.
> - Trip memberships, expenses, and invitation links are fully accessible.
>
> If you notice any discrepancy or require assistance, please contact our support team with your wallet address or request ID. Thank you for your patience.

#### Phase 4: Post-Incident Review (PIR) Notice (Within 48 Hours)

> **Headline:** Post-Incident Review (PIR): Incident Reference [INC-XXXX]
>
> **Summary:**
> On [Date], between [Start Time UTC] and [End Time UTC], Stellar-star experienced a database service disruption lasting [X] minutes.
>
> **Impact:**
> Users were unable to access trip details or record new expenses. No on-chain funds or private keys were compromised or impacted.
>
> **Recovery Actions Taken:**
> - Automated disaster recovery runbook invoked.
> - Encrypted backup decrypted and restored within [X] minutes (achieving RTO target).
> - On-chain reconciliation synchronized in-flight settlement intents without data loss.

