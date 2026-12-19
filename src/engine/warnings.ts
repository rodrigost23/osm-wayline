// Checks on a calculated route. A warning is { severity, code, message, extra }:
// the code says which warning it is (see codes.ts), the message says it in English.
import {
    SEVERITY_HIGH,
    SEVERITY_LOW,
    SEVERITY_UNCHANGED,
    WARNING_DOUBLED_BACK,
    WARNING_END_NOT_REACHED,
    WARNING_MEMBER_NOT_FOUND,
    WARNING_MEMBER_WRONG_ROLE,
    WARNING_MEMBERS_NOT_LOADED,
    WARNING_MEMBERS_REMOVED,
    WARNING_NOT_ROUNDTRIP,
    WARNING_RELATION_INVALID,
    WARNING_RELATION_NOT_UPDATED,
    WARNING_ROUNDTRIP_VALUE,
    WARNING_ROUTE_GAP,
    WARNING_SEARCH_STOPPED,
    WARNING_STOPS_FAR_AWAY,
    WARNING_STOPS_NOT_REACHED,
    WARNING_TAGS_REMOVED,
    WARNING_TOO_FEW_STOPS,
    WARNING_TURN_RESTRICTION_AVOIDED,
    WARNING_TURN_RESTRICTION_BROKEN,
    WARNING_UNCHANGED,
    WARNING_WAYS_AFTER_END,
    WARNING_WAYS_BEFORE_START,
    WARNING_WAYS_NOT_USED,
} from "./codes.ts"
import { haversineDistance, lastPoint, latLngKey } from "./geo.ts"
import type { LatLng } from "./geo.ts"
import { relationLabel } from "./parentRelations.ts"
import { endsWhereItStarts, isRoundtrip } from "./relationBuilder.ts"
import type { BuiltRoute, RelationMember, RouteStop, SplitProblem } from "./relationBuilder.ts"
import type { FoundRoute, RouteWay } from "./route.ts"
import { bestOf, typedId } from "./stops.ts"
import type { Collection } from "./stops.ts"
import { sortStopsOnPath } from "./stopsOnPath.ts"
import { DESCRIPTIVE_KEYS } from "./tags.ts"
import type { Step, TurnRestriction } from "./turnRestrictions.ts"

// A warning. A turn restriction's also says which ways (`ways`) and where
// (`at`); a gap's, besides, the ends of its two ways across it (`ends`); the
// one about members that were not loaded lists them (`members`).
export type Warning = {
    severity: number
    code: string
    message: string
    extra: (string | number)[]
    ways?: string[]
    at?: LatLng | null
    ends?: LatLng[]
    members?: { type: string; id: number; role: string }[]
    after?: string | null
}

// The members that the route cannot use as they are (see codes.ts,
// WARNING_MEMBER_NOT_FOUND), and those the user removed or replaced.
// after: as in the warning.
export type MemberProblem = { type: string; id: number; role: string; after: string | null }
export type MemberProblems = { notFound?: MemberProblem[]; wrongRole?: MemberProblem[]; removed?: string[] }

// What the search found besides the path (see checkForIssues).
export type SearchResult = {
    restrictions?: TurnRestriction[]
    broken?: FoundRoute["brokenRestrictions"]
    doubledBack?: string[]
    stopped?: boolean
}

// Unused ways that the route would take if it ended or started elsewhere
// (see misplacedEnds).
type MisplacedEnd = { code: string; message: string; extra: string[] }

const FAR_AWAY_THRESHOLD = 120 // meters

// How far along the route from its end (or start) unused ways may meet it, to
// be taken as going on past the end (or leading up to the start).
const NEAR_ROUTE_END = 500 // meters

const warning = (severity: number, code: string, message: string, extra: (string | number)[] = []): Warning => ({ severity, code, message, extra })

