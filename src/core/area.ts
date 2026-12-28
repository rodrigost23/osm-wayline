// The shapes of a platform mapped as an area, as the map draws them: the halo outside its outline, and the
// slant of the hatch inside it. Pure geometry, so that it can be tested apart from the map (see mapView.ts).
import type { LatLng } from "../engine/geo.ts"

// A closed outline (an area) grown outward by `d` metres: every point `d` from the outline, mitred at the
// corners. `ring` is closed: its last point is its first.
export const offsetRing = (ring: LatLng[], d: number): LatLng[] => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [lat0, lon0] = ring[0]!
    const metresLat = 110574
    const metresLon = 111320 * Math.cos((lat0 * Math.PI) / 180)
    const pts = ring.map(([lat, lon]): [number, number] => [(lon - lon0) * metresLon, (lat - lat0) * metresLat])
    const n = pts.length - 1

    // counter-clockwise rings have their outside on the right of each edge, clockwise ones on the left
    let area = 0
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    for (let i = 0; i < n; i++) area += pts[i]![0] * pts[i + 1]![1] - pts[i + 1]![0] * pts[i]![1]
    const sign = area >= 0 ? 1 : -1
    const normals = Array.from({ length: n }, (_, i): [number, number] => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const a = pts[i]!
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const b = pts[i + 1]!
        const dx = b[0] - a[0]
        const dy = b[1] - a[1]
        const length = Math.hypot(dx, dy) || 1
        return [(sign * dy) / length, (-sign * dx) / length]
    })

    const out: LatLng[] = []
    for (let i = 0; i < n; i++) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const before = normals[(i - 1 + n) % n]!
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const after = normals[i]!
        const mx = before[0] + after[0]
        const my = before[1] + after[1]
        const length = Math.hypot(mx, my) || 1
        const miter = Math.min(1 / Math.max((mx / length) * after[0] + (my / length) * after[1], 0.3), 3)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const p = pts[i]!
        out.push([lat0 + (p[1] + (d * miter * my) / length) / metresLat, lon0 + (p[0] + (d * miter * mx) / length) / metresLon])
    }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    out.push(out[0]!)
    return out
}

// The stripes of a closed outline's hatch run at 45 degrees to its longest edge. This is the direction
// across them on the screen, north up: x to the right and y down.
export const hatchNormal = (ring: LatLng[]): [number, number] => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const metresLon = Math.cos((ring[0]![0] * Math.PI) / 180)
    let [east, north] = [1, 0]
    let longest = 0
    for (let i = 0; i + 1 < ring.length; i++) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const dx = (ring[i + 1]![1] - ring[i]![1]) * metresLon
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const dy = ring[i + 1]![0] - ring[i]![0]
        if (Math.hypot(dx, dy) > longest) {
            longest = Math.hypot(dx, dy)
            ;[east, north] = [dx, dy]
        }
    }
    // the edge turned by 45 degrees, and then by 90 to be across the stripes
    const across = Math.atan2(north, east) + (3 * Math.PI) / 4
    return [Math.cos(across), -Math.sin(across)]
}
