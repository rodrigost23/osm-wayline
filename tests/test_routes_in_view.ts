// Finding the routes in a part of the map, to open one without knowing its
// id: from Overpass (the made-up map of support/world.ts) and from Postpass.
import assert from "node:assert/strict"
import { test } from "node:test"
import { ROUTES_IN_BOX_MAX_SIDE } from "../src/engine/config.ts"
import { createEngine } from "../src/engine/engine.ts"
import { buildRoutesInBoxQuery } from "../src/engine/overpass.ts"
import { ROUTES_LIMIT, buildRouteMastersSql, buildRoutesInBoxSql } from "../src/engine/postpass.ts"
import { checkedBox, summarizeRoutes } from "../src/engine/routesInBox.ts"
import type { Transport } from "../src/engine/net.ts"
import type { Tags } from "../src/engine/tags.ts"
import { ROAD, ROUTE_TAGS, makeWorld } from "./support/world.ts"
import type { WorldMap } from "./support/world.ts"

// Two streets a long way apart: Bus 1 runs both ways on the western one, the
// tram and an old-style bus route on the eastern one.
const PTV2 = { type: "route", "public_transport:version": "2" }
const town = (): WorldMap => ({
    nodes: { 1: [47.6, -122.34], 2: [47.6, -122.33], 3: [47.6, -122.2], 4: [47.6, -122.19] },
    ways: { 10: { nodes: [1, 2], tags: ROAD }, 20: { nodes: [3, 4], tags: { ...ROAD, railway: "tram" } } },
    relations: {
        1: { tags: { ...ROUTE_TAGS, name: " Bus 1: A => B ", from: "A", to: "B", colour: " #8C4799 ", network: "Metro", operator: "City" }, members: [["way", 10, ""]] },
        2: { tags: { ...ROUTE_TAGS, name: "Bus 1: B => A", from: "B", to: "A" }, members: [["way", 10, ""]] },
        3: { tags: { ...PTV2, route: "tram", ref: "T" }, members: [["way", 20, ""]] },
        // cannot be edited: not PTv2, a ferry, and a relation that is no route
        4: { tags: { type: "route", route: "bus", ref: "old" }, members: [["way", 20, ""]] },
        5: { tags: { ...PTV2, route: "ferry", ref: "F" }, members: [["way", 20, ""]] },
        6: { tags: { type: "multipolygon", "public_transport:version": "2" }, members: [["way", 20, ""]] },
        7: { tags: { ...PTV2, type: "disused:route", "disused:route": "trolleybus", ref: "7" }, members: [["way", 20, ""]] },
        // the master of Bus 1, with a variant that is somewhere else
        50: { tags: { type: "route_master", route_master: "bus", ref: "1", name: "Bus 1", colour: "#00814F", network: "Metro" }, members: [["relation", 2, ""], ["relation", 99, ""], ["relation", 1, ""]] },
        51: { tags: { type: "route_master", route_master: "bus", ref: "X" }, members: [["relation", 98, ""]] },
    },
})

const WEST = { minlat: 47.59, minlon: -122.35, maxlat: 47.61, maxlon: -122.32 }
const EAST = { minlat: 47.59, minlon: -122.21, maxlat: 47.61, maxlon: -122.18 }

const overpassEngine = (definition = town()) => {
    const world = makeWorld(definition)
    return { engine: createEngine({ transport: world.transport }), world }
}

test("the routes in a box are listed with what tells them apart, under their route master", async () => {
    const { engine } = overpassEngine()
    const result = await engine.call("routes_in_view", { bounds: WEST })

    assert.deepEqual(result, {
        routes: [
            { id: 1, ref: "1", name: "Bus 1: A => B", from: "A", to: "B", colour: "#8C4799", vehicle: "bus", network: "Metro", operator: "City", masterId: 50 },
            { id: 2, ref: "1", name: "Bus 1: B => A", from: "B", to: "A", colour: "", vehicle: "bus", network: "", operator: "", masterId: 50 },
        ],
        // the master's own order; its variant outside the box is not listed
        masters: [{ id: 50, ref: "1", name: "Bus 1", colour: "#00814F", network: "Metro", routeIds: [2, 1] }],
        truncated: false,
        dataSource: "Overpass",
    })
})

