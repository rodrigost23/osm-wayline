// Coordinates are [lat, lon] arrays in degrees unless a name says otherwise.
import { DOWNLOAD_CORRIDOR_SAMPLE_STEP, DOWNLOAD_RELATION_GRID_SIZE } from "./config.ts"

export type LatLng = [lat: number, lon: number]

// The points of a way: OpenStreetMap gives every way two nodes or more.
export type Line = [LatLng, LatLng, ...LatLng[]]

// The lines with those that meet at an end made into one. Where more than two
// meet, two of them are joined.
export const joinedLines = (lines: LatLng[][]): LatLng[][] => {
    const same = (a: LatLng | undefined, b: LatLng | undefined): boolean => a?.[0] === b?.[0] && a?.[1] === b?.[1]
    // the two as one line, or null when they share no end
    const join = (a: LatLng[], b: LatLng[]): LatLng[] | null => {
        if (same(a.at(-1), b[0])) return [...a, ...b.slice(1)]
        if (same(a.at(-1), b.at(-1))) return [...a, ...b.toReversed().slice(1)]
        if (same(a[0], b.at(-1))) return [...b, ...a.slice(1)]
        if (same(a[0], b[0])) return [...b.toReversed(), ...a.slice(1)]
        return null
    }
    const joined: LatLng[][] = []
    for (let line of lines) {
        // the line may join two that were apart
        for (let i = 0; i < joined.length; i++) {
            // TODO(ts-migration): cast to LatLng[], not checked
            const both = join(joined[i] as LatLng[], line)
            if (!both) continue
            line = both
            joined.splice(i, 1)
            i = -1
        }
        joined.push(line)
    }
    return joined
}

// Whether a point is inside a closed ring (even-odd rule), on any flat
// coordinates.
export const inRing = ([x, y]: [number, number], ring: [number, number][]): boolean => {
    let inside = false
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [ax, ay] = ring[i]!
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [bx, by] = ring[j]!
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside
    }
    return inside
}

// Whether points make a line: what the download checks once, where a way is made.
export const isLine = (points: LatLng[]): points is Line => points.length >= 2

// The last point of a line, and the one before it.
export const lastPoint = (line: Line): LatLng => line.at(-1) ?? line[1]
export const beforeLastPoint = (line: Line): LatLng => line.at(-2) ?? line[0]

// The same points from the other end.
export const reversedLine = (line: Line): Line => [lastPoint(line), beforeLastPoint(line), ...line.slice(0, -2).reverse()]
export type Bbox = { minlat: number; minlon: number; maxlat: number; maxlon: number }
// a cell of the download grid
export type Cell = { x: number; y: number }

export const EARTH_RADIUS = 6_371_000

export const radians = (x: number): number => x * (Math.PI / 180)
export const degrees = (x: number): number => x * (180 / Math.PI)
export const radiansPair = (latLng: LatLng): LatLng => [radians(latLng[0]), radians(latLng[1])]

export const sameLatLng = (a: LatLng, b: LatLng): boolean => a[0] === b[0] && a[1] === b[1]
export const latLngKey = (latLng: LatLng): string => `${latLng[0]},${latLng[1]}`

// distance in meters
export const haversineDistance = (latLng1: LatLng, latLng2: LatLng, unitRadians = false): number => {
    const lat1 = unitRadians ? latLng1[0] : radians(latLng1[0])
    const lon1 = unitRadians ? latLng1[1] : radians(latLng1[1])
    const lat2 = unitRadians ? latLng2[0] : radians(latLng2[0])
    const lon2 = unitRadians ? latLng2[1] : radians(latLng2[1])

    const sinLat = Math.sin((lat2 - lat1) / 2)
    const sinLon = Math.sin((lon2 - lon1) / 2)
    const a = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * (sinLon * sinLon)
    return 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * EARTH_RADIUS
}

