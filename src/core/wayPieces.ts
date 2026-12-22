// Ways are cut into pieces wherever they meet another loaded way, and a piece's
// ID ("123_2_5": piece 2 of 5 of OSM way 123) depends on where the cuts are.
// Downloading more map adds cuts, so the pieces the user selected can come
// back with new IDs. Membership is therefore carried over by position: segment
// by segment (pairs of consecutive nodes), which do not depend on the cuts.
import { baseWayId } from "../engine/elementId.ts"
import type { LatLng, Line } from "../engine/geo.ts"
import { haversineDistance, lastPoint } from "../engine/geo.ts"

// a position is the engine's [lat, lon]
export type { LatLng }

// A loaded piece of a way, as the engine gives it (see overpass.ts).
export type WayPiece = {
    id: string
    member: boolean
    nodes: number[]
    latLngs: Line
    connectedTo: string[]
    midpoint: LatLng
    name?: string
    oneway?: number
    roundabout?: boolean
    length?: number
    turn_in_place_start?: boolean | undefined
    turn_in_place_end?: boolean | undefined
}

// The loaded pieces: { id: piece }.
export type Ways = Record<string, WayPiece>

// A piece as it was before, as remembered: by ID, and by its nodes where they were kept.
export type PreviousPiece = { id: string; member?: boolean; nodes?: number[] | undefined }

const segmentKey = (base: string | undefined, a: number, b: number): string => (a < b ? `${base}:${a}-${b}` : `${base}:${b}-${a}`)

const segmentKeys = (id: string, nodes: number[]): string[] => {
    const base = baseWayId(id)
    const keys: string[] = []
    // TODO(ts-migration): cast to number, not checked
    for (let i = 0; i + 1 < nodes.length; i++) keys.push(segmentKey(base, nodes[i] as number, nodes[i + 1] as number))
    return keys
}

// zero-length segments (repeated nodes) still count a little; i is a segment of the piece
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const segmentLength = (piece: WayPiece, i: number): number => Math.max(haversineDistance(piece.latLngs[i]!, piece.latLngs[i + 1]!), 0.01)

// Sets way.member on every piece in ways (as loaded: { id: piece }) from the
// previous pieces ([{ id, member, nodes? }]). A piece is a member when most of
// its length was in member pieces. A piece with no known segments, or when the
// previous pieces have no nodes, keeps the membership of the same ID.
export const carryOverMembership = (previous: PreviousPiece[], ways: Ways): void => {
    const byId = new Map<string, boolean | undefined>()
    const bySegment = new Map<string, boolean | undefined>()

    for (const piece of previous) {
        byId.set(piece.id, piece.member)
        if (!piece.nodes) continue
        for (const key of segmentKeys(piece.id, piece.nodes)) bySegment.set(key, piece.member)
    }

    for (const way of Object.values(ways)) {
        const keys = segmentKeys(way.id, way.nodes)
        let knownLength = 0
        let memberLength = 0

        for (const [i, key] of keys.entries()) {
            const member = bySegment.get(key)
            if (member === undefined) continue
            const length = segmentLength(way, i)
            knownLength += length
            if (member) memberLength += length
        }

        way.member = knownLength > 0 ? memberLength > knownLength / 2 : (byId.get(way.id) ?? false)
    }
}

// The piece in ways that covers most of previous ({ id, nodes? }), as for the
// start and end of the route; the piece with the same ID when nothing overlaps.
export const findPiece = (previous: PreviousPiece, ways: Ways): WayPiece | null => {
    if (previous.nodes) {
        const wanted = new Set(segmentKeys(previous.id, previous.nodes))
        const base = baseWayId(previous.id)
        let best: WayPiece | null = null
        let bestLength = 0

        for (const way of Object.values(ways)) {
            if (baseWayId(way.id) !== base) continue

            let length = 0
            for (const [i, key] of segmentKeys(way.id, way.nodes).entries()) if (wanted.has(key)) length += segmentLength(way, i)

            if (length > bestLength) {
                best = way
                bestLength = length
            }
        }

        if (best) return best
    }

    return ways[previous.id] ?? null
}

// What a draft keeps of the pieces: membership by ID, and the nodes of every
// piece of an OSM way that is (partly) a member or holds an endpoint, so the
// draft can be restored even if the cuts have changed by then.
export const piecesForDraft = (
    ways: Ways | null | undefined,
    endpointIds: (string | null | undefined)[],
): { ways: Record<string, boolean>; nodes: Record<string, number[]> } => {
    const pieces = Object.values(ways ?? {})
    const keepBases = new Set(endpointIds.filter((id): id is string => id != null).map(baseWayId))
    for (const piece of pieces) if (piece.member) keepBases.add(baseWayId(piece.id))

    const members: Record<string, boolean> = {}
    const nodes: Record<string, number[]> = {}
    for (const piece of pieces) {
        members[piece.id] = piece.member
        if (keepBases.has(baseWayId(piece.id))) nodes[piece.id] = piece.nodes
    }
    return { ways: members, nodes }
}

