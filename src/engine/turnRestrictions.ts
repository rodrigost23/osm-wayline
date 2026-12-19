// Turn restrictions, read from the downloaded map for the route search.
//
// A turn restriction is a relation with a from way, a via node or via ways,
// and a to way. A "no" restriction (no_left_turn, no_u_turn, no_entry ...)
// forbids going from the from way, through the via, on to the to way. An
// "only" restriction (only_straight_on ...) forbids going from the from way,
// through the via, on to any other way.
//
// The search does not obey them: it ranks a route that breaks one lower, and
// the route then comes with a warning (see route.ts and warnings.ts). People
// map routes as the buses run, and now and then a restriction is wrong, or
// misses its exception for buses.
//
// Which restrictions hold for a bus (and a trolleybus):
//   - restriction:bus, or else restriction:psv, whatever else is tagged
//   - or else restriction, unless except lists bus or psv
//   - with the old type=restriction:hgv and the like, restriction is for
//     those vehicles only: it holds for type=restriction:bus and :psv
// Restrictions for other vehicles (restriction:hgv ...) do not. Neither do
// those that hold at some times only (restriction:conditional, or day_on,
// hour_on and the like): a route runs at many times of day, and the search
// cannot know which.
//
// Trams get none: restrictions are mapped for the road, not for the track.
//
// A restriction is read only when it is whole and clear: its ways downloaded
// as roads, the from and to ways ending at the via node, or the via ways in
// one line between them, and no way a closed one. Anything else is left out,
// without a word: it cannot be told what it forbids.

import type { OsmRelation } from "./osm.ts"
import type { Tags } from "./tags.ts"

// A piece of a way and how it is driven: [piece id, forward]
export type Step = [pieceId: string, forward: boolean]
export type BusRestriction = { kind: "no" | "only"; value: string }
export type TurnRestriction = { id: number; kind: "no" | "only"; value: string; from: Step; via: Step[]; to: Step }

// The pieces of the via ways from one end to the other, and the node where they come out.
type Line = { steps: Step[]; exit: number }

const BUS_VEHICLES = new Set(["bus", "psv"])
const TIMES = ["day_on", "day_off", "hour_on", "hour_off"]
const VALUE = /^(no|only)_(left_turn|right_turn|straight_on|u_turn)$|^no_(entry|exit)$/

// The restriction a relation with these tags puts on a bus:
// { kind: "no" or "only", value: "no_left_turn" }, or null for none.
export const busRestriction = (tags: Tags): BusRestriction | null => {
    const type = tags["type"] ?? ""
    if (type !== "restriction" && !type.startsWith("restriction:")) return null
    if (TIMES.some((key) => key in tags)) return null

    let value = tags["restriction:bus"] ?? tags["restriction:psv"]
    if (value === undefined) {
        const vehicle = type.slice("restriction:".length) // "" for type=restriction
        if (vehicle && !BUS_VEHICLES.has(vehicle)) return null
        const excepted = (tags["except"] ?? "").split(";").some((part) => BUS_VEHICLES.has(part.trim()))
        if (excepted) return null
        value = tags["restriction"]
    }
    if (value === undefined || !VALUE.test(value)) return null
    return { kind: value.startsWith("only_") ? "only" : "no", value }
}