// What the turn restrictions have to do with the route.
//
// Broken: the route makes a turn that a restriction does not allow. The
// search does that only to reach the end or a member stop (see route.ts).
//
// Avoided: a restriction is why a member way is not used. The route drives
// the restriction's from way (and its via ways) as the restriction has them,
// and the turn that is not allowed leads onto an unused member way: the to
// way of a "no" restriction, or any other way at the via node of an "only"
// restriction. Whether the route would take that way otherwise is not known;
// it is said as what the restriction does, next to the warning about the way.
//
// ways: Map of id -> way, the members; unusedWayIds: the members not on the route.
// -> warnings, one for each restriction, with `ways` (the ways the route
// turns into, or is kept from) and `at` (where the from way ends: the turn)
const turnRestrictionWarnings = (
    route: BuiltRoute,
    ways: Map<string, RouteWay>,
    unusedWayIds: string[],
    { restrictions = [], broken = [] }: SearchResult,
): Warning[] => {
    const valueOf = new Map(restrictions.map((restriction) => [restriction.id, restriction.value]))
    const named = (id: number): string => (valueOf.has(id) ? `${id} (${valueOf.get(id)})` : String(id))
    // where the from way of the restriction ends
    const turnAt = (id: number): LatLng | null => {
        for (const restriction of restrictions) {
            if (restriction.id !== id) continue
            const [fromId, forward] = restriction.from
            const fromWay = ways.get(fromId)
            if (fromWay) return forward ? lastPoint(fromWay.latLngs) : fromWay.latLngs[0]
        }
        return null
    }
    const collect = (byId: Map<number, string[]>, id: number, wayIds: string[]): void => {
        let collected = byId.get(id)
        if (!collected) byId.set(id, (collected = []))
        for (const wayId of wayIds) if (!collected.includes(wayId)) collected.push(wayId)
    }

    const brokenWays = new Map<number, string[]>()
    for (const [id, wayId] of broken) collect(brokenWays, id, [wayId])

    const unused = new Set(unusedWayIds)
    const stepKey = ([wayId, forward]: Step): string => `${wayId}:${forward ? "+" : "-"}`
    const driven = route.ways.map((routeWay) => stepKey([routeWay.way.id, !routeWay.reversed_latLngs]))
    const drives = (steps: Step[]): boolean => {
        const keys = steps.map(stepKey)
        return driven.some((_, i) => keys.every((key, j) => driven[i + j] === key))
    }
    // whether the way can be entered at the point
    const entersAt = (way: RouteWay, point: string): boolean =>
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        (latLngKey(way.latLngs[0]) === point && way.oneway !== -1) || (latLngKey(lastPoint(way.latLngs)) === point && way.oneway !== 1)

    const avoidedWays = new Map<number, string[]>()
    for (const { id, kind, from, via, to } of restrictions) {
        if (brokenWays.has(id) || !drives([from, ...via])) continue
        if (kind === "no") {
            const way = ways.get(to[0])
            if (way && unused.has(way.id) && way.oneway !== (to[1] ? -1 : 1)) collect(avoidedWays, id, [way.id])
        } else if (via.length === 0) {
            // the route drives it, so it is a member
            const fromWay = ways.get(from[0])
            if (!fromWay) throw new Error(`Way ${from[0]} that the route drives is not a member`)
            const turn = turnAt(id)
            if (turn === null) throw new Error(`the from way of restriction ${id} is not a member`)
            const point = latLngKey(turn)
            const others = fromWay.connectedTo.filter((wayId) => {
                if (wayId === to[0] || !unused.has(wayId)) return false
                // the unused ways are members
                const way = ways.get(wayId)
                if (!way) throw new Error(`Unused way ${wayId} is not a member`)
                return entersAt(way, point)
            })
            if (others.length > 0) collect(avoidedWays, id, others)
        }
    }

    return [
        ...[...brokenWays].map(([id, wayIds]) => ({
            ...warning(SEVERITY_LOW, WARNING_TURN_RESTRICTION_BROKEN, `The route makes a turn that turn restriction ${named(id)} does not allow`, [id]),
            ways: wayIds,
            at: turnAt(id),
        })),
        ...[...avoidedWays].map(([id, wayIds]) => ({
            ...warning(SEVERITY_LOW, WARNING_TURN_RESTRICTION_AVOIDED, `Turn restriction ${named(id)} does not allow the turn onto a way that is not used`, [id]),
            ways: wayIds,
            at: turnAt(id),
        })),
    ]
}

