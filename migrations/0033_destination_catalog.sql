-- #552. Places own shared descriptions and images. A package is one itinerary,
-- priced per seat in the currency's minor units. Slugs are independent of IDs.
CREATE TABLE public.catalog_destinations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  region text NOT NULL CHECK (btrim(region) <> ''),
  summary text NOT NULL CHECK (btrim(summary) <> ''),
  photo_urls text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived'))
);

CREATE TABLE public.catalog_packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  destination_id uuid NOT NULL REFERENCES public.catalog_destinations(id) ON DELETE RESTRICT,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  itinerary text[] NOT NULL,
  price_minor integer NOT NULL CHECK (price_minor >= 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  UNIQUE (destination_id, slug),
  CHECK (array_ndims(itinerary) = 1 AND cardinality(itinerary) > 0 AND array_position(itinerary, NULL) IS NULL),
  CHECK (array_to_string(itinerary, '') ~ '[^[:space:]]')
);

CREATE TABLE public.catalog_departures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id uuid NOT NULL REFERENCES public.catalog_packages(id) ON DELETE RESTRICT,
  starts_on date NOT NULL CHECK (isfinite(starts_on)),
  ends_on date NOT NULL CHECK (isfinite(ends_on) AND ends_on >= starts_on),
  time_zone text NOT NULL,
  booking_deadline timestamptz NOT NULL CHECK (isfinite(booking_deadline)),
  capacity integer NOT NULL CHECK (capacity > 0),
  reserved_seats integer NOT NULL DEFAULT 0 CHECK (reserved_seats BETWEEN 0 AND capacity),
  status text NOT NULL DEFAULT 'closed' CHECK (status IN ('open', 'closed', 'archived')),
  UNIQUE (package_id, starts_on),
  -- Sales end by local midnight at the start of the first travel day.
  CHECK (booking_deadline <= (starts_on::timestamp AT TIME ZONE time_zone))
);

ALTER TABLE public.catalog_destinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_departures ENABLE ROW LEVEL SECURITY;

-- Parent policies also filter the nested lookups. A place remains discoverable
-- with zero packages or upcoming departures.
CREATE POLICY catalog_places_visible ON public.catalog_destinations
  FOR SELECT TO anon, authenticated USING (status = 'published');
CREATE POLICY catalog_packages_visible ON public.catalog_packages
  FOR SELECT TO anon, authenticated USING (
    status = 'published' AND EXISTS (
      SELECT 1 FROM public.catalog_destinations d WHERE d.id = destination_id
    )
  );
CREATE POLICY catalog_departures_visible ON public.catalog_departures
  FOR SELECT TO anon, authenticated USING (
    status = 'open' AND booking_deadline > statement_timestamp() AND reserved_seats < capacity
    AND EXISTS (SELECT 1 FROM public.catalog_packages p WHERE p.id = package_id)
  );

REVOKE ALL ON public.catalog_destinations, public.catalog_packages, public.catalog_departures
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.catalog_destinations, public.catalog_packages, public.catalog_departures
  TO anon, authenticated, service_role;
-- Editors can archive records, but cannot reassign IDs, move children between
-- parents, or overwrite the seat count.
GRANT INSERT, UPDATE (slug, name, region, summary, photo_urls, status)
  ON public.catalog_destinations TO service_role;
GRANT INSERT, UPDATE (slug, name, itinerary, price_minor, currency, status)
  ON public.catalog_packages TO service_role;
GRANT INSERT (package_id, starts_on, ends_on, time_zone, booking_deadline, capacity, status),
  UPDATE (starts_on, ends_on, time_zone, booking_deadline, capacity, status)
  ON public.catalog_departures TO service_role;

-- Only the booking service maps this opaque reference to a customer.
-- No customer or group data flows back into the public catalog.
CREATE SCHEMA catalog_private;
REVOKE ALL ON SCHEMA catalog_private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA catalog_private TO service_role;

CREATE TABLE catalog_private.booking_snapshots (
  booking_id uuid PRIMARY KEY,
  departure_id uuid NOT NULL REFERENCES public.catalog_departures(id) ON DELETE RESTRICT,
  seats integer NOT NULL CHECK (seats > 0),
  booked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  destination jsonb NOT NULL,
  package jsonb NOT NULL,
  departure jsonb NOT NULL
);
CREATE INDEX booking_snapshots_departure ON catalog_private.booking_snapshots (departure_id);
REVOKE ALL ON catalog_private.booking_snapshots FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON catalog_private.booking_snapshots TO service_role;

-- Serialize sales for one departure, and hold both parents against edits or
-- archiving until the sale commits. Never trust a client-supplied snapshot.
CREATE FUNCTION catalog_private.record_booking(p_booking_id uuid, p_departure_id uuid, p_seats integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  offer record;
BEGIN
  SELECT d AS destination, p AS package, s AS departure INTO offer
  FROM public.catalog_departures s
  JOIN public.catalog_packages p ON p.id = s.package_id
  JOIN public.catalog_destinations d ON d.id = p.destination_id
  WHERE s.id = p_departure_id AND s.status = 'open'
    AND p.status = 'published' AND d.status = 'published'
  FOR SHARE OF d, p FOR UPDATE OF s;

  IF NOT FOUND OR (offer.departure).booking_deadline <= clock_timestamp()
     OR p_seats IS NULL OR p_seats NOT BETWEEN 1 AND (offer.departure).capacity - (offer.departure).reserved_seats THEN
    RAISE EXCEPTION 'Departure unavailable for requested seats' USING ERRCODE = '23514';
  END IF;

  INSERT INTO catalog_private.booking_snapshots
    (booking_id, departure_id, seats, destination, package, departure)
  VALUES (p_booking_id, p_departure_id, p_seats,
          to_jsonb(offer.destination), to_jsonb(offer.package), to_jsonb(offer.departure));

  UPDATE public.catalog_departures SET reserved_seats = reserved_seats + p_seats
  WHERE id = p_departure_id;
END;
$$;
REVOKE ALL ON FUNCTION catalog_private.record_booking(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION catalog_private.record_booking(uuid, uuid, integer) TO service_role;
