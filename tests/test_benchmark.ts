// The routing benchmark's own parts (tests/benchmark): reading a relation's
// way members as a path, telling what became of a path, and measuring a
// relation, on tiny made-up maps (see support/world.ts). The benchmark
// itself needs recordings of real routes and is run by hand.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngine } from "../src/engine/engine.ts"
import { searchRoute } from "../src/engine/route.ts"
import { mappedWalk, measureRelation, outcomeOf } from "./benchmark/measure.ts"
import { compare, summarize } from "./benchmark/run.ts"
import type { MappedWalk, Step } from "./benchmark/measure.ts"
import type { Result, Run } from "./benchmark/run.ts"
import type { WorldMap } from "./support/world.ts"
import { PLATFORM, ROAD, ROUTE_TAGS, at, makeWorld } from "./support/world.ts"

// A street running east along nodes 1-6, with a side street north from node 4
// and another one south from node 3, as in test_route.ts.
//
//             8
//             |
//   1 - 2 - 3 - 4 - 5 - 6
//           |
//           7
const street = (wayMembers = [10, 11, 12], ways: WorldMap["ways"] = {}): WorldMap => ({
    nodes: { 1: at(0), 2: at(1), 3: at(2), 4: at(3), 5: at(4), 6: at(5), 7: at(2, -1), 8: at(3, 1), 101: at(1, -0.1), 102: at(4, -0.1) },
    nodeTags: { 101: PLATFORM("First"), 102: PLATFORM("Second") },
    ways: {
        10: { nodes: [1, 2, 3], tags: ROAD },
        11: { nodes: [3, 4], tags: ROAD },
        12: { nodes: [4, 5, 6], tags: ROAD },
        13: { nodes: [3, 7], tags: ROAD },
        14: { nodes: [4, 8], tags: ROAD },
        ...ways,
    },
    relations: { 1: { tags: ROUTE_TAGS, members: [["node", 101, "platform"], ["node", 102, "platform"], ...wayMembers.map((id): [string, number, string] => ["way", id, ""])] } },
})

// The relation's way members as a path, on the map as the engine loads it.
const walkOf = async (definition: WorldMap) => {
    const query = await createEngine({ transport: makeWorld(definition).transport }).call("query", { relationId: 1 })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const members = definition.relations[1]!.members.map(([type, ref, role]) => ({ type, ref, role }))
    return mappedWalk(query.ways, members)
}
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const steps = (walk: MappedWalk["walk"]) => walk!.map(([wayId, forward]) => `${wayId}${forward ? "+" : "-"}`)

test("way members in the order they are driven are a path", async () => {
    assert.deepEqual(steps((await walkOf(street())).walk), ["10+", "11+", "12+"])
    // the other way along the street
    assert.deepEqual(steps((await walkOf(street([12, 11, 10]))).walk), ["12-", "11-", "10-"])
    // a way drawn against the route
    assert.deepEqual(steps((await walkOf(street([10, 11, 12], { 11: { nodes: [4, 3], tags: ROAD } }))).walk), ["10+", "11-", "12+"])
    // a single way
    assert.deepEqual(steps((await walkOf(street([11]))).walk), ["11+"])
})

test("a way that the editor cuts into pieces is its pieces, in the order driven", async () => {
    const long = { 10: { nodes: [1, 2, 3, 4], tags: ROAD }, 11: { nodes: [9, 1], tags: ROAD } }
    const definition = street([11, 10, 12], long)
    definition.nodes[9] = at(-1)
    assert.deepEqual(steps((await walkOf(definition)).walk), ["11+", "10_1_2+", "10_2_2+", "12+"])

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members = [["way", 12, ""], ["way", 10, ""], ["way", 11, ""]]
    assert.deepEqual(steps((await walkOf(definition)).walk), ["12-", "10_2_2-", "10_1_2-", "11-"])
})

test("a way driven out and back is listed twice", async () => {
    assert.deepEqual(steps((await walkOf(street([10, 11, 11, 13]))).walk), ["10+", "11+", "11-", "13+"])
})

test("a roundabout is driven from where the path enters it to where the next way leaves it", async () => {
    // a square roundabout 20-21-22-23, entered from the west at 20 and left to the east at 22
    const walk = await walkOf({
        nodes: { 1: at(0), 20: at(1), 21: at(1.5, -0.5), 22: at(2), 23: at(1.5, 0.5), 2: at(3) },
        ways: {
            10: { nodes: [1, 20], tags: ROAD },
            30: { nodes: [20, 21, 22, 23, 20], tags: { ...ROAD, junction: "roundabout" } },
            11: { nodes: [22, 2], tags: ROAD },
        },
        relations: { 1: { tags: ROUTE_TAGS, members: [["way", 10, ""], ["way", 30, ""], ["way", 11, ""]] } },
    })
    assert.deepEqual(steps(walk.walk), ["10+", "30_1_2+", "11+"])
})

