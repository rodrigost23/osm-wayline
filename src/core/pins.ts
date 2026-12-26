// The pins of the map, each as SVG: a disc or a square with a Material Symbol in it. A symbol is
// handed in as the text of its SVG file from @material-symbols/svg-500, so this needs no package
// and no page: the page imports the files (see ../pins.ts), and tools/build-hero.ts reads them.
import type { StopKind } from "./stops.ts"

// The pantograph that makes the package's bus a trolleybus, which the symbols do not have. It
// stands over the bus, so the view box of the two together starts higher up.
const PANTOGRAPH = "M449-884.5L480.76-949.78H277.37v-50h405.26v50H540.76L511-884.5Z"

export const withPantograph = (bus: string): string =>
    bus.replace('viewBox="0 -960 960 960"', 'viewBox="0 -1000 960 960"').replace("<path ", `<path d="${PANTOGRAPH}"/><path `)

// Moves what a symbol draws right and down, in the units of its view box, by moving the box the
// other way. Material draws some symbols off the middle of their box, which shows in a disc.
export const nudged = (symbol: string, right: number, down: number): string =>
    symbol.replace(/viewBox="(\S+) (\S+) /, (_, x: string, y: string) => `viewBox="${Number(x) - right} ${Number(y) - down} `)

// The vehicle on a stop's pin, from the package's symbols, each moved to sit level with the tram.
export const vehicleSymbols = ({ bus, tram, subway, train }: Record<Exclude<StopKind, "trolleybus">, string>): Record<StopKind, string> => ({
    bus: nudged(bus, 0, 17),
    trolleybus: nudged(withPantograph(bus), 0, 35),
    tram,
    subway: nudged(subway, 0, 20),
    train: nudged(train, 0, 20),
})

// A symbol placed in a pin: a square of size by size, its corner at (at, at), in the colour fill.
const placed = (symbol: string, at: number, size: number, fill: string): string =>
    symbol.trim().replace(/<svg[^>]*?(viewBox="[^"]*")[^>]*>/, `<svg x="${at}" y="${at}" width="${size}" height="${size}" $1 fill="${fill}">`)

const pin = (size: number, ...shapes: string[]): string =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${shapes.join("")}</svg>`

// A stop on the route: a disc in fill with a white rim, its symbol in ink.
export const routePinSvg = (symbol: string, fill: string, ink: string): string =>
    pin(26, `<circle cx="13" cy="13" r="11.5" fill="${fill}" stroke="#fff" stroke-width="1.5"/>`, placed(symbol, 5.5, 15, ink))

// A platform the user added, on the route: the same disc, in a dashed ring of its colour.
export const addedPinSvg = (symbol: string, fill: string, ink: string): string =>
    pin(
        30,
        `<circle cx="15" cy="15" r="14" fill="none" stroke="${fill}" stroke-width="1.5" stroke-dasharray="4 3.3"/>`,
        `<circle cx="15" cy="15" r="11.5" fill="${fill}" stroke="#fff" stroke-width="1.5"/>`,
        placed(symbol, 7.5, 15, ink),
    )

// A white disc with a grey edge and symbol over a light map. Over a dark one the grey would be
// lost: a dark disc with a white edge and symbol. edge: more attributes of the circle.
const greyPin = (symbol: string, dark: boolean, edge: string): string => {
    const [disc, ink] = dark ? ["#1b1b1b", "#fff"] : ["#fff", "#6B7280"]
    return pin(24, `<circle cx="12" cy="12" r="11" fill="${disc}" fill-opacity=".85" stroke="${ink}" stroke-width="1.5"${edge}/>`, placed(symbol, 5, 14, ink))
}

// A platform off the route: the edge is dashed.
export const offRoutePinSvg = (symbol: string, dark: boolean): string => greyPin(symbol, dark, ' stroke-dasharray="4 3"')

// A turn-round point, which is on the route: the edge is whole.
export const turnPinSvg = (symbol: string, dark: boolean): string => greyPin(symbol, dark, "")

// The start and the end of the route: a rounded square with a white rim, its symbol in white.
export const endPinSvg = (symbol: string, fill: string): string =>
    pin(24, `<rect x="1" y="1" width="22" height="22" rx="5.5" fill="${fill}" stroke="#fff" stroke-width="2"/>`, placed(symbol, 4.5, 15, "#fff"))
