// The Postpass download mode with a fake network: Postpass is only asked for
// ids, the objects come from the OpenStreetMap API and are filtered again on
// their current tags.
import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { createEngine } from "../src/engine/engine.ts"
import type { Engine, MethodResult } from "../src/engine/engine.ts"
import type { OpenStreetMap } from "../src/engine/openstreetmap.ts"
import { isRoutable } from "../src/engine/overpass.ts"
import { makeRequest } from "../src/engine/net.ts"
import { Postpass, STOP_AREA_BOXES, STOP_AREA_LIMIT, buildRoadsSql, buildStopAreasSql, buildStopsSql } from "../src/engine/postpass.ts"
import { ROUTE_TAGS } from "./support/world.ts"

const OSM = "https://api.openstreetmap.org/api"
const POSTPASS = "https://pp.example/api/interpreter"
const TIMESTAMP = "2026-01-01T00:00:00Z"

const RELATIONS = {
    1: { type: "relation", id: 1, members: [{ type: "way", ref: 10, role: "" }], tags: ROUTE_TAGS },
    // stop area: gives its name to an untagged platform node
    50: {
        type: "relation",
        id: 50,
        members: [
            { type: "node", ref: 203, role: "platform" },
            { type: "node", ref: 201, role: "stop" },
        ],
        tags: { type: "public_transport", public_transport: "stop_area", name: "Area Stop" },
    },
    // no longer a stop area
    51: { type: "relation", id: 51, members: [{ type: "node", ref: 204, role: "platform" }], tags: { type: "site", name: "Former Stop Area" } },
}
const WAYS = {
    10: { type: "way", id: 10, nodes: [100, 101, 102], tags: { highway: "residential" } },
    11: { type: "way", id: 11, nodes: [102, 103], tags: { highway: "tertiary" } },
    // was a road when Postpass saw it, is a footpath now
    12: { type: "way", id: 12, nodes: [103, 104], tags: { highway: "footway" } },
    // deleted since
    13: { type: "way", id: 13, visible: false },
    // platform mapped as a way
    20: { type: "way", id: 20, nodes: [300, 301], tags: { highway: "platform", public_transport: "platform", ref: "P20" } },
}
const NODES = {
    100: { lat: 47.6001, lon: -122.3301 },
    101: { lat: 47.6002, lon: -122.3302 },
    102: { lat: 47.6003, lon: -122.3303, tags: { highway: "turning_circle" } },
    103: { lat: 47.6004, lon: -122.3304 },
    104: { lat: 47.6005, lon: -122.3305 },
    200: { lat: 47.6002, lon: -122.3303, tags: { highway: "bus_stop", public_transport: "platform", name: "First Stop" } },
    201: { lat: 47.6003, lon: -122.3304, tags: { public_transport: "stop_position", name: "Second Stop" } },
    // without a name: shown all the same (https://github.com/watmildon/humPTy-osm/issues/20)
    202: { lat: 47.6004, lon: -122.3305, tags: { highway: "bus_stop", public_transport: "platform" } },
    203: { lat: 47.6003, lon: -122.3302 },
    204: { lat: 47.6001, lon: -122.3302 },
    300: { lat: 47.6001, lon: -122.33 },
    301: { lat: 47.6003, lon: -122.3304 },
}
const PARENTS_XML =
    '<osm version="0.6">' +
    '<relation id="1" visible="true" version="3" changeset="5" timestamp="2026-01-01T00:00:00Z" user="u" uid="7">' +
    '<member type="way" ref="9" role=""/><member type="way" ref="10" role=""/><member type="node" ref="200" role=""/>' +
    '<tag k="type" v="route"/></relation>' +
    '<relation id="2" visible="true" version="1" changeset="5" timestamp="2026-01-01T00:00:00Z" user="u" uid="7">' +
    '<member type="way" ref="10" role=""/></relation>' +
    "</osm>"
// a restriction: its to way is not next to way 30 in the member list
const RESTRICTION_PARENTS_XML =
    '<osm version="0.6">' +
    '<relation id="60" visible="true" version="1" changeset="5" timestamp="2026-01-01T00:00:00Z" user="u" uid="7">' +
    '<member type="way" ref="30" role="from"/><member type="node" ref="31" role="via"/><member type="way" ref="32" role="to"/>' +
    '<tag k="type" v="restriction"/><tag k="restriction" v="no_left_turn"/></relation>' +
    "</osm>"
const NEIGHBOUR_XML = '<osm version="0.6"><way id="9" visible="true" version="1"><nd ref="99"/><nd ref="100"/></way></osm>'

