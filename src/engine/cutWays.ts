// How the ways a route uses are cut when it is uploaded
// (https://github.com/watmildon/humPTy-osm/issues/14).
//
// The editor cuts every way into pieces at each node it shares with another
// way, so that any junction can be clicked. Those pieces are not what is
// uploaded: a way is cut only where the route enters it, leaves it or turns
// round on it, and the pieces between those points are joined again, used and
// unused alike. A way used whole is not cut at all.
//
// The rule. A way has the editor pieces p1..pn, which meet at the points
// b1..b(n-1); b0 and bn are its ends. A stretch is a run of the path's ways, one
// after the other, that are pieces of one way driven on in one go: each piece
// number one more than the last, all driven forwards, or each one less, all
// driven backwards. Anything else starts a new stretch: the same piece again
// (the route turned round), or the next piece by number driven the other way,
// which happens on a way that meets itself, where the pieces that follow on
// along the route need not follow on along the way. A stretch over the pieces
// lo..hi runs from b(lo-1) to b(hi). The way is cut at both ends of every
// stretch, but never at b0 or bn. Uncut, each stretch is the whole way, one
// member. Cut, the pieces between the cuts are numbered from b0 ("123_2_3" is
// the second of three), and each stretch is the pieces it covers, in its
// direction. On a way of six pieces, rising numbers driven forwards and
// falling ones backwards:
//
//   path                        cuts         pieces                 members
//   1,2,3                       b3           1-3, 4-6               1-3
//   3,4                         b2 b4        1-2, 3-4, 5-6          3-4
//   1..6, or 6..1               none         the way                the way
//   4,5,6 ... 1,2,3             b3           1-3, 4-6               4-6 ... 1-3
//   1,2,3,3,2,1                 b3           1-3, 4-6               1-3, 1-3
//   1..6,6..1                   none         the way                the way, the way
//   1,2 ... 5,6                 b2 b4        1-2, 3-4, 5-6          1-2 ... 5-6
//   2,3,4,5 ... 4,3             b1 b2 b4 b5  1, 2, 3-4, 5, 6        2, 3-4, 5 ... 3-4
//
// A closed way (a roundabout) is cut the same way: its closing node is its
// b0 and bn, so no piece runs across it, and it stays a cut where joining
// across it would do; a route that drives across it has two members for that
// pass (joining across it would need every step that reads the pieces in
// order to handle a ring that starts part-way round). The pieces come from the
// piece numbers and the directions alone, so the member list can be made
// without the pieces' nodes.
import { elementId, splitElementId } from "./elementId.ts"
import { AssertionError } from "./errors.ts"

// An editor piece of a way, or a way that is not cut into pieces.
type EditorPiece = { id: string | number; nodes: number[] }
// A way of the path, driven backwards when it has reversed_latLngs.
export type PathEntry = { way: EditorPiece; reversed_latLngs?: unknown }
// A way that is not cut into pieces, or a stretch of pieces of one way.
type Stretch = { id: string } | { id?: undefined; wayId: number; count: number; first: number; last: number; backwards: boolean }
type PieceStretch = Extract<Stretch, { wayId: number }>

// The stretches of a path (route.ways: { way: { id }, reversed_latLngs }, an
// entry without reversed_latLngs driven forwards): { id } for a way that is not
// cut into pieces, { wayId, count, first, last } for a stretch of pieces.
// A piece's id has both of its numbers.
const stretchesOf = (path: PathEntry[]): Stretch[] => {
    const stretches: Stretch[] = []
    let current: PieceStretch | null = null
    for (const entry of path) {
        const id = entry.way.id
        const part = splitElementId(id)
        if (part.extraNum === null) {
            current = null
            stretches.push({ id: String(id) })
            continue
        }
        const backwards = Boolean(entry.reversed_latLngs)
        if (current && current.wayId === part.id) {
            if (current.count !== part.maxNum) throw new AssertionError(`Way ${part.id} is cut in two different ways: ${part.maxNum} and ${current.count} pieces`)
            if (current.backwards === backwards && part.extraNum === current.last + (backwards ? -1 : 1)) {
                current.last = part.extraNum
                continue
            }
        }
        // TODO(ts-migration): cast to number, not checked
        current = { wayId: part.id, count: part.maxNum as number, first: part.extraNum, last: part.extraNum, backwards }
        stretches.push(current)
    }
    return stretches
}

