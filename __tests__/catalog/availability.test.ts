import { availability, deadline, nearby, type Departure } from "../../lib/catalog/availability";

const date: Departure = {
  id: "a", package_id: "p", package_name: "Trek", slug: "trek", status: "open",
  starts_on: "2030-03-12", ends_on: "2030-03-13", time_zone: "America/New_York",
  booking_deadline: "2030-03-11T01:00:00Z", capacity: 6, remaining: 2,
};
const cutoff = Date.parse(date.booking_deadline);

test("local day and exact cutoff", () => {
  expect(deadline(date)).toContain("10 Mar 2030");
  expect(availability(date, 2, cutoff - 1)).toBe("Available");
  expect(availability(date, 2, cutoff)).toBe("Closed");
});

test("another reservation, retry and nearest date for the same party", () => {
  const full = { ...date, remaining: 0 };
  expect(availability(full, 2, 0)).toBe("Sold out");
  expect(availability(date, 2, 0, false)).toBe("Temporarily unavailable");
  expect(availability(date, 3, 0)).toContain("Only 2");
  expect(nearby([{ ...date, id: "b", remaining: 1 }, { ...date, id: "c", starts_on: "2030-03-15" }],
    full, 2, 0)?.id).toBe("c");
});