// The length of a line, in metres, and the point halfway along it.
export const lengthAndMidpoint = (latLngs: LatLng[]): [length: number, midpoint: LatLng] => {
    // each pair of neighbouring points, with the distance between them
    const segments: [start: LatLng, end: LatLng, distance: number][] = []
    let total = 0
    let previous: LatLng | undefined
    for (const latLng of latLngs) {
        if (previous !== undefined) {
            const distance = haversineDistance(previous, latLng)
            segments.push([previous, latLng, distance])
            total += distance
        }
        previous = latLng
    }

    const half = total / 2
    let accumulated = 0
    for (const [[lat1, lon1], [lat2, lon2], distance] of segments) {
        accumulated += distance
        if (accumulated >= half) {
            const ratio = distance > 0 ? 1 - (accumulated - half) / distance : 0
            return [total, [lat1 + (lat2 - lat1) * ratio, lon1 + (lon2 - lon1) * ratio]]
        }
    }
    throw new Error("A way needs at least two nodes")
}

// floor(a / b) on the exact quotient. Plain division rounds first, which puts
// values such as 0.07 / 0.01 in the wrong grid cell.
export const floorDiv = (a: number, b: number): number => {
    let mod = a % b
    let div = (a - mod) / b
    if (mod !== 0 && b < 0 !== mod < 0) {
        mod += b
        div -= 1
    }
    if (div === 0) return 0
    let floor = Math.floor(div)
    if (div - floor > 0.5) floor += 1
    return floor
}

// --- bounding boxes: { minlat, minlon, maxlat, maxlon } ---

export const bboxString = (bb: Bbox): string => `${bb.minlat.toFixed(6)},${bb.minlon.toFixed(6)},${bb.maxlat.toFixed(6)},${bb.maxlon.toFixed(6)}`

export const extendBboxMeters = (bb: Bbox, meters: number): Bbox => {
    const latDelta = degrees(meters / EARTH_RADIUS)
    const lonDelta = degrees(meters / (EARTH_RADIUS * Math.cos(radians(bb.minlat))))
    return {
        minlat: bb.minlat - latDelta,
        minlon: bb.minlon - lonDelta,
        maxlat: bb.maxlat + latDelta,
        maxlon: bb.maxlon + lonDelta,
    }
}

export const extendBboxDegrees = (bb: Bbox, delta: number): Bbox => ({
    minlat: bb.minlat - delta,
    minlon: bb.minlon - delta,
    maxlat: bb.maxlat + delta,
    maxlon: bb.maxlon + delta,
})

export const bboxContains = (bb: Bbox, latLng: LatLng): boolean =>
    bb.minlat <= latLng[0] && latLng[0] <= bb.maxlat && bb.minlon <= latLng[1] && latLng[1] <= bb.maxlon

// --- download grid: cells are { x, y } ---

export const cellKey = (cell: Cell): string => `${cell.x},${cell.y}`

// The grid cells a bounding box touches, plus `expand` cells around them.
export const gridCells = (bb: Bbox, expand = 0): Cell[] => {
    const minX = floorDiv(bb.minlon, DOWNLOAD_RELATION_GRID_SIZE)
    const minY = floorDiv(bb.minlat, DOWNLOAD_RELATION_GRID_SIZE)
    const maxX = floorDiv(bb.maxlon, DOWNLOAD_RELATION_GRID_SIZE)
    const maxY = floorDiv(bb.maxlat, DOWNLOAD_RELATION_GRID_SIZE)

    const cells: Cell[] = []
    for (let x = minX - expand; x <= maxX + expand; x++) for (let y = minY - expand; y <= maxY + expand; y++) cells.push({ x, y })
    return cells
}

