// Which stop position a platform of a named group is paired with (assign in
// src/engine/stops.ts): by the logarithm of the distance, to the nearest point
// of a platform mapped as a way, with a stop position on the route and a
// platform node preferred among those about as near.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngine } from "../src/engine/engine.ts"
import type { LatLng } from "../src/engine/geo.ts"
import { haversineDistance } from "../src/engine/geo.ts"
import { buildQuery, platformOutlines, preprocessElements } from "../src/engine/overpass.ts"
import { relationArea } from "../src/engine/platformArea.ts"
import { buildStopCollections, distanceToOutline, nearestOnOutline, pairingCost, pairingDistance, stopFromData } from "../src/engine/stops.ts"
import type { Collection, PairingHints, Stop } from "../src/engine/stops.ts"
import type { Tags } from "../src/engine/tags.ts"
import { PLATFORM, ROAD, ROUTE_TAGS, SOURCES, at, makeWorld } from "./support/world.ts"
import type { SourceSettings, WorldMap } from "./support/world.ts"

const LAT = 51.5574
const LON = -1.7792

// a metre north, and a metre east, in degrees
const NORTH = 1 / 111_111
const EAST = 1 / (111_111 * Math.cos((LAT * Math.PI) / 180))

const node = (id: number, tags: Tags, lat = LAT, lon = LON): Stop => stopFromData({ type: "node", id, lat, lon, tags })
const platform = (id: number, lat = LAT, lon = LON, name = "Durham Street"): Stop =>
    node(id, { name, public_transport: "platform", highway: "bus_stop", bus: "yes" }, lat, lon)
const position = (id: number, lat = LAT, lon = LON, name = "Durham Street"): Stop => node(id, { name, public_transport: "stop_position", bus: "yes" }, lat, lon)

// A platform mapped as a way: its centre is the middle of the bounds of its
// outline, as preprocessElements puts it.
const wayPlatform = (id: number, outline: LatLng[], tags: Tags = { name: "Durham Street", public_transport: "platform", bus: "yes" }): [Stop, Map<string, LatLng[]>] => {
    const lats = outline.map(([lat]) => lat)
    const lons = outline.map(([, lon]) => lon)
    const stop = stopFromData({ type: "way", id, lat: (Math.min(...lats) + Math.max(...lats)) / 2, lon: (Math.min(...lons) + Math.max(...lons)) / 2, tags })
    return [stop, new Map([[`way/${id}`, outline]])]
}

const pairsOf = (collections: Collection[]): string[] => collections.map((c) => `${c.platform?.id ?? "-"}+${c.stop?.id ?? "-"}`).sort()
const pairs = (stops: Stop[], hints: PairingHints = {}): string[] => pairsOf(buildStopCollections(stops, new Set(), hints))

// ---------- the stop position on the route ----------

// a platform between two stop positions, one 5.6 m away and the other 6.0 m
const between = (): Stop[] => [platform(1), position(2, LAT + 0.00005), position(3, LAT - 0.000054)]

test("the nearer of two stop positions is paired when the route uses neither", () => {
    assert.deepEqual(pairs(between()), ["1+2"])
})

test("a stop position on the route wins when two are about as near", () => {
    assert.deepEqual(pairs(between(), { routeNodeIds: new Set([3]) }), ["1+3"])
})

test("a stop position on the route wins when it is only a little further", () => {
    // a platform between two carriageways goes with the one the route uses: 8.0 m against 5.6 m
    const stops = [platform(1), position(2, LAT + 0.00005), position(3, LAT - 0.000072)]
    assert.deepEqual(pairs(stops, { routeNodeIds: new Set([3]) }), ["1+3"])
})

test("a clearly nearer stop position beats one on the route", () => {
    // the route only settles a tie; a stop position 11 m further is not one
    const stops = [platform(1), position(2, LAT + 0.00005), position(3, LAT - 0.00015)]
    assert.deepEqual(pairs(stops, { routeNodeIds: new Set([3]) }), ["1+2"])
})

test("without the route known, distance alone decides", () => {
    // a further download that knows no route ways gives an empty set
    const stops = [platform(1), position(2, LAT + 0.00005), position(3, LAT - 0.000072)]
    assert.deepEqual(pairs(stops), ["1+2"])
    assert.deepEqual(pairs(stops, { routeNodeIds: new Set() }), ["1+2"])
})

