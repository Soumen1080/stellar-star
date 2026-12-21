CREATE TABLE catalog_private.managed_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester text NOT NULL,
  departure uuid NOT NULL REFERENCES public.catalog_departures,
  party integer NOT NULL CHECK (party > 0),
  quote_id uuid NOT NULL UNIQUE REFERENCES catalog_private.booking_quotes,
  quote jsonb NOT NULL,
  state text NOT NULL DEFAULT 'requested',
  version integer NOT NULL DEFAULT 1,
  deadline timestamptz NOT NULL
);
CREATE TABLE catalog_private.booking_events (
  booking_id uuid NOT NULL REFERENCES catalog_private.managed_bookings,
  version integer NOT NULL,
  previous integer,
  state text NOT NULL,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor text NOT NULL CHECK (btrim(actor) <> ''),
  role text NOT NULL CHECK (role IN ('traveler','operator','verifier')),
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  supplier_reference text,
  settlement_reference text UNIQUE,
  PRIMARY KEY (booking_id, version),
  FOREIGN KEY (booking_id, previous) REFERENCES catalog_private.booking_events(booking_id, version),
  CHECK (previous IS NOT DISTINCT FROM nullif(version - 1, 0))
);
REVOKE ALL ON catalog_private.managed_bookings, catalog_private.booking_events
  FROM PUBLIC, anon, authenticated, service_role;

-- Roles are supplied by the authenticated server only. The verifier calls
-- this RPC directly after independently matching a final payment or refund.
CREATE FUNCTION public.manage_booking(command jsonb, actor_wallet text, actor_role text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  b catalog_private.managed_bookings;
  q catalog_private.booking_quotes;
  target text := command->>'state';
  why text := command->>'reason';
  supplier text;
  receipt text;
  history jsonb;
  conflict boolean := false;
  cutoff timestamptz;
BEGIN
  IF actor_role IS NULL OR actor_role NOT IN ('traveler','operator','verifier') THEN
    RAISE EXCEPTION 'Denied';
  END IF;
  IF target = 'requested' THEN
    SELECT * INTO STRICT q FROM catalog_private.booking_quotes
      WHERE id = (command->>'quote')::uuid AND requester = actor_wallet AND actor_role = 'traveler'
      FOR UPDATE;
    PERFORM 1 FROM public.booking_prices WHERE id = q.price_id AND state = 'active' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Refresh quote'; END IF;
    SELECT d.booking_deadline INTO STRICT cutoff FROM public.catalog_departures d
      JOIN public.live_departures l ON l.id = d.id
      WHERE d.id = q.departure_id AND d.status = 'open' AND d.capacity - d.reserved_seats >= q.party
      FOR SHARE OF d;
    IF least(cutoff, q.expires_at) <= clock_timestamp() THEN RAISE EXCEPTION 'Refresh quote'; END IF;
    INSERT INTO catalog_private.managed_bookings(requester, departure, party, quote_id, quote, deadline)
    VALUES (actor_wallet, q.departure_id, q.party, q.id, q.snapshot, cutoff) RETURNING * INTO b;
  ELSE
    SELECT * INTO STRICT b FROM catalog_private.managed_bookings
      WHERE id = (command->>'id')::uuid AND (actor_role <> 'traveler' OR requester = actor_wallet)
      FOR UPDATE;
    IF target IS NOT NULL THEN
      IF b.version IS DISTINCT FROM (command->>'version')::integer THEN
        conflict := true;
      ELSIF actor_role = 'operator' AND target = 'supplier_review' AND b.state = 'requested' THEN
        NULL;
      ELSIF actor_role = 'operator' AND target = 'awaiting_payment' AND b.state = 'supplier_review' THEN
        supplier := nullif(btrim(command->>'supplierReference'), '');
        IF supplier IS NULL THEN RAISE EXCEPTION 'Reservation required'; END IF;
        PERFORM catalog_private.record_booking(b.id, b.departure, b.party);
      ELSIF actor_role = 'operator' AND target = 'declined' AND b.state IN ('requested','supplier_review') THEN
        NULL;
      ELSIF actor_role = 'operator' AND target = 'expired' AND b.deadline <= clock_timestamp()
        AND b.state IN ('requested','supplier_review','awaiting_payment') THEN
        NULL;
      ELSIF target = 'cancelled' AND ((actor_role = 'traveler' AND b.state IN ('requested','supplier_review'))
        OR (actor_role IN ('traveler','operator') AND b.state = 'awaiting_payment')) THEN
        NULL;
      ELSIF actor_role IN ('traveler','operator') AND target = 'refund_pending' AND b.state = 'confirmed' THEN
        NULL;
      ELSIF actor_role = 'verifier' AND ((target = 'confirmed' AND b.state = 'awaiting_payment')
          OR (target = 'refunded' AND b.state = 'refund_pending')) THEN
        receipt := nullif(btrim(command->>'verifiedReference'), '');
        IF receipt IS NULL OR (command->>'amount') IS DISTINCT FROM (b.quote->>'total')
          OR (command->>'currency') IS DISTINCT FROM (b.quote->>'currency') THEN
          RAISE EXCEPTION 'Settlement mismatch';
        END IF;
        PERFORM 1 FROM catalog_private.booking_snapshots s JOIN public.catalog_departures d ON d.id = s.departure_id
          WHERE s.booking_id = b.id AND s.departure_id = b.departure AND s.seats = b.party
          AND d.reserved_seats >= b.party FOR UPDATE OF d;
        IF NOT FOUND THEN RAISE EXCEPTION 'Missing allocation'; END IF;
      ELSE
        RAISE EXCEPTION 'Invalid transition';
      END IF;

      IF NOT conflict THEN
        IF target IN ('supplier_review','awaiting_payment','confirmed') AND b.deadline <= clock_timestamp()
          THEN RAISE EXCEPTION 'Deadline passed'; END IF;
        IF (b.state = 'awaiting_payment' AND target IN ('cancelled','expired')) OR target = 'refunded' THEN
          UPDATE public.catalog_departures SET reserved_seats = reserved_seats - b.party WHERE id = b.departure;
        END IF;
        UPDATE catalog_private.managed_bookings SET state = target, version = version + 1
          WHERE id = b.id RETURNING * INTO b;
      END IF;
    END IF;
  END IF;
  IF target IS NOT NULL AND NOT conflict THEN
    INSERT INTO catalog_private.booking_events(booking_id, version, previous, state, actor, role, reason,
      supplier_reference, settlement_reference)
    VALUES (b.id, b.version, nullif(b.version - 1, 0), b.state, actor_wallet, actor_role, why, supplier, receipt);
  END IF;
  SELECT jsonb_agg(jsonb_build_object('version', version, 'previous', previous, 'state', state,
    'at', at, 'role', role) ORDER BY version) INTO history
  FROM catalog_private.booking_events WHERE booking_id = b.id;
  RETURN to_jsonb(b) || jsonb_build_object('history', history, 'conflict', conflict);
END;
$$;
REVOKE ALL ON FUNCTION public.manage_booking(jsonb,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.manage_booking(jsonb,text,text) TO service_role;
