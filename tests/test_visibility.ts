// Which ways and stops are shown on the map (src/core/visibility.ts,
// page code).
import assert from "node:assert/strict"
import { test } from "node:test"

import type { StopCollection, StopElement } from "../src/core/stops.ts"
import { STOP_NEAR_WAY_METERS, memberSegmentBoxes, pairDrawing, pinPlacer, visibleStops, visibleWayIds } from "../src/core/visibility.ts"
import type { LatLng, WayPiece, Ways } from "../src/core/wayPieces.ts"
import { engineStop } from "./support/session_data.ts"

// a test way has only what these functions read: no nodes or midpoint
// TODO(ts-migration): cast to WayPiece, not checked
const way = (id: string, member: boolean, connectedTo: string[] = [], latLngs: LatLng[] = []) => ({ id, member, connectedTo, latLngs }) as WayPiece
const waysOf = (...list: WayPiece[]): Ways => Object.fromEntries(list.map((w) => [w.id, w]))

test("shown are the ways on the route and the ways connected to them", () => {
    const ways = waysOf(way("1", true, ["2"]), way("2", false, ["1", "3"]), way("3", false, ["2", "4"]), way("4", false, ["3"]))

    assert.deepEqual(visibleWayIds(ways).sort(), ["1", "2"])
})

test("each way is listed once, and nothing is shown when no way is on the route", () => {
    const ways = waysOf(way("1", true, ["2", "3"]), way("2", true, ["1", "3"]), way("3", false, ["1", "2"]))
    assert.deepEqual(visibleWayIds(ways).sort(), ["1", "2", "3"])

    assert.deepEqual(visibleWayIds(waysOf(way("1", false, ["2"]), way("2", false, ["1"]))), [])
})

test("the surroundings of the route: one box per segment of a way on it", () => {
    const ways = waysOf(
        way("1", true, [], [
            [47.0, -122.0],
            [47.001, -122.002],
            [47.003, -122.002],
        ]),
        way("2", false, [], [
            [48.0, -121.0],
            [48.1, -121.1],
        ]),
    )
    const boxes = memberSegmentBoxes(ways)
    const margin = STOP_NEAR_WAY_METERS / 111111

    assert.equal(boxes.length, 2, "two segments of way 1, none of way 2")
    // X is the latitude, Y the longitude; the corners are sorted
    assert.deepEqual(boxes[0], { minX: 47.0 - margin, minY: -122.002 - margin, maxX: 47.001 + margin, maxY: -122.0 + margin })
    assert.deepEqual(boxes[1], { minX: 47.001 - margin, minY: -122.002 - margin, maxX: 47.003 + margin, maxY: -122.002 + margin })
})

test("the margin can be set", () => {
    const ways = waysOf(way("1", true, [], [
        [10, 20],
        [10, 20],
    ]))
    const [box] = memberSegmentBoxes(ways, 111111)
    assert.deepEqual(box, { minX: 9, minY: 19, maxX: 11, maxY: 21 })
})

const collection = (name: string, member: boolean, latLng: LatLng, { stopOnly = false } = {}): StopCollection => {
    const element: StopElement = engineStop({ type: "node", id: name.length, name, member, latLng })
    return stopOnly ? { platform: null, stop: element } : { platform: element, stop: null }
}

test("shown are the stops on the route, and the others near it", () => {
    const stops = [
        collection("On the route, far", true, [1, 1]),
        collection("Off the route, near", false, [2, 2]),
        collection("Off the route, far", false, [3, 3]),
        collection("Stop position, near", false, [2, 2], { stopOnly: true }),
        { platform: null, stop: null },
    ]
    const asked: LatLng[] = []
    const isNearRoute = (latLng: LatLng) => {
        asked.push(latLng)
        return latLng[0] === 2
    }

    assert.deepEqual(visibleStops(stops, isNearRoute), [
        { index: 0, latLng: [1, 1], member: true, name: "On the route, far" },
        { index: 1, latLng: [2, 2], member: false, name: "Off the route, near" },
        { index: 3, latLng: [2, 2], member: false, name: "Stop position, near" },
    ])
    assert.deepEqual(asked, [[2, 2], [3, 3], [2, 2]], "a stop on the route is shown without asking")
})

test("a pair is placed and judged by its platform", () => {
    const stops: StopCollection[] = [
        {
            platform: engineStop({ type: "way", id: 1, name: "Main St", member: false, latLng: [5, 5] }),
            stop: engineStop({ type: "node", id: 2, name: "Main Street & 1st", member: false, latLng: [9, 9] }),
        },
    ]

    assert.deepEqual(visibleStops(stops, (latLng) => latLng[0] === 5), [{ index: 0, latLng: [5, 5], member: false, name: "Main Street &amp; 1st" }])
    assert.deepEqual(visibleStops(stops, (latLng) => latLng[0] === 9), [])
})