test("way members that are not a path say why, and where", async () => {
    assert.deepEqual(await walkOf(street([10, 12])), { problem: "has a gap", member: 1, way: "12" })
    assert.deepEqual(await walkOf(street([10, 11, 12], { 11: { nodes: [4, 3], tags: { ...ROAD, oneway: "yes" } } })), {
        problem: "drives a one-way way against its direction",
        member: 1,
        way: "11",
    })
    assert.deepEqual(await walkOf(street([10, 11, 12], { 11: { nodes: [3, 4], tags: { highway: "footway" } } })), {
        problem: "has a way that is not loaded as a road",
        member: 1,
        way: "11",
    })

    // the street as one way: the side streets leave and join it part-way along
    const whole = { 10: { nodes: [1, 2, 3, 4, 5, 6], tags: ROAD } }
    const partly = { problem: "has a whole way where only a part is driven", member: 0, way: "10" }
    assert.deepEqual(await walkOf(street([10, 14], whole)), partly)
    assert.deepEqual(await walkOf(street([10, 13, 14], whole)), partly)
    assert.deepEqual(await walkOf(street([13, 10], whole)), { ...partly, member: 1 })
})

test("what became of a path when ways were added", () => {
    const path = (...list: string[]): Step[] => list.map((step) => [step.slice(0, -1), step.endsWith("+")])
    const reference = path("10+", "11+", "12+")
    const added = new Set(["15"])

    assert.equal(outcomeOf(path("10+", "11+", "12+"), reference, added, "12"), "unchanged")
    assert.equal(outcomeOf(path("10+", "15+", "12+"), reference, added, "12"), "alternative")
    assert.equal(outcomeOf(path("10+", "11+", "15+", "11+", "12+"), reference, added, "12"), "loop")
    assert.equal(outcomeOf(path("10+", "11+", "15+"), reference, added, "12"), "end not reached")
    assert.equal(outcomeOf(path("10+", "12+"), reference, added, "12"), "other")
    // back along a way is not driving it again
    assert.equal(outcomeOf(path("10+", "11+", "15+", "11-", "15-", "12+"), reference, added, "12"), "alternative")
    // nor is a way the route drove twice already
    const lap = path("10+", "11+", "13+", "11+", "12+")
    assert.equal(outcomeOf(path("10+", "11+", "13+", "11+", "15+", "12+"), lap, added, "12"), "alternative")
    assert.equal(outcomeOf(path("10+", "11+", "13+", "11+", "15+", "11+", "12+"), lap, added, "12"), "loop")
})

test("measuring a relation that is mapped as it is driven", async () => {
    const result = await measureRelation(1, makeWorld(street()).transport)

    assert.deepEqual(
        { ...result, ms: 0 },
        {
            id: 1,
            name: "Bus 1",
            pieces: 3,
            stops: 2,
            mapped: "ok",
            steps: 3,
            ms: 0,
            stopped: false,
            // the stops get the roles of a first and a last stop: not what the relation has
            warnings: {},
            defaultEnds: true,
            path: "same",
            stopList: "same",
            // the side streets are dead ends: nothing joins two junctions of the route
            extra: { ways: 0 },
        },
    )
})

test("measuring with extra ways selected", async () => {
    // the street, with a second way between nodes 3 and 4 by way of node 9
    const definition = street([10, 11, 12], { 15: { nodes: [4, 9, 3], tags: ROAD } })
    definition.nodes[9] = at(2.5, 0.5)
    const result = await measureRelation(1, makeWorld(definition).transport)

    assert.equal(result.path, "same")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(result.extra!.ways, 1)
    // which outcome is for the search to decide: one search with the way, and
    // the same search again for "all"
    // TODO(ts-migration): cast to [[string, number], ...[string, number][]], not checked; a value is asserted not to be null or undefined, not checked
    const [[outcome, count], ...others] = Object.entries(result.extra!.one!) as [[string, number], ...[string, number][]]
    assert.equal(count, 1)
    assert.deepEqual(others, [])
    assert.ok(["unchanged", "alternative", "loop", "other"].includes(outcome), outcome)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(result.extra!.all, { outcome, steps: result.extra!.oneSteps })
})

