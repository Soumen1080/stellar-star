-- #554. The unique next revision serializes competing saves across workers.
-- The actor and action are part of the same append as the content.
CREATE TABLE public.destination_revisions (
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  revision integer NOT NULL CHECK (revision > 0),
  action text NOT NULL CHECK (action IN ('save', 'publish', 'archive')),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  actor_wallet text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, revision)
);
ALTER TABLE public.destination_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.destination_revisions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.destination_revisions TO service_role;

-- The owner view intentionally projects only released content. Filter archives
-- AFTER choosing the latest release so older publications cannot resurface.
CREATE VIEW public.published_destinations WITH (security_barrier = true) AS
SELECT slug, revision, content FROM (
  SELECT DISTINCT ON (slug) slug, revision, action, content
  FROM public.destination_revisions
  WHERE action IN ('publish', 'archive')
  ORDER BY slug, revision DESC
) releases WHERE action = 'publish';
REVOKE ALL ON public.published_destinations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.published_destinations TO anon, authenticated, service_role;

CREATE VIEW public.destination_heads AS
SELECT latest.slug, latest.revision, latest.content AS draft,
       live.content AS published, live.revision AS published_revision
FROM (
  SELECT DISTINCT ON (slug) slug, revision, content
  FROM public.destination_revisions ORDER BY slug, revision DESC
) latest LEFT JOIN public.published_destinations live USING (slug);
REVOKE ALL ON public.destination_heads FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.destination_heads TO service_role;
