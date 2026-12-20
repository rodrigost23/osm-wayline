// The shapes of a platform mapped as an area, as the map draws them: the halo outside its outline, and the
// hatch inside it. Pure geometry, in lat/lon, so that it can be tested apart from the map (see mapView.ts).
import type { LatLng } from "../engine/geo.ts"

// A closed outline (an area) grown outward by `d` metres: every point `d` from the outline, mitred at the
// corners. `ring` is closed: its last point is its first.
export const offsetRing = (ring: LatLng[], d: number): LatLng[] => {
    const [lat0, lon0] = ring[0]!
    const metresLat = 110574
    const metresLon = 111320 * Math.cos((lat0 * Math.PI) / 180)
    const pts = ring.map(([lat, lon]): [number, number] => [(lon - lon0) * metresLon, (lat - lat0) * metresLat])
    const n = pts.length - 1

    // counter-clockwise rings have their outside on the right of each edge, clockwise ones on the left
    let area = 0
    for (let i = 0; i < n; i++) area += pts[i]![0] * pts[i + 1]![1] - pts[i + 1]![0] * pts[i]![1]
    const sign = area >= 0 ? 1 : -1
    const normals = Array.from({ length: n }, (_, i): [number, number] => {
        const a = pts[i]!
        const b = pts[i + 1]!
        const dx = b[0] - a[0]
        const dy = b[1] - a[1]
        const length = Math.hypot(dx, dy) || 1
        return [(sign * dy) / length, (-sign * dx) / length]
    })

    const out: LatLng[] = []
    for (let i = 0; i < n; i++) {
        const before = normals[(i - 1 + n) % n]!
        const after = normals[i]!
        const mx = before[0] + after[0]
        const my = before[1] + after[1]
        const length = Math.hypot(mx, my) || 1
        const miter = Math.min(1 / Math.max((mx / length) * after[0] + (my / length) * after[1], 0.3), 3)
        const p = pts[i]!
        out.push([lat0 + (p[1] + (d * miter * my) / length) / metresLat, lon0 + (p[0] + (d * miter * mx) / length) / metresLon])
    }
    out.push(out[0]!)
    return out
}

// The diagonal hatch of a closed outline: stripes at 45 degrees to its longest edge, `spacing` metres apart
// across them, kept inside the outline. Each stripe's pieces inside it are returned as lines.
export const hatchLines = (ring: LatLng[], spacing: number): LatLng[][] => {
    const [lat0, lon0] = ring[0]!
    const metresLat = 110574
    const metresLon = 111320 * Math.cos((lat0 * Math.PI) / 180)
    const xy = ([lat, lon]: LatLng): [number, number] => [(lon - lon0) * metresLon, (lat - lat0) * metresLat]
    const toLatLng = ([x, y]: [number, number]): LatLng => [lat0 + y / metresLat, lon0 + x / metresLon]
    const poly = ring.map(xy)
    const n = poly.length - 1

    // the longest edge gives the direction; the stripes run at 45 degrees to it (w), and across them is k
    let cx = 1
    let cy = 0
    let longest = -1
    for (let i = 0; i < n; i++) {
        const dx = poly[i + 1]![0] - poly[i]![0]
        const dy = poly[i + 1]![1] - poly[i]![1]
        const length = Math.hypot(dx, dy)
        if (length > longest) {
            longest = length
            cx = dx / (length || 1)
            cy = dy / (length || 1)
        }
    }
    const w: [number, number] = [(cx - cy) * Math.SQRT1_2, (cx + cy) * Math.SQRT1_2]
    const k: [number, number] = [-w[1], w[0]]

    const along = poly.map((p) => p[0] * w[0] + p[1] * w[1])
    const across = poly.map((p) => p[0] * k[0] + p[1] * k[1])
    const sMin = Math.min(...along)
    const sMax = Math.max(...along)
    const tMin = Math.min(...across)
    const tMax = Math.max(...across)
    const step = spacing / 4

    // whether a point is inside the outline (even-odd rule)
    const inside = (p: [number, number]): boolean => {
        let result = false
        for (let i = 0, j = n - 1; i < n; j = i++) {
            const a = poly[i]!
            const b = poly[j]!
            if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) result = !result
        }
        return result
    }

    const runs: LatLng[][] = []
    for (let t = tMin; t <= tMax; t += spacing) {
        let run: LatLng[] = []
        for (let s = sMin; s <= sMax; s += step) {
            const p: [number, number] = [k[0] * t + w[0] * s, k[1] * t + w[1] * s]
            if (inside(p)) run.push(toLatLng(p))
            else {
                if (run.length > 1) runs.push(run)
                run = []
            }
        }
        if (run.length > 1) runs.push(run)
    }
    return runs
}
