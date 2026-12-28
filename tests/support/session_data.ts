// Made-up results of the engine's query, for the tests of the page's session
// and its queues.
import type { QueryResult, Route } from "../../src/core/session.ts"
import type { StopCollection, StopElement } from "../../src/core/stops.ts"
import type { Line } from "../../src/engine/geo.ts"
import type { LatLng, WayPiece } from "../../src/core/wayPieces.ts"

export const latLngOf = (node: number): LatLng => [47.6 + node * 0.001, -122.4]
// a way's nodes: two or more, as on OpenStreetMap
type Nodes = [number, number, ...number[]]
const lineOf = ([first, second, ...rest]: Nodes): Line => [latLngOf(first), latLngOf(second), ...rest.map(latLngOf)]
// two-way, not a roundabout; its length is not used
export const piece = (id: string, nodes: Nodes, member = false): WayPiece => ({
    id,
    nodes,
    latLngs: lineOf(nodes),
    midpoint: latLngOf(nodes[0]),
    member,
    connectedTo: [],
    oneway: 0,
    roundabout: false,
    length: 0,
})
// A stop element as the engine gives it (see stopFromData in engine/stops.ts),
// with what a test leaves out empty: no tags and no name, no membership, in no
// stop area. id: the element's number on OpenStreetMap, which the engine gives
// as text.
export const engineStop = ({ id, ...given }: Partial<Omit<StopElement, "id">> & Pick<StopElement, "type"> & { id: number }): StopElement => ({
    member: null,
    latLng: [0, 0],
    tags: {},
    name: "",
    groupName: "",
    highway: null,
    public_transport: "",
    stopArea: null,
    ...given,
    id: String(id),
})
export const platform = (id: number, member: boolean): StopCollection => ({ platform: engineStop({ type: "node", id, member, latLng: latLngOf(id), name: `Stop ${id}` }), stop: null })

// A result of the engine's query. Ways 1 to 3 and stops 101 and 102 are on
// the route as it is on OpenStreetMap; way 4 and stop 103 are not. Way 3 has
// a short first segment (nodes 3 to 4) and a long second one (4 to 6).
// more: other parts of the result, given as they are
type ResultOptions = { pieces?: WayPiece[]; stops?: StopCollection[]; start?: string; stop?: string; [part: string]: unknown }

export const result = ({ pieces, stops, start = "1", stop = "3", ...more }: ResultOptions = {}): QueryResult => {
    pieces ??= [piece("1", [1, 2], true), piece("2", [2, 3], true), piece("3", [3, 4, 6], true), piece("4", [6, 7])]
    const ways = Object.fromEntries(pieces.map((p) => [p.id, p]))
    return {
        ways,
        busStops: stops ?? [platform(101, true), platform(102, true), platform(103, false)],
        startWay: ways[start],
        stopWay: ways[stop],
        tags: { type: "route", route: "bus" },
        nameOrRef: "Line 5",
        relationVersion: 7,
        downloadHistory: { session: "a", history: [[{ x: 1, y: 1 }]] },
        downloadTriggers: { 4: [{ x: 4, y: 1 }] },
        bounds: { minlat: 47.6, minlon: -122.4, maxlat: 47.61, maxlon: -122.4 },
        // what a relation with nothing else to say has
        fetchMerge: false,
        unmatchedMembers: [],
        unsupportedWays: [],
        restrictions: [],
        turnNodes: [],
        overpassTimestamp: null,
        dataSource: "Overpass",
        ...more,
    }
}

// A calculated route with nothing on it.
export const emptyRoute = (): Route => ({ ways: [], latLngs: [], busStops: [], tags: {}, members: [], warnings: [] })
