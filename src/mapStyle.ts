// The map's colours, after the design's route inspector and stop inspector screens: neutral grey
// for what is not in the route, and the route's own colour for what is.

export const MAP = {
    neutral: "#6B7280",
    start: "#17693F",
    end: "#B91C1C",
    error: "#B91C1C", // a blocking error, as a gap in the route
    warning: "#B45309", // a warning that does not block
}

// What a route without a colour of its own is drawn in, on a light and on a dark background: the
// line in blue, its stops and platforms in slate (the theme's --wl-primary and
// --wl-on-surface-variant).
const DEFAULT_LINE = { light: "#1D4ED8", dark: "#2563EB" }
const DEFAULT_STOPS = { light: "#475569", dark: "#D4D4D8" }

const HEX_COLOUR = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i

let colourTag: string | null = null

// Sets the colour tag the map goes by (the relation's, with the changes made), or null for none.
// A grey like that of the ways off the route counts as none. Returns whether it changed what the
// map is drawn in.
export const setRouteColourTag = (value: string | null | undefined): boolean => {
    const tag = value?.trim() ?? ""
    const next = channelsOf(tag) && !isRoadGrey(tag) ? tag : null
    if (next === colourTag) return false
    colourTag = next
    return true
}

// the colour of the route's own that the map draws it in, or null
export const ownColour = (): string | null => colourTag

export const routeColour = (dark: boolean): string => colourTag ?? DEFAULT_LINE[dark ? "dark" : "light"]

// Stops and platforms in the route follow the route's colour too.
export const stopColour = (dark: boolean): string => colourTag ?? DEFAULT_STOPS[dark ? "dark" : "light"]

// red, green and blue of a hex colour, each 0 to 255, or null for what is not one
export function channelsOf(colour: string): [number, number, number] | null {
    let hex = HEX_COLOUR.exec(colour)?.[1]
    if (!hex) return null
    if (hex.length === 3) hex = [...hex].map((c) => c + c).join("")

    // TODO(ts-migration): cast to [number, number, number], not checked
    return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
}

// how light a colour looks, 0 to 255
const brightnessOf = ([r, g, b]: [number, number, number]): number => (r * 299 + g * 587 + b * 114) / 1000

// A grey that a route would be lost in among the ways off it, on either background: its channels
// are close to each other, and it is neither dark nor nearly white.
function isRoadGrey(colour: string): boolean {
    const channels = channelsOf(colour)
    if (!channels) return false
    const brightness = brightnessOf(channels)
    return Math.max(...channels) - Math.min(...channels) <= 40 && brightness >= 90 && brightness <= 215
}

// black or white, whichever reads on a fill of this colour
export function readableOnColour(colour: string): string {
    const channels = channelsOf(colour)
    if (!channels) return "#fff"
    return brightnessOf(channels) > 160 ? "#0f172a" : "#fff"
}

// A deeper shade of a hex colour, for the arrowheads along the route and a member way under the pointer.
export function darken(colour: string, factor: number = 0.52): string {
    const match = HEX_COLOUR.exec(colour)
    if (!match) return colour

    const digits = match[1]
    if (digits === undefined) throw new Error(`no digits in the colour ${colour}`)
    let hex = digits
    if (hex.length === 3) hex = [...hex].map((c) => c + c).join("")

    const channel = (i: number) =>
        Math.round(Number.parseInt(hex.slice(i, i + 2), 16) * factor)
            .toString(16)
            .padStart(2, "0")

    return `#${channel(0)}${channel(2)}${channel(4)}`
}