// Unused ways that go on from where the route ends, or lead up to where it
// starts. That happens when the first or the last way of the relation is not
// really where the route starts or ends: one added at the end of the list
// instead of in its place, say. Such an end is not a dead end among the
// members, while the unused ways that meet the route near it lead to one.
// -> [{ code, message, extra }]: extra is the dead end, where the route may
// really end (or start), then the other unused ways that lead there.
const misplacedEnds = (route: BuiltRoute, ways: Map<string, RouteWay>, unusedWayIds: string[], endWayId: string): MisplacedEnd[] => {
    if (route.ways.length === 0 || unusedWayIds.length === 0) return []
    const memberNeighbors = (id: string): string[] => (ways.get(id)?.connectedTo ?? []).filter((other) => other !== id && ways.has(other))

    // A dead end: a way with an end that no other member shares. (Ways are cut
    // where they meet, so they meet at their ends.)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const endsOf = (way: RouteWay): string[] => [latLngKey(way.latLngs[0]), latLngKey(lastPoint(way.latLngs))]
    const waysAtPoint = new Map<string, number>()
    for (const way of ways.values()) for (const key of new Set(endsOf(way))) waysAtPoint.set(key, (waysAtPoint.get(key) ?? 0) + 1)
    const isDeadEnd = (id: string): boolean => {
        const way = ways.get(id)
        return !way || endsOf(way).some((key) => waysAtPoint.get(key) === 1)
    }

    // the unused ways, in groups that are connected among themselves
    const unused = new Set(unusedWayIds)
    const groups: string[][] = []
    const grouped = new Set<string>()
    for (const id of unusedWayIds) {
        if (grouped.has(id)) continue
        const group: string[] = []
        const queue = [id]
        grouped.add(id)
        while (queue.length > 0) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const current = queue.shift()!
            group.push(current)
            for (const next of memberNeighbors(current))
                if (unused.has(next) && !grouped.has(next)) {
                    grouped.add(next)
                    queue.push(next)
                }
        }
        groups.push(group)
    }

    // how far along the route each of its ways starts
    const routeIds = route.ways.map((routeWay) => routeWay.way.id)
    const along: { id: string; startsAt: number; length: number }[] = []
    let total = 0
    for (const routeWay of route.ways) {
        along.push({ id: routeWay.way.id, startsAt: total, length: routeWay.way.length ?? 0 })
        total += routeWay.way.length ?? 0
    }

    // the dead end of the group farthest from where it meets the route
    const farthestDeadEnd = (group: string[], from: string[]): string | null => {
        const inGroup = new Set(group)
        const seen = new Set(from)
        let queue = [...from]
        let found: string | null = null
        while (queue.length > 0) {
            const deadEnds = queue.filter(isDeadEnd)
            const [deadEnd] = deadEnds
            if (deadEnd !== undefined) found = deadEnd
            const next: string[] = []
            for (const id of queue)
                for (const other of memberNeighbors(id))
                    if (inGroup.has(other) && !seen.has(other)) {
                        seen.add(other)
                        next.push(other)
                    }
            queue = next
        }
        return found
    }

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const startWayId = routeIds[0]!
    const endReached = routeIds.includes(endWayId)
    // the unused ways are members
    const lengthOf = (group: string[]): number =>
        group.reduce((sum, id) => {
            const way = ways.get(id)
            if (!way) throw new Error(`Unused way ${id} is not a member`)
            return sum + (way.length ?? 0)
        }, 0)

    // One of each at most, from the longest group down: two places to end
    // would not say which. On a short route, as a roundtrip that has lost its
    // middle, a group can be near both ends: it is taken for the end first.
    let afterEnd: MisplacedEnd | null = null
    let beforeStart: MisplacedEnd | null = null
    for (const group of [...groups].sort((a, b) => lengthOf(b) - lengthOf(a))) {
        if (afterEnd && beforeStart) break
        if (!group.some(isDeadEnd)) continue
        // the first and the last route way that the group meets
        let first: (typeof along)[number] | undefined
        let last: (typeof along)[number] | undefined
        for (const stretch of along)
            if (memberNeighbors(stretch.id).some((id) => group.includes(id))) {
                first ??= stretch
                last = stretch
            }
        if (first === undefined || last === undefined) continue

        // the ways of the group where it meets the given route way
        const meeting = (routeWayId: string): string[] => group.filter((id) => memberNeighbors(routeWayId).includes(id))
        const extra = (deadEnd: string): string[] => [deadEnd, ...group.filter((id) => id !== deadEnd)]

        const fromEnd = total - last.startsAt - last.length
        if (!afterEnd && endReached && !isDeadEnd(endWayId) && fromEnd <= NEAR_ROUTE_END) {
            const deadEnd = farthestDeadEnd(group, meeting(last.id))
            if (deadEnd !== null && deadEnd !== startWayId) {
                afterEnd = { code: WARNING_WAYS_AFTER_END, message: "Some ways go on past the end", extra: extra(deadEnd) }
                continue
            }
        }

        if (!beforeStart && !isDeadEnd(startWayId) && first.startsAt <= NEAR_ROUTE_END) {
            const deadEnd = farthestDeadEnd(group, meeting(first.id))
            if (deadEnd !== null && deadEnd !== endWayId)
                beforeStart = { code: WARNING_WAYS_BEFORE_START, message: "Some ways come before the start", extra: extra(deadEnd) }
        }
    }
    // TODO(ts-migration): cast to MisplacedEnd[], not checked
    return [afterEnd, beforeStart].filter(Boolean) as MisplacedEnd[]
}

