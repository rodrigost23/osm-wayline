// The colour of a line, from its colour tag, for the badge with its number. No DOM.

// A colour tag that CSS would read as one, as OpenStreetMap writes them (#rgb or #rrggbb), or null.
export const lineColour = (value: string | null | undefined): string | null => {
    const trimmed = value?.trim() ?? ""
    return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed) ? trimmed : null
}

// Dark or white text, whichever reads on the colour (a valid one, see lineColour).
export const textOn = (colour: string): string => {
    const hex = colour.length === 4 ? [...colour.slice(1)].map((digit) => digit + digit).join("") : colour.slice(1)
    // three offsets, so three channels
    // TODO(ts-migration): cast to [number, number, number], not checked
    const [red, green, blue] = [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number]
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.55 ? "#0f172a" : "#ffffff"
}

// Gives a badge the colour of the line, or leaves it as it is styled (a neutral one) without one.
export const colourBadge = (badge: HTMLElement, value: string | null | undefined): void => {
    const colour = lineColour(value)
    badge.style.backgroundColor = colour ?? ""
    badge.style.color = colour ? textOn(colour) : ""
}
