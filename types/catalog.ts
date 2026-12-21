/** Public catalog rows. Booking ownership lives outside the catalog. */
export type PublicationStatus = "draft" | "published" | "archived";
export type DepartureStatus = "open" | "closed" | "archived";

/** ISO calendar date at the destination, with no time or offset. */
export type TravelDate = `${number}-${number}-${number}`;

export type RouteDay = {
  stops: string[];
  travel: string;
  accommodation: string;
  meals: string;
  intensity: "Easy" | "Moderate" | "Strenuous";
  access: string;
  alerts?: ("Early start" | "Long walk" | "Overnight transfer")[];
  optional?: { name: string; priceMinor: number };
};

export type PackagePlan = {
  live?: boolean;
  transport: string;
  mealPlan: string;
  priceMinor: number;
  currency: string;
  departures: { date: TravelDate; seats: number }[];
  days: RouteDay[];
};
/** ISO timestamp with an offset, as returned by PostgREST. */
export type BookingDeadline = `${TravelDate}T${string}`;

export type CatalogDestination = {
  id: string;
  slug: string;
  name: string;
  region: string;
  summary: string;
  photo_urls: string[];
  status: PublicationStatus;
};

export type CatalogPackage = {
  id: string;
  destination_id: string;
  slug: string;
  name: string;
  itinerary: string[];
  /** Price per seat in the currency's minor units. */
  price_minor: number;
  currency: string;
  status: PublicationStatus;
};

export type CatalogDeparture = {
  id: string;
  package_id: string;
  starts_on: TravelDate;
  ends_on: TravelDate;
  time_zone: string;
  booking_deadline: BookingDeadline;
  capacity: number;
  reserved_seats: number;
  status: DepartureStatus;
};

export type DestinationWithPackages = CatalogDestination & {
  packages: (CatalogPackage & { departures: CatalogDeparture[] })[];
};

/** Service-only receipt. Its values never follow subsequent catalog edits. */
export type BookingSnapshot = Readonly<{
  booking_id: string;
  departure_id: string;
  seats: number;
  booked_at: string;
  destination: CatalogDestination;
  package: CatalogPackage;
  departure: CatalogDeparture;
}>;

/** Issue #558: Search, alias, ranking, and suggestion types. */
export type DestinationSearchMatchField =
  | "exact_name"
  | "prefix_name"
  | "exact_alias"
  | "prefix_alias"
  | "exact_region"
  | "region"
  | "name"
  | "alias"
  | "summary"
  | "itinerary"
  | "all";

export type DestinationSearchCard = {
  slug: string;
  name: string;
  region: string;
  summary: string;
  image: string;
  imageAlt?: string;
  aliases: string[];
  matchField: DestinationSearchMatchField;
  matchedAlias?: string;
  score: number;
};

export type DestinationSuggestion = {
  slug: string;
  name: string;
  region: string;
  matchedAlias?: string;
  matchField: DestinationSearchMatchField;
};

export type DestinationSearchFilters = {
  q: string;
  region: string;
  page: number;
  pageSize: number;
};

export type DestinationSearchResponse = {
  query: string;
  normalizedQuery: string;
  region: string;
  results: DestinationSearchCard[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  availableRegions: string[];
};

