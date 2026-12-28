// Adding a stop position on a road for a platform, or a platform beside one for
// a stop position: where it goes, the change in
// the session, and what the engine makes of it.
import assert from "node:assert/strict"
import { test } from "node:test"

import { newPlatformEntry, newStopEntry, pairEntry, stopEntry } from "../src/core/history.ts"
import { NEW_STOP_REACH, nearestOnRoute, newPlatformNode, newStopNode, offersNewPlatform, offersNewStop, placementAt, platformPlacementAt } from "../src/core/newStops.ts"
import { createSession } from "../src/core/session.ts"
import type { Session } from "../src/core/session.ts"
import type { StopCollection } from "../src/core/stops.ts"
import type { LatLng } from "../src/core/wayPieces.ts"
import { createEngine } from "../src/engine/engine.ts"
import { insertNewNodes, travelDirection } from "../src/engine/newNodes.ts"
import type { NewNode, NewStopPosition } from "../src/engine/newNodes.ts"
import { engineStop, latLngOf, result } from "./support/session_data.ts"
import { makeWorld } from "./support/world.ts"

// beside way 2 (nodes 2 to 3, going north along longitude -122.4), about 10 m east of its middle
const BESIDE: LatLng = [47.6025, -122.39987]

const platform: StopCollection = { platform: engineStop({ type: "node", id: 101, member: true, latLng: BESIDE, name: "Stop 101", tags: { name: "Stop 101" } }), stop: null }
const data = (stops: StopCollection[] = [platform]) => result({ stops: structuredClone(stops) })

const opened = (query = data()) => {
    const session = createSession()
    session.open(5)
    session.load(query)
    return session
}

const add = (session: Session) => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const placement = nearestOnRoute(BESIDE, session.ways!, NEW_STOP_REACH)!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const node = newStopNode(placement, platform.platform!, session.newNodes, "bus")
    session.commit(newStopEntry("Add a stop position", "node,101", node, session))
    return node
}
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const pairsShown = (session: Session) => session.stops!.map((c) => [c.platform?.id ?? null, c.stop?.id ?? null])

test("a new stop position goes on the nearest segment of the route", () => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const ways = opened().ways!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const placement = nearestOnRoute(BESIDE, ways, NEW_STOP_REACH)!
    assert.deepEqual([placement.wayId, placement.afterNode, placement.beforeNode], [2, 2, 3])
    assert.ok(Math.abs(placement.at - 0.5) < 0.001)
    assert.ok(Math.abs(placement.latLng[1] + 122.4) < 1e-9)
    assert.equal(nearestOnRoute([47.6025, -122.399], ways, NEW_STOP_REACH), null)
    // never on top of a node, and not on a way off the route
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const atNode = nearestOnRoute(latLngOf(2), ways, NEW_STOP_REACH)!
    assert.ok(atNode.at > 0 && atNode.at < 1)
    assert.equal(nearestOnRoute(latLngOf(7), ways, NEW_STOP_REACH), null)
})

test("the pointer snaps to the point beside the platform", () => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const ways = opened().ways!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const at = (lat: number) => placementAt([lat, -122.4], platform.platform!, ways, 3)?.latLng[0]
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(Math.abs(at(47.60252)! - 47.6025) < 1e-9, "2 m from it")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(Math.abs(at(47.6026)! - 47.6026) < 1e-9, "11 m from it")
    assert.equal(at(47.603), undefined, "out of the platform's reach")
})

test("a platform mapped as a way counts from its closest point", () => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const ways = opened().ways!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const snapped = (outline: LatLng[], middle: LatLng) => placementAt([47.6025, -122.4], engineStop({ type: "way", id: 9, latLng: middle, outline }), ways, 200)!.latLng[0]
    // beside the road all along: beside its middle
    assert.ok(Math.abs(snapped([[47.6021, -122.39987], [47.6029, -122.39987]], BESIDE) - 47.6025) < 1e-6)
    // at an angle: at the end that is closest
    assert.ok(Math.abs(snapped([[47.6024, -122.39995], [47.6027, -122.3998]], [47.60255, -122.39988]) - 47.6024) < 1e-6)
    // its middle out of reach, one end not
    const long = engineStop({ type: "way", id: 9, member: true, latLng: [47.6025, -122.3993], outline: [[47.6025, -122.39987], [47.6025, -122.3987]] })
    assert.ok(offersNewStop(long, ways, { route: "bus" }))
})

