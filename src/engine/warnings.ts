// Checks on a calculated route. A warning is { severity, code, message, extra }:
// the code says which warning it is (see codes.ts), the message says it in English.
import {
    SEVERITY_HIGH,
    SEVERITY_LOW,
    SEVERITY_UNCHANGED,
    WARNING_DOUBLED_BACK,
    WARNING_END_NOT_REACHED,
    WARNING_MEMBERS_NOT_LOADED,
    WARNING_NOT_ROUNDTRIP,
    WARNING_RELATION_INVALID,
    WARNING_RELATION_NOT_UPDATED,
    WARNING_ROUNDTRIP_VALUE,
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
import { latLngKey } from "./geo.ts"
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
// (`at`); the one about members that were not loaded lists them (`members`).
export type Warning = {
    severity: number
    code: string
    message: string
    extra: (string | number)[]
    ways?: string[]
    at?: LatLng | null
    members?: { type: string; id: number; role: string }[]
}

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
        const from = restrictions.find((restriction) => restriction.id === id && ways.has(restriction.from[0]))?.from
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        return from ? (from[1] ? ways.get(from[0])!.latLngs.at(-1)! : ways.get(from[0])!.latLngs[0]!) : null
    }
    const collect = (byId: Map<number, string[]>, id: number, wayIds: string[]): void => {
        if (!byId.has(id)) byId.set(id, [])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        for (const wayId of wayIds) if (!byId.get(id)!.includes(wayId)) byId.get(id)!.push(wayId)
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
        (latLngKey(way.latLngs[0]!) === point && way.oneway !== -1) || (latLngKey(way.latLngs.at(-1)!) === point && way.oneway !== 1)

    const avoidedWays = new Map<number, string[]>()
    for (const { id, kind, from, via, to } of restrictions) {
        if (brokenWays.has(id) || !drives([from, ...via])) continue
        if (kind === "no") {
            const way = ways.get(to[0])
            if (way && unused.has(way.id) && way.oneway !== (to[1] ? -1 : 1)) collect(avoidedWays, id, [way.id])
        } else if (via.length === 0) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const fromWay = ways.get(from[0])!
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const point = latLngKey(turnAt(id)!)
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const others = fromWay.connectedTo.filter((wayId) => wayId !== to[0] && unused.has(wayId) && entersAt(ways.get(wayId)!, point))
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
    const endsOf = (way: RouteWay): string[] => [latLngKey(way.latLngs[0]!), latLngKey(way.latLngs.at(-1)!)]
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
    const startsAt: number[] = []
    let total = 0
    for (const routeWay of route.ways) {
        startsAt.push(total)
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
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if (deadEnds.length > 0) found = deadEnds[0]!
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
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const lengthOf = (group: string[]): number => group.reduce((sum, id) => sum + (ways.get(id)!.length ?? 0), 0)

    // One of each at most, from the longest group down: two places to end
    // would not say which. On a short route, as a roundtrip that has lost its
    // middle, a group can be near both ends: it is taken for the end first.
    let afterEnd: MisplacedEnd | null = null
    let beforeStart: MisplacedEnd | null = null
    for (const group of [...groups].sort((a, b) => lengthOf(b) - lengthOf(a))) {
        if (afterEnd && beforeStart) break
        if (!group.some(isDeadEnd)) continue
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const indexes = routeIds.map((_, i) => i).filter((i) => memberNeighbors(routeIds[i]!).some((id) => group.includes(id)))
        if (indexes.length === 0) continue

        // the ways of the group where it meets the route way at index i
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const meeting = (i: number): string[] => group.filter((id) => memberNeighbors(routeIds[i]!).includes(id))
        const extra = (deadEnd: string): string[] => [deadEnd, ...group.filter((id) => id !== deadEnd)]

        const lastIndex = Math.max(...indexes)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const fromEnd = total - startsAt[lastIndex]! - (route.ways[lastIndex]!.way.length ?? 0)
        if (!afterEnd && endReached && !isDeadEnd(endWayId) && fromEnd <= NEAR_ROUTE_END) {
            const deadEnd = farthestDeadEnd(group, meeting(lastIndex))
            if (deadEnd !== null && deadEnd !== startWayId) {
                afterEnd = { code: WARNING_WAYS_AFTER_END, message: "Some ways go on past the end", extra: extra(deadEnd) }
                continue
            }
        }

        const firstIndex = Math.min(...indexes)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (!beforeStart && !isDeadEnd(startWayId) && startsAt[firstIndex]! <= NEAR_ROUTE_END) {
            const deadEnd = farthestDeadEnd(group, meeting(firstIndex))
            if (deadEnd !== null && deadEnd !== endWayId)
                beforeStart = { code: WARNING_WAYS_BEFORE_START, message: "Some ways come before the start", extra: extra(deadEnd) }
        }
    }
    // TODO(ts-migration): cast to MisplacedEnd[], not checked
    return [afterEnd, beforeStart].filter(Boolean) as MisplacedEnd[]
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

    // with no ways driven out and back the comparison is false
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (search.doubledBack?.length! > 0)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        warnings.push(warning(SEVERITY_LOW, WARNING_DOUBLED_BACK, "The route drives some ways out and back without reaching a stop in between", search.doubledBack!))

    let unusedWayIds = [...ways.keys()].filter((id) => !routeWayIds.has(id))
    warnings.push(...turnRestrictionWarnings(route, ways, unusedWayIds, search))

    // Ways that the route would take if it ended (or started) elsewhere are
    // said so, and not listed as unused: "Deselect all" would throw them away.
    for (const { code, message, extra } of misplacedEnds(route, ways, unusedWayIds, endWayId)) {
        warnings.push(warning(SEVERITY_HIGH, code, message, extra))
        unusedWayIds = unusedWayIds.filter((id) => !extra.includes(id))
    }

    if (unusedWayIds.length > 0) warnings.push(warning(SEVERITY_HIGH, WARNING_WAYS_NOT_USED, "Some ways are not used", unusedWayIds))

    if (!routeWayIds.has(endWayId)) warnings.push(warning(SEVERITY_HIGH, WARNING_END_NOT_REACHED, "The stop point is not reached"))

    const farAway = sortStopsOnPath(
        collections,
        route.ways.map((routeWay) => routeWay.way),
    ).filter((entry) => entry.distanceFromNeighbor > FAR_AWAY_THRESHOLD)
    if (farAway.length > 0)
        warnings.push(
            warning(
                SEVERITY_LOW,
                WARNING_STOPS_FAR_AWAY,
                "Some stops are far away",
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                farAway.map((entry) => typedId(bestOf(entry.collection)!)),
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
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        for (const c of list) counts.set(typedId(bestOf(c)!), (counts.get(typedId(bestOf(c)!)) ?? 0) + 1)
        return counts
    }
    const reached = countByElement(route.busStops)
    const notReached = [...countByElement(collections)].filter(([key, count]) => (reached.get(key) ?? 0) < count).map(([key]) => key)
    if (notReached.length > 0) warnings.push(warning(SEVERITY_HIGH, WARNING_STOPS_NOT_REACHED, "Some stops are not reached", notReached))

    if (route.busStops.length < 2) warnings.push(warning(SEVERITY_HIGH, WARNING_TOO_FEW_STOPS, "The route has less than 2 stops"))

    if (isRoundtrip(route) && route.latLngs.length > 0 && !endsWhereItStarts(route))
        warnings.push(warning(SEVERITY_LOW, WARNING_NOT_ROUNDTRIP, "The route is not a valid roundtrip"))

    const { roundtrip } = route.tags
    if (roundtrip !== undefined && roundtrip !== "yes" && roundtrip !== "no")
        warnings.push(warning(SEVERITY_LOW, WARNING_ROUNDTRIP_VALUE, `The tag roundtrip should be "yes" or "no". With "${roundtrip}" the route is not treated as a roundtrip`))

    const removed = DESCRIPTIVE_KEYS.filter((key) => route.tagChanges?.[key] === null)
    if (removed.length > 0) warnings.push(warning(SEVERITY_LOW, WARNING_TAGS_REMOVED, `You removed tags that a route should have: ${removed.join(", ")}`, removed))

    // Each member once, with its role, which the page shows with it.
    const hidden = new Map<string, { type: string; id: number; role: string }>()
    for (const member of hiddenMembers) {
        const key = typedId(member)
        if (!hidden.has(key)) hidden.set(key, { type: member.type, id: Number(member.id), role: member.role })
    }
    if (hidden.size > 0)
        warnings.push({
            ...warning(SEVERITY_LOW, WARNING_MEMBERS_NOT_LOADED, "Some members cannot be shown here and are kept where they are in the member list", [...hidden.keys()]),
            members: [...hidden.values()],
        })

    const sameMember = (a: RelationMember, b: RelationMember): boolean => a.id === b.id && a.type === b.type && a.role === b.role
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (!route.tagChanges && route.members.length === relationMembers.length && route.members.every((member, i) => sameMember(member, relationMembers[i]!)))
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
