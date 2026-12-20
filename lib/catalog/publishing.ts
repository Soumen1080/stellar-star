export type DayPackage = { name: string; duration: string; days: string[] };
export type Destination = {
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
    clean.push({ name: pkg.name, duration: pkg.duration, days: pkg.days });
  }
  return { name, summary, image, imageAlt, packages: clean };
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
