// Turn restrictions and the route: which of them hold for a bus, how they are
// read from the download onto the pieces of the ways, and what the route
// search and the warnings make of them. On a made-up junction (see
// support/world.ts) shaped like the one of
// https://github.com/watmildon/humPTy-osm/issues/65.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createSession } from "../src/core/session.ts"
import { createEngine } from "../src/engine/engine.ts"
import { makeRequest } from "../src/engine/net.ts"
import { buildQuery } from "../src/engine/overpass.ts"
import { Postpass, RESTRICTIONS_LIMIT, buildRestrictionsSql } from "../src/engine/postpass.ts"
import { searchRoute, selectBest } from "../src/engine/route.ts"
import { buildTurnRestrictions, busRestriction } from "../src/engine/turnRestrictions.ts"
import { calcInput } from "./support/calcInput.ts"
import { PLATFORM, POSTPASS_URL, ROAD, ROUTE_TAGS, at, makeWorld, wayIds } from "./support/world.ts"
import type { QueryResult } from "../src/core/session.ts"
import type { CalcRoute, MethodModel } from "../src/engine/engine.ts"
import type { OpenStreetMap } from "../src/engine/openstreetmap.ts"
import type { Path } from "../src/engine/route.ts"
import type { Tags } from "../src/engine/tags.ts"
import type { WorldMap } from "./support/world.ts"

// A member of a relation on a made-up map: [type, ref, role].
type Member = WorldMap["relations"][string]["members"][number]

// ---------- which restrictions hold for a bus ----------

test("a restriction holds for a bus unless it says otherwise", () => {
    const read = (tags: Tags) => busRestriction({ type: "restriction", ...tags })

    assert.deepEqual(read({ restriction: "no_left_turn" }), { kind: "no", value: "no_left_turn" })
    assert.deepEqual(read({ restriction: "only_straight_on" }), { kind: "only", value: "only_straight_on" })
    assert.deepEqual(read({ restriction: "no_entry" }), { kind: "no", value: "no_entry" })

    // an exception for buses, among others
    assert.equal(read({ restriction: "no_left_turn", except: "psv" }), null)
    assert.equal(read({ restriction: "no_left_turn", except: "bicycle; bus" }), null)
    assert.deepEqual(read({ restriction: "no_left_turn", except: "bicycle;hgv" }), { kind: "no", value: "no_left_turn" })

    // for other vehicles only
    assert.equal(read({ "restriction:hgv": "no_right_turn" }), null)
    assert.equal(busRestriction({ type: "restriction:hgv", restriction: "no_right_turn" }), null)
    // for buses, whatever the rest says
    assert.deepEqual(read({ "restriction:bus": "no_right_turn" }), { kind: "no", value: "no_right_turn" })
    assert.deepEqual(read({ restriction: "no_left_turn", except: "psv", "restriction:psv": "only_right_turn" }), { kind: "only", value: "only_right_turn" })
    assert.deepEqual(busRestriction({ type: "restriction:bus", restriction: "no_u_turn" }), { kind: "no", value: "no_u_turn" })

    // at some times only
    assert.equal(read({ "restriction:conditional": "no_left_turn @ (Mo-Fr 07:00-09:00)" }), null)
    assert.equal(read({ restriction: "no_left_turn", hour_on: "07:00", hour_off: "09:00" }), null)

    // not a restriction, or not one that is understood
    assert.equal(busRestriction({ type: "route", restriction: "no_left_turn" }), null)
    assert.equal(read({}), null)
    assert.equal(read({ restriction: "no_parking" }), null)
})

// ---------- reading them onto the pieces of the ways ----------

// Way 1 runs along nodes 1-2-3 and is cut at 2; ways 2 and 3 leave from node 3,
// way 4 from node 2, and way 5 comes to node 1.
const PIECES = new Map([
    ["1_1_2", { nodes: [1, 2] }],
    ["1_2_2", { nodes: [2, 3] }],
    ["2", { nodes: [3, 4] }],
    ["3", { nodes: [5, 3] }],
    ["4", { nodes: [2, 6] }],
    ["5", { nodes: [7, 1] }],
])
const ID_MAP = new Map([
    [1, ["1_1_2", "1_2_2"]],
    [2, ["2"]],
    [3, ["3"]],
    [4, ["4"]],
    [5, ["5"]],
])
const relation = (id: number, restriction: string, members: Member[], tags: Tags = {}) => ({
    type: "relation",
    id,
    tags: { type: "restriction", restriction, ...tags },
    members: members.map(([type, ref, role]) => ({ type, ref, role })),
})
const read = (...relations: ReturnType<typeof relation>[]) => buildTurnRestrictions(relations, PIECES, ID_MAP)