test("a stop position is on the route by its OSM id, whatever suffix its id has", () => {
    const stops = [platform(1), position(2, LAT + 0.00005), { ...position(3, LAT - 0.000054), id: "3_1_2" }]
    assert.deepEqual(pairs(stops, { routeNodeIds: new Set([3]) }), ["1+3_1_2"])
})

test("with more platforms than stop positions, each platform takes the cheapest, which the route can decide", () => {
    // the platform in the middle has the two stop positions about as near;
    // the others are far off to either side, nearer one each
    const stops = [platform(1), platform(4, LAT + 0.0003), platform(5, LAT - 0.0003), position(2, LAT + 0.00005), position(3, LAT - 0.000054)]
    assert.deepEqual(pairs(stops), ["1+2", "4+2", "5+3"])
    assert.deepEqual(pairs(stops, { routeNodeIds: new Set([3]) }), ["1+3", "4+2", "5+3"])
})

// ---------- the logarithm ----------

// As at Cidade Alta, BRT 60 and 70 in Rio de Janeiro: a platform with a stop
// position on each carriageway, 7.7 m and 7.9 m off, and a second platform
// further along, 45 m from both. There the second platform is out of reach of
// the first's stop positions; here it is brought near enough to share them.
const cidadeAlta = (): Stop[] => {
    const at = (east: number, north: number): [lat: number, lon: number] => [LAT + north * NORTH, LON + east * EAST]
    return [platform(1, ...at(0, 0)), platform(4, ...at(45, 2)), position(2, ...at(0, 7.7)), position(3, ...at(0, -7.9))]
}

test("a far platform does not decide by a metre which of two stop positions beside the near one it gets", () => {
    // TODO(ts-migration): cast to [Stop, Stop, Stop, Stop], not checked
    const [west, east, near, far] = cidadeAlta() as [Stop, Stop, Stop, Stop]
    const distance = (a: Stop, b: Stop) => haversineDistance(a.latLng, b.latLng)
    // the lowest total of distances would give the near platform its further
    // stop position, for the far platform's 45.4 m against 46.1 m
    assert.ok(distance(west, far) + distance(east, near) < distance(west, near) + distance(east, far))

    assert.deepEqual(pairs(cidadeAlta()), ["1+2", "4+3"])
})

test("nor when the near platform's nearer stop position is the route's", () => {
    assert.deepEqual(pairs(cidadeAlta(), { routeNodeIds: new Set([2]) }), ["1+2", "4+3"])
})

test("the cost is the logarithm of the distance, which keeps each platform's order of the stop positions", () => {
    const near = position(2, LAT + 10 * NORTH)
    const far = position(3, LAT - 20 * NORTH)
    const cost = (stop: Stop) => pairingCost(platform(1), stop)

    assert.equal(cost(near), Math.log1p(haversineDistance(platform(1).latLng, near.latLng)))
    assert.ok(cost(near) < cost(far))
})

// ---------- platforms mapped as ways ----------

// BRT 51 in Rio de Janeiro, Padre João Cribbin. One 55 m platform between the
// two busways, with a stop position near each end: the route's at the south
// end, the other carriageway's at the north end. Measured to the middle of the
// platform the other one is the nearer, 21.8 m against 30.0 m; to the platform
// itself they are 7.8 m and 8.0 m.
const padreJoaoCribbin = (): [Stop[], Map<string, LatLng[]>] => {
    const name = "Padre João Cribbin"
    const [way, outlines] = wayPlatform(
        730950615,
        [
            [-22.8761661, -43.4051239],
            [-22.87577, -43.4054461],
        ],
        { name, public_transport: "platform", bus: "yes" },
    )
    const stopTags = { name, public_transport: "stop_position", bus: "yes" }
    return [[way, node(6846085171, stopTags, -22.8762185, -43.4051752), node(6846085170, stopTags, -22.8757792, -43.405341)], outlines]
}

test("a long platform is measured to where it is nearest the stop position", () => {
    const [stops, outlines] = padreJoaoCribbin()
    assert.deepEqual(pairs(stops, { routeNodeIds: new Set([6846085171]), outlines }), ["730950615+6846085171"])
})

