// Which stops and platforms are loaded for a bus route
// (https://github.com/watmildon/humPTy-osm/issues/20): named or not, and
// whatever their highway tag, but not those of other kinds of transport. The
// same from both download sources.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngine } from "../src/engine/engine.ts"
import { Overpass, buildQuery, isBusElement } from "../src/engine/overpass.ts"
import { buildStopCollections, stopFromData } from "../src/engine/stops.ts"
import { calcInput } from "./support/calcInput.ts"
import type { LatLng } from "../src/engine/geo.ts"
import type { Collection, Stop } from "../src/engine/stops.ts"
import type { Tags } from "../src/engine/tags.ts"
import type { SourceSettings, WorldMap } from "./support/world.ts"
import { LAT, LON, ROUTE_TAGS, SOURCES, at, makeWorld } from "./support/world.ts"

const PLATFORM = { public_transport: "platform" }
const POSITION = { public_transport: "stop_position" }
const STOP = (name: string): Tags => ({ highway: "bus_stop", ...PLATFORM, name })

// A street along nodes 1-6, with the relation's stops 101 and 103 at its
// ends, and between them stops that are not the relation's.
const street = (nodes: WorldMap["nodes"], nodeTags: Record<string, Tags>, members: WorldMap["relations"][string]["members"] = []): WorldMap => ({
    nodes: { 1: at(0), 2: at(1), 3: at(2), 4: at(3), 5: at(4), 6: at(5), 101: at(0, -0.1), 103: at(5, -0.1), ...nodes },
    nodeTags: { 101: STOP("First"), 103: STOP("Last"), ...nodeTags },
    ways: { 10: { nodes: [1, 2, 3, 4, 5, 6], tags: { highway: "residential" } } },
    relations: {
        1: { tags: ROUTE_TAGS, members: [["node", 101, "platform_entry_only"], ...members, ["node", 103, "platform_exit_only"], ["way", 10, ""]] },
    },
})

const load = async (definition: WorldMap, settings: SourceSettings = {}) => {
    const engine = createEngine({ transport: makeWorld(definition).transport })
    await engine.call("configure", { overpassUrls: ["https://overpass.example/api/interpreter"], ...settings })
    return { engine, query: await engine.call("query", { relationId: 1 }) }
}
const keyOf = (element: Stop | null) => (element ? `${element.type}/${element.id}` : "-")
const pairsOf = (collections: Collection[]) => collections.map((c) => `${keyOf(c.platform)}+${keyOf(c.stop)}`).sort()

for (const [source, settings] of SOURCES) {
    test(`${source}: unnamed stops, and platforms without a highway tag, are loaded and can be put on the route`, async () => {
        const definition = street(
            { 201: at(1, -0.1), 202: at(2, -0.1), 203: at(3, -0.1), 204: at(4, -0.1) },
            { 201: { highway: "bus_stop", ...PLATFORM }, 202: { ...PLATFORM, bus: "yes", name: "PTv2" }, 203: { ...PLATFORM, bus: "yes" }, 204: { ...PLATFORM, ferry: "yes" }, 5: POSITION },
        )
        const { engine, query } = await load(definition, settings)
        assert.deepEqual(pairsOf(query.busStops), ["-+node/5", "node/101+-", "node/103+-", "node/201+-", "node/202+-", "node/203+-"])

        const busStops = query.busStops.map((c) => (c.platform?.id === "203" ? { ...c, platform: { ...c.platform, member: true } } : c))
        const route = await engine.call("calc_route", calcInput(1, { ...query, busStops }))
        assert.deepEqual(
            route.members.map((m) => `${m.type}/${m.id}:${m.role}`),
            ["node/101:platform_entry_only", "node/203:platform", "node/103:platform_exit_only", "way/10:"],
        )
    })

    test(`${source}: an unnamed platform of the relation is not given a stop position that the relation does not list`, async () => {
        const definition = street({ 201: at(2, -0.1) }, { 201: { ...PLATFORM, bus: "yes" }, 3: POSITION }, [["node", 201, "platform"]])
        const { engine, query } = await load(definition, settings)
        assert.deepEqual(pairsOf(query.busStops), ["-+node/3", "node/101+-", "node/103+-", "node/201+-"])

        const route = await engine.call("calc_route", calcInput(1, query))
        assert.ok(
            route.warnings.some((w) => w.code === "unchanged"),
            JSON.stringify(route.warnings.map((w) => w.code)),
        )
    })
}