let requests: { method: string; url: string; body: string | null; headers: Record<string, string> }[]
let postpassResponse: { status: number; text: string } | "unreachable" | null
let unknownWayIds: Set<number>
let engine: Engine

const transport = async (method: string, url: string, body: string | null, headers: Record<string, string>) => {
    requests.push({ method, url, body, headers })

    if (url === POSTPASS) {
        if (postpassResponse === "unreachable") throw new TypeError(`cannot connect to ${url}`)
        if (postpassResponse !== null) return postpassResponse
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const sql = new URLSearchParams(body!).get("data")!
        let rows
        if (sql.includes("planet_osm_rels")) rows = [{ osm_id: 50 }, { osm_id: 51 }]
        else if (sql.includes("postpass_line")) rows = [10, 11, 12, 13].map((i) => ({ osm_id: i }))
        else rows = [...[200, 201, 202].map((i) => ({ osm_type: "N", osm_id: i })), { osm_type: "W", osm_id: 20 }]
        return { status: 200, text: JSON.stringify({ postpass_properties: { timestamp: TIMESTAMP }, result: rows }) }
    }

    if (!url.startsWith(OSM)) throw new Error("unexpected request to a server other than Postpass and OpenStreetMap")

    const parsed = new URL(url)
    const path = parsed.pathname.replace(/^\/api/, "")

    if (path === "/0.6/relation/1/full.json") {
        // TODO(ts-migration): cast to keyof typeof NODES, not checked
        const nodes = WAYS[10].nodes.map((i) => ({ type: "node", id: i, ...NODES[i as keyof typeof NODES] }))
        return { status: 200, text: JSON.stringify({ elements: [...nodes, WAYS[10], RELATIONS[1]] }) }
    }
    if (path === "/0.6/way/10/relations") return { status: 200, text: PARENTS_XML }
    if (path === "/0.6/way/30/relations") return { status: 200, text: RESTRICTION_PARENTS_XML }
    if (path === "/0.6/ways") return { status: 200, text: NEIGHBOUR_XML }
    for (const [kind, known] of [
        ["relations", RELATIONS],
        ["ways", WAYS],
        ["nodes", NODES],
    // TODO(ts-migration): cast to [string, Record<number, object>][], not checked
    ] as [string, Record<number, object>][]) {
        if (path !== `/0.6/${kind}.json`) continue
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const ids = parsed.searchParams.get(kind)!.split(",").map(Number)
        if (ids.some((i) => !(i in known) || (kind === "ways" && unknownWayIds.has(i)))) return { status: 404, text: "" }
        return { status: 200, text: JSON.stringify({ elements: ids.map((i) => ({ type: kind.slice(0, -1), id: i, ...known[i] })) }) }
    }
    return { status: 404, text: "Not found" }
}

const postpassRequests = () => requests.filter((r) => r.url === POSTPASS)

const stopsOf = (result: MethodResult<"query">) => result.busStops.flatMap((c) => [c.platform, c.stop]).filter(Boolean)

beforeEach(async () => {
    requests = []
    postpassResponse = null
    unknownWayIds = new Set()
    engine = createEngine({ transport })
    await engine.call("configure", {
        overpassUrls: ["https://overpass.example/api/interpreter"],
        usePostpass: true,
        postpassUrl: POSTPASS,
        website: "W",
    })
})