test("one is offered on a bus or trolleybus route", () => {
    const { ways } = opened()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const offered = (route: string) => offersNewStop(platform.platform!, ways!, { route })
    assert.ok(offered("bus"))
    assert.ok(offered("trolleybus"))
    assert.ok(!offered("tram"))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(offersNewStop({ ...platform.platform!, member: false }, ways!, { route: "bus" }))
})

test("adding one for a platform off the route puts both on it", () => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const session = opened(data([{ platform: { ...platform.platform!, member: false }, stop: null }]))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const members = () => [session.stops![0]!.platform!.member, session.stops![0]!.stop?.member]
    add(session)
    assert.deepEqual(members(), [true, true])
    session.undo()
    assert.deepEqual(members(), [false, undefined])
})

test("taking the stop off the route takes the added stop position away", () => {
    const session = opened()
    add(session)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [collection] = session.stops!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Remove", collection!, false, session))
    assert.deepEqual(pairsShown(session), [["101", null]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stops![0]!.platform!.member, false)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.calcInput()!["newNodes"], undefined)

    session.undo()
    assert.deepEqual(pairsShown(session), [["101", "-1"]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([session.stops![0]!.platform!.member, session.stops![0]!.stop!.member], [true, true])
    session.redo()
    assert.deepEqual(pairsShown(session), [["101", null]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stops![0]!.platform!.member, false)
})

test("adding one pairs it with the platform, and undo, redo and unpair follow", () => {
    const session = opened()
    const node = add(session)
    assert.deepEqual(node.tags, { public_transport: "stop_position", bus: "yes", name: "Stop 101" })
    assert.equal(node.id, -1)
    assert.deepEqual(pairsShown(session), [["101", "-1"]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.stops![0]!.stop!.member, true)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.calcInput()!["newNodes"], [node])

    session.undo()
    assert.deepEqual(pairsShown(session), [["101", null]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.calcInput()!["newNodes"], undefined)

    session.redo()
    assert.deepEqual(pairsShown(session), [["101", "-1"]])

    session.commit(pairEntry("Unpair", "node,101", null, session))
    assert.deepEqual(pairsShown(session), [["101", null]])
    session.undo()
    assert.deepEqual(pairsShown(session), [["101", "-1"]])
})

test("more map and a draft keep it, a relation loaded afresh does not", () => {
    const session = opened()
    add(session)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { draft, history } = session.toDraft()!

    session.load({ ...data(), fetchMerge: true })
    assert.deepEqual(pairsShown(session), [["101", "-1"]])

    const restored = createSession()
    restored.open(5)
    restored.load(data(), { ...draft, history })
    assert.deepEqual(pairsShown(restored), [["101", "-1"]])
    restored.undo()
    restored.redo()
    assert.deepEqual(pairsShown(restored), [["101", "-1"]])

    session.load(data())
    assert.deepEqual(pairsShown(session), [["101", null]])
})

test("the node goes between its two neighbours, in order along the way", () => {
    const node = (id: number, at: number): NewStopPosition => ({ id, wayId: 2,afterNode: 2, beforeNode: 3, at, latLng: [0, 0], tags: {} })
    assert.deepEqual(insertNewNodes([1, 2, 3], [node(-1, 0.8), node(-2, 0.2)]).refs, [1, 2, -2, -1, 3])
    assert.deepEqual(insertNewNodes([2, 5, 3], [node(-1, 0.5)]).placed, [])
})

test("the direction is told on a two-way road only", () => {
    const node: NewStopPosition = { id: -1, wayId: 2, afterNode: 2, beforeNode: 3, at: 0.5, latLng: [0, 0], tags: {} }
    const over = (reversed: boolean, oneway = 0) => ({ way: { id: "2", nodes: [2, 3], oneway }, reversed_latLngs: reversed })
    assert.equal(travelDirection(node, [over(false)]), "forward")
    assert.equal(travelDirection(node, [over(true)]), "backward")
    assert.equal(travelDirection(node, [over(false), over(true)]), "both")
    assert.equal(travelDirection(node, [over(false, 1)]), "")
    assert.equal(travelDirection(node, []), null)
})

test("the change creates the node and puts it in its way", async () => {
    const xml = (nodes: number[]) =>
        `<osm version="0.6"><way id="2" version="4" changeset="5" timestamp="2026-01-01T00:00:00Z" user="u" uid="7">${nodes.map((ref) => `<nd ref="${ref}"/>`).join("")}<tag k="name" v="Main Street"/></way></osm>`
    let wayNodes = [2, 3]
    // a new one each time: an engine keeps what it downloaded for a while
    const engine = () => createEngine({
        transport: async (_method, url) => {
            if (url.includes("/0.6/ways.json")) return { status: 200, text: JSON.stringify({ elements: [{ type: "way", id: 2, nodes: wayNodes }] }) }
            if (url.includes("/0.6/ways")) return { status: 200, text: xml(wayNodes) }
            if (url.includes("/0.6/nodes.json")) return { status: 200, text: JSON.stringify({ elements: [] }) }
            if (url.includes("/0.6/relations.json"))
                return { status: 200, text: JSON.stringify({ elements: [{ type: "relation", id: 1, version: 3, members: [], tags: { type: "route" } }] }) }
            return { status: 200, text: '<osm version="0.6"><relation id="1" version="3"><tag k="type" v="route"/></relation></osm>' }
        },
    })
    const newNode: NewNode = { id: -1, wayId: 2, afterNode: 2, beforeNode: 3, at: 0.5, latLng: [47.6025, -122.4], tags: { public_transport: "stop_position" } }
    const route = {
        ways: [{ way: { id: "2", nodes: [2, 3], oneway: 0 }, reversed_latLngs: true }],
        latLngs: [],
        busStops: [],
        tags: {},
        extraWaysToUpdate: [],
        members: [
            { id: -1, type: "node", role: "stop" },
            { id: "2", type: "way", role: "" },
        ],
        newNodes: [newNode],
    }
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const change = () => engine().call("download_osm_change", { relationId: 1, route } as never)

    const osc = await change()
    assert.match(osc, /<node id="-1" lat="47.6025000" lon="-122.4000000">/)
    assert.match(osc, /<tag k="direction" v="backward">/)
    assert.match(osc, /<way id="2" version="4">\s*<nd ref="2">\s*<\/nd>\s*<nd ref="-1">\s*<\/nd>\s*<nd ref="3">/)
    assert.ok(osc.indexOf("<create>") < osc.indexOf("<modify>"))

    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const summary = await engine().call("review_osm_change", { relationId: 1, route } as never)
    assert.deepEqual(summary.newNodes, [{ id: "-1", wayId: "2", wayName: "Main Street", tags: { public_transport: "stop_position", direction: "backward" } }])

    // the two nodes are no longer neighbours
    wayNodes = [2, 9, 3]
    await assert.rejects(change(), /Way 2 was modified/)
})

test("on a way that the route splits, the node goes into the piece that has its neighbours", async () => {
    const engine = createEngine({
        transport: async (_method, url) => {
            if (url.includes("/0.6/ways.json")) return { status: 200, text: JSON.stringify({ elements: [] }) }
            if (url.includes("/0.6/ways"))
                return { status: 200, text: '<osm version="0.6"><way id="2" version="4"><nd ref="2"/><nd ref="3"/><nd ref="4"/></way></osm>' }
            if (url.includes("/0.6/relations.json"))
                return { status: 200, text: JSON.stringify({ elements: [{ type: "relation", id: 1, version: 3, members: [], tags: { type: "route" } }] }) }
            if (url.includes("/0.6/nodes.json")) return { status: 200, text: JSON.stringify({ elements: [] }) }
            if (url.includes("/0.6/relations")) return { status: 200, text: '<osm version="0.6"><relation id="1" version="3"><tag k="type" v="route"/></relation></osm>' }
            // no other relation has the way
            return { status: 200, text: JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements: [] }) }
        },
    })
    await engine.call("configure", { overpassUrls: ["https://overpass.example/api"], website: "W" })
    const route = {
        ways: [{ way: { id: "2_2_2", nodes: [3, 4], oneway: 1 } }],
        latLngs: [],
        busStops: [],
        tags: {},
        extraWaysToUpdate: [{ id: "2_1_2", nodes: [2, 3] }],
        members: [
            { id: -1, type: "node", role: "stop" },
            { id: "2_2_2", type: "way", role: "" },
        ],
        newNodes: [{ id: -1, wayId: 2, afterNode: 3, beforeNode: 4, at: 0.5, latLng: [47.6035, -122.4], tags: {} }],
    }

    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const osc = await engine.call("download_osm_change", { relationId: 1, route } as never)
    assert.match(osc, /<nd ref="3">\s*<\/nd>\s*<nd ref="-1">\s*<\/nd>\s*<nd ref="4">/)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(osc.match(/<nd ref="-1">/g)!.length, 1)
    // the road is one-way
    assert.ok(!osc.includes('k="direction"'))
})

// --- a new platform for a stop position ---

// node 3, where way 2 meets way 3, both going north
const AT_NODE = latLngOf(3)
// the point so many metres north and east of it
const fromStop = (north: number, east: number): LatLng => [AT_NODE[0] + north / 110_540, AT_NODE[1] + east / (111_320 * Math.cos((AT_NODE[0] * Math.PI) / 180))]
const metresFromStop = ([lat, lon]: LatLng) => [(lat - AT_NODE[0]) * 110_540, (lon - AT_NODE[1]) * 111_320 * Math.cos((AT_NODE[0] * Math.PI) / 180)]

const position = (member = true): StopCollection => ({
    platform: null,
    stop: engineStop({ type: "node", id: 201, member, latLng: AT_NODE, name: "Central (5)", tags: { name: "Central", ref: "5", highway: "bus_stop" }, highway: "bus_stop" }),
})
const addPlatform = (session: Session) => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const stop = session.stops![0]!.stop!
    const node = newPlatformNode(fromStop(0, 8), stop, session.newNodes, "bus")
    session.commit(newPlatformEntry("Add a platform", "node,201", node, session))
    return node
}
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const members = (session: Session) => session.stops!.map((c) => [c.platform?.member ?? null, c.stop?.member ?? null])

test("a new platform goes off the road, within reach of the stop position", () => {
    const { ways } = opened(data([position()]))
    const at = (north: number, east: number) => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const found = platformPlacementAt(fromStop(north, east), position().stop!, ways!)
        return found && metresFromStop(found).map((metres) => Math.round(metres * 10) / 10)
    }
    // either side, where the pointer is
    assert.deepEqual(at(10, 10), [10, 10])
    assert.deepEqual(at(-10, -10), [-10, -10])
    // nearly straight across the road: straight across, as far from the stop position
    assert.deepEqual(at(2, 10), [0, 10.2])
    assert.deepEqual(at(-2, -10), [0, -10.2])
    assert.equal(at(0, 1.5), null, "on the road")
    assert.equal(at(0, 31), null, "out of reach")
})

