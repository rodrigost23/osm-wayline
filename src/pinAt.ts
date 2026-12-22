// Where the map draws a stop's pin.
import polylabel from "polylabel"
import { lengthAndMidpoint, sameLatLng } from "./engine/geo.ts"
import type { LatLng } from "./engine/geo.ts"

export const isClosed = (outline: LatLng[]): boolean => outline.length >= 4 && sameLatLng(outline[0]!, outline[outline.length - 1]!)

// The point inside an area farthest from its edges, those of its holes included: its middle can be
// outside it, as with a U shape, or in a hole. Worked out once for each outline.
const inside = new WeakMap<LatLng[], LatLng>()
const insidePoint = (outline: LatLng[], holes: LatLng[][]): LatLng => {
    let point = inside.get(outline)
    if (!point) {
        // in metres around the first point, as the distances must be alike both ways
        const [lat0, lon0] = outline[0]!
        const metresLat = 110574
        const metresLon = 111320 * Math.cos((lat0 * Math.PI) / 180)
        const [x, y] = polylabel(
            [outline, ...holes].map((ring) => ring.map(([lat, lon]): [number, number] => [(lon - lon0) * metresLon, (lat - lat0) * metresLat])),
            0.1,
        )
        point = [lat0 + y / metresLat, lon0 + x / metresLon]
        inside.set(outline, point)
    }
    return point
}

// A platform mapped as a line has its pin halfway along the line, by its length, so that it follows
// a curve; one mapped as an area has it inside the area; any other stop is drawn where it is.
export const pinAt = ({ latLng, outline, holes = [] }: { latLng: LatLng; outline?: LatLng[] | null | undefined; holes?: LatLng[][] | undefined }): LatLng => {
    if (!outline || outline.length < 2) return latLng
    return isClosed(outline) ? insidePoint(outline, holes) : lengthAndMidpoint(outline)[1]
}