test("a long platform measured to its middle pairs with the wrong stop position", () => {
    // the control: without the outline it is the distance to the middle
    const [stops] = padreJoaoCribbin()
    assert.deepEqual(pairs(stops, { routeNodeIds: new Set([6846085171]) }), ["730950615+6846085170"])
})

// A stop position A, and a platform node north of it and a platform way
// passing 3 m south of it, of the same name. A second stop position B is 20 m
// south of A, for the other platform to take.
const nodeAndWay = (nodeNorth: number): [Stop[], Map<string, LatLng[]>] => {
    const tags = { name: "Durham Street", public_transport: "platform", bus: "yes" }
    const [way, outlines] = wayPlatform(
        2,
        [
            [LAT - 3 * NORTH, LON - 30 * EAST],
            [LAT - 3 * NORTH, LON + 30 * EAST],
        ],
        tags,
    )
    return [[node(1, tags, LAT + nodeNorth * NORTH), way, position(3), position(4, LAT - 20 * NORTH)], outlines]
}

test("a platform node takes the stop position over a platform way about as near", () => {
    // 5 m to the node and 3 m to the way: the way is nearer, but not by more than a way's 3 m
    const [stops, outlines] = nodeAndWay(5)
    assert.deepEqual(pairs(stops, { outlines }), ["1+3", "2+4"])
})

test("a platform way passing clearly nearer keeps the stop position", () => {
    // 12 m to the node and 3 m to the way: that is not a tie
    const [stops, outlines] = nodeAndWay(12)
    assert.deepEqual(pairs(stops, { outlines }), ["1+4", "2+3"])
})

test("a platform node and a platform way each keep a stop position when there are two", () => {
    const tags = { name: "Durham Street", public_transport: "platform", bus: "yes" }
    const [way, outlines] = wayPlatform(
        2,
        [
            [LAT - 0.000027, LON - 0.0003],
            [LAT - 0.000027, LON + 0.0003],
        ],
        tags,
    )
    const stops = [node(1, tags, LAT + 0.000045), way, position(3, LAT + 0.00004), position(4, LAT - 0.00004)]
    assert.deepEqual(pairs(stops, { outlines }), ["1+3", "2+4"])
})

// ---------- the distance ----------

test("the distance to a line is to its nearest point wherever along it", () => {
    const line: LatLng[] = [
        [LAT, LON],
        [LAT, LON + 100 * EAST],
    ]
    const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.05, `${actual} is not about ${expected}`)

    // beside the middle of the segment, not at a corner
    near(distanceToOutline([LAT + 10 * NORTH, LON + 50 * EAST], line), 10)
    // beyond the end, so the end itself is the nearest
    near(distanceToOutline([LAT, LON + 120 * EAST], line), 20)
    // the nearest of several segments
    near(distanceToOutline([LAT + 20 * NORTH, LON + 90 * EAST], [...line, [LAT + 30 * NORTH, LON + 100 * EAST]]), 10)
    // a line that is one point is that point
    near(
        distanceToOutline(
            [LAT + 5 * NORTH, LON],
            [
                [LAT, LON],
                [LAT, LON],
            ],
        ),
        5,
    )
})

test("a platform without an outline is measured to its centre", () => {
    const stop = position(2, LAT + 0.0001)
    assert.equal(pairingDistance(platform(1), stop), haversineDistance(platform(1).latLng, stop.latLng))
    assert.equal(pairingDistance(platform(1), stop, { outlines: new Map() }), haversineDistance(platform(1).latLng, stop.latLng))
})

// ---------- the download ----------

// way/730950615 as `out tags geom` gives it: bounds and geometry, no center
const wayWithOutline = () => ({
    type: "way",
    id: 730950615,
    bounds: { minlat: -22.8761661, minlon: -43.4054461, maxlat: -22.87577, maxlon: -43.4051239 },
    geometry: [
        { lat: -22.8761661, lon: -43.4051239 },
        { lat: -22.87577, lon: -43.4054461 },
    ],
    tags: { public_transport: "platform", bus: "yes" },
})

// that element once preprocessElements has put its centre in lat and lon
type Placed = ReturnType<typeof wayWithOutline> & { lat: number; lon: number }