test("both queries of a bus route's stops ask for no name", () => {
    const bb = { minlat: 47.6, minlon: -122.34, maxlat: 47.61, maxlon: -122.33 }
    const query = buildQuery([bb], [bb], 60, "bus")
    assert.ok(query.includes("nwr[public_transport=platform]("))
    assert.ok(query.includes("node[public_transport=stop_position]("))
    assert.ok(!query.includes("[name]"))
})

test("a stop for buses, or for nothing else, is a bus route's", () => {
    for (const tags of [{}, { bus: "yes" }, { trolleybus: "yes" }, { bus: "yes", tram: "yes" }, { railway: "platform", bus: "yes" }, { highway: "footway" }, { ferry: "no" }])
        assert.equal(isBusElement(tags), true, JSON.stringify(tags))
    for (const tags of [{ bus: "no" }, { tram: "yes" }, { train: "yes" }, { subway: "yes" }, { light_rail: "yes" }, { ferry: "yes" }, { railway: "platform" }])
        assert.equal(isBusElement(tags), false, JSON.stringify(tags))
})

// _queryRelation as this test calls it, with no member ways
type WithoutMemberWays = {
    _queryRelation(...args: DropLast<Parameters<Overpass["_queryRelation"]>>): ReturnType<Overpass["_queryRelation"]>
}
type DropLast<T extends unknown[]> = T extends [...infer Rest, unknown] ? Rest : never

test("a stop without a name of its own keeps the name of its stop area", async () => {
    const [lat, lon] = at(0)
    const node = (id: number, tags?: Tags) => ({ type: "node", id, lat, lon, tags })
    // TODO(ts-migration): cast to Overpass & WithoutMemberWays, not checked
    const source = new Overpass(async () => assert.fail("no request is expected")) as Overpass & WithoutMemberWays
    source._queryRelationHistory = async () => [
        [
            [{ type: "way", id: 10, nodes: [1, 2], tags: { highway: "residential" } }],
            [node(1), { ...node(2), lat: lat + 0.001 }],
            [],
            [node(5, POSITION)],
            [{ type: "relation", id: 50, members: [{ type: "node", ref: 5, role: "stop" }], tags: { public_transport: "stop_area", name: "Area" } }],
            [],
            [node(5, POSITION)],
            [],
        ],
        [{ minlat: lat - 0.01, minlon: lon - 0.01, maxlat: lat + 0.01, maxlon: lon + 0.01 }],
    ]
    const { stopCollections } = await source._queryRelation(1, null, [{ x: 0, y: 0 }], "bus", async () => [])
    assert.deepEqual(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        stopCollections.map((c) => c.stop!.name),
        ["Area"],
    )
})

test("unnamed stops are paired one to one, the nearest first, and none is left out", () => {
    const stop = (id: number, tags: Tags, [lat, lon]: LatLng) => stopFromData({ type: "node", id, lat, lon, tags })
    const stops = [
        stop(1, PLATFORM, at(0, -0.05)),
        stop(2, PLATFORM, at(0, 0.08)),
        stop(3, POSITION, at(0)),
        // in the same cluster, through stop 2, but too far from platform 1
        stop(4, PLATFORM, at(0.4, 0.08)),
        stop(5, POSITION, at(0.8, 0.08)),
        stop(6, POSITION, at(0.9, 0.08)),
    ]
    assert.deepEqual(pairsOf(buildStopCollections(stops)), ["-+node/6", "node/1+node/3", "node/2+-", "node/4+node/5"])
    assert.deepEqual(pairsOf(buildStopCollections([...stops].reverse())), pairsOf(buildStopCollections(stops)))
})