test("a new platform is offered for a stop position on a road of the route", () => {
    const { ways } = opened(data([position()]))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const offered = (route: string, latLng = AT_NODE) => offersNewPlatform({ ...position().stop!, latLng }, ways!, { route })
    assert.ok(offered("bus"))
    assert.ok(offered("trolleybus"))
    assert.ok(!offered("tram"))
    assert.ok(!offered("bus", fromStop(0, 5)), "not a node of a road")
    assert.ok(!offered("bus", latLngOf(7)), "a node of a way off the route")
})

test("adding a platform pairs it, and undo, redo, unpair and taking off leave the stop position as it was", () => {
    for (const onRoute of [true, false]) {
        const session = opened(data([position(onRoute)]))
        const node = addPlatform(session)
        assert.deepEqual(node.tags, { public_transport: "platform", highway: "bus_stop", bus: "yes", name: "Central", ref: "5" })
        assert.deepEqual(pairsShown(session), [["-1", "201"]])
        assert.deepEqual(members(session), [[true, true]])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.equal(session.stops![0]!.platform!.name, "Central (5)")
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.deepEqual(session.calcInput()!["newNodes"], [node])

        session.undo()
        assert.deepEqual(pairsShown(session), [[null, "201"]])
        assert.deepEqual(members(session), [[null, onRoute]])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.equal(session.calcInput()!["newNodes"], undefined)

        session.redo()
        assert.deepEqual(pairsShown(session), [["-1", "201"]])
        assert.deepEqual(members(session), [[true, true]])
    }

    const session = opened(data([position()]))
    addPlatform(session)

    // unpaired, the stop position stays on the route
    session.commit(pairEntry("Unpair", "node,-1", null, session))
    assert.deepEqual(pairsShown(session), [[null, "201"]])
    assert.deepEqual(members(session), [[null, true]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.calcInput()!["newNodes"], undefined)
    session.undo()
    assert.deepEqual(members(session), [[true, true]])

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    session.commit(stopEntry("Remove", session.stops![0]!, false, session))
    assert.deepEqual(pairsShown(session), [[null, "201"]])
    assert.deepEqual(members(session), [[null, false]])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.calcInput()!["newNodes"], undefined)
    session.undo()
    assert.deepEqual(pairsShown(session), [["-1", "201"]])
    assert.deepEqual(members(session), [[true, true]])
})

