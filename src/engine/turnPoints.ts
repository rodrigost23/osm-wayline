// Turn-round points: the nodes where the route may turn round and drive back
// along the way it came by, which is then listed twice, out and back
// (https://github.com/watmildon/humPTy-osm/issues/66).
//
// The map gives some of them: a node tagged highway=turning_circle, for which
// the download sets turn_in_place_start or turn_in_place_end on the pieces
// that end there (see overpass.ts). But a bus also turns round at a junction,
// in a yard, or at the end of a road with nothing mapped on it, and only
// someone who knows the route can say where. So the others are chosen: by the
// user, and before that by the relation, which lists a way twice in a row
// where the route drives it out and back.
//
// A turn-round point is the id of an OSM node. It does something where a
// piece of a way on the route ends at that node: the search may turn round
// there, as at a turning circle, and does when that makes the better route
// (see route.ts). Node ids stay what they are when more map cuts the ways
// into other pieces.

import type { OsmRelation } from "./osm.ts"

// The roles of a way that the route drives on.
export const WAY_ROLES = ["", "forward", "backward", "route"]

// The turn-round points that the relation's member list says. A way listed
// twice in a row is driven out and back: the route turns round at the end it
// did not come in by, which is the end the way before it (or, at the start of
// the list, the way after it) does not touch. Where that does not say which
// end (the way is not loaded, is closed, or touches its neighbour at both
// ends or at neither), there is no point: the user can still mark one.
// ways: Map of piece id -> piece; idMap: Map of OSM way id -> its piece ids,
// in order (see overpass.organizeWays).
// -> [node id], in the order of the list
// Every piece in idMap is in ways, and every piece has nodes.
export const relationTurnNodes = (relation: Pick<OsmRelation, "members">, ways: Map<string, { nodes: number[] }>, idMap: Map<number, string[]>): number[] => {
    const refs = relation.members.filter((m) => m.type === "way" && WAY_ROLES.includes(m.role)).map((m) => m.ref)

    const nodesOf = (ref: number) =>
        (idMap.get(ref) ?? []).flatMap((pieceId) => {
            const piece = ways.get(pieceId)
            if (!piece) throw new Error(`Way ${pieceId} is in the way ids but not in the ways`)
            return piece.nodes
        })
    // the end of the way that the other way does not touch, or null; nodes is not empty
    const farEnd = (nodes: number[], other: number[]): number | null => {
        const touching = new Set(other)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [first, last] = [nodes[0]!, nodes.at(-1)!]
        if (touching.has(first) === touching.has(last)) return null
        return touching.has(first) ? last : first
    }

    const turnNodes = new Set<number>()
    // the second way of a pair is the same turn as the first
    let pairedWithPrevious = false
    for (const [i, ref] of refs.entries()) {
        if (pairedWithPrevious) {
            pairedWithPrevious = false
            continue
        }
        if (ref !== refs[i + 1]) continue
        pairedWithPrevious = true

        const nodes = nodesOf(ref)
        if (nodes.length > 0 && nodes[0] !== nodes.at(-1)) {
            const neighbor = i > 0 ? refs[i - 1] : refs[i + 2]
            const node = neighbor === undefined ? null : farEnd(nodes, nodesOf(neighbor))
            if (node !== null) turnNodes.add(node)
        }
    }
    return [...turnNodes]
}

// The piece as the search is to read it: one that ends at a turn-round point
// can be turned on there. turnNodes: Set of node ids. A copy when that
// changes the piece.
// A way has two nodes at least.
export const withTurnNodes = <Way extends { nodes?: number[]; turn_in_place_start?: boolean | undefined; turn_in_place_end?: boolean | undefined }>(way: Way, turnNodes: Set<number>): Way => {
    if (turnNodes.size === 0 || !way.nodes) return way
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const start = turnNodes.has(way.nodes[0]!)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const end = turnNodes.has(way.nodes.at(-1)!)
    if ((!start || way.turn_in_place_start) && (!end || way.turn_in_place_end)) return way
    return { ...way, turn_in_place_start: way.turn_in_place_start || start, turn_in_place_end: way.turn_in_place_end || end }
}