test("a query downloads the current objects", async () => {
    const result = await engine.call("query", { relationId: 1 })

    assert.equal(result.dataSource, "Postpass")
    assert.equal(result.overpassTimestamp, TIMESTAMP)

    // 12 is no longer a road and 13 was deleted
    assert.deepEqual(Object.keys(result.ways).sort(), ["10", "11"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(result.ways["10"]!.member, true)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(result.ways["11"]!.member, false)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(result.ways["10"]!.latLngs[0], [47.6001, -122.3301])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(result.ways["10"]!.connectedTo, ["11"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(result.ways["10"]!.turn_in_place_end, true)

    // 202 has no name; 203 gets its name and kind from the stop area; 204's relation is not a stop area now
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const stops = new Map(stopsOf(result).map((stop) => [`${stop!.type}/${stop!.id}`, stop]))
    assert.deepEqual([...stops.keys()].sort(), ["node/200", "node/201", "node/202", "node/203", "way/20"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(stops.get("node/203")!.name, "Area Stop")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(stops.get("node/203")!.public_transport, "platform")
    // a way is placed at the center of its bounding box
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(stops.get("way/20")!.latLng, [47.6002, -122.3302])
})

test("Postpass is only asked for ids", async () => {
    await engine.call("query", { relationId: 1 })
    const sent = postpassRequests()
    // roads, stops, stop areas, turn restrictions
    assert.equal(sent.length, 4)
    for (const { body, headers } of sent) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const form = new URLSearchParams(body!)
        assert.equal(form.get("options[geojson]"), "false")
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.match(form.get("data")!, /^(WITH c AS \()?SELECT (osm_type, )?osm_id FROM /)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.ok(!form.get("data")!.split(" FROM ")[0]!.includes("geom,"))
        // anything but a plain form post would need a preflight request, which the server does not answer
        assert.deepEqual(Object.keys(headers), ["Content-Type"])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.ok(headers["Content-Type"]!.startsWith("application/x-www-form-urlencoded"))
    }
})

test("an unknown id does not fail the download", async () => {
    unknownWayIds = new Set([13])
    const result = await engine.call("query", { relationId: 1 })
    assert.deepEqual(Object.keys(result.ways).sort(), ["10", "11"])
})

test("downloaded cells are reused when more are added", async () => {
    const first = await engine.call("query", { relationId: 1 })
    const before = postpassRequests().length
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const cell = first.downloadHistory.history[0]![0]!
    const merged = await engine.call("query", {
        relationId: 1,
        downloadHistory: first.downloadHistory,
        downloadTargets: [{ x: cell.x + 5, y: cell.y }],
    })
    assert.equal(merged.fetchMerge, true)
    assert.equal(merged.downloadHistory.history.length, 2)
    // four queries for the new cell, none for the cells downloaded before
    assert.equal(postpassRequests().length, before + 4)
})

test("switching back to Overpass", async () => {
    await engine.call("configure", { overpassUrls: ["https://overpass.example/api/interpreter"], usePostpass: false })
    const result = await engine.dispatch("query", { relationId: 1 })
    // the fake network refuses anything that is not Postpass or OpenStreetMap
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(result.error!.status, 0)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(result.error!.detail.includes("Could not reach Overpass"))
    assert.deepEqual(postpassRequests(), [])
})

test("errors are explained without URLs", async () => {
    const cases = [
        [{ status: 400, text: "pq: boom\npq: boom" }, 400, "rejected the query (400). pq: boom. Try again"],
        [{ status: 503, text: "<html>busy</html>" }, 503, "overloaded or unavailable (503)"],
        [{ status: 200, text: "<html>not json</html>" }, 502, "overloaded or unavailable (502)"],
        [{ status: 200, text: '{"error":"no result"}' }, 502, "overloaded or unavailable (502)"],
        ["unreachable", 0, "Could not reach Postpass"],
    // TODO(ts-migration): cast to [{ status: number; text: string } | "unreachable", number, string][], not checked
    ] as [{ status: number; text: string } | "unreachable", number, string][]
    for (const [response, status, expected] of cases) {
        engine.clearCaches()
        postpassResponse = response
        const { error } = await engine.dispatch("query", { relationId: 1 })
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.equal(error!.status, status)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.ok(error!.detail.includes(expected), error!.detail)
        // which error it is: the page adds how to turn Postpass off
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.match(error!.code!, /^postpass_(rejected|unavailable|unreachable)$/)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.ok(!error!.detail.includes("Settings"), error!.detail)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.ok(!error!.detail.includes("example"), error!.detail)
    }
})

test("an invalid Postpass URL is rejected", async () => {
    const result = await engine.dispatch("configure", { usePostpass: true, postpassUrl: "ftp://pp.example/api" })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(result.error!.status, 400)
})

test("parents come from OpenStreetMap", async () => {
    requests = []
    const parents = await engine.source().queryParents([10])

    // relation 2 has a single member: splitting the way would leave it with only the first piece
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        parents.relations.get(10)!.map((r) => r["@id"]),
        [1, 2],
    )
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const relation = parents.relations.get(10)![0]!
    assert.equal(relation["@version"], 3)
    assert.ok(!("@visible" in relation))
    assert.deepEqual(relation.member[1], { "@type": "way", "@ref": 10, "@role": "" })
    // only the way next to it in the relation is needed
    assert.deepEqual([...parents.ways.keys()], [9])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(parents.ways.get(9)!.nd, [{ "@ref": 99 }, { "@ref": 100 }])

    assert.deepEqual(
        requests.map((r) => r.url.slice(OSM.length)),
        ["/0.6/way/10/relations", "/0.6/ways?ways=9"],
    )
})

test("parents: every way of a restriction is fetched, to check it", async () => {
    requests = []
    const parents = await engine.source().queryParents([30])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        parents.relations.get(30)!.map((r) => r["@id"]),
        [60],
    )
    assert.deepEqual(
        requests.map((r) => r.url.slice(OSM.length)),
        // the split way too: what is kept for way 30 must do also when other ways are split with it
        ["/0.6/way/30/relations", "/0.6/ways?ways=30%2C32"],
    )
})

test("parents are kept for each way: ways asked for before are not downloaded again", async () => {
    await engine.source().queryParents([30])
    requests = []
    const parents = await engine.source().queryParents([10, 30])
    assert.deepEqual(
        requests.map((r) => r.url.slice(OSM.length)),
        ["/0.6/way/10/relations", "/0.6/ways?ways=9"],
    )
    assert.deepEqual([...parents.relations.keys()], [10, 30])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        parents.relations.get(30)!.map((r) => r["@id"]),
        [60],
    )
    // the ways of both: the fake server answers every request for ways with way 9
    assert.ok(parents.ways.has(9))
})

const BBS = [{ minlat: 47.6, minlon: -122.34, maxlat: 47.61, maxlon: -122.33 }]

test("the road filter asks for the route's own ways in the area as well, for buses", () => {
    const sql = buildRoadsSql(BBS, "bus", new Set([12, 3]))
    assert.ok(sql.includes(" OR osm_id IN (3,12))"), sql)
    assert.ok(sql.includes("ST_Intersects"), sql)
    assert.ok(!buildRoadsSql(BBS, "bus").includes("osm_id IN"))
    assert.ok(!buildRoadsSql(BBS, "tram", new Set([12])).includes("osm_id IN"))
})

test("the road filter is not narrower than isRoutable()", () => {
    // every tag the SQL filter looks at is one isRoutable() also decides on
    const sql = buildRoadsSql(BBS, "bus")
    for (const highway of ["residential", "busway", "motorway_link", "pedestrian"]) assert.ok(sql.includes(`'${highway}'`))
    // values the SQL leaves out must be ones isRoutable() rejects too
    for (const tags of [{ highway: "footway" }, { highway: "pedestrian" }]) assert.equal(isRoutable(tags, "bus"), false, JSON.stringify(tags))
    // the SQL does not look at service=*, and neither does isRoutable() (#67)
    assert.ok(!sql.includes("tags->>'service'"), sql)
    assert.equal(isRoutable({ highway: "service", service: "driveway" }, "bus"), true)
    // and the exceptions it makes are the ones isRoutable() makes
    assert.equal(isRoutable({ highway: "pedestrian", bus: "yes" }, "bus"), true)
    assert.equal(isRoutable({ highway: "service", service: "driveway", psv: "yes" }, "bus"), true)
    assert.ok(sql.includes("tags ?| ARRAY['bus','bus:conditional','psv']"))
})

test("the area is part of every query", () => {
    const envelope = "ST_MakeEnvelope(-122.3400000,47.6000000,-122.3300000,47.6100000,4326)"
    for (const sql of [buildRoadsSql(BBS, "bus"), buildRoadsSql(BBS, "tram"), buildStopsSql(BBS), buildStopAreasSql(BBS)]) assert.ok(sql.includes(envelope), sql)
})

test("an unsupported route type", () => {
    assert.throws(() => buildRoadsSql(BBS, "ferry"))
})

// --- the limit on the stop area query ---

test("each branch of the stop area query is limited and says which it is", () => {
    const sql = buildStopAreasSql(BBS)
    const branches = sql.split(" UNION ALL ")
    assert.equal(branches.length, 2)
    for (const [i, type] of ["N", "W"].entries()) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.ok(branches[i]!.includes(`'${type}' AS via`), branches[i])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.ok(branches[i]!.endsWith(`LIMIT ${STOP_AREA_LIMIT})`), branches[i])
    }
})

// A Postpass that knows stop areas at the given points ([lon, lat, id, via]),
// and answers like the server: at most STOP_AREA_LIMIT rows per member type.
type Area = [number, number, number, string]
const stopAreaServer = (areas: Area[]) => {
    const queries: number[][][] = []
    const transport = async (_method: string, _url: string, body: string | null) => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const sql = new URLSearchParams(body!).get("data")!
        // TODO(ts-migration): cast to [number, number, number, number], not checked
        const boxes = [...sql.matchAll(/ST_MakeEnvelope\(([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+),4326\)/g)].map((m) => m.slice(1, 5).map(Number) as [number, number, number, number])
        queries.push(boxes)
        const inside = areas.filter(([lon, lat]) => boxes.some(([minlon, minlat, maxlon, maxlat]) => minlon <= lon && lon <= maxlon && minlat <= lat && lat <= maxlat))
        const rows = ["N", "W"].flatMap((type) =>
            inside
                .filter(([, , , via]) => via === type)
                .slice(0, STOP_AREA_LIMIT)
                .map(([, , id, via]) => ({ osm_id: id, via })),
        )
        return { status: 200, text: JSON.stringify({ result: rows }) }
    }
    const logged: string[] = []
    // TODO(ts-migration): cast to unknown as OpenStreetMap, not checked
    const postpass = new Postpass(makeRequest(transport), null as unknown as OpenStreetMap, { log: (message) => logged.push(message) })
    postpass.setUrl(POSTPASS)
    return { postpass, queries, logged }
}

const sortedIds = (ids: Set<number>) => [...ids].sort((a, b) => a - b)

test("stop areas under the limit take one query", async () => {
    const areas = Array.from({ length: STOP_AREA_LIMIT - 1 }, (_, i): Area => [-122.335, 47.605, i + 1, "N"])
    // found through a node and through a way: once in the result
    areas.push([-122.335, 47.605, 1, "W"])
    const { postpass, queries } = stopAreaServer(areas)

    const ids = await postpass._stopAreaIds(BBS)
    assert.equal(queries.length, 1)
    assert.equal(ids.size, STOP_AREA_LIMIT - 1)
})

test("when the limit is reached, the boxes are asked for in parts", async () => {
    const boxes = [0, 1, 2].map((i) => ({ minlat: 47.6 + i * 0.02, minlon: -122.34, maxlat: 47.61 + i * 0.02, maxlon: -122.33 }))
    // 600 in each box: 1800 in all, 1200 in the first two
    const areas = boxes.flatMap((bb, b) => Array.from({ length: 600 }, (_, i): Area => [bb.minlon + 0.005, bb.minlat + 0.005, b * 1000 + i + 1, "N"]))
    const { postpass, queries, logged } = stopAreaServer(areas)

    const ids = await postpass._stopAreaIds(boxes)
    assert.deepEqual(sortedIds(ids), areas.map((a) => a[2]))
    // all three; the first two; the first; the second; the third
    assert.deepEqual(queries.map((q) => q.length), [3, 2, 1, 1, 1])
    assert.deepEqual(logged, [])
})

test("a single box over the limit is cut in two, across its longer side", async () => {
    const wide = [{ minlat: 47.6, minlon: -122.4, maxlat: 47.61, maxlon: -122.3 }]
    // 700 in the west, 700 in the east, through ways
    const areas = [
        ...Array.from({ length: 700 }, (_, i): Area => [-122.39, 47.605, i + 1, "W"]),
        ...Array.from({ length: 700 }, (_, i): Area => [-122.31, 47.605, 5000 + i, "W"]),
    ]
    const { postpass, queries } = stopAreaServer(areas)

    const ids = await postpass._stopAreaIds(wide)
    assert.equal(ids.size, 1400)
    assert.deepEqual(queries.slice(1), [[[-122.4, 47.6, -122.35, 47.61]], [[-122.35, 47.6, -122.3, 47.61]]])
})

test("a box too small to cut gives what it has, and says so", async () => {
    // far more than the limit at a single point
    const areas = Array.from({ length: STOP_AREA_LIMIT * 2 }, (_, i): Area => [-122.3371, 47.6033, i + 1, "N"])
    const { postpass, queries, logged } = stopAreaServer(areas)

    const ids = await postpass._stopAreaIds(BBS)
    assert.equal(ids.size, STOP_AREA_LIMIT)
    assert.ok(queries.length < 20, `${queries.length} queries`)
    assert.ok(logged.some((message) => message.includes("left out")))
})

test("many boxes are asked for a few at a time", async () => {
    const boxes = Array.from({ length: STOP_AREA_BOXES * 2 + 3 }, (_, i) => ({ minlat: 47.6 + i * 0.02, minlon: -122.34, maxlat: 47.61 + i * 0.02, maxlon: -122.33 }))
    const areas = boxes.map((bb, i): Area => [bb.minlon + 0.005, bb.minlat + 0.005, i + 1, i % 2 ? "N" : "W"])
    const { postpass, queries } = stopAreaServer(areas)

    const ids = await postpass._stopAreaIds(boxes)
    assert.deepEqual(sortedIds(ids), areas.map((a) => a[2]))
    assert.deepEqual(queries.map((q) => q.length), [STOP_AREA_BOXES, STOP_AREA_BOXES, 3])
})
