// The pill of a platform mapped as a line: its outline grown on both sides, with its ends and bends
// rounded. Pure geometry, in lat/lon, so that it can be tested apart from the map
// (see mapView.ts).
import type { LatLng } from "../engine/geo.ts"
import { edgesOf } from "./area.ts"

// The outline of a platform mapped as a line, grown by `radius` metres on both sides, with its ends
// and bends rounded: a closed ring of points, every one `radius` from the outline. Worked in metres
// about the outline's first point, which is close enough for a platform's length.
export const pillRing = (outline: LatLng[], radius: number): LatLng[] => {
    const origin = outline[0]
    if (origin === undefined) throw new Error("A platform's outline has no points")
    const [lat0, lon0] = origin
    const metresLat = 110574
    const metresLon = 111320 * Math.cos((lat0 * Math.PI) / 180)
    const pts = outline.map(([lat, lon]): [number, number] => [(lon - lon0) * metresLon, (lat - lat0) * metresLat])

    // each segment, with the unit normal to its left
    const segments = edgesOf(pts).map(([a, b]): { a: [number, number]; b: [number, number]; normal: [number, number] } => {
        const dx = b[0] - a[0]
        const dy = b[1] - a[1]
        const length = Math.hypot(dx, dy) || 1
        return { a, b, normal: [-dy / length, dx / length] }
    })
    const [firstSegment] = segments
    const lastSegment = segments.at(-1)
    if (firstSegment === undefined || lastSegment === undefined) throw new Error("A platform's outline has fewer than two points")
    const first = firstSegment.normal
    const lastNormal = lastSegment.normal

    // each point, with the normals of the segments before and after it: an end has only one segment,
    // which counts as both
    const corners: { p: [number, number]; before: [number, number]; after: [number, number] }[] = []
    let previous = first
    for (const { a, normal } of segments) {
        corners.push({ p: a, before: previous, after: normal })
        previous = normal
    }
    corners.push({ p: lastSegment.b, before: lastNormal, after: lastNormal })

    // the points of one side of the ring, from the first point to the last, on the side of `sign` (1 is
    // left). At a bend, the inner side is where the two offset lines meet (a miter), and the outer side
    // is an arc round the bend, so that every point stays `radius` from the outline.
    const side = (sign: number): [number, number][] => {
        const out: [number, number][] = []
        for (const { p, before, after } of corners) {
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
    // the way beyond the last point is forwards, the way beyond the first point is backwards
    const endAhead: [number, number] = [lastNormal[1], -lastNormal[0]]
    const startBehind: [number, number] = [-first[1], first[0]]

    const left = side(1)
    const right = side(-1)
    const endCap = cap(lastSegment.b, lastNormal, endAhead)
    const startCap = cap(firstSegment.a, [-first[0], -first[1]], startBehind)
    const ring = [...left, ...endCap, ...right.reverse(), ...startCap]
    // closed by its first point again: there is one, as every point of the outline gives the sides one
    ring.push(...ring.slice(0, 1))
    return ring.map(([x, y]): LatLng => [lat0 + y / metresLat, lon0 + x / metresLon])
}