const element = (type: string, id: number, latLng: LatLng): StopElement => engineStop({ type, id, name: "Hub", member: false, latLng })

test("a pin goes on the platform, or on the stop position when there is no platform", () => {
    const pair = { platform: element("way", 1, [10, 10]), stop: element("node", 2, [20, 20]) }
    const lone = { platform: null, stop: element("node", 3, [30, 30]) }
    const placeOf = pinPlacer([pair, lone])

    assert.deepEqual(placeOf(pair), [10, 10])
    assert.deepEqual(placeOf(lone), [30, 30])
})

test("stops with the same platform get a pin each, on their stop positions", () => {
    const island = element("way", 1, [10, 10])
    const east = { platform: island, stop: element("node", 5, [10, 11]) }
    const west = { platform: island, stop: element("node", 6, [10, 9]) }
    const placeOf = pinPlacer([east, west])

    assert.deepEqual(placeOf(east), [10, 11])
    assert.deepEqual(placeOf(west), [10, 9])

    // both are shown where they are placed, and judged near the route there
    const shown = visibleStops([east, west], (latLng) => latLng[1] === 9)
    assert.deepEqual(shown.map((s) => [s.index, s.latLng]), [[1, [10, 9]]])
})

test("platforms served from the same stop position keep their pins on the platforms", () => {
    const position = element("node", 5, [10, 10])
    const bayA = { platform: element("node", 1, [11, 10]), stop: position }
    const bayB = { platform: element("node", 2, [12, 10]), stop: position }
    const placeOf = pinPlacer([bayA, bayB])

    assert.deepEqual(placeOf(bayA), [11, 10])
    assert.deepEqual(placeOf(bayB), [12, 10])
})

test("two platforms with two stop positions, every combination: four pins in four places", () => {
    const [platformA, platformB] = [element("way", 1, [10, 10]), element("way", 2, [10, 14])]
    const [east, west] = [element("node", 5, [12, 12]), element("node", 6, [8, 12])]
    const stops = [platformA, platformB].flatMap((platform) => [east, west].map((stop) => ({ platform, stop })))
    const placeOf = pinPlacer(stops)

    const places = stops.map((collection) => placeOf(collection).join())
    assert.deepEqual(places, ["11,11", "9,11", "11,13", "9,13"])
    assert.equal(new Set(places).size, 4)
})

test("a platform paired with a stop position gets a line to it and a circle on it", () => {
    const pair: StopCollection = { platform: element("way", 1, [1, 1]), stop: element("node", 2, [1, 2]) }
    assert.deepEqual(pairDrawing(pair, [1, 1]), {
        platform: true,
        line: [
            [1, 1],
            [1, 2],
        ],
        stopAt: [1, 2],
    })
})

test("a pin on the stop position of a pair needs no circle there, and a lone one no line", () => {
    const pair: StopCollection = { platform: element("way", 1, [1, 1]), stop: element("node", 2, [1, 2]) }
    assert.deepEqual(pairDrawing(pair, [1, 2]).stopAt, null)

    assert.deepEqual(pairDrawing({ platform: element("way", 1, [1, 1]), stop: null }, [1, 1]), { platform: true, line: null, stopAt: null })
    assert.deepEqual(pairDrawing({ platform: null, stop: element("node", 2, [1, 2]) }, [1, 2]), { platform: false, line: null, stopAt: null })
})

test("a platform mapped as a way is drawn as its line, and its tether starts at its nearest point", () => {
    // a platform running north from [1, 1] to [3, 1], and a stop position east of its middle
    const outline: [number, number][] = [
        [1, 1],
        [3, 1],
    ]
    const pair: StopCollection = { platform: { ...element("way", 1, [2, 1]), outline }, stop: element("node", 2, [2.5, 1.2]) }
    const drawing = pairDrawing(pair, [2, 1])
    assert.deepEqual(drawing.outline, outline)
    assert.deepEqual(drawing.line?.[1], [2.5, 1.2])
    // the nearest point is on the platform, level with the stop position, not its middle
    const from = drawing.line?.[0]
    assert.ok(from && Math.abs(from[0] - 2.5) < 1e-6 && Math.abs(from[1] - 1) < 1e-9, `starts at ${from}`)
})

test("a platform way with no stop position is still drawn as its line", () => {
    const outline: [number, number][] = [
        [1, 1],
        [3, 1],
    ]
    const drawing = pairDrawing({ platform: { ...element("way", 1, [2, 1]), outline }, stop: null }, [2, 1])
    assert.deepEqual(drawing, { platform: true, outline, line: null, stopAt: null })
})
