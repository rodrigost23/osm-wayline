// Choices the engine makes where several results would do: how download cells
// are merged into boxes, and the order of things that are otherwise equal.
import assert from "node:assert/strict"
import { test } from "node:test"
import { bboxContains } from "../src/engine/geo.ts"
import type { Cell, LatLng } from "../src/engine/geo.ts"
import { optimizeCellsAndGetBbs } from "../src/engine/overpass.ts"
import { connectedComponents } from "../src/engine/spatial.ts"
import type { Collection } from "../src/engine/stops.ts"
import { sortStopsOnPath } from "../src/engine/stopsOnPath.ts"
import type { PathWay } from "../src/engine/stopsOnPath.ts"
import { makeRandom } from "./support/random.ts"

const GRID = 0.01
const cellCenter = (cell: Cell): LatLng => [(cell.y + 0.5) * GRID, (cell.x + 0.5) * GRID]
const transpose = (cells: Cell[]): Cell[] => cells.map(({ x, y }) => ({ x: y, y: x }))

// two columns of three cells, one shifted up by one cell
const SHIFTED_COLUMNS = [0, 1, 2].map((y) => ({ x: 0, y })).concat([1, 2, 3].map((y) => ({ x: 1, y })))

test("download cells are merged in the direction that gives fewer boxes", () => {
    // rows first would give three boxes here, columns first two
    assert.equal(optimizeCellsAndGetBbs(SHIFTED_COLUMNS)[0].length, 2)
    // and the other way round
    assert.equal(optimizeCellsAndGetBbs(transpose(SHIFTED_COLUMNS))[0].length, 2)
})

test("a rectangle of download cells becomes one box", () => {
    const cells: Cell[] = []
    for (let x = -2; x <= 1; x++) for (let y = 5; y <= 7; y++) cells.push({ x, y })
    const [bbs, expanded] = optimizeCellsAndGetBbs(cells)
    assert.equal(bbs.length, 1)
    assert.equal(expanded.length, 1)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(Math.abs(bbs[0]!.minlon - -0.02) < 1e-12 && Math.abs(bbs[0]!.maxlon - 0.02) < 1e-12)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(Math.abs(bbs[0]!.minlat - 0.05) < 1e-12 && Math.abs(bbs[0]!.maxlat - 0.08) < 1e-12)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(expanded[0]!.minlat < bbs[0]!.minlat && expanded[0]!.maxlon > bbs[0]!.maxlon)
})

test("merged boxes cover every cell once and nothing else", () => {
    const random = makeRandom(11)
    for (let round = 0; round < 200; round++) {
        const cells: Cell[] = []
        const empty: Cell[] = []
        for (let x = -3; x <= 3; x++) for (let y = -3; y <= 3; y++) (random.next() < 0.5 ? cells : empty).push({ x, y })
        if (cells.length === 0) continue

        const [bbs] = optimizeCellsAndGetBbs(cells)
        assert.ok(bbs.length <= cells.length)
        for (const cell of cells) assert.equal(bbs.filter((bb) => bboxContains(bb, cellCenter(cell))).length, 1)
        for (const cell of empty) assert.equal(bbs.filter((bb) => bboxContains(bb, cellCenter(cell))).length, 0)
    }
})

test("the result of merging does not depend on the order of the cells", () => {
    const reversed = [...SHIFTED_COLUMNS].reverse()
    assert.deepEqual(optimizeCellsAndGetBbs(reversed), optimizeCellsAndGetBbs(SHIFTED_COLUMNS))
})

test("the members of a component are in ascending order", () => {
    assert.deepEqual(connectedComponents(7, [[6, 2], [2, 4], [5, 0], [3]]), [[0, 5], [1], [2, 4, 6], [3]])
    // whatever the order in which the groups are given
    assert.deepEqual(connectedComponents(7, [[3], [0, 5], [4, 2], [2, 6]]), [[0, 5], [1], [2, 4, 6], [3]])
})

test("at the same place on the route, a lone stop position comes before a lone platform", () => {
    const way: PathWay = { id: "1_1_1", latLngs: [[0, 0], [0, 0.001]] }
    // stops with only what the ordering reads
    // TODO(ts-migration): cast to Collection, not checked
    const platform = { platform: { id: "p", latLng: [0.00002, 0.0005] }, stop: null } as Collection
    // TODO(ts-migration): cast to Collection, not checked
    const stop = { platform: null, stop: { id: "s", latLng: [0, 0.0005] } } as Collection
    // TODO(ts-migration): cast to Collection, not checked
    const earlier = { platform: { id: "e", latLng: [0.00002, 0] }, stop: null } as Collection

    for (const collections of [[platform, stop, earlier], [stop, earlier, platform]]) {
        const sorted = sortStopsOnPath(collections, [way])
        assert.deepEqual(sorted.map((entry) => entry.collection), [earlier, stop, platform])
    }
})
