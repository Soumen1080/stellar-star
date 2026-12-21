-- Keep archived links distinguishable without exposing drafts or past editions.
CREATE VIEW public.destination_links WITH (security_barrier = true) AS
SELECT DISTINCT ON (slug) slug,
  CASE WHEN action = 'publish' THEN content END AS content
FROM public.destination_revisions
WHERE action IN ('publish', 'archive')
ORDER BY slug, revision DESC;
REVOKE ALL ON public.destination_links FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.destination_links TO anon, authenticated;