test("only routes that can be edited are listed", async () => {
    const { engine } = overpassEngine()
    const result = await engine.call("routes_in_view", { bounds: EAST })

    assert.deepEqual(
        result.routes.map((route) => [route.id, route.vehicle, route.masterId]),
        [
            [3, "tram", null],
            [7, "trolleybus", null],
        ],
    )
    assert.deepEqual(result.masters, [])
})

test("a box without routes gives empty lists", async () => {
    const { engine } = overpassEngine()
    const result = await engine.call("routes_in_view", { bounds: { minlat: 10, minlon: 10, maxlat: 10.1, maxlon: 10.1 } })
    assert.deepEqual([result.routes, result.masters, result.truncated], [[], [], false])
})

test("one Overpass query asks for the routes and their masters", async () => {
    const { engine, world } = overpassEngine()
    await engine.call("routes_in_view", { bounds: WEST })

    assert.equal(world.requests.length, 1)
    assert.equal(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        new URLSearchParams(world.requests[0]!.body!).get("data"),
        '[out:json][timeout:60];rel["public_transport:version"="2"][type~"^(disused:|was:)?route$"](47.590000,-122.350000,47.610000,-122.320000)->.r;.r out tags qt;rel(br.r)[type=route_master];out body qt;',
    )
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(buildRoutesInBoxQuery(WEST, 60), new URLSearchParams(world.requests[0]!.body!).get("data"))
})

test("a box that is too large is refused before anything is asked", async () => {
    const { engine, world } = overpassEngine()
    const side = ROUTES_IN_BOX_MAX_SIDE

    for (const bounds of [
        { minlat: 47, minlon: -122, maxlat: 47 + side * 1.01, maxlon: -121.99 },
        { minlat: 47, minlon: -122, maxlat: 47.01, maxlon: -122 + side * 1.01 },
    ]) {
        const { ok, error } = await engine.dispatch("routes_in_view", { bounds })
        assert.equal(ok, false)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.deepEqual([error!.status, error!.code], [400, "area_too_large"])
    }
    assert.equal(world.requests.length, 0)

    // exactly the limit is searched
    assert.equal((await engine.dispatch("routes_in_view", { bounds: { minlat: 47, minlon: -122, maxlat: 47 + side, maxlon: -122 + side } })).ok, true)
})

test("a box that is not one is a bad request", async () => {
    const { engine, world } = overpassEngine()

    for (const bounds of [
        undefined,
        {},
        { ...WEST, maxlon: "east" },
        { ...WEST, minlat: null, maxlat: Number.NaN },
        { ...WEST, minlat: WEST.maxlat, maxlat: WEST.minlat },
        { ...WEST, minlon: WEST.maxlon },
        { minlat: 89.95, minlon: 0, maxlat: 90.05, maxlon: 0.1 },
        { minlat: 0, minlon: 179.95, maxlat: 0.1, maxlon: 180.05 },
    ]) {
        const { ok, error } = await engine.dispatch("routes_in_view", { bounds })
        assert.equal(ok, false, JSON.stringify(bounds))
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.equal(error!.status, 400, JSON.stringify(bounds))
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.equal(error!.code, undefined, JSON.stringify(bounds))
    }
    assert.equal(world.requests.length, 0)

    // numbers as text are numbers
    assert.deepEqual(checkedBox({ minlat: "47.59", minlon: "-122.35", maxlat: "47.61", maxlon: "-122.32" }), WEST)
})

test("a route in two masters is listed under the one with the lower id, and a master's doubled member once", () => {
    const route = (id: number) => ({ id, tags: { ...ROUTE_TAGS } })
    const result = summarizeRoutes(
        [route(3), route(1), route(2)],
        [
            { id: 60, tags: { type: "route_master", ref: "late" }, routeIds: [1, 2] },
            { id: 50, tags: { type: "route_master", ref: "early" }, routeIds: [1, 1, 7] },
            { id: 70, tags: { type: "route_master" }, routeIds: [1] },
        ],
    )

    assert.deepEqual(
        result.routes.map((r) => [r.id, r.masterId]),
        [
            [1, 50],
            [2, 60],
            [3, null],
        ],
    )
    assert.deepEqual(result.masters, [
        { id: 50, ref: "early", name: "", colour: "", network: "", routeIds: [1] },
        { id: 60, ref: "late", name: "", colour: "", network: "", routeIds: [2] },
    ])
})

