// Nearest-neighbour and radius search, connected components, and the
// assignment solver: checked against brute force.
import assert from "node:assert/strict"
import { test } from "node:test"
import { linearSumAssignment } from "../src/engine/assignment.ts"
import type { LatLng } from "../src/engine/geo.ts"
import { HaversineIndex, connectedComponents } from "../src/engine/spatial.ts"
import { makeRandom } from "./support/random.ts"

const rad = (x: number) => (x * Math.PI) / 180

const angle = (p: LatLng, q: LatLng) => {
    const a = Math.sin((q[0] - p[0]) / 2) ** 2 + Math.cos(p[0]) * Math.cos(q[0]) * Math.sin((q[1] - p[1]) / 2) ** 2
    return 2 * Math.asin(Math.sqrt(Math.min(1, a)))
}

const randomPoints = (rng: ReturnType<typeof makeRandom>, n: number, lat0: number, lon0: number, spread: number) =>
    Array.from({ length: n }, (): LatLng => [rad(lat0 + rng.uniform(-spread, spread)), rad(lon0 + rng.uniform(-spread, spread))])

// city scale, a wide area, high latitude, across the antimeridian, and the equator
const AREAS: [lat: number, lon: number, spread: number][] = [
    [47.6, -122.3, 0.05],
    [52.2, 21.0, 2.0],
    [78.2, 15.6, 0.3],
    [-17.7, 179.95, 0.2],
    [0.0, 0.0, 0.01],
]

const close = (actual: number, expected: number, delta: number) => assert.ok(Math.abs(actual - expected) <= delta, `${actual} is not within ${delta} of ${expected}`)

test("nearest matches brute force", () => {
    const rng = makeRandom(1)
    for (const [lat0, lon0, spread] of AREAS) {
        for (const n of [1, 2, 50, 400]) {
            const points = randomPoints(rng, n, lat0, lon0, spread)
            const index = new HaversineIndex(points)
            for (const q of randomPoints(rng, 40, lat0, lon0, spread * 1.5)) {
                const [d, i] = index.nearest(q)
                const expected = Math.min(...points.map((p) => angle(q, p)))
                close(d, expected, 1e-12)
                const nearest = points[i]
                assert.ok(nearest, `the nearest is one of the points, not ${i}`)
                close(angle(q, nearest), expected, 1e-12)
            }
        }
    }
})

test("nearest for a query far from every point", () => {
    const points = randomPoints(makeRandom(2), 200, 47.6, -122.3, 0.02)
    const q: LatLng = [rad(48.9), rad(-120.0)]
    close(new HaversineIndex(points).nearest(q)[0], Math.min(...points.map((p) => angle(q, p))), 1e-12)
})

test("nearest prefers the highest index on a tie", () => {
    const p: LatLng = [rad(10.0), rad(20.0)]
    const other: LatLng = [rad(10.001), rad(20.0)]
    assert.deepEqual(new HaversineIndex([p, other, p, other]).nearest(p), [0, 2])
})

test("within matches brute force, nearest first", () => {
    const rng = makeRandom(3)
    for (const [lat0, lon0, spread] of AREAS) {
        const points = randomPoints(rng, 400, lat0, lon0, spread)
        for (const radiusMeters of [50, 500, 5000]) {
            const r = radiusMeters / 6_371_000
            const index = new HaversineIndex(points, { cellMeters: 50 })
            for (const q of points.slice(0, 40)) {
                const got = index.within(q, r)
                const expected = points.flatMap((p, i) => (angle(q, p) <= r ? [i] : []))
                assert.deepEqual([...got].sort((a, b) => a - b), expected)
                const distances = got.map((i) => {
                    const point = points[i]
                    assert.ok(point, `${i} is one of the points`)
                    return angle(q, point)
                })
                assert.deepEqual(distances, [...distances].sort((a, b) => a - b))
            }
        }
    }
})

test("an index needs at least one point", () => {
    assert.throws(() => new HaversineIndex([]))
})

test("connected components", () => {
    const sorted = (components: number[][]) => components.map((c) => [...c].sort((a, b) => a - b))
    assert.deepEqual(sorted(connectedComponents(6, [[0, 1], [1, 2], [4], [5, 3]])), [[0, 1, 2], [3, 5], [4]])
    assert.deepEqual(sorted(connectedComponents(2, [])), [[0], [1]])
})

test("connected components cover every index exactly once", () => {
    const rng = makeRandom(8)
    for (let round = 0; round < 100; round++) {
        const n = rng.int(1, 200)
        const groups = Array.from({ length: rng.int(0, n) }, () => Array.from({ length: rng.int(1, Math.min(n, 6)) }, () => rng.int(0, n - 1)))
        const components = connectedComponents(n, groups)
        assert.deepEqual(
            components.flat().sort((a, b) => a - b),
            Array.from({ length: n }, (_, i) => i),
        )
        // members of a group are in the same component
        const componentOf = new Map(components.flatMap((c, k) => c.map((i) => [i, k])))
        for (const group of groups) assert.equal(new Set(group.map((i) => componentOf.get(i))).size, 1)
    }
})

const permutations = (items: number[], k: number): number[][] =>
    k === 0 ? [[]] : items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)], k - 1).map((rest) => [item, ...rest]))

test("assignment finds the minimum total cost", () => {
    const rng = makeRandom(5)
    for (let round = 0; round < 300; round++) {
        const n = rng.int(1, 5)
        const m = rng.int(n, 6)
        const cost = Array.from({ length: n }, () => Array.from({ length: m }, () => rng.uniform(0, 100)))
        const [rows, columns] = linearSumAssignment(cost)

        assert.deepEqual(
            rows,
            Array.from({ length: n }, (_, i) => i),
        )
        assert.equal(new Set(columns).size, n)

        // the cost in a row and a column of the matrix
        const costAt = (row: number, column: number | undefined) => {
            const value = column === undefined ? undefined : cost[row]?.[column]
            assert.ok(value !== undefined, `the cost matrix has a cell in row ${row}, column ${column}`)
            return value
        }
        const total = rows.reduce((sum, i) => sum + costAt(i, columns[i]), 0)
        const columnIndices = Array.from({ length: m }, (_, j) => j)
        const best = Math.min(...permutations(columnIndices, n).map((p) => p.reduce((sum, j, i) => sum + costAt(i, j), 0)))
        close(total, best, 1e-7)
    }
})

test("assignment needs at least as many columns as rows", () => {
    assert.deepEqual(linearSumAssignment([]), [[], []])
    assert.throws(() => linearSumAssignment([[1], [2]]))
})
