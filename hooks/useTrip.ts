"use client";

import { useMemo } from "react";
import { useDemoMode } from "@/components/auth/DevelopmentDemo";
import { useDemoTrips } from "@/components/auth/DemoTrips";
import { useOptionalTripContext, type TripContextType } from "@/context/TripContext";
import type { Trip } from "@/types/trip";

export function useTrip(): TripContextType {
  const demo = useDemoMode();
  const demoTrips = useDemoTrips();
  const tripContext = useOptionalTripContext();

  if (demo && demoTrips) {
    return demoTrips;
  }
  if (tripContext) {
    return tripContext;
  }
  throw new Error("useTripContext must be used inside <TripProvider>");
}

export function filterTrips(trips: Trip[], query: string): Trip[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return trips;
  return trips.filter((trip) =>
    [
      trip.name,
      trip.description ?? "",
      ...trip.members.flatMap((member) => [member.name, member.walletAddress ?? ""]),
    ].some((value) => value.toLocaleLowerCase().includes(normalizedQuery)),
  );
}

/** Filters the already-loaded trip collection after the debounced query changes. */
export function useTripSearch(query: string) {
  const tripContext = useTrip();
  const filteredTrips = useMemo(
    () => filterTrips(tripContext.trips, query),
    [query, tripContext.trips],
  );

  return {
    ...tripContext,
    trips: filteredTrips,
    /** Every loaded trip, ignoring the search — e.g. for duplicate-from-history. */
    allTrips: tripContext.trips,
    totalTrips: tripContext.trips.length,
  };
}