test("a platform way downloaded with its outline is at the middle of its bounds, and its stop does not carry the outline", () => {
    // TODO(ts-migration): cast to Placed[], not checked
    const [element] = preprocessElements([wayWithOutline()]) as Placed[]
    assert.ok(element, "the way is kept")
    const stop = stopFromData(element)

    assert.ok(Math.abs(stop.latLng[0] - -22.87596805) < 1e-9)
    assert.ok(Math.abs(stop.latLng[1] - -43.405285) < 1e-9)
    assert.equal(stop.type, "way")
    assert.ok(!("geometry" in stop))
    assert.ok(!("bounds" in stop))
})

test("preprocessing twice gives the same middle", () => {
    // the elements are held by a cache and come back through here again
    // TODO(ts-migration): cast to Placed[], not checked
    const [once] = preprocessElements([wayWithOutline()]) as Placed[]
    assert.ok(once, "the way is kept")
    const [twice] = preprocessElements([once])
    assert.partialDeepStrictEqual(twice, { lat: once.lat, lon: once.lon })
})

test("the outline of a platform way is kept by its id, and not of a node or a relation without ways", () => {
    const point = { type: "node", id: 1, lat: 53.2, lon: -4.5, tags: { highway: "bus_stop" } }
    const relation = { type: "relation", id: 2, bounds: { minlat: 53, minlon: -4, maxlat: 54, maxlon: -3 }, members: [], tags: { public_transport: "platform" } }
    const outlines = platformOutlines(preprocessElements([point, wayWithOutline(), relation]))

    assert.deepEqual(
        [...outlines],
        [
            [
                "way/730950615",
                [
                    [-22.8761661, -43.4051239],
                    [-22.87577, -43.4054461],
                ],
            ],
        ],
    )
})

test("a multipolygon's outline is the ring its outer ways make, and its inner ways make holes in it", () => {
    const way = (role: string, ...points: [number, number][]) => ({ type: "way", ref: 1, role, geometry: points.map(([lat, lon]) => ({ lat, lon })) })
    const members = [
        // the outer ring in two ways, the second running against the first
        way("outer", [0, 0], [0, 4], [4, 4]),
        way("outer", [0, 0], [4, 0], [4, 4]),
        way("inner", [1, 1], [1, 2], [2, 2], [1, 1]),
    ]
    assert.deepEqual(relationArea(members), {
        outline: [[0, 0], [0, 4], [4, 4], [4, 0], [0, 0]],
        holes: [[[1, 1], [1, 2], [2, 2], [1, 1]]],
    })
    assert.deepEqual([...platformOutlines([{ type: "relation", id: 2, members }]).keys()], ["relation/2"])
    // ways that close no ring make no area
    assert.equal(relationArea(members.slice(0, 1)), null)
})

test("the outline is asked for on the platforms that can be ways or areas, and not on the nodes", () => {
    const bb = { minlat: 53.3, minlon: -4.7, maxlat: 53.4, maxlon: -4.6 }
    const area = "(53.300000,-4.700000,53.400000,-4.600000)"

    const bus = buildQuery([bb], [bb], 60, "bus")
    assert.ok(bus.includes(`nwr[public_transport=platform]${area};out body geom qt;`))
    assert.ok(bus.includes(`node[public_transport=stop_position]${area};out tags center qt;`))
    assert.ok(bus.includes("node(r.r:platform);out tags center qt;"))
    assert.ok(bus.includes("way(r.r:platform);out tags geom qt;"))
    assert.ok(bus.includes("rel(r.r:platform);out body geom qt;"))
    assert.ok(bus.includes("node(r.r:stop);out tags center qt;"))

    const tram = buildQuery([bb], [bb], 60, "tram")
    assert.ok(tram.includes(`nwr[railway=platform][public_transport=platform][name]${area};out body geom qt;`))
    assert.ok(tram.includes(`node[railway=tram_stop][public_transport=stop_position][name]${area};out tags center qt;`))
})