test("a restriction with a via node names the pieces at the node, and how they are driven", () => {
    const from1to2: Member[] = [
        ["way", 1, "from"],
        ["node", 3, "via"],
        ["way", 2, "to"],
    ]
    assert.deepEqual(read(relation(50, "no_left_turn", from1to2)), [
        { id: 50, kind: "no", value: "no_left_turn", from: ["1_2_2", true], via: [], to: ["2", true] },
    ])
    // way 3 is drawn towards the node: it is left against its direction, and reached along it
    assert.deepEqual(read(relation(51, "only_right_turn", [["way", 1, "from"], ["node", 3, "via"], ["way", 3, "to"]])), [
        { id: 51, kind: "only", value: "only_right_turn", from: ["1_2_2", true], via: [], to: ["3", false] },
    ])
    assert.deepEqual(read(relation(52, "no_straight_on", [["way", 3, "from"], ["node", 3, "via"], ["way", 1, "to"]])), [
        { id: 52, kind: "no", value: "no_straight_on", from: ["3", true], via: [], to: ["1_2_2", false] },
    ])
})

test("no_entry and no_exit give one restriction for each pair of ways", () => {
    const found = read(relation(53, "no_entry", [["way", 1, "from"], ["way", 3, "from"], ["node", 3, "via"], ["way", 2, "to"]]))
    assert.deepEqual(
        found.map((restriction) => [restriction.from, restriction.to]),
        [
            [["1_2_2", true], ["2", true]],
            [["3", true], ["2", true]],
        ],
    )
})

test("a restriction with via ways names every piece on the way through", () => {
    // from way 5, all along way 1, to way 2
    const found = read(relation(54, "no_u_turn", [["way", 5, "from"], ["way", 1, "via"], ["way", 2, "to"]]))
    assert.deepEqual(found, [{ id: 54, kind: "no", value: "no_u_turn", from: ["5", true], via: [["1_1_2", true], ["1_2_2", true]], to: ["2", true] }])
    // the other way round: from way 2, back along way 1, to way 5
    const back = read(relation(55, "no_straight_on", [["way", 2, "from"], ["way", 1, "via"], ["way", 5, "to"]]))
    assert.deepEqual(back, [{ id: 55, kind: "no", value: "no_straight_on", from: ["2", false], via: [["1_2_2", false], ["1_1_2", false]], to: ["5", false] }])
    // a via way that the from way meets part-way along is not one line
    assert.deepEqual(read(relation(56, "no_u_turn", [["way", 4, "from"], ["way", 1, "via"], ["way", 2, "to"]])), [])
})

test("a restriction that is not whole and clear is left out", () => {
    const members = (from: number, via: Member, to: number): Member[] => [["way", from, "from"], via, ["way", to, "to"]]
    // a way that was not downloaded as a road
    assert.deepEqual(read(relation(60, "no_left_turn", members(9, ["node", 3, "via"], 2))), [])
    // the from way does not end at the via node
    assert.deepEqual(read(relation(61, "no_left_turn", members(4, ["node", 3, "via"], 2))), [])
    // the via node is part-way along the from way
    assert.deepEqual(read(relation(62, "no_left_turn", members(1, ["node", 2, "via"], 4))), [])
    // no via; two via nodes
    assert.deepEqual(read(relation(63, "no_left_turn", [["way", 1, "from"], ["way", 2, "to"]])), [])
    assert.deepEqual(read(relation(64, "no_left_turn", [["way", 1, "from"], ["node", 3, "via"], ["node", 2, "via"], ["way", 2, "to"]])), [])
    // "only" with two to ways
    assert.deepEqual(read(relation(65, "only_straight_on", [["way", 1, "from"], ["node", 3, "via"], ["way", 2, "to"], ["way", 3, "to"]])), [])
    // not for buses
    assert.deepEqual(read(relation(66, "no_left_turn", members(1, ["node", 3, "via"], 2), { except: "bus" })), [])
    // back along the same way, on the spot
    assert.deepEqual(read(relation(67, "no_u_turn", members(2, ["node", 3, "via"], 2))), [])
})

// ---------- the junction ----------

