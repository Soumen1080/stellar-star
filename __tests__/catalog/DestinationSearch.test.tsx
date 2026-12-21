/**
 * @jest-environment jsdom
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { DestinationSearch } from "@/components/catalog/DestinationSearch";

describe("DestinationSearch component (#558)", () => {
  it("renders suggestions preserving display spelling and alias badge", () => {
    const onQueryChange = jest.fn();
    const onClearSearch = jest.fn();
    const onSelectSuggestion = jest.fn();

    render(
      <DestinationSearch
        query="lisboa"
        region="Portugal"
        totalCount={1}
        onQueryChange={onQueryChange}
        onClearSearch={onClearSearch}
        onSelectSuggestion={onSelectSuggestion}
        suggestions={[
          {
            slug: "lisbon",
            name: "Lisbon",
            region: "Tagus estuary, Portugal",
            matchedAlias: "Lisboa",
            matchField: "exact_alias",
          },
        ]}
      />,
    );

    const input = screen.getByRole("combobox", { name: "Search destinations" });
    fireEvent.focus(input);

    expect(screen.getByText("Lisbon")).toBeTruthy();
    expect(screen.getByText(/also known as Lisboa/i)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/1 destination found in Portugal/i);

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onClearSearch).toHaveBeenCalledTimes(1);
  });
});
