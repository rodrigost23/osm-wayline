// The map's colours, after the design's route inspector and stop inspector screens: neutral grey
// for what is not in the route, the route's own colour for the route, and Wayline blue for what
// is selected.

export const MAP = {
    neutral: "#6B7280",
    selected: "#1D4ED8",
    start: "#17693F",
    end: "#B91C1C",
    error: "#B91C1C", // a blocking error, as a gap in the route
    warning: "#B45309", // a warning that does not block
}

// The route's colour tag, as OSM carries it. A route without one keeps the orange the map has
// always drawn it in.
const FALLBACK_ROUTE_COLOUR = "#ff4500"

const HEX_COLOUR = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i

let colourTag: string | null = null

// Sets the colour tag the map goes by (the relation's, with the changes made), or null for none.
// Returns whether it changed what the map is drawn in.
export const setRouteColourTag = (value: string | null | undefined): boolean => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const next = HEX_COLOUR.test(value?.trim() ?? "") ? value!.trim() : null
    if (next === colourTag) return false
    colourTag = next
    return true
}

export const routeColour = (): string => colourTag ?? FALLBACK_ROUTE_COLOUR

// Platforms in the route follow the route's colour too; without one they keep the accent blue.
export const platformColour = (): string => colourTag ?? MAP.selected

// red, green and blue of a hex colour, each 0 to 255, or null for what is not one
export function channelsOf(colour: string): [number, number, number] | null {
    let hex = HEX_COLOUR.exec(colour)?.[1]
    if (!hex) return null
    if (hex.length === 3) hex = [...hex].map((c) => c + c).join("")

    // TODO(ts-migration): cast to [number, number, number], not checked
    return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
}

// black or white, whichever reads on a fill of this colour
export function readableOnColour(colour: string): string {
    const channels = channelsOf(colour)
    if (!channels) return "#fff"
    const [r, g, b] = channels
    return (r * 299 + g * 587 + b * 114) / 1000 > 160 ? "#0f172a" : "#fff"
}

// A deeper shade of a hex colour, for the arrowheads along the route and a member way under the pointer.
export function darken(colour: string, factor: number = 0.52): string {
    const match = HEX_COLOUR.exec(colour)
    if (!match) return colour

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    let hex = match[1]!
    if (hex.length === 3) hex = [...hex].map((c) => c + c).join("")

    const channel = (i: number) =>
        Math.round(Number.parseInt(hex.slice(i, i + 2), 16) * factor)
            .toString(16)
            .padStart(2, "0")

    return `#${channel(0)}${channel(2)}${channel(4)}`
}
