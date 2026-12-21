// The area downloaded for a relation is a strip along each of its ways, not the
// square around it; a route longer than one query can take is downloaded in
// parts; and each download tells Overpass how much it may need.
import assert from "node:assert/strict"
import { test } from "node:test"
import { DOWNLOAD_MAX_CELLS, DOWNLOAD_MAX_MIB, DOWNLOAD_MIN_MIB, DOWNLOAD_MIB_PER_CELL, DOWNLOAD_RELATION_GRID_SIZE, DOWNLOAD_RELATION_WAY_BB_EXPAND } from "../src/engine/config.ts"
import { createEngine } from "../src/engine/engine.ts"
import { cellKey, chunkCells, corridorCells, extendBboxMeters, gridCells } from "../src/engine/geo.ts"
import type { Cell, LatLng } from "../src/engine/geo.ts"
import { downloadMaxsize } from "../src/engine/overpass.ts"
import { ROAD, ROUTE_TAGS, SOURCES, makeWorld } from "./support/world.ts"
import type { WorldMap } from "./support/world.ts"

const MIB = 1024 * 1024

// A straight way from one corner of a box to the other, some kilometres long.
const diagonal: LatLng[] = [
    [47.6, -122.4],
    [47.7, -122.3],
]

test("the cells along a diagonal way are a strip, far fewer than the square around it", () => {
    const strip = corridorCells(diagonal, DOWNLOAD_RELATION_WAY_BB_EXPAND)
    const square = gridCells(extendBboxMeters({ minlat: 47.6, minlon: -122.4, maxlat: 47.7, maxlon: -122.3 }, DOWNLOAD_RELATION_WAY_BB_EXPAND))
    assert.ok(strip.length > 0)
    assert.ok(strip.length * 3 < square.length, `${strip.length} cells along the way against ${square.length} around it`)

    // every cell of the strip is one the square has
    const inSquare = new Set(square.map(cellKey))
    assert.ok(strip.every((cell) => inSquare.has(cellKey(cell))))
})

test("the cells along a way are every one it passes through, in the order it reaches them", () => {
    const strip = corridorCells(diagonal, DOWNLOAD_RELATION_WAY_BB_EXPAND)
    const keys = new Set(strip.map(cellKey))

    // each point of the way, looked at every hundredth of the way, is in one of them
    for (let i = 0; i <= 100; i++) {
        const lat = 47.6 + 0.1 * (i / 100)
        const lon = -122.4 + 0.1 * (i / 100)
        const cell: Cell = { x: Math.floor(lon / DOWNLOAD_RELATION_GRID_SIZE), y: Math.floor(lat / DOWNLOAD_RELATION_GRID_SIZE) }
        assert.ok(keys.has(cellKey(cell)), `the cell at ${lat},${lon}`)
    }

    // the first cell is at the start of the way, the last at its end
    const first = strip[0]
    const last = strip.at(-1)
    assert.ok(first && last)
    assert.ok(first.y < last.y && first.x < last.x)
})

test("a way of one point still has the cells around it", () => {
    const cells = corridorCells([[47.605, -122.335]], DOWNLOAD_RELATION_WAY_BB_EXPAND)
    assert.ok(cells.some((cell) => cell.x === Math.floor(-122.335 / DOWNLOAD_RELATION_GRID_SIZE) && cell.y === Math.floor(47.605 / DOWNLOAD_RELATION_GRID_SIZE)))
})

test("cells are split into parts of at most the given size, in their order", () => {
    const cells: Cell[] = Array.from({ length: 7 }, (_, x) => ({ x, y: 0 }))
    assert.deepEqual(
        chunkCells(cells, 3).map((part) => part.map((cell) => cell.x)),
        [[0, 1, 2], [3, 4, 5], [6]],
    )
    assert.deepEqual(chunkCells([], 3), [])
})

test("a download asks Overpass for memory by its number of cells, within bounds", () => {
    const box = (cellsAcross: number) => ({ minlat: 47.6, minlon: -122.4, maxlat: 47.6 + DOWNLOAD_RELATION_GRID_SIZE, maxlon: -122.4 + cellsAcross * DOWNLOAD_RELATION_GRID_SIZE })
    assert.equal(downloadMaxsize([box(1)]), DOWNLOAD_MIN_MIB * MIB)
    assert.equal(downloadMaxsize([box(6), box(2)]), 8 * DOWNLOAD_MIB_PER_CELL * MIB)
    assert.equal(downloadMaxsize([box(100)]), DOWNLOAD_MAX_MIB * MIB)
})

// A bus route along one long straight road, going north and east.
const longRoute = (length: number): WorldMap => {
    const nodes: WorldMap["nodes"] = {}
    for (let i = 0; i <= length; i++) nodes[i + 1] = [47.6 + i * 0.01, -122.4 + i * 0.01]
    return {
        nodes,
        ways: { 10: { nodes: Object.keys(nodes).map(Number), tags: ROAD } },
        relations: { 1: { tags: ROUTE_TAGS, members: [["way", 10, ""]] } },
    }
}

const areaQueries = (requests: { body: string | null }[]): string[] =>
    requests.map((r) => new URLSearchParams(r.body ?? "").get("data") ?? "").filter((query) => query.includes("[maxsize:"))

test("a short route is downloaded in one query, which asks for memory", async () => {
    const world = makeWorld(longRoute(3))
    const engine = createEngine({ transport: world.transport })
    await engine.call("configure", { overpassUrls: ["https://overpass.example/api/interpreter"] })
    const query = await engine.call("query", { relationId: 1 })
    assert.ok("10" in query.ways)

    const queries = areaQueries(world.requests)
    assert.equal(queries.length, 1)
    assert.match(queries[0] ?? "", /^\[out:json\]\[timeout:\d+\]\[maxsize:\d+\];/)
})

for (const [source, settings] of SOURCES)
    test(`a route longer than one download is downloaded in parts, and all of it is loaded (${source})`, async () => {
        // a diagonal of about 120 grid cells, with the strip either side of it
        const world = makeWorld(longRoute(120))
        const engine = createEngine({ transport: world.transport })
        await engine.call("configure", { overpassUrls: ["https://overpass.example/api/interpreter"], ...settings })
        const query = await engine.call("query", { relationId: 1 })
        assert.ok("10" in query.ways, "the way is loaded")

        const strip = corridorCells(
            Object.values(longRoute(120).nodes).map((point): LatLng => point),
            DOWNLOAD_RELATION_WAY_BB_EXPAND,
        )
        assert.ok(strip.length > DOWNLOAD_MAX_CELLS, `${strip.length} cells`)
        if (source === "Overpass") assert.equal(areaQueries(world.requests).length, Math.ceil(strip.length / DOWNLOAD_MAX_CELLS))
    })
