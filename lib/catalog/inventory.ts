import { createServerAnonClient } from "@/lib/supabase/server";
import type { GuidePackage } from "./guides";

// A release explicitly opts into inventory by package slug. Resolve it under
// the same destination with anonymous RLS, never using a service-role client.
export async function withInventory(slug: string, packages: GuidePackage[]): Promise<GuidePackage[]> {
  const requested = packages.flatMap(pkg => pkg.inventorySlug ? [pkg.inventorySlug] : []);
  if (!requested.length) return packages;
  const client = createServerAnonClient();
  const signal = AbortSignal.timeout(6000);
  const place = await client.from("catalog_destinations").select("id")
    .eq("slug", slug).eq("status", "published").abortSignal(signal).maybeSingle();
  if (place.error) throw place.error;
  if (!place.data) return packages;
  const routes = await client.from("catalog_packages").select("id, slug, itinerary, price_minor, currency")
    .eq("destination_id", place.data.id).eq("status", "published").in("slug", requested).abortSignal(signal);
  if (routes.error) throw routes.error;
  const publishedRoutes = routes.data;
  if (!publishedRoutes.length) return packages;
  const departures = await client.from("catalog_departures")
    .select("package_id, starts_on, capacity, reserved_seats")
    .in("package_id", publishedRoutes.map(route => route.id)).eq("status", "open")
    .gt("booking_deadline", new Date().toISOString()).order("starts_on").abortSignal(signal);
  if (departures.error) throw departures.error;
  const open = departures.data;
  return packages.map(pkg => {
    const route = publishedRoutes.find(row => row.slug === pkg.inventorySlug);
    if (!route || route.itinerary.length !== pkg.days.length) return pkg;
    return {
      ...pkg,
      plan: {
        live: true, currency: route.currency, priceMinor: route.price_minor,
        transport: "Confirm with organizer", mealPlan: "Confirm with organizer", days: [],
        departures: open.filter(d => d.package_id === route.id && d.capacity > d.reserved_seats)
          .map(d => ({ date: d.starts_on, seats: d.capacity - d.reserved_seats })),
      },
    };
  });
}
