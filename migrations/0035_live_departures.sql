-- The public RLS policy omits closed and full dates. Only expose published parents.
CREATE VIEW public.live_departures AS
SELECT d.id, d.package_id, p.name AS package_name, c.slug, d.starts_on, d.ends_on,
       d.time_zone, d.booking_deadline, d.capacity, d.capacity - d.reserved_seats AS remaining, d.status
FROM public.catalog_departures d
JOIN public.catalog_packages p ON p.id = d.package_id AND p.status = 'published'
JOIN public.catalog_destinations c ON c.id = p.destination_id AND c.status = 'published'
JOIN public.published_destinations live ON live.slug = c.slug
WHERE d.status <> 'archived' AND d.starts_on >= (now() AT TIME ZONE d.time_zone)::date;
REVOKE ALL ON public.live_departures FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.live_departures TO anon, service_role;
