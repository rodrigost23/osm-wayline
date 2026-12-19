// A tram route runs on tram track and on light rail track, which trams share
// in places (a bridge, a tunnel, a trunk line): both are downloaded and driven
// on. Other track is not, and a member on it is kept as it is.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngine } from "../src/engine/engine.ts"
import { TRAM_TRACK, buildQuery } from "../src/engine/overpass.ts"
import { buildRoadsSql } from "../src/engine/postpass.ts"
import { getRouteType } from "../src/engine/tags.ts"
import type { Tags } from "../src/engine/tags.ts"
import { calcInput } from "./support/calcInput.ts"
import { ROUTE_TAGS, SOURCES, at, codes, makeWorld, memberList, wayIds } from "./support/world.ts"
import type { SourceSettings, WorldMap } from "./support/world.ts"

// A line running east: tram track (way 10), light rail track (11), tram track
// again (12), with a stop on each; the one on the light rail track is tagged
// as light rail stops are. A light rail branch goes north from node 4 (13),
// and the line goes on east as heavy rail (14).
//
//                   7
//                   |
//   1 - 8 - 2 - 3 - 4 - 9 - 5 - 6
const STOP = (name: string): Tags => ({ public_transport: "stop_position", railway: "tram_stop", name })
const TRAM_TAGS = { ...ROUTE_TAGS, route: "tram", name: "Tram 1" }

const line = ({ members = [], route = TRAM_TAGS }: { members?: [string, number, string][]; route?: Tags } = {}): WorldMap => ({
    nodes: { 1: at(0), 8: at(1), 2: at(2), 3: at(3), 4: at(4), 9: at(5), 5: at(6), 6: at(7), 7: at(4, 1) },
    nodeTags: { 8: STOP("West"), 3: { public_transport: "stop_position", railway: "stop", light_rail: "yes", name: "Bridge" }, 9: STOP("East") },
    ways: {
        10: { nodes: [1, 8, 2], tags: { railway: "tram" } },
        11: { nodes: [2, 3, 4], tags: { railway: "light_rail" } },
        12: { nodes: [4, 9, 5], tags: { railway: "tram" } },
        13: { nodes: [4, 7], tags: { railway: "light_rail" } },
        14: { nodes: [5, 6], tags: { railway: "rail" } },
    },
    relations: {
        1: {
            tags: route,
            members: [["node", 8, "stop_entry_only"], ["node", 3, "stop"], ["node", 9, "stop_exit_only"], ["way", 10, ""], ["way", 11, ""], ["way", 12, ""], ...members],
        },
    },
})

const load = async (definition: WorldMap, settings: SourceSettings) => {
    const world = makeWorld(definition)
    const engine = createEngine({ transport: world.transport })
    await engine.call("configure", { overpassUrls: ["https://overpass.example/api/interpreter"], ...settings })
    const query = await engine.call("query", { relationId: 1 })
    return { world, engine, query }
}


for (const [source, settings] of SOURCES) {
    test(`a tram route drives over light rail track, and is unchanged when it is not edited (${source})`, async () => {
        const { engine, query } = await load(line(), settings)

        // the light rail track is loaded like the tram track: the route's
        // own, and the branch the route does not use
        assert.deepEqual(Object.keys(query.ways).sort(), ["10", "11", "12", "13"])
        assert.deepEqual(
            Object.values(query.ways)
                .filter((way) => way.member)
                .map((way) => way.id)
                .sort(),
            ["10", "11", "12"],
        )

        const route = await engine.call("calc_route", calcInput(1, query))
        assert.deepEqual(wayIds(route), ["10", "11", "12"])
        assert.deepEqual(memberList(route), ["node/8:stop_entry_only", "node/3:stop", "node/9:stop_exit_only", "way/10:", "way/11:", "way/12:"])
        assert.deepEqual(codes(route), ["unchanged"])
    })

    test(`the light rail track of a tram route can be taken off it, and a light rail branch driven on (${source})`, async () => {
        const { engine, query } = await load(line(), settings)

        // off the route: the path ends where the tram track ends, and the
        // light rail way is removed, as it is loaded
        const without = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["11", "12"]), stopWay: "10" }))
        assert.deepEqual(wayIds(without), ["10"])
        assert.ok(!memberList(without).includes("way/11:"))
        assert.ok(!codes(without).includes("members_not_loaded"))

        // the branch can be driven on as well
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        query.ways["13"]!.member = true
        const branch = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["12"]), stopWay: "13" }))
        assert.deepEqual(wayIds(branch), ["10", "11", "13"])
    })

    test(`other track is not loaded for a tram route: a member on it is kept, and said to be (${source})`, async () => {
        const { engine, query } = await load(line({ members: [["way", 14, ""]] }), settings)
        assert.ok(!("14" in query.ways))

        const route = await engine.call("calc_route", calcInput(1, query))
        assert.deepEqual(wayIds(route), ["10", "11", "12"])
        assert.equal(memberList(route).at(-1), "way/14:")
        const hidden = route.warnings.find((w) => w.code === "members_not_loaded")
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.deepEqual(hidden!.extra, ["way/14"])
    })
}

test("a light rail route is still not one this editor edits", () => {
    assert.equal(getRouteType(TRAM_TAGS), "tram")
    assert.equal(getRouteType({ ...ROUTE_TAGS, route: "light_rail" }), null)
})

test("a bus route does not load track", async () => {
    const definition = line({ route: ROUTE_TAGS })
    definition.ways[20] = { nodes: [1, 8, 2], tags: { highway: "residential" } }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.relations[1]!.members = [["way", 20, ""]]
    for (const [, settings] of SOURCES) {
        const { query } = await load(definition, settings)
        assert.deepEqual(Object.keys(query.ways), ["20"])
    }
})

test("the downloads for a tram route ask for tram and light rail track, and for no other", () => {
    assert.deepEqual(TRAM_TRACK, ["tram", "light_rail"])

    const bb = { minlat: 47.6, minlon: -122.4, maxlat: 47.7, maxlon: -122.3 }
    const query = buildQuery([bb], [bb], 60, "tram")
    assert.ok(query.includes('(way[railway~"^(tram|light_rail)$"](47.600000,-122.400000,47.700000,-122.300000););'), query)
    assert.ok(!buildQuery([bb], [bb], 60, "bus").includes("railway"))

    const sql = buildRoadsSql([bb], "tram")
    assert.ok(sql.includes(`AND (tags @> '{"railway":"tram"}' OR tags @> '{"railway":"light_rail"}') AND (ST_Intersects(`), sql)
    assert.ok(!buildRoadsSql([bb], "bus").includes("railway"))
})
