// The pill of a platform mapped as a line: its outline grown on both sides, with its ends and bends
// rounded. Pure geometry, in lat/lon, so that it can be tested apart from the map
// (see mapView.ts).
import type { LatLng } from "../engine/geo.ts"

// The outline of a platform mapped as a line, grown by `radius` metres on both sides, with its ends
// and bends rounded: a closed ring of points, every one `radius` from the outline. Worked in metres
// about the outline's first point, which is close enough for a platform's length.
export const pillRing = (outline: LatLng[], radius: number): LatLng[] => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [lat0, lon0] = outline[0]!
    const metresLat = 110574
    const metresLon = 111320 * Math.cos((lat0 * Math.PI) / 180)
    const pts = outline.map(([lat, lon]): [number, number] => [(lon - lon0) * metresLon, (lat - lat0) * metresLat])
    const last = pts.length - 1

    // the unit normal to the left of each segment
    const normals = pts.slice(0, -1).map((a, i): [number, number] => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const b = pts[i + 1]!
        const dx = b[0] - a[0]
        const dy = b[1] - a[1]
        const length = Math.hypot(dx, dy) || 1
        return [-dy / length, dx / length]
    })

    // the points of one side of the ring, from the first point to the last, on the side of `sign` (1 is
    // left). At a bend, the inner side is where the two offset lines meet (a miter), and the outer side
    // is an arc round the bend, so that every point stays `radius` from the outline.
    const side = (sign: number): [number, number][] => {
        const out: [number, number][] = []
        for (let i = 0; i <= last; i++) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const p = pts[i]!
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const before = normals[Math.max(0, i - 1)]!
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const after = normals[Math.min(normals.length - 1, i)]!
            // the turn at the point: positive when the way turns to the left, so the left side is inside
            const turn = (before[1] * after[0] - before[0] * after[1]) * -1
            if (turn * sign > 0) {
                const mx = sign * (before[0] + after[0])
                const my = sign * (before[1] + after[1])
                const length = Math.hypot(mx, my) || 1
                const cos = Math.max((mx / length) * sign * before[0] + (my / length) * sign * before[1], 0.3)
                const miter = Math.min(1 / cos, 3)
                out.push([p[0] + (radius * miter * mx) / length, p[1] + (radius * miter * my) / length])
                continue
            }
            const angleFrom = Math.atan2(sign * before[1], sign * before[0])
            let delta = Math.atan2(sign * after[1], sign * after[0]) - angleFrom
            while (delta > Math.PI) delta -= 2 * Math.PI
            while (delta < -Math.PI) delta += 2 * Math.PI
            const steps = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 12)))
            for (let k = 0; k <= steps; k++) {
                const angle = angleFrom + (delta * k) / steps
                out.push([p[0] + radius * Math.cos(angle), p[1] + radius * Math.sin(angle)])
            }
        }
        return out
    }

    // a half circle round an end, from the left side to the right, through the way beyond it
    const cap = (p: [number, number], normal: [number, number], beyond: [number, number]): [number, number][] => {
        const steps = 12
        const arc: [number, number][] = []
        for (let k = 1; k < steps; k++) {
            const a = (k / steps) * Math.PI
            arc.push([p[0] + radius * (Math.cos(a) * normal[0] + Math.sin(a) * beyond[0]), p[1] + radius * (Math.cos(a) * normal[1] + Math.sin(a) * beyond[1])])
        }
        return arc
    }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const first = normals[0]!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const lastNormal = normals[normals.length - 1]!
    // the way beyond the last point is forwards, the way beyond the first point is backwards
    const endAhead: [number, number] = [lastNormal[1], -lastNormal[0]]
    const startBehind: [number, number] = [-first[1], first[0]]

    const left = side(1)
    const right = side(-1)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const endCap = cap(pts[last]!, lastNormal, endAhead)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const startCap = cap(pts[0]!, [-first[0], -first[1]], startBehind)
    const ring = [...left, ...endCap, ...right.reverse(), ...startCap]
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    ring.push(ring[0]!)
    return ring.map(([x, y]): LatLng => [lat0 + y / metresLat, lon0 + x / metresLon])
}
