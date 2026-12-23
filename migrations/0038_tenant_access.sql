-- Rollback: forward-only. Keep RLS in force when changing catalog projections.
-- Apply the same protection as 0019 to tables added since that migration.
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_price_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.subscriptions, public.subscription_price_history FROM PUBLIC, anon, authenticated;
DO $rls$
DECLARE
  relation regclass;
BEGIN
  FOR relation IN
    SELECT oid::regclass FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
      AND (NOT relrowsecurity OR NOT relforcerowsecurity)
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', relation);
  END LOOP;
END;
$rls$;

-- Partitioning left the original policies on the old table. Only the worker
-- may update a lease. Clients can read their own jobs and enqueue new ones.
DROP POLICY IF EXISTS reconciliation_queue_select_parties ON public.reconciliation_queue;
CREATE POLICY reconciliation_queue_select_parties ON public.reconciliation_queue
  FOR SELECT TO authenticated
  USING (public.current_wallet() IN (member_wallet, payer_wallet));
DROP POLICY IF EXISTS reconciliation_queue_insert_parties ON public.reconciliation_queue;
CREATE POLICY reconciliation_queue_insert_parties ON public.reconciliation_queue
  FOR INSERT TO authenticated
  WITH CHECK (public.current_wallet() IN (member_wallet, payer_wallet)
              AND status IN ('not_submitted', 'submitted_not_confirmed')
              AND attempts = 0 AND lease_token IS NULL);

REVOKE EXECUTE ON FUNCTION public.enforce_financial_transition(),
  public.guard_settlement_intent_transition() FROM PUBLIC, anon, authenticated;

ALTER VIEW public.catalog_destination_covers SET (security_invoker = true);
ALTER VIEW public.destination_search_documents SET (security_invoker = true);
ALTER VIEW public.destination_heads SET (security_invoker = true);

-- Keep the release filters behind a security barrier. Anonymous callers must
-- never have access to draft revisions or unrestricted departure rows. The
-- private projections retain their original, narrow column and row filters.
ALTER VIEW public.published_destinations SET SCHEMA catalog_private;
ALTER VIEW public.destination_links SET SCHEMA catalog_private;
ALTER VIEW public.live_departures SET SCHEMA catalog_private;
ALTER VIEW catalog_private.live_departures SET (security_barrier = true);

CREATE VIEW public.published_destinations WITH (security_invoker = true) AS
  SELECT slug, revision, content FROM catalog_private.published_destinations;
CREATE VIEW public.destination_links WITH (security_invoker = true) AS
  SELECT slug, content FROM catalog_private.destination_links;
CREATE VIEW public.live_departures WITH (security_invoker = true) AS
  SELECT id, package_id, package_name, slug, starts_on, ends_on, time_zone,
         booking_deadline, capacity, remaining, status FROM catalog_private.live_departures;
REVOKE ALL ON public.published_destinations, public.destination_links, public.live_departures
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.published_destinations TO anon, authenticated, service_role;
GRANT SELECT ON public.destination_links TO anon, authenticated;
GRANT SELECT ON public.live_departures TO anon, service_role;
