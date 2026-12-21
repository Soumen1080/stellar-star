import type { PackagePlan, RouteDay, TravelDate } from "../../types/catalog";
import type { GuidePackage } from "./guides";

// Sample schedules for the editorial guides. They never reserve live inventory.
function schedule(month: string, days: number[]): PackagePlan["departures"] {
  return [2027, 2028, 2029].flatMap(year => days.map((day, i) => ({
    date: `${year}-${month}-${String(day).padStart(2, "0")}` as TravelDate,
    seats: i === 0 ? 4 : 8,
  })));
}

function route(name: string, plan: PackagePlan): GuidePackage {
  return { name, duration: String(plan.days.length), days: plan.days.map(d => d.stops.join(" → ")), plan };
}

export const kyoto = route("Riverside walk", {
  currency: "JPY", priceMinor: 5800, transport: "Local train", mealPlan: "Lunch",
  departures: schedule("04", [6, 20]),
  days: [{
    stops: ["Saga-Arashiyama", "Bamboo grove", "Togetsukyo Bridge", "Katsura riverbank"],
    travel: "25 min by rail and 90 min walking", accommodation: "Day trip", meals: "Lunch by the bridge",
    intensity: "Moderate", access: "Sloping paths through the grove. Benches by the river.",
    alerts: ["Long walk"],
  }],
});

export const jaipur = route("Palaces and markets", {
  currency: "INR", priceMinor: 320000, transport: "Private minibus", mealPlan: "Lunch",
  departures: schedule("11", [8, 15]),
  days: [{
    stops: ["Amber Fort", "City Palace", "Johari Bazaar"],
    travel: "About 75 min by road", accommodation: "Day trip", meals: "Lunch near City Palace",
    intensity: "Moderate", access: "Steep fort approach and uneven paving. Ask about a drop-off near the entrance.",
    alerts: ["Early start"],
  }],
});

const city: RouteDay = {
  stops: ["Belém Tower", "Pastry stop", "Alfama"], travel: "45 min by tram and 1 hour walking",
  accommodation: "Lisbon guesthouse", meals: "Pastry tasting", intensity: "Moderate",
  access: "Steep cobbles in Alfama. A level riverside alternative is available.",
};
const coast: RouteDay = {
  stops: ["Cais do Sodré", "Cascais", "Estoril promenade"], travel: "80 min by train",
  accommodation: "Return home", meals: "Breakfast", intensity: "Easy",
  access: "Paved promenade with ramp access and frequent seating.",
};

export const coastalRoutes = [
  route("City and coast", {
    currency: "EUR", priceMinor: 18000, transport: "Tram and coastal train", mealPlan: "Pastry and one breakfast",
    departures: schedule("06", [5, 12]), days: [city, coast],
  }),
  route("Coast and island", {
    currency: "EUR", priceMinor: 32000, transport: "Tram, train, coach and return ferry",
    mealPlan: "Pastry, two breakfasts and picnic lunch", departures: schedule("06", [12, 19]),
    days: [city, { ...coast, accommodation: "Peniche inn", travel: "80 min by train and 2 hours by coach",
      stops: [...coast.stops, "Peniche"] }, {
      stops: ["Peniche harbour", "Berlenga Grande", "Fort viewpoint", "Lisbon"],
      travel: "90 min by ferry and 2 hours by coach", accommodation: "Return home",
      meals: "Breakfast and picnic lunch", intensity: "Strenuous", alerts: ["Early start", "Long walk"],
      access: "Boat boarding requires a step. The trail has steep stairs. Island crossing depends on weather.",
      optional: { name: "Sea cave boat tour", priceMinor: 2500 },
    }],
  }),
];
