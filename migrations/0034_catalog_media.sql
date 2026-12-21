-- ============================================================================
-- Stellar-Star Migration 0034: Catalog Media Assets & Destination Galleries (#555)
-- ============================================================================
-- Rollback: DROP VIEW IF EXISTS public.catalog_destination_covers; DROP FUNCTION IF EXISTS public.catalog_prune_unreferenced_asset(uuid); DROP FUNCTION IF EXISTS public.catalog_media_ref_count(uuid); DROP TABLE IF EXISTS public.catalog_destination_images; DROP TABLE IF EXISTS public.catalog_media_assets;
--
-- Guarantees:
-- 1. Content-addressed media assets (`catalog_media_assets`) store validated,
--    metadata-stripped files and required responsive variants (thumb/card/detail).
-- 2. Destination gallery entries (`catalog_destination_images`) keep original
--    credit, usage_permission, alt_text, caption, and focal point bound to the
--    image row regardless of gallery position.
-- 3. `ON DELETE RESTRICT` on `asset_id` ensures replacing or removing one
--    destination's image can NEVER delete a file still referenced by another
--    published or staged destination.
-- 4. Replacements are staged (`state = 'staged'`) until all required responsive
--    variants are generated and validated; failed replacements never remove or
--    mutate the published image.
-- 5. At most one active published cover per destination (partial unique index).

CREATE TABLE IF NOT EXISTS public.catalog_media_assets (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sha256            text NOT NULL UNIQUE CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key       text NOT NULL UNIQUE CHECK (btrim(storage_key) <> ''),
  mime_type         text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size         integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 8388608),
  width             integer NOT NULL CHECK (width > 0),
  height            integer NOT NULL CHECK (height > 0),
  metadata_stripped boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'staged' CHECK (status IN ('staged', 'ready', 'failed', 'retired')),
  variants          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(variants) = 'object'),
  created_by        text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.catalog_destination_images (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  destination_id   uuid NOT NULL REFERENCES public.catalog_destinations(id) ON DELETE CASCADE,
  asset_id         uuid NOT NULL REFERENCES public.catalog_media_assets(id) ON DELETE RESTRICT,
  replaces_id      uuid REFERENCES public.catalog_destination_images(id) ON DELETE SET NULL,
  position         integer NOT NULL CHECK (position >= 0),
  is_cover         boolean NOT NULL DEFAULT false,
  focal_x          real NOT NULL DEFAULT 0.5 CHECK (focal_x >= 0 AND focal_x <= 1),
  focal_y          real NOT NULL DEFAULT 0.5 CHECK (focal_y >= 0 AND focal_y <= 1),
  crop_preset      text NOT NULL DEFAULT 'balanced' CHECK (crop_preset IN ('balanced', 'card-portrait', 'detail-landscape', 'custom')),
  alt_text         text NOT NULL DEFAULT '' CHECK (char_length(alt_text) <= 500),
  credit           text NOT NULL DEFAULT '' CHECK (char_length(credit) <= 300),
  usage_permission text NOT NULL DEFAULT '' CHECK (char_length(usage_permission) <= 300),
  caption          text NOT NULL DEFAULT '' CHECK (char_length(caption) <= 1000),
  state            text NOT NULL DEFAULT 'staged' CHECK (state IN ('staged', 'published', 'replaced', 'removed')),
  created_by       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_catalog_destination_images_dest_pos
  ON public.catalog_destination_images (destination_id, state, position);

CREATE INDEX IF NOT EXISTS idx_catalog_destination_images_asset
  ON public.catalog_destination_images (asset_id);

-- Enforce at most one active published cover image per destination.
CREATE UNIQUE INDEX IF NOT EXISTS idx_catalog_destination_single_cover
  ON public.catalog_destination_images (destination_id)
  WHERE is_cover = true AND state = 'published';

-- Count active references (staged or published) to a shared media asset.
CREATE OR REPLACE FUNCTION public.catalog_media_ref_count(p_asset_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT count(*)::integer
  FROM public.catalog_destination_images
  WHERE asset_id = p_asset_id
    AND state IN ('staged', 'published');
$$;

-- Safe garbage collection: only retire/delete an asset when zero destinations
-- (staged or published) reference it.
CREATE OR REPLACE FUNCTION public.catalog_prune_unreferenced_asset(p_asset_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_refs integer;
BEGIN
  SELECT count(*)::integer INTO v_refs
  FROM public.catalog_destination_images
  WHERE asset_id = p_asset_id
    AND state IN ('staged', 'published');

  IF v_refs > 0 THEN
    RETURN false;
  END IF;

  UPDATE public.catalog_media_assets
  SET status = 'retired'
  WHERE id = p_asset_id AND status <> 'retired';

  RETURN FOUND;
END;
$$;

-- Public cover projection including fallback metadata when a destination has no cover.
CREATE OR REPLACE VIEW public.catalog_destination_covers
WITH (security_barrier = true) AS
SELECT
  d.id AS destination_id,
  d.slug,
  i.id AS image_id,
  a.storage_key,
  a.mime_type,
  a.variants,
  COALESCE(i.focal_x, 0.5) AS focal_x,
  COALESCE(i.focal_y, 0.5) AS focal_y,
  COALESCE(i.alt_text, d.name || ' destination preview') AS alt_text,
  i.credit,
  i.usage_permission,
  (i.id IS NULL) AS is_fallback
FROM public.catalog_destinations d
LEFT JOIN public.catalog_destination_images i
  ON i.destination_id = d.id AND i.is_cover = true AND i.state = 'published'
LEFT JOIN public.catalog_media_assets a
  ON a.id = i.asset_id AND a.status = 'ready'
WHERE d.status = 'published';

ALTER TABLE public.catalog_media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_destination_images ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS catalog_media_assets_select_public ON public.catalog_media_assets;
CREATE POLICY catalog_media_assets_select_public ON public.catalog_media_assets
  FOR SELECT TO anon, authenticated
  USING (
    status = 'ready' AND EXISTS (
      SELECT 1
      FROM public.catalog_destination_images i
      JOIN public.catalog_destinations d ON d.id = i.destination_id
      WHERE i.asset_id = catalog_media_assets.id
        AND i.state = 'published'
        AND d.status = 'published'
    )
  );

DROP POLICY IF EXISTS catalog_destination_images_select_public ON public.catalog_destination_images;
CREATE POLICY catalog_destination_images_select_public ON public.catalog_destination_images
  FOR SELECT TO anon, authenticated
  USING (
    state = 'published' AND EXISTS (
      SELECT 1
      FROM public.catalog_destinations d
      WHERE d.id = catalog_destination_images.destination_id
        AND d.status = 'published'
    )
  );

REVOKE ALL ON public.catalog_media_assets, public.catalog_destination_images FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.catalog_media_assets, public.catalog_destination_images, public.catalog_destination_covers TO anon, authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON public.catalog_media_assets, public.catalog_destination_images TO service_role;
REVOKE ALL ON FUNCTION public.catalog_media_ref_count(uuid), public.catalog_prune_unreferenced_asset(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_media_ref_count(uuid), public.catalog_prune_unreferenced_asset(uuid) TO service_role;
