CREATE TABLE public.booking_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id uuid NOT NULL REFERENCES public.catalog_packages,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  zone text NOT NULL,
  terms jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('draft','active','retired')),
  CHECK (isfinite(starts_at) AND isfinite(ends_at) AND starts_at < ends_at)
);
CREATE INDEX booking_price_lookup ON public.booking_prices(package_id, starts_at);
CREATE TABLE catalog_private.price_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor text NOT NULL, reason text NOT NULL, previous_value jsonb, new_value jsonb NOT NULL
);
ALTER TABLE public.booking_prices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_prices, catalog_private.price_changes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.booking_prices TO service_role;

-- Serialize schedule changes per package. Only lifecycle metadata may change.
CREATE FUNCTION public.change_price(input jsonb, actor_wallet text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  old_price public.booking_prices;
  result public.booking_prices;
  action text := input->>'action';
  reason text := btrim(input->>'reason');
BEGIN
  IF nullif(reason,'') IS NULL OR nullif(actor_wallet,'') IS NULL THEN RAISE EXCEPTION 'Reason required'; END IF;
  IF action = 'draft' THEN
    INSERT INTO public.booking_prices(package_id, starts_at, ends_at, zone, terms, state)
    VALUES ((input->>'package')::uuid, (input->>'start')::date::timestamp AT TIME ZONE (input->>'zone'),
      (input->>'end')::date::timestamp AT TIME ZONE (input->>'zone'), input->>'zone', input->'terms', 'draft')
    RETURNING * INTO result;
  ELSE
    SELECT * INTO STRICT old_price FROM public.booking_prices WHERE id = (input->>'id')::uuid FOR UPDATE;
    PERFORM 1 FROM public.catalog_packages WHERE id = old_price.package_id FOR UPDATE;
    IF action = 'activate' AND old_price.state = 'draft' AND old_price.ends_at > clock_timestamp() THEN
      IF EXISTS (SELECT FROM public.booking_prices WHERE package_id = old_price.package_id
          AND state = 'active' AND starts_at < old_price.ends_at AND ends_at > old_price.starts_at)
        THEN RAISE EXCEPTION 'Overlapping active rule'; END IF;
      UPDATE public.booking_prices SET state = 'active' WHERE id = old_price.id RETURNING * INTO result;
    ELSIF action = 'retire' AND old_price.state = 'active' AND old_price.ends_at > clock_timestamp() THEN
      UPDATE public.booking_prices SET state = 'retired' WHERE id = old_price.id RETURNING * INTO result;
    ELSE RAISE EXCEPTION 'Invalid price transition';
    END IF;
  END IF;
  INSERT INTO catalog_private.price_changes(actor, reason, previous_value, new_value)
  VALUES (actor_wallet, reason, to_jsonb(old_price), to_jsonb(result));
  RETURN to_jsonb(result);
END;
$$;
REVOKE ALL ON FUNCTION public.change_price(jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_price(jsonb,text) TO service_role;