// The restrictions of the relations, in terms of the pieces the ways are cut
// into (see overpass.organizeWays):
//   [{ id, kind, value, from, via, to }]
// id: the relation; from and to: a piece and how it is driven, [piece id,
// forward]; via: the pieces between them in the order driven, likewise, and
// empty for a via node. A relation with several from ways (no_entry) or
// several to ways (no_exit) gives one for each pair.
// relations: as Overpass and the OpenStreetMap API give them in JSON.
// ways: Map of piece id -> { nodes }; idMap: Map of way id -> its piece ids, in order.
// Every piece in idMap is in ways, and every piece has nodes.
export const buildTurnRestrictions = (relations: OsmRelation[], ways: Map<string, { nodes: number[] }>, idMap: Map<number, string[]>): TurnRestriction[] => {
    const pieceNodes = (pieceId: string): number[] => {
        const piece = ways.get(pieceId)
        if (!piece) throw new Error(`Way ${pieceId} is in the way ids but not in the ways`)
        return piece.nodes
    }
    // the way's first and last node, or null for a way that is not there or is closed
    const endsOf = (wayId: number): { pieceIds: string[]; first: number; last: number } | null => {
        const pieceIds = idMap.get(wayId)
        if (!pieceIds?.length) return null
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const first = pieceNodes(pieceIds[0]!)[0]!
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const last = pieceNodes(pieceIds.at(-1)!).at(-1)!
        return first === last ? null : { pieceIds, first, last }
    }
    // The piece of the way at the node, driven towards the node (arriving)
    // or away from it. null when the way does not end there.
    const pieceAt = (wayId: number, node: number, arriving: boolean): Step | null => {
        const ends = endsOf(wayId)
        if (!ends) return null
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (ends.first === node) return [ends.pieceIds[0]!, !arriving]
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (ends.last === node) return [ends.pieceIds.at(-1)!, arriving]
        return null
    }
    // The pieces of the way, driven from the node at one of its ends to the
    // other: { steps, exit }, or null.
    const along = (wayId: number, node: number): Line | null => {
        const ends = endsOf(wayId)
        if (!ends) return null
        if (ends.first === node) return { steps: ends.pieceIds.map((id): Step => [id, true]), exit: ends.last }
        if (ends.last === node) return { steps: [...ends.pieceIds].reverse().map((id): Step => [id, false]), exit: ends.first }
        return null
    }
    // The via ways as one line from the node: { steps, exit }, or null.
    const line = (wayIds: number[], node: number): Line | null => {
        const remaining = [...wayIds]
        const steps: Step[] = []
        while (remaining.length > 0) {
            const next = remaining.map((wayId) => along(wayId, node))
            // TODO(ts-migration): cast to Line[], not checked
            const found = next.filter(Boolean) as Line[]
            if (found.length !== 1) return null // a gap, or a fork
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            remaining.splice(next.indexOf(found[0]!), 1)
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            steps.push(...found[0]!.steps)
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            node = found[0]!.exit
        }
        return { steps, exit: node }
    }

    const restrictions: TurnRestriction[] = []
    for (const relation of relations) {
        const restriction = busRestriction(relation.tags ?? {})
        if (!restriction) continue

        const members = relation.members ?? []
        const waysOf = (role: string) => members.filter((member) => member.role === role && member.type === "way").map((member) => member.ref)
        const from = waysOf("from")
        const to = waysOf("to")
        const via = members.filter((member) => member.role === "via")
        if (from.length === 0 || to.length === 0 || via.length === 0) continue
        // several from ways are for no_entry, several to ways for no_exit
        if (restriction.kind === "only" && (from.length > 1 || to.length > 1)) continue

        const viaNodes = via.filter((member) => member.type === "node").map((member) => member.ref)
        const viaWays = via.filter((member) => member.type === "way").map((member) => member.ref)
        if (viaNodes.length + viaWays.length !== via.length) continue
        if (viaNodes.length > 0 && (viaNodes.length > 1 || viaWays.length > 0)) continue

        for (const fromWay of from) {
            // where the from way meets the via, and the way through it
            let through: { arrive: Step | null; steps: Step[]; exit: number } | null = null
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if (viaNodes.length === 1) through = { arrive: pieceAt(fromWay, viaNodes[0]!, true), steps: [], exit: viaNodes[0]! }
            else {
                const ends = endsOf(fromWay)
                const lines = (ends ? [ends.first, ends.last] : []).map((node) => ({ node, line: line(viaWays, node) })).filter((found) => found.line)
                // one line from one end of the from way, or it is not clear which is meant
                // TODO(ts-migration): cast to Line, not checked; a value is asserted not to be null or undefined, not checked
                if (lines.length === 1) through = { arrive: pieceAt(fromWay, lines[0]!.node, true), ...(lines[0]!.line as Line) }
            }
            if (!through?.arrive) continue

            for (const toWay of to) {
                const leave = pieceAt(toWay, through.exit, false)
                if (!leave) continue
                // back along the way it came, on the spot: not a turn the search makes
                if (through.steps.length === 0 && leave[0] === through.arrive[0]) continue
                restrictions.push({ id: relation.id, kind: restriction.kind, value: restriction.value, from: through.arrive, via: through.steps, to: leave })
            }
        }
    }
    return restrictions
}
