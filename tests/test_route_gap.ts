// A gap in the selected ways (src/engine/warnings.ts, routeGaps): said as a
// gap, without the warnings that only follow from it.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngine } from "../src/engine/engine.ts"
import type { CalcRoute } from "../src/engine/engine.ts"
import type { Warning } from "../src/engine/warnings.ts"
import { calcInput } from "./support/calcInput.ts"
import { PLATFORM, ROAD, ROUTE_TAGS, at, codes, makeWorld } from "./support/world.ts"
import type { WorldMap } from "./support/world.ts"

// A street running east along nodes 1-6, each way from one node to the next,
// and a street of its own far to the north, touching none of them (put in
// the middle of the members: the first and the last are the start and the end).
//
//   9 - 10
//
//   1 - 2 - 3 - 4 - 5 - 6
const NODES = {
    1: at(0),
    2: at(1),
    3: at(2),
    4: at(3),
    5: at(4),
    6: at(5),
    9: at(0, 5),
    10: at(1, 5),
    // platforms, south of the street: on the right when travelling east
    101: at(0.5, -0.1),
    102: at(2.5, -0.1),
    103: at(4.5, -0.1),
}

// the members: the platforms, then the ways given
const street = (members: number[]): WorldMap => ({
    nodes: NODES,
    nodeTags: { 101: PLATFORM("First"), 102: PLATFORM("Second"), 103: PLATFORM("Third") },
    ways: {
        21: { nodes: [1, 2], tags: ROAD },
        22: { nodes: [2, 3], tags: ROAD },
        23: { nodes: [3, 4], tags: ROAD },
        24: { nodes: [4, 5], tags: ROAD },
        25: { nodes: [5, 6], tags: ROAD },
        29: { nodes: [9, 10], tags: ROAD },
    },
    relations: {
        1: {
            tags: ROUTE_TAGS,
            members: [
                ["node", 101, "platform_entry_only"],
                ["node", 102, "platform"],
                ["node", 103, "platform_exit_only"],
                ...members.map((id): [string, number, string] => ["way", id, ""]),
            ],
        },
    },
})

const route = async (members: number[]): Promise<CalcRoute> => {
    const world = makeWorld(street(members))
    const engine = createEngine({ transport: world.transport })
    const query = await engine.call("query", { relationId: 1 })
    return engine.call("calc_route", calcInput(1, query))
}

const gaps = (calculated: CalcRoute): Warning[] => calculated.warnings.filter((w) => w.code === "route_gap")

// halfway between two points, as the warning puts it
const between = (a: [number, number], b: [number, number]): [number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]

test("a missing way is a gap, said by the ways on either side and where it is", async () => {
    const calculated = await route([21, 22, 24, 25])

    const found = gaps(calculated)
    assert.equal(found.length, 1)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const gap = found[0]!
    assert.equal(gap.severity, 1)
    assert.equal(gap.message, "The route has a gap")
    assert.deepEqual(gap.extra, ["22", "24"])
    assert.deepEqual(gap.ways, ["22", "24"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [lat, lng] = gap.at!
    const [wantLat, wantLng] = between(NODES[3], NODES[4])
    assert.ok(Math.abs(lat - wantLat) < 1e-9 && Math.abs(lng - wantLng) < 1e-9, `${lat},${lng}`)
    // the two ends across it, to be marked on the map: where way 22 stops and way 24 starts
    assert.deepEqual(gap.ends, [NODES[3], NODES[4]])
})

test("with a gap, the ways, the end and the stops after it are not reported as not used and not reached", async () => {
    const calculated = await route([21, 22, 24, 25])

    assert.ok(!codes(calculated).includes("ways_not_used"), codes(calculated).join())
    assert.ok(!codes(calculated).includes("end_not_reached"), codes(calculated).join())
    assert.ok(!codes(calculated).includes("stops_not_reached"), codes(calculated).join())
})

test("each missing link is a gap of its own, in order from the start", async () => {
    const calculated = await route([21, 23, 25])

    assert.deepEqual(
        gaps(calculated).map((w) => w.extra),
        [
            ["21", "23"],
            ["23", "25"],
        ],
    )
})

test("a way off on its own does not hide the gap, and is not reported as not used while there is one", async () => {
    const calculated = await route([21, 22, 29, 24, 25])

    assert.deepEqual(
        gaps(calculated).map((w) => w.extra),
        [["22", "24"]],
    )
    assert.ok(!codes(calculated).includes("ways_not_used"), codes(calculated).join())
})

test("once the gap is mended, a way that is not used is reported again", async () => {
    const calculated = await route([21, 22, 23, 29, 24, 25])

    assert.deepEqual(gaps(calculated), [])
    assert.deepEqual(calculated.warnings.find((w) => w.code === "ways_not_used")?.extra, ["29"])
    assert.ok(!codes(calculated).includes("end_not_reached"), codes(calculated).join())
    assert.ok(!codes(calculated).includes("stops_not_reached"), codes(calculated).join())
})

test("ways that touch but cannot be driven are not a gap", async () => {
    const definition = street([21, 22, 23, 24, 25])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.ways[23]!.tags = { ...ROAD, oneway: "-1" }
    const world = makeWorld(definition)
    const engine = createEngine({ transport: world.transport })
    const query = await engine.call("query", { relationId: 1 })
    const calculated = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(gaps(calculated), [])
    assert.ok(codes(calculated).includes("end_not_reached"), codes(calculated).join())
    assert.ok(codes(calculated).includes("ways_not_used"), codes(calculated).join())
    assert.ok(codes(calculated).includes("stops_not_reached"), codes(calculated).join())
})