test("tags that are not text are left out", () => {
    // tags as JSON can give them
    // TODO(ts-migration): cast to unknown as Tags, not checked
    const { routes } = summarizeRoutes([{ id: 1, tags: { ...ROUTE_TAGS, ref: 5, name: null, from: ["a"] } as unknown as Tags }], [])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([routes[0]!.ref, routes[0]!.name, routes[0]!.from, routes[0]!.vehicle], ["", "", "", "bus"])
})

// --- Postpass ---

const POSTPASS = "https://pp.example/api/interpreter"

// rows: what the routes query answers; masterRows: what the masters query does
const postpassEngine = async (rows: object[], masterRows: object[] = []) => {
    const queries: string[] = []
    const transport: Transport = async (_method, url, body) => {
        if (url !== POSTPASS) throw new Error("unexpected request to a server other than Postpass")
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const sql = new URLSearchParams(body!).get("data")!
        queries.push(sql)
        const result = sql.includes("route_master") ? masterRows : rows
        return { status: 200, text: JSON.stringify({ postpass_properties: { timestamp: "2026-01-01T00:00:00Z" }, result }) }
    }
    const engine = createEngine({ transport })
    await engine.call("configure", { usePostpass: true, postpassUrl: POSTPASS })
    return { engine, queries }
}

test("Postpass finds the routes through their ways, then their masters", async () => {
    const { engine, queries } = await postpassEngine(
        [
            { id: 2, tags: { ...ROUTE_TAGS, from: "B" } },
            { id: 1, tags: { ...ROUTE_TAGS, from: "A" } },
            // the index is wider than what can be edited
            { id: 5, tags: { ...PTV2, route: "ferry" } },
        ],
        [{ id: 50, tags: { type: "route_master", ref: "1", name: "Bus 1" }, routes: [1, 2, 99] }],
    )
    const result = await engine.call("routes_in_view", { bounds: WEST })

    assert.equal(result.dataSource, "Postpass")
    assert.equal(result.truncated, false)
    assert.deepEqual(
        result.routes.map((r) => [r.id, r.from, r.masterId]),
        [
            [1, "A", 50],
            [2, "B", 50],
        ],
    )
    assert.deepEqual(result.masters, [{ id: 50, ref: "1", name: "Bus 1", colour: "", network: "", routeIds: [1, 2] }])

    assert.deepEqual(queries, [buildRoutesInBoxSql(WEST), buildRouteMastersSql([2, 1, 5])])
})

test("the Postpass queries", () => {
    assert.equal(
        buildRoutesInBoxSql(WEST),
        "WITH w AS (SELECT osm_id FROM postpass_line WHERE osm_type='W' AND (tags ? 'highway' OR tags @> '{\"railway\":\"tram\"}')" +
            " AND (ST_Intersects(geom,ST_MakeEnvelope(-122.3500000,47.5900000,-122.3200000,47.6100000,4326)))) " +
            "SELECT id, tags FROM planet_osm_rels WHERE planet_osm_member_ids(members,'W'::character(1)) && (SELECT array_agg(osm_id) FROM w)" +
            " AND tags @> '{\"public_transport:version\":\"2\"}' AND tags->>'type' IN ('route','disused:route','was:route') LIMIT 1000",
    )
    assert.equal(
        buildRouteMastersSql([7, 8]),
        "SELECT id, tags, planet_osm_member_ids(members,'R'::character(1)) AS routes FROM planet_osm_rels" +
            " WHERE planet_osm_member_ids(members,'R'::character(1)) && ARRAY[7,8]::bigint[] AND tags @> '{\"type\":\"route_master\"}' LIMIT 1000",
    )
})

test("Postpass does not ask for masters when there are no routes", async () => {
    const { engine, queries } = await postpassEngine([])
    const result = await engine.call("routes_in_view", { bounds: WEST })

    assert.deepEqual([result.routes, result.masters], [[], []])
    assert.equal(queries.length, 1)
})

test("as many routes as Postpass returns at most means there may be more", async () => {
    const rows = Array.from({ length: ROUTES_LIMIT }, (_, i) => ({ id: i + 1, tags: { ...ROUTE_TAGS } }))
    const { engine } = await postpassEngine(rows)

    assert.equal((await engine.call("routes_in_view", { bounds: WEST })).truncated, true)
})
