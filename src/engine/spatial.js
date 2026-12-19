// Nearest-neighbour and fixed-radius search on a sphere, and connected
// components. Points are [lat, lon] in radians, and distances are great-circle
// angles in radians.
import { EARTH_RADIUS } from "./geo.js"

const MAX_ABS_LAT = Math.PI / 2 - 1e-6

const hav = (lat1, cosLat1, lon1, lat2, cosLat2, lon2) => {
    const s1 = Math.sin((lat2 - lat1) / 2)
    const s2 = Math.sin((lon2 - lon1) / 2)
    return s1 * s1 + cosLat1 * cosLat2 * s2 * s2
}

const havToAngle = (a) => 2 * Math.asin(Math.sqrt(Math.min(1, a)))

// A uniform grid over the points.
export class HaversineIndex {
    constructor(pointsRad, { cellMeters = 150 } = {}) {
        this.points = pointsRad
        if (pointsRad.length === 0) throw new Error("HaversineIndex requires at least one point")

        this.cos = pointsRad.map((p) => Math.cos(p[0]))
        const cell = (this.cell = cellMeters / EARTH_RADIUS)

        // The grid does not wrap around the antimeridian, so fall back to
        // scanning everything for the (very rare) datasets that span it.
        let minLon = Infinity
        let maxLon = -Infinity
        for (const p of pointsRad) {
            if (p[1] < minLon) minLon = p[1]
            if (p[1] > maxLon) maxLon = p[1]
        }
        this.brute = maxLon - minLon > Math.PI

        this.buckets = new Map()
        this.minY = this.minX = Infinity
        this.maxY = this.maxX = -Infinity
        for (const [i, [lat, lon]] of pointsRad.entries()) {
            const y = Math.floor(lat / cell)
            const x = Math.floor(lon / cell)
            const key = `${y},${x}`
            const bucket = this.buckets.get(key)
            if (bucket) bucket.push(i)
            else this.buckets.set(key, [i])
            if (y < this.minY) this.minY = y
            if (y > this.maxY) this.maxY = y
            if (x < this.minX) this.minX = x
            if (x > this.maxX) this.maxX = x
        }
    }

    // Returns [distance in radians, index] of the closest point. On exact ties
    // the highest index wins.
    nearest(pointRad) {
        const [lat, lon] = pointRad
        const cosLat = Math.cos(lat)
        const { points, cos, buckets, cell } = this
        let bestA = Infinity
        let bestI = -1

        const scan = (indices) => {
            for (const i of indices) {
                const p = points[i]
                const a = hav(lat, cosLat, lon, p[0], cos[i], p[1])
                if (a < bestA || (a === bestA && i > bestI)) {
                    bestA = a
                    bestI = i
                }
            }
        }
        const scanBucket = (y, x) => {
            const bucket = buckets.get(`${y},${x}`)
            if (bucket) scan(bucket)
        }

        if (this.brute) {
            scan(points.keys())
            return [havToAngle(bestA), bestI]
        }

        const cy = Math.floor(lat / cell)
        const cx = Math.floor(lon / cell)
        const maxR = Math.max(cy - this.minY, this.maxY - cy, cx - this.minX, this.maxX - cx, 0)

        for (let r = 0; r <= maxR; r++) {
            if (r === 0) scanBucket(cy, cx)
            else if (8 * r > points.length) {
                // far from the points: looking at all of them is less work than another ring
                scan(points.keys())
                break
            } else {
                for (let x = cx - r; x <= cx + r; x++) {
                    scanBucket(cy - r, x)
                    scanBucket(cy + r, x)
                }
                for (let y = cy - r + 1; y < cy + r; y++) {
                    scanBucket(y, cx - r)
                    scanBucket(y, cx + r)
                }
            }

            if (bestI >= 0) {
                // Every point not scanned yet is at least r cells away in
                // latitude or in longitude. Longitude cells shrink towards the
                // poles, hence the cosine; 0.9 covers the small-angle error.
                const bestD = havToAngle(bestA)
                const bound = 0.9 * r * cell * Math.cos(Math.min(Math.abs(lat) + bestD, MAX_ABS_LAT))
                if (bestD <= bound) break
            }
        }

        return [havToAngle(bestA), bestI]
    }

    // Indices of all points within radiusRad (inclusive), nearest first.
    within(pointRad, radiusRad) {
        const [lat, lon] = pointRad
        const cosLat = Math.cos(lat)
        const { points, cos, buckets, cell } = this

        let candidates
        if (this.brute) candidates = points.keys()
        else {
            const cy = Math.floor(lat / cell)
            const cx = Math.floor(lon / cell)
            const ry = Math.trunc(radiusRad / cell) + 1
            const cosBound = Math.cos(Math.min(Math.abs(lat) + radiusRad, MAX_ABS_LAT))
            const rx = Math.trunc((1.1 * radiusRad) / (cell * cosBound)) + 1
            candidates = []
            for (let y = Math.max(cy - ry, this.minY); y <= Math.min(cy + ry, this.maxY); y++)
                for (let x = Math.max(cx - rx, this.minX); x <= Math.min(cx + rx, this.maxX); x++) {
                    const bucket = buckets.get(`${y},${x}`)
                    if (bucket) for (const i of bucket) candidates.push(i)
                }
        }

        const result = []
        for (const i of candidates) {
            const p = points[i]
            const d = havToAngle(hav(lat, cosLat, lon, p[0], cos[i], p[1]))
            if (d <= radiusRad) result.push([d, i])
        }
        result.sort((a, b) => a[0] - b[0] || a[1] - b[1])
        return result.map(([, i]) => i)
    }
}

// Connected components of the graph on 0..n-1 in which every group is a
// clique. The members of a component are in ascending order.
export const connectedComponents = (n, groups) => {
    const adjacency = Array.from({ length: n }, (_, i) => new Set([i]))
    for (const group of groups)
        for (const [position, i] of group.entries())
            for (const j of group.slice(position + 1)) {
                adjacency[i].add(j)
                adjacency[j].add(i)
            }

    const visited = new Array(n).fill(false)
    const components = []
    for (let source = 0; source < n; source++) {
        if (visited[source]) continue
        // breadth first
        const seen = new Set([source])
        for (const v of seen) for (const w of adjacency[v]) seen.add(w)
        for (const i of seen) visited[i] = true
        components.push([...seen].sort((a, b) => a - b))
    }
    return components
}