test("a draft keeps a new platform", () => {
    const session = opened(data([position()]))
    addPlatform(session)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { draft, history } = session.toDraft()!

    const restored = createSession()
    restored.open(5)
    restored.load(data([position()]), { ...draft, history })
    assert.deepEqual(pairsShown(restored), [["-1", "201"]])
    assert.deepEqual(members(restored), [[true, true]])
})

test("the change creates the platform and takes highway=bus_stop off the stop position", async () => {
    const nodeXml = (tags: string) => `<osm version="0.6"><node id="201" version="2" changeset="5" timestamp="2026-01-01T00:00:00Z" user="u" uid="7" lat="47.603" lon="-122.4">${tags}</node></osm>`
    const tagged = '<tag k="highway" v="bus_stop"/><tag k="name" v="Central"/><tag k="public_transport" v="stop_position"/>'
    let tags = tagged
    const engine = () => createEngine({
        transport: async (_method, url) => {
            if (url.includes("/0.6/nodes.json")) return { status: 200, text: JSON.stringify({ elements: [] }) }
            if (url.includes("/0.6/nodes")) return { status: 200, text: nodeXml(tags) }
            if (url.includes("/0.6/relations.json"))
                return { status: 200, text: JSON.stringify({ elements: [{ type: "relation", id: 1, version: 3, members: [], tags: { type: "route" } }] }) }
            return { status: 200, text: '<osm version="0.6"><relation id="1" version="3"><tag k="type" v="route"/></relation></osm>' }
        },
    })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const node = newPlatformNode([47.603, -122.3999], position().stop!, [], "bus")
    const route = (highway: string | null, withPlatform = true) => ({
        ways: [],
        latLngs: [],
        busStops: [{ platform: withPlatform ? { type: "node", id: -1 } : null, stop: { type: "node", id: 201, highway } }],
        tags: {},
        extraWaysToUpdate: [],
        members: [{ id: 201, type: "node", role: "stop" }, ...(withPlatform ? [{ id: -1, type: "node", role: "platform" }] : [])],
        ...(withPlatform ? { newNodes: [node] } : {}),
    })
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const change = (of: unknown) => engine().call("download_osm_change", { relationId: 1, route: of } as never)

    const osc = await change(route("bus_stop"))
    assert.match(osc, /<create>\s*<node id="-1" lat="47.6030000" lon="-122.3999000">/)
    const modified = osc.slice(osc.indexOf("<modify>"))
    assert.match(modified, /<node id="201" version="2" lat="47.603" lon="-122.4">/)
    assert.ok(!modified.includes('v="bus_stop"'))
    assert.ok(modified.includes('v="stop_position"'))

    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const summary = await engine().call("review_osm_change", { relationId: 1, route: route("bus_stop") } as never)
    assert.deepEqual(summary.newNodes, [{ id: "-1", tags: node.tags }])
    assert.deepEqual(summary.untaggedStops, [{ id: "201", name: "Central" }])

    // a stop position without the tag, or one that has lost it since, is left alone
    assert.ok(!(await change(route(null))).includes('<node id="201"'))
    tags = '<tag k="public_transport" v="stop_position"/>'
    assert.ok(!(await change(route("bus_stop"))).includes('<node id="201"'))
    // and so is every stop position when no platform is created
    tags = tagged
    assert.ok(!(await change(route("bus_stop", false))).includes("<node "))
})