// metres east and north of a corner
const nearCorner = (east: number, north: number): LatLng => [LAT + north / 111_320, LON + east / 75_060]

// https://github.com/watmildon/humPTy-osm/issues/29, relation 16256011: the
// stops on Franklin Street at Greenpoint Avenue are named "Franklin Street &
// Greenpoint Avenue", those round the corner on Greenpoint Avenue "Greenpoint
// Avenue & Franklin Street". The platforms carry a number, the stop positions
// do not, and the names match whatever the order of their words.
test("stops named after the same two streets, in the other order, are not paired across the corner", () => {
    const stop = (id: number, tags: Tags, latLng: LatLng) => stopFromData({ type: "node", id, lat: latLng[0], lon: latLng[1], tags })
    const franklin = "Franklin Street & Greenpoint Avenue"
    const greenpoint = "Greenpoint Avenue & Franklin Street"
    const stops = [
        // on Franklin Street, which runs north
        stop(1, { ...STOP(franklin), ref: "901308" }, nearCorner(6, 25)),
        stop(2, { ...POSITION, name: franklin }, nearCorner(0, 25)),
        stop(3, { ...STOP(franklin), ref: "901318" }, nearCorner(-6, -40)),
        stop(4, { ...POSITION, name: franklin }, nearCorner(0, -40)),
        // on Greenpoint Avenue, which runs east
        stop(5, { ...STOP(greenpoint), ref: "308364" }, nearCorner(-30, -8)),
        stop(6, { ...POSITION, name: greenpoint }, nearCorner(-30, 0)),
        stop(7, { ...STOP(greenpoint), ref: "308103" }, nearCorner(30, 8)),
        stop(8, { ...POSITION, name: greenpoint }, nearCorner(30, 0)),
    ]
    const pairs = ["node/1+node/2", "node/3+node/4", "node/5+node/6", "node/7+node/8"]
    assert.deepEqual(pairsOf(buildStopCollections(stops)), pairs)
    assert.deepEqual(pairsOf(buildStopCollections([...stops].reverse())), pairs)
})

test("the order of the words still does not matter where no name has them in the same order", () => {
    const stop = (id: number, tags: Tags, latLng: LatLng) => stopFromData({ type: "node", id, lat: latLng[0], lon: latLng[1], tags })
    const stops = [
        stop(1, { ...STOP("Franklin Street & Greenpoint Avenue"), ref: "901308" }, nearCorner(6, 25)),
        stop(2, { ...POSITION, name: "Greenpoint Avenue & Franklin Street" }, nearCorner(0, 25)),
    ]
    assert.deepEqual(pairsOf(buildStopCollections(stops)), ["node/1+node/2"])
})

test("a stop position goes with the platform of its own name, not with a station-wide one", () => {
    // modelled on Annecy Gare routière (platform 495067457, stop position 5650325908)
    const stop = (id: number, tags: Tags, east: number, north: number) => stopFromData({ type: "node", id, lat: 45.9015 + north / 111_320, lon: 6.1197 + east / 77_550, tags })
    const name = "Annecy Gare routière"
    const stops = [stop(300, { ...STOP("Gare Routière"), ref: "gare routière" }, 50, 20)]
    for (let bay = 1; bay <= 12; bay++) {
        const ref = bay === 5 ? { ref: "Gare Routière d'Annecy - T72" } : {}
        stops.push(
            stop(100 + bay, { ...PLATFORM, name, local_ref: `${bay}` }, 90 - 8 * bay, 8),
            stop(200 + bay, { ...POSITION, name, local_ref: `${bay}`, ...ref }, 90 - 8 * bay, 0),
        )
    }
    const pairs = pairsOf(buildStopCollections(stops))
    assert.ok(pairs.includes("node/105+node/205"), pairs.join(" "))
})