// A gap between two pieces of the selected ways (see routeGaps).
// (`ends`: only the ends of ways that are neither the start nor the end)
type Gap = { ways: [string, string]; at: LatLng; ends: LatLng[] }

// The gaps that keep the route from its end: the members come in pieces that
// do not touch (ways touch where they share a node), and the start way is not
// in the piece of the end way. None when the route reaches its end, or when
// the end way is in the start way's piece and the route only cannot drive
// there (a one-way street against it, a turn that is not allowed).
//
// The pieces are joined from the start way's to the end way's by the shortest
// jumps between the ends of their ways, as the crow flies: a piece in between,
// such as the ways past a missing one, is gone through, so that each missing
// link is a gap of its own. A gap is said by the two ways whose ends are
// nearest across it, the one on the start side first.
//
// ways: Map of id -> way, the members.
// -> gaps in order from the start
const routeGaps = (route: BuiltRoute, ways: Map<string, RouteWay>, endWayId: string): Gap[] => {
    const startWayId = route.ways[0]?.way.id
    if (startWayId === undefined || !ways.has(startWayId) || !ways.has(endWayId)) return []
    if (route.ways.some((routeWay) => routeWay.way.id === endWayId)) return []

    // the pieces: way id -> the index of its piece
    const pieceOf = new Map<string, number>()
    const pieces: string[][] = []
    for (const id of ways.keys()) {
        if (pieceOf.has(id)) continue
        const piece: string[] = []
        const queue = [id]
        pieceOf.set(id, pieces.length)
        while (queue.length > 0) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const current = queue.pop()!
            piece.push(current)
            for (const other of ways.get(current)?.connectedTo ?? [])
                if (ways.has(other) && !pieceOf.has(other)) {
                    pieceOf.set(other, pieces.length)
                    queue.push(other)
                }
        }
        pieces.push(piece)
    }
    // every member is in a piece
    const from = pieceOf.get(startWayId)
    const to = pieceOf.get(endWayId)
    if (from === undefined || to === undefined) throw new Error("The start or end way is in no piece")
    if (from === to) return []

    // the ends of the ways of each piece, where another piece could have met it
    const endsOf = (piece: string[]): [string, LatLng][] =>
        piece.flatMap((id) => {
            const way = ways.get(id)
            if (!way) throw new Error(`Way ${id} of a piece is not a member`)
            const latLngs = way.latLngs
            return [[id, latLngs[0]] as const, [id, lastPoint(latLngs)] as const]
        })
    // the shortest jump from one piece to another: [metres, way in a, way in b, end in a, end in b]
    type Jump = [number, string, string, LatLng, LatLng]
    // each piece, with the ends of its ways, and what the search below finds
    // of it: the length of the shortest chain of jumps from the start's piece
    // to it, and the jump that reaches it on that chain, with the piece it is from
    type Node = { ends: [string, LatLng][]; distance: number; cameFrom: { jump: Jump; node: Node } | null }
    const nodes = pieces.map((piece): Node => ({ ends: endsOf(piece), distance: Infinity, cameFrom: null }))
    const jumpBetween = (a: Node, b: Node): Jump => {
        let best: Jump = [Infinity, "", "", [0, 0], [0, 0]]
        for (const [idA, endA] of a.ends)
            for (const [idB, endB] of b.ends) {
                const metres = haversineDistance(endA, endB)
                if (metres < best[0]) best = [metres, idA, idB, endA, endB]
            }
        return best
    }

    // the shortest chain of jumps from the start's piece to the end's (Dijkstra's
    // search, over the few pieces there are)
    const start = nodes[from]
    const end = nodes[to]
    if (!start || !end) throw new Error("The start or end way is in a piece that is not there")
    const done = new Set<Node>()
    start.distance = 0
    while (!done.has(end)) {
        let current: Node | null = null
        for (const node of nodes) if (!done.has(node) && (current === null || node.distance < current.distance)) current = node
        if (current === null || current.distance === Infinity) return []
        done.add(current)
        for (const next of nodes) {
            if (done.has(next)) continue
            const jump = jumpBetween(current, next)
            if (current.distance + jump[0] < next.distance) {
                next.distance = current.distance + jump[0]
                next.cameFrom = { jump, node: current }
            }
        }
    }

    const gaps: Gap[] = []
    for (let node = end; node !== start; ) {
        // every piece on the chain but the start's is reached by a jump
        const { cameFrom } = node
        if (!cameFrom) throw new Error("A piece on the chain of jumps is reached by none")
        const [, wayA, wayB, endA, endB] = cameFrom.jump
        // the red outline marks the ends of the ways either side, but not the start's or the end's
        const ends = [
            [wayA, endA],
            [wayB, endB],
        ]
            .filter(([id]) => id !== startWayId && id !== endWayId)
            .map(([, end]) => end as LatLng)
        gaps.unshift({ ways: [wayA, wayB], at: [(endA[0] + endB[0]) / 2, (endA[1] + endB[1]) / 2], ends })
        node = cameFrom.node
    }
    return gaps
}

