// The list of the route's ways, as the Ways tab shows it: a row for each OSM
// way in the order the route drives them, a row where the route has a gap, a way
// the route should use and does not next to the way closest to it, and the other
// selected ways the route does not use at the end. No DOM.
import { WARNING_WAYS_NOT_USED } from "../engine/codes.ts"
import { baseWayId } from "../engine/elementId.ts"
import { haversineDistance } from "../engine/geo.ts"
import type { LatLng } from "../engine/geo.ts"
import type { Ways } from "./wayPieces.ts"

export type WayRow = {
    kind: "way"
    id: string // of the OSM way
    name: string // "" when it has none
    // along the OSM way or against it; null for a way the route does not drive
    direction: "forward" | "backward" | null
    pieces: string[] // the ids of the loaded pieces the row stands for
    start: boolean // holds the start of the route
    end: boolean // holds the end of the route
    unused: boolean // an error: the route leaves it out
}

export type GapRow = {
    kind: "gap"
    // the pieces on either side of it, and the OSM ways they are of
    pieces: [string, string]
    from: string
    to: string
    ends: LatLng[]
    at: LatLng | null
}

// The rows under it are of ways the route does not use.
export type UnusedRow = { kind: "unused" }

export type WayListRow = WayRow | GapRow | UnusedRow

// ways: how many OSM ways are selected.
export type WayList = { rows: WayListRow[]; ways: number; gaps: number }

export type ListGap = { pieces: [string, string]; ends?: LatLng[] | undefined; at?: LatLng | null | undefined }

export type WayListInput = {
    ways: Ways
    // the route's pieces in order, and whether each is driven against its way;
    // null when there is no route
    route: { id: string; reversed: boolean }[] | null
    gaps: ListGap[] // in order from the start
    startWayId: string | null
    endWayId: string | null
    // the pieces the route's warning says are not used
    unused?: string[]
}

// The pieces a route's warnings say it should use and does not.
export const unusedWayIds = (route: { warnings: { [key: string]: unknown }[] } | null): string[] =>
    route?.warnings.flatMap((warning) => (warning["code"] === WARNING_WAYS_NOT_USED ? (warning["extra"] as string[]) : [])) ?? []

// The route piece each of the given pieces is closest to: the one it is joined to, through others of
// them if need be, else the one nearest as the crow flies. -> index in the route -> ids
const anchors = (ways: Ways, route: { id: string }[], unused: string[]): Map<number, string[]> => {
    const result = new Map<number, string[]>()
    const left = new Set(unused)
    const put = (index: number, id: string) => result.set(index, [...(result.get(index) ?? []), id])
    // out from the route, a step at a time, so that each goes to the fewest ways away
    let reached = route.map(({ id }, index) => ({ id, index }))
    while (reached.length > 0 && left.size > 0) {
        reached = reached.flatMap(({ id, index }) =>
            (ways[id]?.connectedTo ?? [])
                .filter((other) => left.delete(other))
                .map((other) => {
                    put(index, other)
                    return { id: other, index }
                }),
        )
    }
    for (const id of left) {
        let best = { index: route.length - 1, metres: Infinity }
        for (const [index, piece] of route.entries())
            for (const a of ways[id]?.latLngs ?? [])
                for (const b of ways[piece.id]?.latLngs ?? []) {
                    const metres = haversineDistance(a, b)
                    if (metres < best.metres) best = { index, metres }
                }
        put(best.index, id)
    }
    return result
}

export const wayList = ({ ways, route, gaps, startWayId, endWayId, unused = [] }: WayListInput): WayList => {
    const members = Object.values(ways).filter((way) => way.member)
    const rows: WayListRow[] = []

    // Puts a piece in the last row when it is the same way driven the same way,
    // else in a new row.
    const add = (pieceId: string, direction: WayRow["direction"], isUnused = false) => {
        const id = baseWayId(pieceId)
        const name = ways[pieceId]?.name ?? ""
        let row = rows.at(-1)
        if (row?.kind !== "way" || row.id !== id || row.direction !== direction || row.unused !== isUnused) {
            row = { kind: "way", id, name, direction, pieces: [], start: false, end: false, unused: isUnused }
            rows.push(row)
        }
        row.pieces.push(pieceId)
        row.name ||= name
        row.start ||= pieceId === startWayId
        row.end ||= pieceId === endWayId
    }

    // the selected pieces that have no row yet
    const left = new Set(members.map((way) => way.id))

    const byWay = (a: string, b: string): number => baseWayId(a).localeCompare(baseWayId(b), "en", { numeric: true })

    // The unused ones go after the row of their closest way, once that row is complete.
    const near = anchors(ways, route ?? [], route ? unused.filter((id) => left.has(id)) : [])
    let waiting: string[] = []
    const flush = () => {
        for (const id of waiting.sort(byWay)) add(id, null, true)
        waiting = []
    }
    for (const [index, { id, reversed }] of (route ?? []).entries()) {
        const direction = reversed ? "backward" : "forward"
        const row = rows.at(-1)
        if (row?.kind === "way" && (row.id !== baseWayId(id) || row.direction !== direction)) flush()
        add(id, direction)
        left.delete(id)
        for (const other of near.get(index) ?? []) {
            waiting.push(other)
            left.delete(other)
        }
    }
    flush()

    // The pieces left that are joined to the given one, each after one it
    // touches; they are taken out of those left.
    const joinedTo = (first: string): string[] => {
        const found: string[] = []
        const queue = [first]
        while (queue.length > 0) {
            const id = queue.pop() as string
            if (!left.delete(id)) continue
            found.push(id)
            queue.push(...(ways[id]?.connectedTo ?? []))
        }
        return found
    }

    const shownGaps = route ? gaps : []
    for (const [index, gap] of shownGaps.entries()) {
        const [before, after] = gap.pieces
        // what is left on the start's side leads up to the first gap
        if (index === 0) for (const id of joinedTo(before).reverse()) add(id, null)
        rows.push({ kind: "gap", pieces: gap.pieces, from: baseWayId(before), to: baseWayId(after), ends: gap.ends ?? [], at: gap.at ?? null })
        for (const id of joinedTo(after)) add(id, null)
    }

    if (left.size > 0) {
        if (route) rows.push({ kind: "unused" })
        // one row for each way, with its pieces together
        for (const id of [...left].sort(byWay)) add(id, null)
    }

    return { rows, ways: new Set(members.map((way) => baseWayId(way.id))).size, gaps: shownGaps.length }
}