// A boulevard north along nodes 1-2-3-6, a side street east from node 3 along
// 4 to 5, and a slip lane from node 2 to node 4. From way 11, at node 3, only
// straight on is allowed (restriction 50): the right turn is by the slip lane.
//
//       6
//       | 12
//       3 --13-- 4 --14-- 5
//       | 11   /
//       2 --16
//       | 10
//       1
const junction = (
    wayMembers: number[],
    { restrictionTags = { restriction: "only_straight_on" }, stopOnSideStreet = false }: { restrictionTags?: Tags; stopOnSideStreet?: boolean } = {},
): WorldMap => ({
    nodes: { 1: at(0, 0), 2: at(0, 1), 3: at(0, 2), 4: at(1, 2), 5: at(2, 2), 6: at(0, 3), 103: at(0.5, 1.9) },
    nodeTags: stopOnSideStreet ? { 103: PLATFORM("Side Street") } : {},
    ways: {
        10: { nodes: [1, 2], tags: ROAD },
        11: { nodes: [2, 3], tags: { ...ROAD, oneway: "yes" } },
        12: { nodes: [3, 6], tags: ROAD },
        13: { nodes: [3, 4], tags: ROAD },
        14: { nodes: [4, 5], tags: ROAD },
        16: { nodes: [2, 4], tags: { ...ROAD, oneway: "yes" } },
    },
    relations: {
        // TODO(ts-migration): cast to Member, not checked
        1: { tags: ROUTE_TAGS, members: [...(stopOnSideStreet ? [["node", 103, "platform"] as Member] : []), ...wayMembers.map((id): Member => ["way", id, ""])] },
        50: { tags: { type: "restriction", ...restrictionTags }, members: [["way", 11, "from"], ["node", 3, "via"], ["way", 12, "to"]] },
    },
})

const load = async (definition: WorldMap, configuration: MethodModel<"configure"> | null = null) => {
    const engine = createEngine({ transport: makeWorld(definition).transport })
    if (configuration) await engine.call("configure", configuration)
    const query = await engine.call("query", { relationId: 1 })
    return { engine, query }
}
const turnWarnings = (route: CalcRoute) => route.warnings.filter((w) => w.code.startsWith("turn_"))

test("the download reads the turn restrictions of the ways", async () => {
    const { query } = await load(junction([10, 11, 13, 14]))
    assert.deepEqual(query.restrictions, [{ id: 50, kind: "only", value: "only_straight_on", from: ["11", true], via: [], to: ["12", true] }])
})

test("Overpass is asked for them for a bus route, and not for a tram route", () => {
    const bb = { minlat: 47.6, minlon: -122.34, maxlat: 47.61, maxlon: -122.33 }
    const bus = buildQuery([bb], [bb], 60, "bus")
    assert.ok(bus.includes('rel(bw)[type~"^restriction"]->.t;'))
    assert.ok(bus.endsWith(".t out body qt;.t out count;"))
    assert.ok(!buildQuery([bb], [bb], 60, "tram").includes("restriction"))
})

test("a route that can only reach its end by a turn that is not allowed makes it, with a warning", async () => {
    const { engine, query } = await load(junction([10, 11, 13, 14]))
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "13", "14"])
    assert.deepEqual(turnWarnings(route), [
        {
            severity: 0,
            code: "turn_restriction_broken",
            message: "The route makes a turn that turn restriction 50 (only_straight_on) does not allow",
            extra: [50],
            ways: ["13"],
            at: at(0, 2),
        },
    ])
})

test("with a way that is allowed, the route takes that one", async () => {
    // the slip lane is selected too
    const { engine, query } = await load(junction([10, 11, 13, 16, 14]))
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "16", "14"])
    assert.deepEqual(turnWarnings(route), [])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(route.warnings.find((w) => w.code === "ways_not_used")!.extra, ["11", "13"])
})

test("without the restriction, the same selection goes by the longer way that covers more", async () => {
    const definition = junction([10, 11, 13, 16, 14])
    // TODO(ts-migration): cast to Partial<WorldMap["relations"]>, not checked
    delete (definition.relations as Partial<WorldMap["relations"]>)[50]
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(query.restrictions, [])
    assert.deepEqual(wayIds(route), ["10", "11", "13", "14"])
})

test("a member stop is a reason to make the turn", async () => {
    // the stop is by way 13, which the slip lane goes past
    const { engine, query } = await load(junction([10, 11, 13, 16, 14], { stopOnSideStreet: true }))
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "13", "14"])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        route.busStops.map((c) => c.platform!.name),
        ["Side Street"],
    )
    assert.deepEqual(
        turnWarnings(route).map((w) => [w.code, w.extra, w.ways]),
        [["turn_restriction_broken", [50], ["13"]]],
    )
})

