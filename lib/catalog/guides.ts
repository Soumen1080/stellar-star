import type { Destination } from "./publishing";

export type Guide = Destination;

// Editorial releases for the original Trips View cards.
export const guides = new Map<string, Guide>([
  ["kyoto", {
    name: "Kyoto", location: "Kansai, Japan",
    summary: "Follow the Katsura River through western Kyoto, from quiet bamboo paths to the shops around Togetsukyo Bridge.",
    image: "/guide/kyoto.jpg", imageAlt: "Pagoda above a Kyoto street at dusk",
    coverCredit: "Unsplash",
    photos: [
      { src: "/guide/grove.jpg", caption: "Vermilion gates along the path at Fushimi Inari", credit: "Unsplash" },
      { src: "/guide/temple.jpg", caption: "The roofs of Yasaka Pagoda above the narrow lanes of Higashiyama", credit: "Unsplash" },
    ],
    highlights: ["Arashiyama bamboo grove", "Togetsukyo Bridge", "Riverside sunset"],
    season: "March to May or October to November",
    practical: "Meet outside Saga-Arashiyama Station. Bring walking shoes and cash for lunch.",
    packages: [{ name: "Riverside walk", duration: "1", days: ["Explore the bamboo grove, lunch by the bridge and walk the riverbank at sunset."] }],
  }],
  ["lisbon", {
    name: "Lisbon", location: "Tagus estuary, Portugal",
    summary: "Trace the waterfront from Belém to the tiled streets of Alfama, with time for a warm pastel de nata along the way.",
    image: "/guide/lisbon.jpg", imageAlt: "Yellow tram between tiled buildings in Lisbon",
    coverCredit: "Unsplash",
    highlights: ["Belém Tower", "Alfama", "Atlantic coast"],
    season: "April to June or September to October",
    practical: "Meet at the Belém Tower gardens. Pack a windbreaker for the coast and shoes with grip for the cobbles.",
    packages: [{ name: "City and coast", duration: "2", days: ["Ride from Belém to Alfama after a pastry stop.", "Take the coastal train to Cascais and walk the promenade."] }],
  }],
  ["jaipur", {
    name: "Jaipur", location: "Rajasthan, India",
    summary: "Explore the Pink City through its hilltop fort, painted courtyards and the jewelry stalls of Johari Bazaar.",
    image: "/guide/jaipur.jpg", imageAlt: "Decorated elephant outside the pink facade of Hawa Mahal",
    coverCredit: "Unsplash",
    highlights: ["Amber Fort", "City Palace", "Johari Bazaar"],
    season: "October to March",
    practical: "Meet at the Amber Fort ticket office. Carry water and allow time for the uphill approach.",
    packages: [{ name: "Palaces and markets", duration: "1", days: ["Visit Amber Fort, tour City Palace after lunch and browse Johari Bazaar."] }],
  }],
]);