// Two roads running east, about 13 m apart: way 10 along nodes 1-2-3 and way
// 20 along 11-12-13. A platform between them, a little nearer road 20, with a
// stop position of its name on each road.
//
//   11 - 12 - 13
//        100
//    1 -  2 -  3
const twoRoads = (routeWay: number): WorldMap => ({
    nodes: { 1: at(0), 2: at(1), 3: at(2), 11: at(0, 0.1), 12: at(1, 0.1), 13: at(2, 0.1), 100: at(1, 0.052) },
    nodeTags: {
        2: { public_transport: "stop_position", name: "Main" },
        12: { public_transport: "stop_position", name: "Main" },
        100: PLATFORM("Main"),
    },
    ways: { 10: { nodes: [1, 2, 3], tags: ROAD }, 20: { nodes: [11, 12, 13], tags: ROAD } },
    relations: { 1: { tags: ROUTE_TAGS, members: [["way", routeWay, ""]] } },
})

const platformPairs = async (definition: WorldMap, settings: SourceSettings): Promise<string[]> => {
    const world = makeWorld(definition)
    const engine = createEngine({ transport: world.transport })
    await engine.call("configure", { overpassUrls: ["https://overpass.example/api/interpreter"], ...settings })
    const query = await engine.call("query", { relationId: 1 })
    // TODO(ts-migration): cast to the collections the fake world gives, not checked
    return (query.busStops as { platform: { id: string } | null; stop: { id: string } | null }[])
        .flatMap((c) => (c.platform ? [`${c.platform.id}+${c.stop?.id ?? "-"}`] : []))
}

for (const [source, settings] of SOURCES) {
    test(`the platform between two roads goes with the stop position on the road the relation uses (${source})`, async () => {
        assert.deepEqual(await platformPairs(twoRoads(10), settings), ["100+2"])
        assert.deepEqual(await platformPairs(twoRoads(20), settings), ["100+12"])
    })
}

// ---------- a platform way beside a bus stop node of the same name ----------

// As at Salvador Allende (Expresso): the platform is a way with no highway tag,
// and a highway=bus_stop node of the same name stands on it. The node is the
// stop; the way is kept only when the relation lists it.
const platformWayWithBusStop = (): [Stop[], Map<string, LatLng[]>] => {
    const [way, outlines] = wayPlatform(10, [
        [LAT, LON - 20 * EAST],
        [LAT, LON + 20 * EAST],
    ])
    return [[way, platform(11), position(12, LAT - 4 * NORTH)], outlines]
}

test("a platform way beside a bus stop of the same name is left out when the relation does not list it", () => {
    const [stops, outlines] = platformWayWithBusStop()
    assert.deepEqual(pairsOf(buildStopCollections(stops, new Set(), { outlines })), ["11+12"])
})

test("a platform way beside a bus stop of the same name is kept, with the stop position, when the relation lists it", () => {
    const [stops, outlines] = platformWayWithBusStop()
    assert.deepEqual(pairsOf(buildStopCollections(stops, new Set(["way/10"]), { outlines })), ["10+12", "11+12"])
})

test("a stop position the relation lists is kept on its own when the platform of its name goes with another", () => {
    const stops = [platform(1), position(2, LAT + 3 * NORTH, LON, "Durham Street"), position(3, LAT - 30 * NORTH, LON, "Durham Street")]
    assert.deepEqual(pairsOf(buildStopCollections(stops, new Set(["node/3"]))), ["-+3", "1+2"])
})

// ---------- the nearest point of a platform way ----------

test("the nearest point of an outline is on its nearest segment, level with the point", () => {
    const outline: LatLng[] = [
        [LAT, LON - 20 * EAST],
        [LAT, LON + 20 * EAST],
        [LAT + 20 * NORTH, LON + 20 * EAST],
    ]
    const nearest = nearestOnOutline([LAT - 5 * NORTH, LON + 3 * EAST], outline)
    assert.ok(nearest)
    assert.ok(Math.abs(nearest.at[0] - LAT) < 1e-9 && Math.abs(nearest.at[1] - (LON + 3 * EAST)) < 1e-9, `at ${nearest.at}`)
    assert.ok(Math.abs(nearest.distance - 5) < 0.01, `distance ${nearest.distance}`)
})

test("past the end of an outline the nearest point is its end", () => {
    const outline: LatLng[] = [
        [LAT, LON],
        [LAT, LON + 10 * EAST],
    ]
    assert.deepEqual(nearestOnOutline([LAT, LON + 30 * EAST], outline)?.at, [LAT, LON + 10 * EAST])
    assert.equal(nearestOnOutline([LAT, LON], []), null)
})
