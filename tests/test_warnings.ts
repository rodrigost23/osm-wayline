// The checks on a calculated route (src/engine/warnings.ts), where they
// need more than the routes of test_route.ts can show.
import assert from "node:assert/strict"
import { test } from "node:test"

import type { LatLng, Line } from "../src/engine/geo.ts"
import type { BuiltRoute, RelationMember, RouteStop } from "../src/engine/relationBuilder.ts"
import type { RouteWay } from "../src/engine/route.ts"
import type { Stop } from "../src/engine/stops.ts"
import { checkForIssues } from "../src/engine/warnings.ts"
import type { Warning } from "../src/engine/warnings.ts"

// a way and stops with only what the checks read
const line: Line = [[47.6, -122.4], [47.6, -122.39]]
// TODO(ts-migration): cast to RouteWay, not checked
const way = { id: "1", latLngs: line } as RouteWay
// TODO(ts-migration): cast to Stop, not checked
const element = (type: string, id: string, latLng: LatLng): Stop => ({ type, id, name: "Hub", member: true, latLng }) as Stop

// what checkForIssues is given for a route along the one way, serving the given stops
const check = (sent: RouteStop[], reached: RouteStop[]): Warning[] => {
    // driven forwards: the way has no reversed_latLngs
    // TODO(ts-migration): cast to unknown as BuiltRoute & {, not checked
    const route = { ways: [{ way }], busStops: reached, latLngs: way.latLngs, members: [{ id: "1", type: "way", role: "" }], tags: { type: "route", route: "tram" } } as unknown as BuiltRoute & {
        members: RelationMember[]
    }
    return checkForIssues(route, new Map([[way.id, way]]), way.id, sent, [])
}
const notReached = (warnings: Warning[]): Warning | undefined => warnings.find((w) => w.code === "stops_not_reached")

test("a stop that the route does not pass is named in the warning", () => {
    const here = { platform: element("node", "10", [47.6001, -122.398]), stop: null }
    const there = { platform: element("node", "11", [47.6001, -122.396]), stop: null }
    const elsewhere = { platform: element("node", "12", [47.6001, -122.394]), stop: null }

    assert.equal(notReached(check([here, there, elsewhere], [here, there, elsewhere])), undefined)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(notReached(check([here, there, elsewhere], [here, elsewhere]))!.extra, ["node/11"])
})

test("of two stops with the same platform, the one not reached is named though the other was reached", () => {
    // a platform between two tracks, with a stop position on each
    const island = element("way", "20", [47.6001, -122.397])
    const east = { platform: island, stop: element("node", "21", [47.6002, -122.397]) }
    const west = { platform: island, stop: element("node", "22", [47.6, -122.397]) }
    const other = { platform: element("node", "10", [47.6001, -122.394]), stop: null }

    const warning = notReached(check([other, east, west], [other, west]))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(warning!.extra, ["way/20"], "there is something to show: the platform they share")
})

test("a stop is named with its type: a node and a way can have the same number", () => {
    const node = { platform: element("node", "40", [47.6001, -122.398]), stop: null }
    const way = { platform: element("way", "40", [47.6001, -122.394]), stop: null }

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(notReached(check([node, way], [node]))!.extra, ["way/40"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(notReached(check([node, way], [way]))!.extra, ["node/40"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([...notReached(check([node, way], []))!.extra].sort(), ["node/40", "way/40"])
})

test("a stop that is in the route as its platform alone counts as reached", () => {
    // the engine leaves a stop position that is not on the path out of its pair
    const pair = { platform: element("node", "30", [47.6001, -122.397]), stop: element("node", "31", [47.61, -122.397]) }
    const lone = { platform: element("node", "10", [47.6001, -122.394]), stop: null }
    const missed = { platform: element("node", "11", [47.6001, -122.392]), stop: null }

    const warning = notReached(check([pair, lone, missed], [{ platform: pair.platform, stop: null }, lone]))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(warning!.extra, ["node/11"])
})

test("a stop the route serves twice, as a roundtrip does its first, is not counted against another", () => {
    const first = { platform: element("node", "10", [47.6001, -122.398]), stop: null }
    const second = { platform: element("node", "11", [47.6001, -122.394]), stop: null }

    assert.equal(notReached(check([first, second], [first, second, first])), undefined)
})