test("measuring a relation whose members are not a path still searches, between the ends the editor picks", async () => {
    const result = await measureRelation(1, makeWorld(street([10, 12])).transport)

    assert.equal(result.mapped, "has a gap")
    assert.deepEqual(result.at, { member: 1, way: "12" })
    assert.ok(result.steps > 0)
    assert.deepEqual(Object.keys(result.warnings).sort(), ["end_not_reached", "stops_far_away", "stops_not_reached", "too_few_stops", "ways_not_used"])
    assert.ok(!("path" in result) && !("extra" in result))
})

test("a search is given up at the step limit, with the best path it has by then", async () => {
    const result = await measureRelation(1, makeWorld(street()).transport, { limit: 2 })
    assert.equal(result.stopped, true)
    assert.equal(result.path, "limit")
    assert.equal(result.steps, 3)

    // searches with extra ways have a limit of their own
    const definition = street([10, 11, 12], { 15: { nodes: [4, 9, 3], tags: ROAD } })
    definition.nodes[9] = at(2.5, 0.5)
    const extra = (await measureRelation(1, makeWorld(definition).transport, { extraLimit: 2 })).extra
    assert.deepEqual(extra, { ways: 1, one: { limit: 1 }, oneSteps: 3, all: { outcome: "limit", steps: 3 } })

    // the search itself: counted only when asked to
    const query = await createEngine({ transport: makeWorld(street()).transport }).call("query", { relationId: 1 })
    const ways = new Map(Object.values(query.ways).filter((way) => way.member).map((way) => [way.id, way]))
    const whole = searchRoute(ways, "10", "12", [])
    const count = { steps: 0, limit: 2 }
    const cut = searchRoute(ways, "10", "12", [], [], count)
    assert.deepEqual(whole.path, [["10", true], ["11", true], ["12", true]])
    // which paths it had looked at by then is for the search to decide
    assert.ok(cut.path.length < whole.path.length)
    assert.deepEqual(count, { steps: 3, limit: 2, stopped: true })
    const counted = { steps: 0 }
    assert.deepEqual(searchRoute(ways, "10", "12", [], [], counted), whole)
    assert.deepEqual(counted, { steps: 3 })
})

test("comparing two runs lists the relations that differ", () => {
    const result = (overrides: Partial<Record<keyof Result, unknown>> = {}) => ({
        id: 1,
        name: "Bus 1",
        mapped: "ok",
        steps: 500,
        ms: 3,
        stopped: false,
        defaultEnds: true,
        path: "same",
        stopList: "same",
        extra: { ways: 2, one: { loop: 2 }, oneSteps: 600, all: { outcome: "loop", steps: 700 } },
        ...overrides,
    // TODO(ts-migration): cast to Result, not checked
    }) as Result
    const before: Run = { limit: 1000, extraLimit: 100, results: { 1: result(), 2: result({ id: 2, name: "Bus 2" }), 3: result({ id: 3, name: "" }) } }

    assert.equal(compare(before, before), "0 relation(s) differ")
    // times, and steps that differ a little, are not differences
    assert.equal(compare(before, { ...before, results: { ...before.results, 1: result({ ms: 900, steps: 520 }) } }), "0 relation(s) differ")

    const after: Run = {
        ...before,
        results: {
            1: result({ steps: 90_000, extra: { ways: 2, one: { loop: 1, unchanged: 1 }, oneSteps: 600, all: { outcome: "unchanged", steps: 5000 } } }),
            2: result({ id: 2, name: "Bus 2", path: "different", stopList: undefined, extra: undefined }),
        },
    }
    assert.equal(
        compare(before, after),
        [
            "1 (Bus 1)",
            "    one extra way: 2 loop -> 1 loop, 1 unchanged",
            "    all extra ways: loop -> unchanged",
            "    steps with all extra ways: 700 -> 5,000",
            "    steps: 500 -> 90,000",
            "2 (Bus 2)",
            "    path: same -> different",
            "3",
            "    measured -> not measured",
            "",
            "3 relation(s) differ",
        ].join("\n"),
    )

    const summary = summarize(after)
    assert.match(summary, /^2 relations measured.* A search is given up after 1,000 steps, one with extra ways after 100\.\n/)
    assert.match(summary, / {7}1 {2}the same path\n {7}1 {2}another path: 2\n/)
    assert.match(summary, /With one extra way selected \(2 searches on 1 relations\), the path is\n {7}1 {2}one that drives a way again to take an extra way in\n {7}1 {2}unchanged: the extra is left unused\n/)
})
