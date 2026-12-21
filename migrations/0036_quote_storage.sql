CREATE TABLE catalog_private.booking_quotes (
  id uuid PRIMARY KEY,
  requester text NOT NULL,
  departure_id uuid NOT NULL REFERENCES public.catalog_departures,
  price_id uuid NOT NULL REFERENCES public.booking_prices,
  party integer NOT NULL CHECK (party > 0),
  expires_at timestamptz NOT NULL,
  snapshot jsonb NOT NULL
);
REVOKE ALL ON catalog_private.booking_quotes FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.save_booking_quote(wallet text, offer jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO catalog_private.booking_quotes
  SELECT (offer->>'id')::uuid, wallet, d.id, r.id, (offer->>'party')::integer,
    (offer->>'expires')::timestamptz, offer
  FROM public.live_departures d JOIN public.booking_prices r ON r.package_id = d.package_id
  WHERE d.id = (offer->>'departure')::uuid AND d.status = 'open' AND d.remaining >= (offer->>'party')::integer
    AND r.id = (offer->>'version')::uuid AND r.state = 'active' AND r.starts_at <= clock_timestamp()
    AND (offer->>'expires')::timestamptz <= least(r.ends_at, d.booking_deadline)
    AND (offer->>'expires')::timestamptz > clock_timestamp();
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.save_booking_quote(text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_booking_quote(text,jsonb) TO service_role;
