// Which side of the road traffic keeps to at a place, from the outlines of the
// places that drive on the left (leftHandTraffic.ts). Everywhere else, and
// out at sea, traffic keeps to the right. No DOM.
import { LEFT_HAND_TRAFFIC } from "./leftHandTraffic.ts"

// Even-odd rule over a polygon's rings: a point in a hole crosses the outer
// ring and the hole, and so counts as outside. ring: [lon, lat, lon, lat, ...]
// every index read is inside the ring, whose length is even
const crossings = (ring: number[], lon: number, lat: number): number => {
    let count = 0
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
        const [lonI, latI, lonJ, latJ] = [ring[i], ring[i + 1], ring[j], ring[j + 1]]
        if (lonI === undefined || latI === undefined || lonJ === undefined || latJ === undefined)
            throw new Error("A ring of the left-hand traffic outlines has an odd number of coordinates")
        if (latI > lat !== latJ > lat && lon < ((lonJ - lonI) * (lat - latI)) / (latJ - latI) + lonI) count++
    }
    return count
}

const inPolygon = (rings: number[][], lon: number, lat: number): boolean => rings.reduce((count, ring) => count + crossings(ring, lon, lat), 0) % 2 === 1

// latLng: [lat, lon] -> true where traffic keeps to the left
export const isLeftHandTraffic = ([lat, lon]: [lat: number, lon: number]): boolean =>
    LEFT_HAND_TRAFFIC.some(
        ({ bbox: [minLon, minLat, maxLon, maxLat], polygons }) =>
            lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat && polygons.some((rings) => inPolygon(rings, lon, lat)),
    )
