// Driveways, parking aisles, alleys and emergency access roads, and the
// relation's own ways that the road filter would leave out
// (https://github.com/watmildon/humPTy-osm/issues/67): service roads of every
// kind are roads, and a way of the route is loaded whatever its access tags.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngine } from "../static/js/engine/engine.js"
import { isRoutable, isRoutableMember } from "../static/js/engine/overpass.js"
import { calcInput } from "./parity/scenarios.mjs"
import { POSTPASS_URL, ROUTE_TAGS, makeWorld } from "./support/world.mjs"

// A street of ways 10, 11 and 12, all members, east along nodes 1-6, with two
// ways that are not members from its end: 30 to node 7, 31 to node 8.
//
//                       7   8
//                        \ /
//   1 - 2 - 3 - 4 - 5 - 6
const LAT = 47.605
const LON = -122.335
const STEP = 0.0012
const at = (east, north = 0) => [LAT + north * STEP, LON + east * STEP]

const NODES = { 1: at(0), 2: at(1), 3: at(2), 4: at(3), 5: at(4), 6: at(5), 7: at(4.5, 1), 8: at(5.5, 1), 101: at(1, -0.1), 103: at(4, -0.1) }
const PLATFORM = (name) => ({ highway: "bus_stop", public_transport: "platform", name })
const ROAD = { highway: "residential" }

const street = ({ way11 = ROAD, way30 = ROAD, way31 = ROAD } = {}) => ({
    nodes: NODES,
    nodeTags: { 101: PLATFORM("First"), 103: PLATFORM("Last") },
    ways: {
        10: { nodes: [1, 2, 3], tags: ROAD },
        11: { nodes: [3, 4], tags: way11 },
        12: { nodes: [4, 5, 6], tags: ROAD },
        30: { nodes: [6, 7], tags: way30 },
        31: { nodes: [6, 8], tags: way31 },
    },
    relations: {
        1: {
            tags: ROUTE_TAGS,
            members: [
                ["node", 101, "platform"],
                ["node", 103, "platform"],
                ["way", 10, ""],
                ["way", 11, ""],
                ["way", 12, ""],
            ],
        },
    },
})

const SOURCES = [
    ["Overpass", {}],
    ["Postpass", { usePostpass: true, postpassUrl: POSTPASS_URL }],
]

const load = async (definition, settings) => {
    const engine = createEngine({ transport: makeWorld(definition).transport })
    await engine.call("configure", { overpassUrls: ["https://overpass.example/api/interpreter"], ...settings })
    return { engine, query: await engine.call("query", { relationId: 1 }) }
}

const routeWays = (route) => route.ways.map((routeWay) => routeWay.way.id)
const codes = (route) => route.warnings.map((w) => w.code)

const MEMBER_CASES = [
    ["a driveway", { highway: "service", service: "driveway" }],
    ["a parking aisle", { highway: "service", service: "parking_aisle" }],
    ["a road closed to traffic", { highway: "residential", access: "private" }],
    ["a road closed to buses", { highway: "service", bus: "no" }],
    ["a pedestrian street without a bus tag", { highway: "pedestrian" }],
]

for (const [source, settings] of SOURCES) {
    for (const [what, tags] of MEMBER_CASES)
        test(`${source}: a way of the route that is ${what} is loaded, and the route goes along it`, async () => {
            const { engine, query } = await load(street({ way11: tags }), settings)
            assert.equal(query.ways["11"]?.member, true)

            const route = await engine.call("calc_route", calcInput(1, query))
            assert.deepEqual(routeWays(route), ["10", "11", "12"])
            assert.ok(!codes(route).includes("members_not_loaded"), codes(route).join())
            assert.ok(!codes(route).includes("ways_not_used"), codes(route).join())
        })

    test(`${source}: a way of the route is loaded again when the map data is refreshed`, async () => {
        const { engine, query } = await load(street({ way11: { highway: "service", service: "driveway", access: "private" } }), settings)
        const again = await engine.call("query", { relationId: 1, downloadHistory: query.downloadHistory, downloadTargets: [], reload: true })
        assert.ok(again.ways["11"], "still there")
    })

    test(`${source}: driveways and parking aisles that are not on the route are roads to choose from, unless they are closed`, async () => {
        const { query } = await load(
            street({ way30: { highway: "service", service: "parking_aisle" }, way31: { highway: "service", service: "driveway", access: "private" } }),
            settings,
        )
        assert.equal(query.ways["30"]?.member, false)
        assert.equal(query.ways["31"], undefined)
    })

    test(`${source}: a footpath of the route is still not loaded`, async () => {
        const { query } = await load(street({ way11: { highway: "footway" } }), settings)
        assert.equal(query.ways["11"], undefined)
    })
}

test("service roads are roads; the route's ways need only be roads", () => {
    for (const service of ["driveway", "parking_aisle", "alley", "emergency_access"]) assert.equal(isRoutable({ highway: "service", service }, "bus"), true, service)
    assert.equal(isRoutable({ highway: "service", service: "driveway", access: "private" }, "bus"), false)

    assert.equal(isRoutableMember({ highway: "service", access: "no" }, "bus"), true)
    assert.equal(isRoutableMember({ highway: "pedestrian" }, "bus"), true)
    for (const tags of [{ highway: "footway" }, { highway: "platform" }, { highway: "service", area: "yes" }, {}])
        assert.equal(isRoutableMember(tags, "bus"), false, JSON.stringify(tags))
})
