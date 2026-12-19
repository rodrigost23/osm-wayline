// The colour of a line, from its colour tag, for the badge with its number. No DOM.

// A colour tag that CSS would read as one, as OpenStreetMap writes them (#rgb or #rrggbb), or null.
export const lineColour = (value) => (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value?.trim() ?? "") ? value.trim() : null)

// Dark or white text, whichever reads on the colour (a valid one, see lineColour).
export const textOn = (colour) => {
    const hex = colour.length === 4 ? [...colour.slice(1)].map((digit) => digit + digit).join("") : colour.slice(1)
    const [red, green, blue] = [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.55 ? "#0f172a" : "#ffffff"
}

// Gives a badge the colour of the line, or leaves it as it is styled (a neutral one) without one.
export const colourBadge = (badge, value) => {
    const colour = lineColour(value)
    badge.style.backgroundColor = colour ?? ""
    badge.style.color = colour ? textOn(colour) : ""
}
