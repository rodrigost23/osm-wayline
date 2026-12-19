// Nearest-neighbour and fixed-radius search on a sphere, and connected
// components. Points are [lat, lon] in radians, and distances are great-circle
// angles in radians.
import type { LatLng } from "./geo.ts"
import { EARTH_RADIUS } from "./geo.ts"

const MAX_ABS_LAT = Math.PI / 2 - 1e-6

const hav = (lat1: number, cosLat1: number, lon1: number, lat2: number, cosLat2: number, lon2: number): number => {
    const s1 = Math.sin((lat2 - lat1) / 2)
    const s2 = Math.sin((lon2 - lon1) / 2)
    return s1 * s1 + cosLat1 * cosLat2 * s2 * s2
}

const havToAngle = (a: number): number => 2 * Math.asin(Math.sqrt(Math.min(1, a)))

// A point of the index: its index in the points given, where it is, and the
// cosine of its latitude.
type Entry = { index: number; point: LatLng; cos: number }

// A uniform grid over the points.
export class HaversineIndex {
    declare entries: Entry[] // every point, in the order given
    declare cell: number // the side of a cell, as an angle
    declare brute: boolean // whether to scan every point
    declare buckets: Map<string, Entry[]> // "y,x" -> the points in the cell
    declare minY: number
    declare maxY: number
    declare minX: number
    declare maxX: number

    constructor(pointsRad: LatLng[], { cellMeters = 150 }: { cellMeters?: number } = {}) {
        if (pointsRad.length === 0) throw new Error("HaversineIndex requires at least one point")

        this.entries = pointsRad.map((point, index) => ({ index, point, cos: Math.cos(point[0]) }))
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
        for (const entry of this.entries) {
            const [lat, lon] = entry.point
            const y = Math.floor(lat / cell)
            const x = Math.floor(lon / cell)
            const key = `${y},${x}`
            const bucket = this.buckets.get(key)
            if (bucket) bucket.push(entry)
            else this.buckets.set(key, [entry])
            if (y < this.minY) this.minY = y
            if (y > this.maxY) this.maxY = y
            if (x < this.minX) this.minX = x
            if (x > this.maxX) this.maxX = x
        }
    }

    // Returns [distance in radians, index] of the closest point. On exact ties
    // the highest index wins.
    nearest(pointRad: LatLng): [distance: number, index: number] {
        const [lat, lon] = pointRad
        const cosLat = Math.cos(lat)
        const { entries, buckets, cell } = this
        let bestA = Infinity
        let bestI = -1

        const scan = (candidates: Entry[]) => {
            for (const { index, point, cos } of candidates) {
                const a = hav(lat, cosLat, lon, point[0], cos, point[1])
                if (a < bestA || (a === bestA && index > bestI)) {
                    bestA = a
                    bestI = index
                }
            }
        }
        const scanBucket = (y: number, x: number) => {
            const bucket = buckets.get(`${y},${x}`)
            if (bucket) scan(bucket)
        }

        if (this.brute) {
            scan(entries)
            return [havToAngle(bestA), bestI]
        }

        const cy = Math.floor(lat / cell)
        const cx = Math.floor(lon / cell)
        const maxR = Math.max(cy - this.minY, this.maxY - cy, cx - this.minX, this.maxX - cx, 0)

        for (let r = 0; r <= maxR; r++) {
            if (r === 0) scanBucket(cy, cx)
            else if (8 * r > entries.length) {
                // far from the points: looking at all of them is less work than another ring
                scan(entries)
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
    within(pointRad: LatLng, radiusRad: number): number[] {
        const [lat, lon] = pointRad
        const cosLat = Math.cos(lat)
        const { entries, buckets, cell } = this

        let candidates: Entry[]
        if (this.brute) candidates = entries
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
                    if (bucket) for (const entry of bucket) candidates.push(entry)
                }
        }

        const result: [distance: number, index: number][] = []
        for (const { index, point, cos } of candidates) {
            const d = havToAngle(hav(lat, cosLat, lon, point[0], cos, point[1]))
            if (d <= radiusRad) result.push([d, index])
        }
        result.sort((a, b) => a[0] - b[0] || a[1] - b[1])
        return result.map(([, i]) => i)
    }
}

// Connected components of the graph on 0..n-1 in which every group is a
// clique. The members of a component are in ascending order. Every index in
// the groups is below n.
export const connectedComponents = (n: number, groups: number[][]): number[][] => {
    type Vertex = { index: number; adjacent: Set<Vertex> }
    const vertices = Array.from({ length: n }, (_, index): Vertex => {
        const vertex: Vertex = { index, adjacent: new Set() }
        vertex.adjacent.add(vertex)
        return vertex
    })
    const vertexAt = (index: number): Vertex => {
        const vertex = vertices[index]
        if (!vertex) throw new Error(`Index ${index} in a group is not below ${n}`)
        return vertex
    }
    for (const group of groups)
        for (const [position, i] of group.entries())
            for (const j of group.slice(position + 1)) {
                const a = vertexAt(i)
                const b = vertexAt(j)
                a.adjacent.add(b)
                b.adjacent.add(a)
            }

    const visited = new Array(n).fill(false)
    const components: number[][] = []
    for (const vertex of vertices) {
        if (visited[vertex.index]) continue
        // breadth first
        const seen = new Set([vertex])
        for (const v of seen) for (const w of v.adjacent) seen.add(w)
        for (const { index } of seen) visited[index] = true
        components.push([...seen].map(({ index }) => index).sort((a, b) => a - b))
    }
    return components
}