// The grid cells within `meters` of a line, in the order the line reaches them.
// A way's bounding box would take the whole square around a long diagonal way;
// this takes only a strip along it. The line is looked at every
// DOWNLOAD_CORRIDOR_SAMPLE_STEP metres, and the earth is taken as flat around
// each point looked at, which is close enough at the width of the strip.
export const corridorCells = (points: LatLng[], meters: number): Cell[] => {
    const cells = new Map<string, Cell>()
    const metresPerDegreeLat = radians(EARTH_RADIUS)

    const addAround = ([lat, lon]: LatLng): void => {
        const metresPerDegreeLon = metresPerDegreeLat * Math.cos(radians(lat))
        const minX = floorDiv(lon - meters / metresPerDegreeLon, DOWNLOAD_RELATION_GRID_SIZE)
        const maxX = floorDiv(lon + meters / metresPerDegreeLon, DOWNLOAD_RELATION_GRID_SIZE)
        const minY = floorDiv(lat - meters / metresPerDegreeLat, DOWNLOAD_RELATION_GRID_SIZE)
        const maxY = floorDiv(lat + meters / metresPerDegreeLat, DOWNLOAD_RELATION_GRID_SIZE)
        for (let x = minX; x <= maxX; x++)
            for (let y = minY; y <= maxY; y++) {
                // the point of the cell nearest to the one looked at
                const nearLon = Math.min(Math.max(lon, x * DOWNLOAD_RELATION_GRID_SIZE), (x + 1) * DOWNLOAD_RELATION_GRID_SIZE)
                const nearLat = Math.min(Math.max(lat, y * DOWNLOAD_RELATION_GRID_SIZE), (y + 1) * DOWNLOAD_RELATION_GRID_SIZE)
                const dx = (nearLon - lon) * metresPerDegreeLon
                const dy = (nearLat - lat) * metresPerDegreeLat
                const cell = { x, y }
                if (dx * dx + dy * dy <= meters * meters && !cells.has(cellKey(cell))) cells.set(cellKey(cell), cell)
            }
    }

    let previous: LatLng | undefined
    for (const point of points) {
        if (previous === undefined) addAround(point)
        else {
            const [lat1, lon1] = previous
            const [lat2, lon2] = point
            const metresPerDegreeLon = metresPerDegreeLat * Math.cos(radians((lat1 + lat2) / 2))
            const length = Math.hypot((lat2 - lat1) * metresPerDegreeLat, (lon2 - lon1) * metresPerDegreeLon)
            const steps = Math.max(1, Math.ceil(length / DOWNLOAD_CORRIDOR_SAMPLE_STEP))
            for (let step = 1; step <= steps; step++) {
                const t = step / steps
                addAround([lat1 + (lat2 - lat1) * t, lon1 + (lon2 - lon1) * t])
            }
        }
        previous = point
    }
    return [...cells.values()]
}

// The cells in parts of at most `size`, in their order: the cells of a corridor
// come in the order of the line, so each part is one stretch of it.
export const chunkCells = (cells: Cell[], size: number): Cell[][] => {
    const parts: Cell[][] = []
    for (let start = 0; start < cells.length; start += size) parts.push(cells.slice(start, start + size))
    return parts
}

export const bboxFromGridCells = (x: number, y: number, xMax = x, yMax = y): Bbox => ({
    minlat: y * DOWNLOAD_RELATION_GRID_SIZE,
    minlon: x * DOWNLOAD_RELATION_GRID_SIZE,
    maxlat: (yMax + 1) * DOWNLOAD_RELATION_GRID_SIZE,
    maxlon: (xMax + 1) * DOWNLOAD_RELATION_GRID_SIZE,
})

// 7 decimals, like every other coordinate in OpenStreetMap
const round7 = (x: number): number => Number(x.toFixed(7))

// Center of the bounding box of nodes ({ lat, lon }), as Overpass computes
// "out center": [lat, lon], or null without nodes.
export const center = (nodes: { lat: number; lon: number }[]): LatLng | null => {
    if (nodes.length === 0) return null
    const lats = nodes.map((n) => n.lat)
    const lons = nodes.map((n) => n.lon)
    return [round7((Math.min(...lats) + Math.max(...lats)) / 2), round7((Math.min(...lons) + Math.max(...lons)) / 2)]
}