// The previous pieces stored in a draft (see piecesForDraft); drafts saved
// before nodes were kept have none, and are restored by ID.
export const piecesFromDraft = (draft: { ways: Record<string, boolean>; nodes?: Record<string, number[]> | undefined }): PreviousPiece[] =>
    Object.entries(draft.ways).map(([id, member]) => ({ id, member, nodes: draft.nodes?.[id] }))

// Every piece in ways that lies mostly within previous ({ id, nodes? }): what
// has become of a piece after the cuts changed. The piece with the same ID
// when previous has no nodes or nothing overlaps.
export const findPieces = (previous: PreviousPiece, ways: Ways): WayPiece[] => {
    if (previous.nodes) {
        const wanted = new Set(segmentKeys(previous.id, previous.nodes))
        const base = baseWayId(previous.id)
        const found: WayPiece[] = []

        for (const way of Object.values(ways)) {
            if (baseWayId(way.id) !== base) continue

            let total = 0
            let inside = 0
            for (const [i, key] of segmentKeys(way.id, way.nodes).entries()) {
                const length = segmentLength(way, i)
                total += length
                if (wanted.has(key)) inside += length
            }

            if (inside > total / 2) found.push(way)
        }

        if (found.length > 0) return found
    }

    const same = ways[previous.id]
    return same ? [same] : []
}

// Where a node is, by the loaded pieces ({ id: piece }) it is on, or null.
export const nodeLatLng = (ways: Ways | null | undefined, nodeId: number): LatLng | null => {
    for (const piece of Object.values(ways ?? {})) {
        const index = piece.nodes?.indexOf(nodeId) ?? -1
        // TODO(ts-migration): cast to LatLng, not checked
        if (index !== -1) return piece.latLngs[index] as LatLng
    }
    return null
}

// The end of a piece that is nearer to a position: { node, latLng }.
export const nearerEnd = (piece: WayPiece, latLng: LatLng): { node: number; latLng: LatLng } => {
    const last = piece.nodes.length - 1
    const lastLatLng = lastPoint(piece.latLngs)
    const index = haversineDistance(latLng, piece.latLngs[0]) <= haversineDistance(latLng, lastLatLng) ? 0 : last
    // TODO(ts-migration): cast to number, not checked
    return { node: piece.nodes[index] as number, latLng: index === 0 ? piece.latLngs[0] : lastLatLng }
}

// The lines with those that meet at an end made into one, so that what is drawn
// around them goes on from one to the next. Where more than two meet, two of
// them are joined.
export const joinedLines = (lines: LatLng[][]): LatLng[][] => {
    const same = (a: LatLng | undefined, b: LatLng | undefined): boolean => a?.[0] === b?.[0] && a?.[1] === b?.[1]
    // the two as one line, or null when they share no end
    const join = (a: LatLng[], b: LatLng[]): LatLng[] | null => {
        if (same(a.at(-1), b[0])) return [...a, ...b.slice(1)]
        if (same(a.at(-1), b.at(-1))) return [...a, ...b.toReversed().slice(1)]
        if (same(a[0], b.at(-1))) return [...b, ...a.slice(1)]
        if (same(a[0], b[0])) return [...b.toReversed(), ...a.slice(1)]
        return null
    }
    const joined: LatLng[][] = []
    for (let line of lines) {
        // the line may join two that were apart
        for (let i = 0; i < joined.length; i++) {
            const both = join(joined[i] as LatLng[], line)
            if (!both) continue
            line = both
            joined.splice(i, 1)
            i = -1
        }
        joined.push(line)
    }
    return joined
}

// Where the start and the end pins go: { start, stop }, positions or null.
// With a route that begins on the start way, the start pin is where the route
// begins, and with one that ends on the end way, the end pin is where it ends.
// Otherwise a pin is at the edge of its way (its first point for the start,
// its last for the end): before a route is calculated,
// when the calculation failed, or while the route shown is one calculated
// before that end was moved. A way can be long (tram tracks meet few other
// ways), and its middle far from where the route ends
// (https://github.com/watmildon/humPTy-osm/issues/79).
// route: { ways: [{ way }], latLngs }, or null.
type RouteWay = { way?: { id: string } | null }

export const endpointPositions = (
    startWay: WayPiece | null | undefined,
    stopWay: WayPiece | null | undefined,
    route: { ways?: RouteWay[] | null; latLngs?: LatLng[] | null } | null | undefined,
): { start: LatLng | null; stop: LatLng | null } => {
    const routeWays = (route?.latLngs?.length ?? 0) > 0 ? (route?.ways ?? []) : []
    const onRoute = (way: WayPiece | null | undefined, routeWay: RouteWay | undefined) => Boolean(way && routeWay && routeWay.way?.id === way.id)
    // a route way is there only when the route has points, so these are there too
    // TODO(ts-migration): cast to LatLng[], not checked
    const points = route?.latLngs as LatLng[]
    return {
        // TODO(ts-migration): cast to LatLng, not checked
        start: onRoute(startWay, routeWays[0]) ? (points[0] as LatLng) : (startWay ? (startWay.latLngs[0] as LatLng) : null),
        // TODO(ts-migration): cast to LatLng, not checked
        stop: onRoute(stopWay, routeWays.at(-1)) ? (points.at(-1) as LatLng) : (stopWay ? lastPoint(stopWay.latLngs) : null),
    }
}
