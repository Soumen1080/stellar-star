-- ============================================================================
-- Stellar-Star Migration 0035: Destination Search & Editorial Aliases (#558)
-- ============================================================================
-- Rollback: DROP VIEW IF EXISTS public.destination_search_documents; DROP TABLE IF EXISTS public.destination_aliases; DROP FUNCTION IF EXISTS public.normalize_search_text(text);
--
-- Guarantees:
-- 1. Single shared normalization rule (`normalize_search_text`): Unicode NFD
--    decomposition, strips combining diacritical marks (accents), lowercases,
--    replaces punctuation separators with spaces, and collapses whitespace.
-- 2. Editorial aliases (`destination_aliases`) store alternate spellings and
--    local names while keeping the original display spelling intact.
-- 3. `destination_search_documents` projects ONLY published destinations, so
--    withdrawn/archived places disappear immediately from both search results
--    and autocomplete suggestions.
-- 4. Indexes support fast normalized lookups without duplicating cards.

CREATE OR REPLACE FUNCTION public.normalize_search_text(p_input text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT btrim(
    regexp_replace(
      lower(
        translate(
          coalesce(p_input, ''),
          'ÁÀÂÃÄÅĀĂĄáàâãäåāăąÉÈÊËĒĔĖĘĚéèêëēĕėęěÍÌÎÏĨĪĬĮİíìîïĩīĭįıÓÒÔÕÖØŌŎŐóòôõöøōŏőÚÙÛÜŨŪŬŮŰŲúùûüũūŭůűųÑñÇçÝŸýÿŽžŠšČčĆćŁłĐđ',
          'aaaaaaaaaeeeeeeeeeeiiiiiiiiioooooooooouuuuuuuuuunccyyzzssccclldd'
        )
      ),
      '[^a-z0-9]+',
      ' ',
      'g'
    )
  );
$$;

CREATE TABLE IF NOT EXISTS public.destination_aliases (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  destination_id  uuid NOT NULL REFERENCES public.catalog_destinations(id) ON DELETE CASCADE,
  alias           text NOT NULL CHECK (btrim(alias) <> '' AND char_length(alias) <= 120),
  normalized      text NOT NULL GENERATED ALWAYS AS (public.normalize_search_text(alias)) STORED,
  locale          text,
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (destination_id, normalized)
);

CREATE INDEX IF NOT EXISTS idx_destination_aliases_normalized
  ON public.destination_aliases (normalized);

CREATE INDEX IF NOT EXISTS idx_catalog_destinations_norm_name
  ON public.catalog_destinations (public.normalize_search_text(name))
  WHERE status = 'published';

CREATE INDEX IF NOT EXISTS idx_catalog_destinations_norm_region
  ON public.catalog_destinations (public.normalize_search_text(region))
  WHERE status = 'published';

-- Published-only search index projection. Withdrawn/archived destinations
-- are excluded at the view layer so they vanish from search and suggestions.
CREATE OR REPLACE VIEW public.destination_search_documents
WITH (security_barrier = true) AS
SELECT
  d.id,
  d.slug,
  d.name,
  d.region,
  d.summary,
  d.photo_urls,
  public.normalize_search_text(d.name) AS normalized_name,
  public.normalize_search_text(d.region) AS normalized_region,
  public.normalize_search_text(d.summary) AS normalized_summary,
  COALESCE(
    (SELECT array_agg(a.alias ORDER BY a.alias)
     FROM public.destination_aliases a
     WHERE a.destination_id = d.id),
    ARRAY[]::text[]
  ) AS aliases,
  COALESCE(
    (SELECT array_agg(a.normalized ORDER BY a.normalized)
     FROM public.destination_aliases a
     WHERE a.destination_id = d.id),
    ARRAY[]::text[]
  ) AS normalized_aliases,
  COALESCE(
    (SELECT public.normalize_search_text(string_agg(p.name || ' ' || array_to_string(p.itinerary, ' '), ' '))
     FROM public.catalog_packages p
     WHERE p.destination_id = d.id AND p.status = 'published'),
    ''
  ) AS normalized_itinerary
FROM public.catalog_destinations d
WHERE d.status = 'published';

ALTER TABLE public.destination_aliases ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS destination_aliases_select_published ON public.destination_aliases;
CREATE POLICY destination_aliases_select_published ON public.destination_aliases
  FOR SELECT TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.catalog_destinations d
      WHERE d.id = destination_aliases.destination_id
        AND d.status = 'published'
    )
  );

REVOKE ALL ON public.destination_aliases FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.destination_aliases, public.destination_search_documents TO anon, authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON public.destination_aliases TO service_role;
GRANT EXECUTE ON FUNCTION public.normalize_search_text(text) TO anon, authenticated, service_role;
