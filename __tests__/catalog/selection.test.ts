import { coastalRoutes, kyoto } from "@/lib/catalog/routes";
import { available, money, quote } from "@/lib/catalog/selection";

test("availability checks both date and remaining seats", () => {
  const [short, long] = coastalRoutes;
  const today = "2027-06-01";
  const first = available(short.plan, 2, today)[0];
  expect(available(long.plan, 2, today)).not.toContainEqual(first);
  expect(available(short.plan, 5, today)).not.toContainEqual(first);
  expect(available(short.plan, 2, first.date)).not.toContainEqual(first);
});

test("an optional day is priced once per traveler only when checked", () => {
  const long = coastalRoutes[1].plan!;
  expect(quote(long, 2, [])).toEqual({ base: 64000, total: 64000, extras: [] });
  expect(quote(long, 2, [2, 2]).total).toBe(69000);
  expect(quote(coastalRoutes[0].plan!, 2, [2]).extras).toEqual([]);
  expect(money("JPY", quote(kyoto.plan!, 1, []).total)).toBe("¥5,800");
});