test("a calculated route takes a new platform as a member and uploads it with the moved tag", async () => {
    // one road going north, a stop position in its middle
    const world = makeWorld({
        nodes: { 1: [47.6, -122.4], 2: [47.601, -122.4], 3: [47.602, -122.4] },
        nodeTags: { 2: { public_transport: "stop_position", highway: "bus_stop", bus: "yes", name: "Central" } },
        ways: { 10: { nodes: [1, 2, 3], tags: { highway: "residential" } } },
        relations: {
            1: { tags: { type: "route", route: "bus", "public_transport:version": "2" }, members: [["node", 2, "stop"], ["way", 10, ""]] },
        },
    })
    const engine = createEngine({ transport: world.transport })
    const query = await engine.call("query", { relationId: 1 })

    const session = createSession()
    session.open(1)
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    session.load(query as never)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const stop = session.stops![0]!.stop!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(offersNewPlatform(stop, session.ways!, session.tags))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const node = newPlatformNode(platformPlacementAt([47.601, -122.3999], stop, session.ways!)!, stop, session.newNodes, "bus")
    session.commit(newPlatformEntry("Add a platform", "node,2", node, session))

    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const route = await engine.call("calc_route", session.calcInput() as never)
    assert.deepEqual(
        route.members.map((member) => [member.type, Number(member.id), member.role]),
        // the only stop, at the start of the route
        [["node", 2, "stop_entry_only"], ["node", -1, "platform_entry_only"], ["way", 10, ""]],
    )
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const summary = await engine.call("review_osm_change", { relationId: 1, route } as never)
    assert.deepEqual(summary.newNodes.map((created) => created.id), ["-1"])
    assert.deepEqual(summary.untaggedStops, [{ id: "2", name: "Central" }])
})