test("a restriction that keeps the route from a selected way is named with it", async () => {
    // straight on to way 12, with the side street selected as well
    const { engine, query } = await load(junction([10, 11, 13, 12]))
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(route.warnings.find((w) => w.code === "ways_not_used")!.extra, ["13"])
    assert.deepEqual(turnWarnings(route), [
        {
            severity: 0,
            code: "turn_restriction_avoided",
            message: "Turn restriction 50 (only_straight_on) does not allow the turn onto a way that is not used",
            extra: [50],
            ways: ["13"],
            at: at(0, 2),
        },
    ])
})

test("a restriction that buses are excepted from changes nothing", async () => {
    const { engine, query } = await load(junction([10, 11, 13, 16, 14], { restrictionTags: { restriction: "only_straight_on", except: "psv" } }))
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(query.restrictions, [])
    assert.deepEqual(wayIds(route), ["10", "11", "13", "14"])
    assert.deepEqual(turnWarnings(route), [])
})

test("the calculation is given the restrictions that start on the route", async () => {
    const { query } = await load(junction([10, 16, 14]))
    // way 11 is not selected: its restriction cannot bear on the route
    assert.equal(query.restrictions.length, 1)
    assert.deepEqual(calcInput(1, query).restrictions, [])
})

test("the editing session keeps the restrictions with the map, and gives them to the calculation", async () => {
    const { query } = await load(junction([10, 11, 13, 14]))
    const session = createSession()
    session.open(1)
    // TODO(ts-migration): the engine's query result does not match QueryResult in core, so it is cast
    session.load(query as unknown as QueryResult)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.calcInput()!.restrictions, query.restrictions)
    session.clear()
    assert.equal(session.calcInput(), null)
})

// ---------- a U-turn by way of a crossing ----------

// A divided road: east along 1-2-3 (ways 20, 21), west along 6-5-4 (ways 22,
// 23), and a crossing from node 2 to node 5 (way 24). The U-turn from way 20
// over the crossing to way 23 is not allowed (restriction 51, with a via way).
const dividedRoad = (): WorldMap => {
    const oneway = { ...ROAD, oneway: "yes" }
    return {
        nodes: { 1: at(0, 0), 2: at(1, 0), 3: at(2, 0), 4: at(0, 0.2), 5: at(1, 0.2), 6: at(2, 0.2) },
        ways: {
            20: { nodes: [1, 2], tags: oneway },
            21: { nodes: [2, 3], tags: oneway },
            22: { nodes: [6, 5], tags: oneway },
            23: { nodes: [5, 4], tags: oneway },
            24: { nodes: [2, 5], tags: ROAD },
        },
        relations: {
            1: { tags: ROUTE_TAGS, members: [20, 24, 23].map((id): Member => ["way", id, ""]) },
            51: { tags: { type: "restriction", restriction: "no_u_turn" }, members: [["way", 20, "from"], ["way", 24, "via"], ["way", 23, "to"]] },
        },
    }
}

test("a restriction with a via way is broken by the whole way through it", async () => {
    const { engine, query } = await load(dividedRoad())
    assert.deepEqual(query.restrictions, [{ id: 51, kind: "no", value: "no_u_turn", from: ["20", true], via: [["24", true]], to: ["23", true] }])

    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(wayIds(route), ["20", "24", "23"])
    assert.deepEqual(
        turnWarnings(route).map((w) => [w.code, w.extra, w.ways, w.at]),
        [["turn_restriction_broken", [51], ["23"], at(1, 0)]],
    )

    // onto the crossing and the other way from there is another turn: not this restriction
    const definition = dividedRoad()
    definition.ways[22] = { nodes: [5, 6], tags: { ...ROAD, oneway: "yes" } }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members = [20, 24, 22].map((id): Member => ["way", id, ""])
    const other = await load(definition)
    const allowed = await other.engine.call("calc_route", calcInput(1, other.query))
    assert.deepEqual(wayIds(allowed), ["20", "24", "22"])
    assert.deepEqual(turnWarnings(allowed), [])
})

// ---------- the search, on its own ----------

test("the search says where the path breaks a restriction", async () => {
    const { query } = await load(junction([10, 11, 13, 14]))
    const ways = new Map(Object.values(query.ways).filter((way) => way.member).map((way) => [way.id, way]))

    const found = searchRoute(ways, "10", "14", [], query.restrictions)
    assert.deepEqual(found.path, [["10", true], ["11", true], ["13", true], ["14", true]])
    assert.deepEqual(found.brokenRestrictions, [[50, "13"]])

    assert.deepEqual(searchRoute(ways, "10", "14", []).brokenRestrictions, [])
})

