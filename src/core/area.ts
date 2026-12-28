// The shapes of a platform mapped as an area, as the map draws them: the halo outside its outline, and the
// slant of the hatch inside it. Pure geometry, so that it can be tested apart from the map (see mapView.ts).
import type { LatLng } from "../engine/geo.ts"

// Each point of a list with the one after it: the edges of an outline, from its first point to its last.
export const edgesOf = <T>(points: T[]): [T, T][] => {
    const [first, ...rest] = points
    if (first === undefined) return []
    const edges: [T, T][] = []
    let a: T = first
    for (const b of rest) {
        edges.push([a, b])
        a = b
    }
    return edges
}

// A closed outline (an area) grown outward by `d` metres: every point `d` from the outline, mitred at the
// corners. `ring` is closed: its last point is its first.
export const offsetRing = (ring: LatLng[], d: number): LatLng[] => {
    const origin = ring[0]
    if (origin === undefined) throw new Error("A ring to grow has no points")
    const [lat0, lon0] = origin
    const metresLat = 110574
    const metresLon = 111320 * Math.cos((lat0 * Math.PI) / 180)
    const pts = ring.map(([lat, lon]): [number, number] => [(lon - lon0) * metresLon, (lat - lat0) * metresLat])
    const edges = edgesOf(pts)

    // counter-clockwise rings have their outside on the right of each edge, clockwise ones on the left
    let area = 0
    for (const [a, b] of edges) area += a[0] * b[1] - b[0] * a[1]
    const sign = area >= 0 ? 1 : -1
    // each edge's first point, with the normal on its outside
    const sides = edges.map(([a, b]): { p: [number, number]; normal: [number, number] } => {
        const dx = b[0] - a[0]
        const dy = b[1] - a[1]
        const length = Math.hypot(dx, dy) || 1
        return { p: a, normal: [(sign * dy) / length, (-sign * dx) / length] }
    })

    // the last edge comes before the first one, as the ring is closed
    const lastSide = sides.at(-1)
    if (lastSide === undefined) throw new Error("A ring to grow has fewer than two points")
    const out: LatLng[] = []
    let before = lastSide.normal
    for (const { p, normal: after } of sides) {
        const mx = before[0] + after[0]
        const my = before[1] + after[1]
        const length = Math.hypot(mx, my) || 1
        const miter = Math.min(1 / Math.max((mx / length) * after[0] + (my / length) * after[1], 0.3), 3)
        out.push([lat0 + (p[1] + (d * miter * my) / length) / metresLat, lon0 + (p[0] + (d * miter * mx) / length) / metresLon])
        before = after
    }
    // closed by its first point again: there is one, as the ring has an edge
    out.push(...out.slice(0, 1))
    return out
}

// The stripes of a closed outline's hatch run at 45 degrees to its longest edge. This is the direction
// across them on the screen, north up: x to the right and y down.
export const hatchNormal = (ring: LatLng[]): [number, number] => {
    const origin = ring[0]
    if (origin === undefined) throw new Error("A ring to hatch has no points")
    const metresLon = Math.cos((origin[0] * Math.PI) / 180)
    let [east, north] = [1, 0]
    let longest = 0
    for (const [a, b] of edgesOf(ring)) {
        const dx = (b[1] - a[1]) * metresLon
        const dy = b[0] - a[0]
        if (Math.hypot(dx, dy) > longest) {
            longest = Math.hypot(dx, dy)
            ;[east, north] = [dx, dy]
        }
    }
    // the edge turned by 45 degrees, and then by 90 to be across the stripes
    const across = Math.atan2(north, east) + (3 * Math.PI) / 4
    return [Math.cos(across), -Math.sin(across)]
}
