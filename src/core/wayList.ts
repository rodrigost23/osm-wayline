// The list of the route's ways, as the Ways tab shows it: a row for each OSM
// way in the order the route drives them, a row where the route has a gap, and
// the selected ways the route does not use. No DOM.
import { baseWayId } from "../engine/elementId.ts"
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
}

export const wayList = ({ ways, route, gaps, startWayId, endWayId }: WayListInput): WayList => {
    const members = Object.values(ways).filter((way) => way.member)
    const rows: WayListRow[] = []

    // Puts a piece in the last row when it is the same way driven the same way,
    // else in a new row.
    const add = (pieceId: string, direction: WayRow["direction"]) => {
        const id = baseWayId(pieceId)
        const name = ways[pieceId]?.name ?? ""
        let row = rows.at(-1)
        if (row?.kind !== "way" || row.id !== id || row.direction !== direction) {
            row = { kind: "way", id, name, direction, pieces: [], start: false, end: false }
            rows.push(row)
        }
        row.pieces.push(pieceId)
        row.name ||= name
        row.start ||= pieceId === startWayId
        row.end ||= pieceId === endWayId
    }

    // the selected pieces that have no row yet
    const left = new Set(members.map((way) => way.id))

    for (const { id, reversed } of route ?? []) {
        add(id, reversed ? "backward" : "forward")
        left.delete(id)
    }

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
        const together = [...left].sort((a, b) => baseWayId(a).localeCompare(baseWayId(b), "en", { numeric: true }))
        for (const id of together) add(id, null)
    }

    return { rows, ways: new Set(members.map((way) => baseWayId(way.id))).size, gaps: shownGaps.length }
}