// ways: Map of id -> way (the members); collections: the member stops;
// relationMembers: the relation's current members; hiddenMembers: those of
// them that were not loaded (see relationBuilder.keepHiddenMembers).
// search: { restrictions: the turn restrictions the search was given, broken:
// those the path breaks, doubledBack: the ways it drives out and back for no
// stop, stopped: whether it gave up, all three as route.searchRoute gives them }
export const checkForIssues = (
    route: BuiltRoute & { members: RelationMember[] },
    ways: Map<string, RouteWay>,
    endWayId: string,
    collections: RouteStop[],
    relationMembers: RelationMember[],
    hiddenMembers: RelationMember[] = [],
    search: SearchResult = {},
    memberProblems: MemberProblems = {},
): Warning[] => {
    const warnings: Warning[] = []
    if (search.stopped)
        warnings.push(
            warning(
                SEVERITY_HIGH,
                WARNING_SEARCH_STOPPED,
                "The selected ways are too complex: the search for the route was stopped, and this may not be the best route. Unselect ways that the route does not take.",
            ),
        )
    const routeWayIds = new Set(route.ways.map((routeWay) => routeWay.way.id))

    // with no ways driven out and back there is nothing to warn about
    if (search.doubledBack && search.doubledBack.length > 0)
        warnings.push(warning(SEVERITY_LOW, WARNING_DOUBLED_BACK, "The route drives some ways out and back without reaching a stop in between", search.doubledBack))

    let unusedWayIds = [...ways.keys()].filter((id) => !routeWayIds.has(id))
    warnings.push(...turnRestrictionWarnings(route, ways, unusedWayIds, search))

    // Ways that the route would take if it ended (or started) elsewhere are
    // said so, and not listed as unused: "Deselect all" would throw them away.
    for (const { code, message, extra } of misplacedEnds(route, ways, unusedWayIds, endWayId)) {
        warnings.push(warning(SEVERITY_HIGH, code, message, extra))
        unusedWayIds = unusedWayIds.filter((id) => !extra.includes(id))
    }

    // A gap first: the ways after it are not used, and the end and the stops
    // after it are not reached, only because of it. Those are said once it is
    // mended.
    const gaps = routeGaps(route, ways, endWayId)
    for (const gap of gaps)
        warnings.push({ ...warning(SEVERITY_HIGH, WARNING_ROUTE_GAP, "The route has a gap", gap.ways), ways: gap.ways, at: gap.at, ends: gap.ends })

    if (gaps.length === 0 && unusedWayIds.length > 0) warnings.push(warning(SEVERITY_HIGH, WARNING_WAYS_NOT_USED, "Some ways are not used", unusedWayIds))

    if (gaps.length === 0 && !routeWayIds.has(endWayId)) warnings.push(warning(SEVERITY_HIGH, WARNING_END_NOT_REACHED, "The stop point is not reached"))

    const farAway = sortStopsOnPath(
        collections,
        route.ways.map((routeWay) => routeWay.way),
    ).filter((entry) => entry.distanceFromNeighbor > FAR_AWAY_THRESHOLD)
    // with a gap, the stops after it are not reached, and their distances say nothing
    if (gaps.length === 0 && farAway.length > 0)
        warnings.push(
            warning(
                SEVERITY_LOW,
                WARNING_STOPS_FAR_AWAY,
                "Some stops are far away",
                farAway.map((entry) => typedId(bestOf(entry.collection))),
            ),
        )

    // The stops that were given and are not in the route. Counted, not just
    // looked up: a platform can be in two collections (with the stop position
    // on each of two tracks), and one of them being reached does not make the
    // other reached. The route's collections are not always the very objects
    // given (a stop position that is not on the path is left out of its
    // pair), so they are compared by the element a collection is known by:
    // by type and id, as a node and a way can have the same number, and the
    // warning names them so ("node/104"), as the stops far away are named.
    const countByElement = (list: Collection[]): Map<string, number> => {
        const counts = new Map<string, number>()
        for (const c of list) counts.set(typedId(bestOf(c)), (counts.get(typedId(bestOf(c))) ?? 0) + 1)
        return counts
    }
    const reached = countByElement(route.busStops)
    const notReached = [...countByElement(collections)].filter(([key, count]) => (reached.get(key) ?? 0) < count).map(([key]) => key)
    if (gaps.length === 0 && notReached.length > 0) warnings.push(warning(SEVERITY_HIGH, WARNING_STOPS_NOT_REACHED, "Some stops are not reached", notReached))

    if (route.busStops.length < 2) warnings.push(warning(SEVERITY_HIGH, WARNING_TOO_FEW_STOPS, "The route has less than 2 stops"))

    if (isRoundtrip(route) && route.latLngs.length > 0 && !endsWhereItStarts(route))
        warnings.push(warning(SEVERITY_LOW, WARNING_NOT_ROUNDTRIP, "The route is not a valid roundtrip"))

    const { roundtrip } = route.tags
    if (roundtrip !== undefined && roundtrip !== "yes" && roundtrip !== "no")
        warnings.push(warning(SEVERITY_LOW, WARNING_ROUNDTRIP_VALUE, `The tag roundtrip should be "yes" or "no". With "${roundtrip}" the route is not treated as a roundtrip`))

    const removed = DESCRIPTIVE_KEYS.filter((key) => route.tagChanges?.[key] === null)
    if (removed.length > 0) warnings.push(warning(SEVERITY_LOW, WARNING_TAGS_REMOVED, `You removed tags that a route should have: ${removed.join(", ")}`, removed))

    // Each member the route cannot use as it is, in its place among the stops.
    const kindWord = (role: string): string => (/^stop(_|$)/.test(role) ? "stop position" : "platform")
    const notFound = memberProblems.notFound ?? []
    for (const member of notFound) {
        const key = typedId(member)
        warnings.push({
            ...warning(SEVERITY_HIGH, WARNING_MEMBER_NOT_FOUND, `Missing ${key} (${kindWord(member.role)})`, [key]),
            members: [{ type: member.type, id: member.id, role: member.role }],
            after: member.after,
        })
    }
    for (const member of memberProblems.wrongRole ?? []) {
        const key = typedId(member)
        const wanted = kindWord(member.role)
        const is = wanted === "platform" ? "stop position" : "platform"
        warnings.push({
            ...warning(SEVERITY_HIGH, WARNING_MEMBER_WRONG_ROLE, `${key} is a ${is}, not a ${wanted}`, [key]),
            members: [{ type: member.type, id: member.id, role: member.role }],
            after: member.after,
        })
    }
    const removedMembers = memberProblems.removed ?? []
    if (removedMembers.length > 0)
        warnings.push(
            warning(
                SEVERITY_LOW,
                WARNING_MEMBERS_REMOVED,
                removedMembers.length === 1
                    ? `A member will be removed from the relation: ${removedMembers.join(", ")}`
                    : `${removedMembers.length} members will be removed from the relation: ${removedMembers.join(", ")}`,
                removedMembers,
            ),
        )

    // Each member once, with its role, which the page shows with it; those
    // reported above as missing are not repeated here.
    const missing = new Set(notFound.map(typedId))
    const hidden = new Map<string, { type: string; id: number; role: string }>()
    for (const member of hiddenMembers) {
        const key = typedId(member)
        if (!hidden.has(key) && !missing.has(key)) hidden.set(key, { type: member.type, id: Number(member.id), role: member.role })
    }
    if (hidden.size > 0)
        warnings.push({
            ...warning(SEVERITY_LOW, WARNING_MEMBERS_NOT_LOADED, "Some members cannot be shown here and are kept where they are in the member list", [...hidden.keys()]),
            members: [...hidden.values()],
        })

    const sameMember = (a: RelationMember, b: RelationMember): boolean => a.id === b.id && a.type === b.type && a.role === b.role
    const unchanged = (member: RelationMember, i: number): boolean => {
        const other = relationMembers[i]
        return other !== undefined && sameMember(member, other)
    }
    if (!route.tagChanges && route.members.length === relationMembers.length && route.members.every(unchanged))
        warnings.push(warning(SEVERITY_UNCHANGED, WARNING_UNCHANGED, "The route is unchanged"))

    // the most severe first
    return warnings.sort((a, b) => b.severity - a.severity)
}

// Warnings about the other relations of split ways that would be left as they
// are (see parentRelations.ts): problems as relationBuilder.splitRelationProblems
// gives them. High: the route cannot be uploaded with them.
export const checkSplitRelations = (problems: SplitProblem[]): Warning[] =>
    problems.map(({ relation, tags, problem, invalid }) => {
        const label = relationLabel(relation, tags)
        const id = relation["@id"]
        if (invalid)
            return warning(
                SEVERITY_HIGH,
                WARNING_RELATION_INVALID,
                `The route splits a way of ${label}, which is broken: ${problem}. Fix it on OpenStreetMap, or keep the route from splitting the way.`,
                [id],
            )
        const why = problem ?? (tags["type"] ? `relations of type "${tags["type"]}" are not updated` : "it has no type")
        return warning(
            SEVERITY_HIGH,
            WARNING_RELATION_NOT_UPDATED,
            `The route splits a way of ${label}, which this editor cannot update: ${why}. Export the change and edit it in another editor, or keep the route from splitting the way.`,
            [id],
        )
    })
