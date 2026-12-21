import { withInventory } from "@/lib/catalog/inventory";

const mockFrom = jest.fn();
jest.mock("@/lib/supabase/server", () => ({
  createServerAnonClient: () => ({ from: mockFrom }),
}));

const pkg = { name: "Coast", duration: "1", days: ["Harbour walk"] };

test("unlinked editorial packages do not query inventory", async () => {
  expect(await withInventory("coast", [pkg])).toEqual([pkg]);
  expect(mockFrom).not.toHaveBeenCalled();
});

test("resolve only linked packages, subtract reservations and exclude sold-out dates", async () => {
  const data = {
    catalog_destinations: { id: "destination" },
    catalog_packages: [{ id: "p1", slug: "walk", price_minor: 4200, currency: "EUR", itinerary: pkg.days }],
    catalog_departures: [
      { package_id: "p1", starts_on: "2028-03-12", capacity: 5, reserved_seats: 3 },
      { package_id: "p1", starts_on: "2028-03-13", capacity: 5, reserved_seats: 5 },
      { package_id: "p2", starts_on: "2028-03-14", capacity: 5, reserved_seats: 0 },
    ],
  };
  const eq = jest.fn().mockReturnThis();
  mockFrom.mockImplementation((table: keyof typeof data) => ({
    data: data[table], eq, select: jest.fn().mockReturnThis(), in: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(), gt: jest.fn().mockReturnThis(),
    abortSignal: jest.fn().mockReturnThis(), maybeSingle: jest.fn().mockReturnThis(),
  }));
  const [linked, other] = await withInventory("coast", [{ ...pkg, inventorySlug: "walk" }, pkg]);
  expect(eq).toHaveBeenCalledWith("destination_id", "destination");
  expect(linked.plan?.departures).toEqual([{ date: "2028-03-12", seats: 2 }]);
  expect(linked.plan?.priceMinor).toBe(4200);
  expect(other.plan).toBeUndefined();
});
