// Coordinates are [lat, lon] arrays in degrees unless a name says otherwise.
import { DOWNLOAD_RELATION_GRID_SIZE } from "./config.ts"

export type LatLng = [lat: number, lon: number]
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
// Every index read below is inside the lists.
export const lengthAndMidpoint = (latLngs: LatLng[]): [length: number, midpoint: LatLng] => {
    const distances: number[] = []
    let total = 0
    for (let i = 0; i + 1 < latLngs.length; i++) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        distances.push(haversineDistance(latLngs[i]!, latLngs[i + 1]!))
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        total += distances[i]!
    }

    const half = total / 2
    let accumulated = 0
    for (const [i, distance] of distances.entries()) {
        accumulated += distance
        if (accumulated >= half) {
            const ratio = distance > 0 ? 1 - (accumulated - half) / distance : 0
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const [lat1, lon1] = latLngs[i]!
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const [lat2, lon2] = latLngs[i + 1]!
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
