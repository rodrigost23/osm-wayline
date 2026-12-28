// Where the map draws a stop's pin.
import polylabel from "polylabel"
import { inRing, lengthAndMidpoint, sameLatLng } from "./engine/geo.ts"
import type { LatLng } from "./engine/geo.ts"

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
export const isClosed = (outline: LatLng[]): boolean => outline.length >= 4 && sameLatLng(outline[0]!, outline[outline.length - 1]!)

// the centre of mass of a closed ring (the shoelace formula)
const centreOf = (ring: [number, number][]): [number, number] => {
    let area = 0
    let x = 0
    let y = 0
    for (let i = 0; i + 1 < ring.length; i++) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [x0, y0] = ring[i]!
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [x1, y1] = ring[i + 1]!
        const cross = x0 * y1 - x1 * y0
        area += cross
        x += (x0 + x1) * cross
        y += (y0 + y1) * cross
    }
    return [x / (3 * area), y / (3 * area)]
}

// Where an area has its pin: the centre of mass of its outline, the middle of a long platform. That
// can be outside the area, as with a U shape, or in a hole: then it is the point inside farthest
// from the edges, those of the holes included. Worked out once for each outline.
const inside = new WeakMap<LatLng[], LatLng>()
const areaPoint = (outline: LatLng[], holes: LatLng[][]): LatLng => {
    let point = inside.get(outline)
    if (!point) {
        // in metres around the first point, as the distances must be alike both ways
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [lat0, lon0] = outline[0]!
        const metresLat = 110574
        const metresLon = 111320 * Math.cos((lat0 * Math.PI) / 180)
        const rings = [outline, ...holes].map((ring) => ring.map(([lat, lon]): [number, number] => [(lon - lon0) * metresLon, (lat - lat0) * metresLat]))
        const [outer, ...inner] = rings
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const centre = centreOf(outer!)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const onArea = inRing(centre, outer!) && !inner.some((hole) => inRing(centre, hole))
        const [x, y] = onArea ? centre : polylabel(rings, 0.1)
        point = [lat0 + y / metresLat, lon0 + x / metresLon]
        inside.set(outline, point)
    }
    return point
}

// A platform mapped as a line has its pin halfway along the line, by its length, so that it follows
// a curve; one mapped as an area has it inside the area; any other stop is drawn where it is.
export const pinAt = ({ latLng, outline, holes = [] }: { latLng: LatLng; outline?: LatLng[] | null | undefined; holes?: LatLng[][] | undefined }): LatLng => {
    if (!outline || outline.length < 2) return latLng
    return isClosed(outline) ? areaPoint(outline, holes) : lengthAndMidpoint(outline)[1]
}
