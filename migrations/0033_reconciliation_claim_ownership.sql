-- Migration 0033: Scope reconciliation claims and finalize settlements under the live lease (#507).

-- The former hand-maintained installer added this column; ordered upgrades
-- also need it for the row-locked mark_share_paid function.
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION public.claim_reconciliation_jobs(
  p_worker_id     TEXT,
  p_batch_size    INT,
  p_lease_seconds INT,
  p_wallet_address TEXT
)
RETURNS SETOF public.reconciliation_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_batch INT := LEAST(GREATEST(COALESCE(p_batch_size, 15), 1), 50);
  v_lease INT := LEAST(GREATEST(COALESCE(p_lease_seconds, 90), 15), 900);
BEGIN
  IF p_worker_id IS NULL OR btrim(p_worker_id) = '' OR length(p_worker_id) > 128 THEN
    RAISE EXCEPTION 'RECONCILIATION_WORKER_ID_INVALID' USING ERRCODE = '22023';
  END IF;

  -- Poison jobs: the lease has expired again and recoveries are used up, so
  -- this job keeps outliving or killing its worker. Park it for an operator.
  UPDATE public.reconciliation_queue q
     SET dead_lettered_from = q.status,
         status             = 'dead_letter',
         dead_lettered_at   = NOW(),
         dead_letter_reason = 'LEASE_EXPIRED_REPEATEDLY',
         lease_owner        = NULL,
         lease_token        = NULL,
         lease_expires_at   = NULL
    FROM (
      SELECT id, created_at
        FROM public.reconciliation_queue
       WHERE lease_token IS NOT NULL
         AND lease_expires_at <= NOW()
         AND (p_wallet_address IS NULL OR p_wallet_address IN (member_wallet, payer_wallet))
         AND lease_recoveries >= max_lease_recoveries
         AND status IN ('not_submitted', 'submitted_not_confirmed', 'confirmed_not_recorded')
       FOR UPDATE SKIP LOCKED
    ) poison
   WHERE q.id = poison.id
     AND q.created_at = poison.created_at;

  RETURN QUERY
  WITH claimable AS (
    SELECT id, created_at
      FROM public.reconciliation_queue
     WHERE status IN ('not_submitted', 'submitted_not_confirmed', 'confirmed_not_recorded')
       AND next_attempt_at <= NOW()
       AND (lease_token IS NULL OR lease_expires_at <= NOW())
       AND (p_wallet_address IS NULL OR p_wallet_address IN (member_wallet, payer_wallet))
     ORDER BY next_attempt_at, created_at
     LIMIT v_batch
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.reconciliation_queue q
     SET lease_owner      = p_worker_id,
         lease_token      = gen_random_uuid(),
         leased_at        = NOW(),
         lease_expires_at = NOW() + make_interval(secs => v_lease),
         heartbeat_at     = NOW(),
         claim_count      = q.claim_count + 1,
         -- q.lease_token is the pre-update value: set means the previous
         -- holder's lease expired, i.e. this claim is a recovery.
         lease_recoveries = q.lease_recoveries + CASE WHEN q.lease_token IS NULL THEN 0 ELSE 1 END
    FROM claimable c
   WHERE q.id = c.id
     AND q.created_at = c.created_at
  RETURNING q.*;
END;
$fn$;

-- ─── 6. Heartbeat (extend own lease) ─────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.heartbeat_reconciliation_job(
  p_id            UUID,
  p_lease_token   UUID,
  p_lease_seconds INT DEFAULT 90
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_lease INT := LEAST(GREATEST(COALESCE(p_lease_seconds, 90), 15), 900);
  v_rows  INT;
BEGIN
  UPDATE public.reconciliation_queue
     SET lease_expires_at = NOW() + make_interval(secs => v_lease),
         heartbeat_at     = NOW()
   WHERE id = p_id
     AND lease_token = p_lease_token
     AND lease_expires_at > clock_timestamp()
     AND status IN ('not_submitted', 'submitted_not_confirmed', 'confirmed_not_recorded');
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$fn$;

-- ─── 7. Failure: backoff, or dead-letter when attempts are exhausted ────────

CREATE OR REPLACE FUNCTION public.fail_reconciliation_job(
  p_id          UUID,
  p_lease_token UUID,
  p_error_code  TEXT,
  p_backoff_ms  INT DEFAULT 5000
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  -- Stable codes only; free-form error text is not stored (#415).
  v_code    TEXT := left(regexp_replace(COALESCE(NULLIF(btrim(p_error_code), ''), 'RECONCILIATION_JOB_FAILED'), '[^A-Za-z0-9_.:-]', '', 'g'), 120);
  v_backoff INT  := LEAST(GREATEST(COALESCE(p_backoff_ms, 5000), 0), 3600000);
  v_status  TEXT;
BEGIN
  UPDATE public.reconciliation_queue q
     SET attempts           = q.attempts + 1,
         last_attempt_at    = NOW(),
         error_message      = v_code,
         dead_lettered_from = CASE WHEN q.attempts + 1 >= q.max_attempts THEN q.status ELSE q.dead_lettered_from END,
         status             = CASE WHEN q.attempts + 1 >= q.max_attempts THEN 'dead_letter' ELSE q.status END,
         dead_lettered_at   = CASE WHEN q.attempts + 1 >= q.max_attempts THEN NOW() ELSE q.dead_lettered_at END,
         dead_letter_reason = CASE WHEN q.attempts + 1 >= q.max_attempts THEN v_code ELSE q.dead_letter_reason END,
         next_attempt_at    = NOW() + make_interval(secs => v_backoff / 1000.0),
         lease_owner        = NULL,
         lease_token        = NULL,
         lease_expires_at   = NULL
   WHERE q.id = p_id
     AND q.lease_token = p_lease_token
     AND q.lease_expires_at > clock_timestamp()
  RETURNING q.status INTO v_status;

  IF NOT FOUND THEN
    RETURN 'lease_lost';
  END IF;
  RETURN CASE WHEN v_status = 'dead_letter' THEN 'dead_letter' ELSE 'retry' END;
END;
$fn$;

-- Preserve the original unscoped entry point and its defaults.
CREATE OR REPLACE FUNCTION public.claim_reconciliation_jobs(
  p_worker_id TEXT,
  p_batch_size INT DEFAULT 15,
  p_lease_seconds INT DEFAULT 90
)
RETURNS SETOF public.reconciliation_queue
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT * FROM public.claim_reconciliation_jobs(p_worker_id, p_batch_size, p_lease_seconds, NULL::TEXT);
$fn$;

-- Hold the queue row lock through the financial write. A worker that reaches
-- this transaction with a stale token or expired lease cannot change any row.
CREATE OR REPLACE FUNCTION public.finish_reconciliation_job(
  p_id UUID,
  p_lease_token UUID,
  p_ledger BIGINT,
  p_on_chain BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_job public.reconciliation_queue;
  v_shares JSONB;
  v_share JSONB;
BEGIN
  SELECT * INTO v_job FROM public.reconciliation_queue
  WHERE id = p_id AND lease_token = p_lease_token AND status = 'confirmed_not_recorded'
  FOR UPDATE;
  IF NOT FOUND OR v_job.lease_expires_at <= clock_timestamp() THEN
    RETURN FALSE;
  END IF;

  IF COALESCE(v_job.tx_hash, '') !~* '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'A verified Stellar transaction hash is required' USING ERRCODE = '22023';
  END IF;

  SELECT shares INTO v_shares FROM public.expenses WHERE id = v_job.expense_id::UUID FOR UPDATE;
  SELECT share INTO v_share FROM jsonb_array_elements(v_shares) AS share
    WHERE share->>'memberId' = v_job.member_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reconciliation expense share could not be found' USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE((v_share->>'paid')::BOOLEAN, FALSE) THEN
    IF lower(v_share->>'txHash') IS DISTINCT FROM lower(v_job.tx_hash) THEN
      RAISE EXCEPTION 'Reconciliation share already has a different payment' USING ERRCODE = '23514';
    END IF;
  ELSE
    PERFORM public.mark_share_paid(v_job.expense_id::UUID, v_job.member_id, v_job.tx_hash, FALSE);
  END IF;

  IF v_job.intent_id IS NOT NULL THEN
    -- A discovered payment can belong to an intent left at pending.
    UPDATE public.settlement_intents SET status = 'submitting'
      WHERE id = v_job.intent_id AND status = 'pending';
    UPDATE public.settlement_intents
      SET status = 'recorded', ledger = COALESCE(p_ledger, ledger),
          on_chain = COALESCE(p_on_chain, FALSE) OR on_chain, error_message = NULL
      WHERE id = v_job.intent_id AND status IN ('submitting', 'submitted', 'recorded');
  END IF;

  UPDATE public.reconciliation_queue
    SET status = 'recorded', ledger = p_ledger, recorded_at = now(),
        last_attempt_at = now(), lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
    WHERE id = v_job.id AND created_at = v_job.created_at;
  RETURN TRUE;
END;
$fn$;

REVOKE ALL ON FUNCTION public.claim_reconciliation_jobs(TEXT, INT, INT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_reconciliation_job(UUID, UUID, BIGINT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_reconciliation_jobs(TEXT, INT, INT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_reconciliation_job(UUID, UUID, BIGINT, BOOLEAN) TO service_role;

INSERT INTO public.schema_migrations (version, name, checksum)
VALUES ('0033', '0033_reconciliation_claim_ownership', 'reconciliation_claim_ownership_v1')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
