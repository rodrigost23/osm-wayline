// Aerial imagery from the Editor Layer Index (https://github.com/osmlab/editor-layer-index):
// which of its layers the map can show, which one covers what is on the screen, and which
// to pick there. The build turns the index into this list (see vite.config.ts).
import { escapeHtml } from "./text.ts"

// [lon, lat]
type Point = number[]
// polygons, each its outer ring and then its holes
export type Outline = Point[][][]
// [west, south, east, north]
export type Screen = [number, number, number, number]

export type Imagery = {
    id: string
    name: string
    // when the pictures were taken (the index's end date, else start date), "" where it says neither
    date: string
    // where MapLibre fetches the tiles, several where a server has several names
    tiles: string[]
    // the rows of the tiles are counted from the south
    tms?: true
    attribution: string
    maxZoom: number
    // marked in the index as the best there is for its area
    best: boolean
    // null for one that covers the whole world
    outline: Outline | null
}

// The part of the index's GeoJSON that is read.
type Source = {
    id: string
    name: string
    type: string
    url: string
    category?: string
    available_projections?: string[]
    attribution?: { text?: string; url?: string }
    start_date?: string
    end_date?: string
    max_zoom?: number
    best?: boolean
}

export type ImageryIndex = {
    features: { properties: Source; geometry: { type: string; coordinates: unknown } | null }[]
}

// The other names of Web Mercator, the only projection MapLibre draws.
const WEB_MERCATOR = ["EPSG:3857", "EPSG:900913", "EPSG:3587", "EPSG:54004", "EPSG:41001", "EPSG:102113", "EPSG:102100", "EPSG:3785"]
// Sources whose server gives Web Mercator though the index does not list it for them.
const SERVES_WEB_MERCATOR = new Set(["rio2024"])
// Too coarse to see a platform (EOX), or too slow to answer (the OpenAerialMap mosaic).
const LEFT_OUT = /^(EOXAT|OpenAerialMapMosaic$)/

const MAX_ZOOM = 19
// asked of a WMS server for a 256 pixel tile, for a sharper picture
const WMS_PIXELS = "512"

// The index's URL as MapLibre takes it, or null for one with something MapLibre cannot fill in.
const tilesOf = (url: string): Pick<Imagery, "tiles" | "tms"> | null => {
    const tms = url.includes("{-y}")
    const filled = url
        .replace("{zoom}", "{z}")
        .replace("{-y}", "{y}")
        .replace("{proj}", "EPSG:3857")
        .replace("{wkid}", "3857")
        .replace("{bbox}", "{bbox-epsg-3857}")
        .replaceAll("{width}", WMS_PIXELS)
        .replaceAll("{height}", WMS_PIXELS)
    const names = /\{switch:([^}]*)\}/.exec(filled)
    // TODO(ts-migration): cast to string, not checked
    const tiles = names ? (names[1] as string).split(",").map((name) => filled.replace(names[0], name)) : [filled]
    const unknown = tiles.some((tile) => /\{(?!(z|x|y|bbox-epsg-3857)\})[^}]*\}/.test(tile))
    return unknown ? null : { tiles, ...(tms && { tms }) }
}

const attributionOf = ({ name, attribution }: Source): string => {
    const text = attribution?.text ?? name
    const credit = attribution?.url ? `<a href="${escapeHtml(attribution.url)}" target="_blank" rel="noopener">${escapeHtml(text)}</a>` : escapeHtml(text)
    return text === name ? credit : `${escapeHtml(name)}: ${credit}`
}

const outlineOf = (geometry: ImageryIndex["features"][number]["geometry"]): Outline | null => {
    // TODO(ts-migration): cast to Point[][], not checked
    if (geometry?.type === "Polygon") return [geometry.coordinates as Point[][]]
    // TODO(ts-migration): cast to Outline, not checked
    if (geometry?.type === "MultiPolygon") return geometry.coordinates as Outline
    return null
}

// The layers of the index the map can show: current photos, over https (a page
// served so may load nothing else), that need no key.
export const imageryFrom = (index: ImageryIndex): Imagery[] =>
    index.features.flatMap(({ properties: source, geometry }) => {
        const { id, name, type, url } = source
        if (source.category !== "photo" || (type !== "tms" && type !== "wms")) return []
        if (LEFT_OUT.test(id) || !url.startsWith("https:")) return []
        const mercator = SERVES_WEB_MERCATOR.has(id) || source.available_projections?.some((projection) => WEB_MERCATOR.includes(projection))
        if (type === "wms" && !mercator) return []
        const tiles = tilesOf(url)
        if (!tiles) return []
        return [
            {
                id,
                name,
                date: source.end_date ?? source.start_date ?? "",
                ...tiles,
                attribution: attributionOf(source),
                maxZoom: Math.min(source.max_zoom ?? MAX_ZOOM, MAX_ZOOM),
                best: Boolean(source.best),
                outline: outlineOf(geometry),
            },
        ]
    })

// The name as the list shows it: with the year the pictures are from, if it does not say.
export const imageryLabel = ({ name, date }: Imagery): string => {
    const year = date.slice(0, 4)
    return year === "" || name.includes(year) ? name : `${name} (${year})`
}

export const newestFirst = (a: Imagery, b: Imagery): number => b.date.localeCompare(a.date) || a.name.localeCompare(b.name)

// Of the layers that cover the screen, the one to show: a best one, else the newest.
export const preferredImagery = (covering: Imagery[]): Imagery | null =>
    [...covering].sort((a, b) => Number(b.best) - Number(a.best) || newestFirst(a, b))[0] ?? null

// Whether some of the segment from a to b is in the screen.
const crosses = ([ax = 0, ay = 0]: Point, [bx = 0, by = 0]: Point, [west, south, east, north]: Screen): boolean => {
    // the part of the segment, from 0 to 1, that is inside each of the four sides in turn
    let from = 0
    let to = 1
    for (const [step, room] of [
        [ax - bx, ax - west],
        [bx - ax, east - ax],
        [ay - by, ay - south],
        [by - ay, north - ay],
    ] as const) {
        if (step === 0) {
            if (room < 0) return false
        } else if (step < 0) from = Math.max(from, room / step)
        else to = Math.min(to, room / step)
    }
    return from <= to
}

// Whether the point is inside the rings: in the outer one, and in none of the holes.
const isInside = (x: number, y: number, rings: Point[][]): boolean => {
    let inside = false
    for (const ring of rings)
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            // TODO(ts-migration): cast to Point, not checked
            const [ax = 0, ay = 0] = ring[i] as Point
            // TODO(ts-migration): cast to Point, not checked
            const [bx = 0, by = 0] = ring[j] as Point
            if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside
        }
    return inside
}

// Whether everything on the screen is inside the area: no edge of it comes into
// the screen, and a corner of the screen is inside.
export const coversScreen = (outline: Outline, screen: Screen): boolean =>
    outline.some(
        // TODO(ts-migration): cast to Point, not checked
        (rings) => isInside(screen[0], screen[1], rings) && !rings.some((ring) => ring.some((point, i) => i > 0 && crosses(ring[i - 1] as Point, point, screen))),
    )
