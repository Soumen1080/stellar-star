export type DayPackage = { name: string; duration: string; days: string[]; inventorySlug?: string };
export type Photo = { src: string; caption: string; credit: string };
export type Destination = {
  photos?: Photo[];
  coverCredit?: string;
  location?: string;
  aliases?: string[];
  season?: string;
  practical?: string;
  highlights?: string[];
  name: string;
  summary: string;
  image: string;
  imageAlt: string;
  packages: DayPackage[];
};
export type Edition = {
  slug: string;
  revision: number;
  draft: Destination;
  published: Destination | null;
  published_revision: number | null;
};
export type Action = "save" | "publish" | "archive";
export const emptyPackage = (): DayPackage => ({ name: "", duration: "1", days: [""] });
export const emptyDestination = (): Destination => ({
  name: "", summary: "", image: "", imageAlt: "", packages: [emptyPackage()],
});

export function validSlug(value: unknown): value is string {
  return typeof value === "string" && value.length <= 80 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value);
}

// Incomplete drafts are valid. Rebuild the object to exclude arbitrary keys
// (including client-provided identities) from the eventual public snapshot.
export function readDraft(value: unknown): Destination | null {
  if (!value || typeof value !== "object") return null;
  const { name, summary, image, imageAlt, packages } = value as Destination;
  const text = (v: unknown) => typeof v === "string" && v.length <= 5000;
  if (![name, summary, image, imageAlt].every(text) || !Array.isArray(packages) || packages.length > 20) return null;
  const clean: DayPackage[] = [];
  for (const pkg of packages) {
    if (!pkg || !text(pkg.name) || !text(pkg.duration) || !Array.isArray(pkg.days)
      || pkg.days.length > 90 || !pkg.days.every(text)) return null;
    if (pkg.inventorySlug && !validSlug(pkg.inventorySlug)) return null;
    clean.push({ name: pkg.name, duration: pkg.duration, days: pkg.days,
      ...(pkg.inventorySlug ? { inventorySlug: pkg.inventorySlug } : {}) });
  }
  const result: Destination = { name, summary, image, imageAlt, packages: clean };
  for (const key of ["location", "season", "practical"] as const) {
    const field = (value as Destination)[key];
    if (field === undefined) continue;
    if (!text(field)) return null;
    if (field.trim()) result[key] = field;
  }
  const { highlights, aliases } = value as Destination;
  if (highlights !== undefined) {
    if (!Array.isArray(highlights) || highlights.length > 50 || !highlights.every(text)) return null;
    const items = highlights.map(item => item.trim()).filter(Boolean);
    if (items.length) result.highlights = items;
  }
  if (aliases !== undefined) {
    if (!Array.isArray(aliases) || aliases.length > 30 || !aliases.every(a => typeof a === "string" && a.length <= 120)) return null;
    const items = aliases.map(item => item.trim().replace(/\s+/g, " ")).filter(Boolean);
    if (items.length) result.aliases = items;
  }
  const { photos, coverCredit } = value as Destination;
  if (coverCredit !== undefined) {
    if (!text(coverCredit) || coverCredit.length > 100) return null;
    result.coverCredit = coverCredit.trim();
  }
  if (photos !== undefined) {
    if (!Array.isArray(photos) || photos.length > 20) return null;
    result.photos = [];
    for (const photo of photos) {
      if (!photo || ![photo.src, photo.caption, photo.credit].every(text) || photo.credit.length > 100) return null;
      result.photos.push({ src: photo.src, caption: photo.caption, credit: photo.credit });
    }
  }
  return result;
}

export function validImage(path: string) {
  return /^\/(?:[\w-]+\/)*[\w.-]+\.(?:avif|webp|jpe?g|png|svg)$/i.test(path);
}

export function publicationErrors(draft: Destination) {
  const errors: { field: string; message: string }[] = [];
  function requireField(ok: boolean, field: string, message: string) {
    if (!ok) errors.push({ field, message });
  }
  requireField(!!draft.name.trim(), "name", "Enter a destination name.");
  requireField(!!draft.summary.trim(), "summary", "Write a summary.");
  requireField(validImage(draft.image), "image", "Enter a local cover path such as /coast.jpg.");
  requireField(!!draft.imageAlt.trim(), "imageAlt", "Describe the cover image.");
  const paths = new Set([draft.image]);
  draft.photos?.forEach(({ src, caption, credit }, i) => {
    requireField(validImage(src) && !paths.has(src) && !!caption.trim() && !!credit.trim(),
      `photo-${i}`, `Photo ${i + 1} needs a unique local image, caption and credit.`);
    paths.add(src);
  });
  requireField(draft.packages.length > 0, "add-package", "Add a package.");
  draft.packages.forEach((pkg, i) => {
    const label = `Package ${i + 1}`;
    requireField(!!pkg.name.trim(), `package-${i}`, `${label} needs a name.`);
    requireField(pkg.days.length > 0 && pkg.duration === String(pkg.days.length),
      `duration-${i}`, `${label} duration must match the number of day plans.`);
    pkg.days.forEach((day, j) => requireField(!!day.trim(), `day-${i}-${j}`, `${label} needs a plan for day ${j + 1}.`));
  });
  return errors;
}