// The cuts of each way of the path that is in pieces: way id -> { count, bounds },
// where bounds are the points that start and end the uploaded pieces, b0 and
// bn included; [0, count] for a way that is not cut.
const cutsOf = (stretches: Stretch[]): Map<number, { count: number; bounds: number[] }> => {
    const cuts = new Map<number, { count: number; points: Set<number> }>()
    for (const stretch of stretches) {
        if (stretch.id !== undefined) continue
        let cut = cuts.get(stretch.wayId)
        if (!cut) cuts.set(stretch.wayId, (cut = { count: stretch.count, points: new Set([0, stretch.count]) }))
        const { points } = cut
        points.add(Math.min(stretch.first, stretch.last) - 1)
        points.add(Math.max(stretch.first, stretch.last))
    }
    return new Map([...cuts].map(([wayId, { count, points }]) => [wayId, { count, bounds: [...points].sort((a, b) => a - b) }]))
}

// The uploaded piece (1..) that holds editor piece k.
const pieceHolding = (bounds: number[], k: number): number => bounds.findIndex((point) => point >= k)

// The way members of a path (route.ways), in order: a way not in pieces as it
// is, a stretch of a way that is not cut as the way, and a stretch of a way
// that is cut as the uploaded pieces it covers.
export const cutMemberIds = (path: PathEntry[]): string[] => {
    const stretches = stretchesOf(path)
    const cuts = cutsOf(stretches)
    const result: string[] = []
    for (const stretch of stretches) {
        if (stretch.id !== undefined) {
            result.push(stretch.id)
            continue
        }
        // every stretch of a way in pieces has its cuts
        const cut = cuts.get(stretch.wayId)
        if (!cut) throw new Error(`Way ${stretch.wayId} has no cuts`)
        const { bounds } = cut
        if (bounds.length === 2) {
            result.push(String(stretch.wayId))
            continue
        }
        const pieces = bounds.length - 1
        const from = pieceHolding(bounds, stretch.first)
        const to = pieceHolding(bounds, stretch.last)
        const step = to >= from ? 1 : -1
        for (let k = from; k !== to + step; k += step) result.push(elementId(stretch.wayId, k, pieces))
    }
    return result
}

// The nodes of a way from those of its pieces, which share their end nodes.
export const joinedNodes = (pieces: { nodes: number[] }[]): number[] => pieces.flatMap((piece, i) => (i === 0 ? piece.nodes : piece.nodes.slice(1)))

// The ways a route cuts, and the pieces it uploads, from its path (route.ways)
// and the other editor pieces of its ways (route.extraWaysToUpdate).
// -> { splitWays: Set of way ids, piecesByWay: Map of way id -> Map of piece
// number -> piece id, pieces: Map of piece id -> { id, nodes }, pieceOf: Map of
// editor piece id -> the uploaded piece that holds it }
// Every editor piece of a way that is cut must be there: they are joined.
export type Cut = {
    splitWays: Set<number>
    piecesByWay: Map<number, Map<number, string>>
    pieces: Map<string, { id: string; nodes: number[] }>
    pieceOf: Map<string, string>
}

export const cutForUpload = (route: { ways: PathEntry[]; extraWaysToUpdate?: EditorPiece[] | null }): Cut => {
    const editorPieces = new Map<string, EditorPiece>()
    for (const way of [...route.ways.map((routeWay) => routeWay.way), ...(route.extraWaysToUpdate ?? [])]) editorPieces.set(String(way.id), way)

    const splitWays = new Set<number>()
    const piecesByWay = new Map<number, Map<number, string>>()
    const pieces = new Map<string, { id: string; nodes: number[] }>()
    const pieceOf = new Map<string, string>()
    const cuts = cutsOf(stretchesOf(route.ways))
    for (const [wayId, { count, bounds }] of [...cuts].sort((a, b) => a[0] - b[0])) {
        if (bounds.length === 2) continue

        const editorIds = Array.from({ length: count }, (_, i) => elementId(wayId, i + 1, count))
        const missing = editorIds.filter((id) => !editorPieces.has(id))
        if (missing.length > 0) throw new AssertionError(`Split ways are not complete: way ${wayId} lacks ${missing.join(", ")}`)

        splitWays.add(wayId)
        const numbered = new Map<number, string>()
        const total = bounds.length - 1
        let start: number | undefined
        for (const [k, end] of bounds.entries()) {
            if (start === undefined) {
                start = end
                continue
            }
            const held = editorIds.slice(start, end)
            start = end
            const id = elementId(wayId, k, total)
            // every one is there, as checked above
            const heldPieces = held.map((editorId) => {
                const piece = editorPieces.get(editorId)
                if (!piece) throw new Error(`Split ways are not complete: way ${wayId} lacks ${editorId}`)
                return piece
            })
            pieces.set(id, { id, nodes: joinedNodes(heldPieces) })
            numbered.set(k, id)
            for (const editorId of held) pieceOf.set(editorId, id)
        }
        piecesByWay.set(wayId, numbered)
    }
    return { splitWays, piecesByWay, pieces, pieceOf }
}