test("choosing between two paths: stops, then restrictions, then the ways covered", () => {
    // TODO(ts-migration): cast to Path, not checked
    const path = (overrides: Partial<Record<keyof Path, unknown>>) => ({ path: [1], stopsCount: 0, almostStopsCount: 0, length: 100, completeLength: 100, angleSum: 0, broken: 0, drivenAgain: 0, ...overrides }) as Path
    const base = path({})

    // breaking a restriction is worse than covering less
    const breaks = path({ broken: 1, completeLength: 500, length: 500 })
    assert.equal(selectBest(base, breaks), base)
    assert.equal(selectBest(breaks, base), base)
    // and better than missing a stop, on either side of the road
    assert.equal(selectBest(base, path({ broken: 1, stopsCount: 1 })).broken, 1)
    assert.equal(selectBest(base, path({ broken: 1, almostStopsCount: 1 })).broken, 1)
    // but it is not for passing a stop on the kerb side that is passed anyway
    const otherSide = path({ almostStopsCount: 1 })
    assert.equal(selectBest(otherSide, path({ broken: 1, stopsCount: 1 })), otherSide)

    // driving a way again has to cover more new road than it repeats
    assert.equal(selectBest(base, path({ completeLength: 150, drivenAgain: 80, length: 230 })), base)
    assert.equal(selectBest(base, path({ completeLength: 150, drivenAgain: 30, length: 180 })).completeLength, 150)
})

// ---------- downloading with Postpass ----------

test("a Postpass download reads the same restrictions", async () => {
    const { engine, query } = await load(junction([10, 11, 13, 14]), { usePostpass: true, postpassUrl: POSTPASS_URL })
    assert.equal(query.dataSource, "Postpass")
    assert.deepEqual(query.restrictions, [{ id: 50, kind: "only", value: "only_straight_on", from: ["11", true], via: [], to: ["12", true] }])

    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(
        turnWarnings(route).map((w) => [w.code, w.extra]),
        [["turn_restriction_broken", [50]]],
    )
})

const BBS = [{ minlat: 47.6, minlon: -122.34, maxlat: 47.61, maxlon: -122.33 }]

test("the Postpass query for restrictions asks for ids, in the area, up to a limit", () => {
    const sql = buildRestrictionsSql(BBS)
    assert.match(sql, /^WITH c AS \(SELECT osm_id FROM postpass_line /)
    assert.ok(sql.includes("ST_MakeEnvelope(-122.3400000,47.6000000,-122.3300000,47.6100000,4326)"))
    assert.ok(sql.includes(`tags @> '{"type":"restriction"}'`))
    assert.ok(sql.endsWith(`LIMIT ${RESTRICTIONS_LIMIT}`))
})

test("when the limit is reached, the area is asked for in parts", async () => {
    // restrictions at points [lon, lat]; the server gives at most the limit
    const points: [lon: number, lat: number, id: number][] = [
        ...Array.from({ length: 700 }, (_, i): [number, number, number] => [-122.339, 47.605, i + 1]),
        ...Array.from({ length: 700 }, (_, i): [number, number, number] => [-122.331, 47.605, 5000 + i]),
    ]
    const queries: number[][][] = []
    const transport = async (_method: string, _url: string, body: string | null) => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const sql = new URLSearchParams(body!).get("data")
        // TODO(ts-migration): cast to [number, number, number, number], not checked; a value is asserted not to be null or undefined, not checked
        const boxes = [...sql!.matchAll(/ST_MakeEnvelope\(([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+),4326\)/g)].map((m) => m.slice(1, 5).map(Number) as [number, number, number, number])
        queries.push(boxes)
        const inside = points.filter(([lon, lat]) => boxes.some(([minlon, minlat, maxlon, maxlat]) => minlon <= lon && lon <= maxlon && minlat <= lat && lat <= maxlat))
        return { status: 200, text: JSON.stringify({ result: inside.slice(0, RESTRICTIONS_LIMIT).map(([, , id]) => ({ osm_id: id })) }) }
    }
    // TODO(ts-migration): cast to unknown as OpenStreetMap, not checked
    const postpass = new Postpass(makeRequest(transport), null as unknown as OpenStreetMap)
    postpass.setUrl(POSTPASS_URL)

    const ids = await postpass._restrictionIds(BBS)
    assert.equal(ids.size, 1400)
    // the whole box, then its west and its east half
    assert.equal(queries.length, 3)
})
