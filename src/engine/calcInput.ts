// Builds the input of calc_route from what query returned and what the user
// chose since. The page, the tests and scripts all use this one function.
import { baseWayId } from "./elementId.ts"
import type { NewNode } from "./newNodes.ts"
import { typedId } from "./stops.ts"
import type { TagChanges, Tags } from "./tags.ts"
import type { TurnRestriction } from "./turnRestrictions.ts"

// A way and a stop element as the calculation reads them; the page's have more.
export type InputWay = { id: string; member?: boolean | null }
export type InputElement = { type: string; id: string | number; member?: boolean | null }
export type InputCollection = { platform?: InputElement | null | undefined; stop?: InputElement | null | undefined }

// What the user can choose for a stop, which overrides every other rule for
// its role (relationBuilder.ts, buildMembers): served both ways (the plain
// role), entry only or exit only. A collection carries the choice as
// `entryExit`; one without it gets its role by those rules.
export const ENTRY_EXIT_CHOICES = ["entry_and_exit", "entry_only", "exit_only"]

// The base way of a piece id ("123_2_5" -> "123"), or null for a way that was
// not cut into pieces.
const pieceBase = (id: string): string | null => (id.indexOf("_") > 0 ? baseWayId(id) : null)

// ways: every loaded way, { id: way }, with `member` set for those on the route.
// busStops: every loaded stop collection, with `member` set likewise, and
// `entryExit` where the user chose one (see ENTRY_EXIT_CHOICES).
// startWay, stopWay: ids of the first and the last way of the route.
//
// The calculation also gets what was loaded at all, on the route or not:
// loaded.ways, the OSM ids of the ways ("123", also for its pieces), and
// loaded.stops, the elements of the stop collections ("node/1"). A member of
// the relation that is in neither was not loaded, and is kept as it is; one
// that was loaded and is not on the route is taken out
// (https://github.com/watmildon/humPTy-osm/issues/19).
//
// The calculation gets the ways on the route, and with them the other pieces
// of every way that is on the route in part: the change has to split such a
// way, which takes all of its pieces. The first and the last way are included
// even when they are not marked as on the route.
//
// restrictions: the turn restrictions on the loaded ways, as query gave them.
// The calculation gets those whose from way is on the route: no other can
// bear on it.
//
// turnNodes: the nodes where the route may turn round and drive back the way
// it came (see turnPoints.ts): those query gave, with what the user changed.
//
// tags: the relation's tags, with the user's changes made. tagChanges: those
// changes (see tags.ts); without any, the input does not mention them.
export const buildCalcInput = <Way extends InputWay, C extends InputCollection>({
    relationId,
    ways,
    busStops,
    startWay,
    stopWay,
    tags,
    restrictions = [],
    turnNodes = [],
    tagChanges = {},
    memberFixes = {},
    newNodes = [],
}: {
    relationId: number | null
    ways: Record<string, Way>
    busStops: C[]
    startWay: string
    stopWay: string
    tags: Tags | null
    restrictions?: TurnRestriction[] | undefined
    turnNodes?: number[] | undefined
    tagChanges?: TagChanges | undefined
    memberFixes?: Record<string, string | null> | undefined
    // the stop positions the user added that are among the stops (see newNodes.ts)
    newNodes?: NewNode[] | undefined
}) => {
    const selected: Record<string, Way> = {}
    const memberBases = new Set<string>()

    for (const way of Object.values(ways)) {
        if (!way.member) continue

        selected[way.id] = way

        const base = pieceBase(way.id)
        if (base !== null) memberBases.add(base)
    }

    for (const way of Object.values(ways)) {
        if (way.member) continue

        const base = pieceBase(way.id)
        if (base !== null && memberBases.has(base)) selected[way.id] = way
    }

    // the first and the last way are loaded
    // TODO(ts-migration): cast to Way, not checked
    for (const id of [startWay, stopWay]) if (!selected[id]) selected[id] = ways[id] as Way

    return {
        relationId: relationId,
        startWay: startWay,
        stopWay: stopWay,
        ways: selected,
        busStops: busStops.filter((collection) => collection.platform?.member || collection.stop?.member),
        tags: tags,
        loaded: {
            ways: [...new Set(Object.keys(ways).map((id) => pieceBase(id) ?? id))],
            // TODO(ts-migration): cast to InputElement[], not checked
            stops: [...new Set((busStops.flatMap((c) => [c.platform, c.stop]).filter(Boolean) as InputElement[]).map(typedId))],
            // which of them are platforms, to check the roles the relation gives them
            platforms: [...new Set(busStops.flatMap((c) => (c.platform ? [typedId(c.platform)] : [])))],
        },
        restrictions: restrictions.filter((restriction) => ways[restriction.from[0]]?.member || restriction.from[0] === startWay || restriction.from[0] === stopWay),
        turnNodes: [...turnNodes],
        ...(Object.keys(tagChanges).length > 0 ? { tagChanges } : {}),
        ...(Object.keys(memberFixes).length > 0 ? { memberFixes } : {}),
        ...(newNodes.length > 0 ? { newNodes } : {}),
    }
}
