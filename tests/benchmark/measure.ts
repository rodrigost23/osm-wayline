// What the routing benchmark measures on one relation (see run.ts).
//
// A relation that is mapped well lists its ways in the order they are driven.
// That list is the reference: the route search is given the relation's ways
// and its first and last way, and should find the same path.
import { buildCalcInput } from "../../src/engine/calcInput.ts"
import { createEngine } from "../../src/engine/engine.ts"
import { makeRequest } from "../../src/engine/net.ts"
import { OpenStreetMap } from "../../src/engine/openstreetmap.ts"
import { MAX_SEARCH_STEPS, searchRoute } from "../../src/engine/route.ts"
import type { RouteSearchInput } from "../../src/engine/engine.ts"
import type { Transport } from "../../src/engine/net.ts"
import type { DownloadedWay } from "../../src/engine/overpass.ts"

// A step of a path: [piece id, travelled forward].
export type Step = [wayId: string, forward: boolean]

// The way members as a path, or why they are not one (see mappedWalk).
export type MappedWalk = { walk?: Step[]; problem?: string; member?: number; way?: string | undefined }

// An OSM way of the relation: its pieces in order, and its nodes (see mappedWalk).
type OsmWay = { pieces: DownloadedWay[]; nodes: number[]; closed: boolean; oneway: number }

// What measureRelation gives (see there).
export type Measurement = {
    id: number
    name: string
    pieces: number
    stops: number
    mapped: string
    steps: number
    ms: number
    stopped: boolean
    warnings: Record<string, number>
    at?: { member: number | undefined; way: string | undefined }
    defaultEnds?: boolean
    path?: string
    stopList?: string
    extra?: { ways: number; one?: Record<string, number>; oneSteps?: number; all?: { outcome: string; steps: number } }
}

// A search that takes more steps than this is given up: where the search
// gives up by itself, and the page says that the ways are too complex.
export const STEP_LIMIT = MAX_SEARCH_STEPS

// The same for a search with extra ways selected, of which there are many: a
// search that needs more than this has got out of hand.
export const EXTRA_STEP_LIMIT = 200_000

// How many of a relation's extra ways are tried one at a time.
const TRIALS = 12

const WAY_ROLES = ["", "forward", "backward", "route"]
const isRouteWay = (member: { type: string; role: string }): boolean => member.type === "way" && WAY_ROLES.includes(member.role)

// The relation's way members as a path over the pieces the editor cuts ways
// into, in the form route.searchRoute gives a path.
// ways: { id: way } as the engine's query gives them; members: the relation's
// members, as the OpenStreetMap API gives them.
// -> { walk: [[piece id, travelled forward]] }, or, where the list is not a
// path that can be driven as the editor reads the map,
// { problem, member: index among the way members, way: its id }
export const mappedWalk = (ways: Record<string, DownloadedWay>, members: { type: string; ref: number; role: string }[]): MappedWalk => {
    const refs = members.filter(isRouteWay).map((member) => String(member.ref))

    const piecesOf = new Map<string, [number, DownloadedWay][]>()
    for (const way of Object.values(ways)) {
        // TODO(ts-migration): cast to [string, string?], not checked
        const [base, number] = way.id.split("_") as [string, string?]
        if (!piecesOf.has(base)) piecesOf.set(base, [])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        piecesOf.get(base)!.push([Number(number ?? 1), way])
    }
    // an OSM way: its pieces in order, and its nodes
    const wayOf = (ref: string): OsmWay | null => {
        const numbered = piecesOf.get(ref)
        if (!numbered) return null
        const pieces = numbered.sort((a, b) => a[0] - b[0]).map(([, piece]) => piece)
        const nodes: number[] = []
        for (const piece of pieces) nodes.push(...(nodes.length > 0 ? piece.nodes.slice(1) : piece.nodes))
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        return { pieces, nodes, closed: nodes[0] === nodes.at(-1), oneway: pieces[0]!.oneway }
    }
    // the nodes at which a way can be entered or left
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const endsOf = (way: OsmWay) => new Set(way.closed ? way.nodes : [way.nodes[0]!, way.nodes.at(-1)!])

    const walk: Step[] = []
    let at: number | null = null // the node the path has reached
    let previous: OsmWay | null = null // the way before
    for (const [i, ref] of refs.entries()) {
        const problem = (text: string, member = i): MappedWalk => ({ problem: text, member, way: refs[member] })

        const way = wayOf(ref)
        if (!way) return problem("has a way that is not loaded as a road")
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const next = i + 1 < refs.length ? wayOf(refs[i + 1]!) : null
        if (i + 1 < refs.length && !next) return problem("has a way that is not loaded as a road", i + 1)
        const nextEnds = next ? endsOf(next) : null

        // a roundabout: from where the path enters it, round to the next way
        if (way.closed) {
            if (at === null || !nextEnds) return problem("starts or ends on a closed way")
            let index = way.pieces.findIndex((piece) => piece.nodes[0] === at)
            if (index === -1) return problem("has a gap")
            for (let taken = 0; taken === 0 || !nextEnds.has(at); taken++) {
                if (taken === way.pieces.length) return problem("has a gap", i + 1)
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                const piece = way.pieces[index++ % way.pieces.length]!
                walk.push([piece.id, true])
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                at = piece.nodes.at(-1)!
            }
            previous = way
            continue
        }

        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const first = way.nodes[0]!
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const last = way.nodes.at(-1)!
        let forward: boolean
        if (at === first) forward = true
        else if (at === last) forward = false
        else if (at !== null) {
            // joined or left part-way along, which takes a way that is cut there
            if (way.nodes.includes(at)) return problem("has a whole way where only a part is driven")
            // a way before it, which ended at `at`
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if (previous!.nodes.includes(first) || previous!.nodes.includes(last)) return problem("has a whole way where only a part is driven", i - 1)
            return problem("has a gap")
        }
        // the first way: towards the second
        else if (!nextEnds) forward = true
        else if (refs[i + 1] === ref) forward = true // out and back
        else if (nextEnds.has(last)) forward = true
        else if (nextEnds.has(first)) forward = false
        else if (way.nodes.some((node) => nextEnds.has(node))) return problem("has a whole way where only a part is driven")
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        else if (next!.nodes.includes(first) || next!.nodes.includes(last)) return problem("has a whole way where only a part is driven", i + 1)
        else return problem("has a gap", i + 1)

        if (way.oneway === (forward ? -1 : 1)) return problem("drives a one-way way against its direction")
        for (const piece of forward ? way.pieces : [...way.pieces].reverse()) walk.push([piece.id, forward])
        at = forward ? last : first
        previous = way
    }
    return { walk }
}

const keyOf = ([wayId, forward]: Step): string => `${wayId}:${forward ? "+" : "-"}`
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const samePath = (a: Step[], b: Step[]): boolean => a.length === b.length && a.every((step, i) => keyOf(step) === keyOf(b[i]!))

// What became of the path when ways were added to the selection.
// path: the path found with them; reference: the path without them; added:
// Set of the added way ids. All paths as route.searchRoute gives them.
//   "unchanged"        the same path: the added ways are left unused
//   "end not reached"
//   "loop"             a way is driven again, in the same direction, more
//                      often than before
//   "alternative"      an added way is driven, and nothing is driven again
//   "other"            another path over the ways that were there
export const outcomeOf = (path: Step[], reference: Step[], added: Set<string>, endWayId: string): string => {
    if (samePath(path, reference)) return "unchanged"
    if (path.at(-1)?.[0] !== endWayId) return "end not reached"

    const times = (list: Step[]): Map<string, number> => {
        const counts = new Map<string, number>()
        for (const step of list) counts.set(keyOf(step), (counts.get(keyOf(step)) ?? 0) + 1)
        return counts
    }
    const before = times(reference)
    if ([...times(path)].some(([key, count]) => count > 1 && count > (before.get(key) ?? 0))) return "loop"
    return path.some(([wayId]) => added.has(wayId)) ? "alternative" : "other"
}

// The stop members of two member lists ("node/1"): "same", "other order" or "other members".
const compareStopLists = (mapped: string[], found: string[]): string => {
    if (mapped.length === found.length && mapped.every((key, i) => key === found[i])) return "same"
    const sorted = (list: string[]): string => [...list].sort().join()
    return sorted(mapped) === sorted(found) ? "other order" : "other members"
}

// Loads the relation with the given transport (see net.ts; a replay of a
// recording, or a made-up map) and measures the route search on it.
// limit, extraLimit: the most steps a search may take, and one with extra ways.
// -> {
//   id, name, pieces, stops: how many member way pieces and member stops
//   mapped: "ok", or why the way members are not a path (see mappedWalk)
//   steps, ms, stopped: of the search for the route; stopped when it hit the limit
//   warnings: { code: how many things the warnings of that code name }. The
//             search is given the turn restrictions of the ways, so these
//             include the restrictions the route breaks (turn_restriction_broken)
//   and where mapped is "ok", with the search run between the ends of the mapped path:
//   defaultEnds: the editor picks those ends itself when it loads the relation
//   path: "same" as mapped, "different", or "limit"
//   stopList: the stop members of the route found, against the relation's
//             (see compareStopLists); only where the path is the same
//   extra: what the search does when more ways are selected than the route
//          has, as in the middle of an edit; only where the path is the same.
//          The extra ways are those that are not members and join two
//          junctions of the route.
//          { ways: how many there are,
//            one: { outcome (see outcomeOf; "limit" when given up): how many times }, with one
//                 of them selected, for at most TRIALS of them,
//            oneSteps: the most steps one of those searches took,
//            all: { outcome, steps }, with all of them selected }
// }
export const measureRelation = async (
    relationId: number,
    transport: Transport,
    { limit = STEP_LIMIT, extraLimit = EXTRA_STEP_LIMIT }: { limit?: number; extraLimit?: number } = {},
): Promise<Measurement> => {
    // set by the search
    // TODO(ts-migration): cast to RouteSearchInput | null, not checked
    let input = null as RouteSearchInput | null
    // TODO(ts-migration): cast to { steps: number; limit: number; stopped?: boolean } | null, not checked
    let count = null as { steps: number; limit: number; stopped?: boolean } | null
    let ms = 0
    const routeSearch = (searchInput: RouteSearchInput) => {
        input = searchInput
        count = { steps: 0, limit }
        const started = performance.now()
        try {
            return searchRoute(searchInput.ways, searchInput.startWayId, searchInput.stopWayId, searchInput.collections, searchInput.restrictions, count)
        } finally {
            ms = performance.now() - started
        }
    }
    const engine = createEngine({ transport, routeSearch })
    const query = await engine.call("query", { relationId })
    const relation = await new OpenStreetMap(makeRequest(transport)).getRelation(relationId)
    const calculate = (startWay: string, stopWay: string) =>
        engine.call(
            "calc_route",
            buildCalcInput({ relationId, ways: query.ways, busStops: query.busStops, startWay, stopWay, tags: query.tags, restrictions: query.restrictions, turnNodes: query.turnNodes }),
        )

    const mapped = mappedWalk(query.ways, relation.members)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const start = mapped.walk ? mapped.walk[0]![0] : query.startWay.id
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const end = mapped.walk ? mapped.walk.at(-1)![0] : query.stopWay.id
    const route = await calculate(start, end)

    // the search has run
    const result: Measurement = {
        id: relationId,
        name: query.nameOrRef,
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        pieces: input!.ways.size,
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        stops: input!.collections.length,
        mapped: mapped.problem ?? "ok",
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        steps: count!.steps,
        ms: Math.round(ms),
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        stopped: Boolean(count!.stopped),
        warnings: {},
    }
    for (const warning of route.warnings) result.warnings[warning.code] = (result.warnings[warning.code] ?? 0) + warning.extra.length
    if (mapped.problem) return { ...result, at: { member: mapped.member, way: mapped.way } }

    const found = route.ways.map((routeWay): Step => [routeWay.way.id, !routeWay.reversed_latLngs])
    result.defaultEnds = query.startWay.id === start && query.stopWay.id === end
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    result.path = count!.stopped ? "limit" : samePath(found, mapped.walk!) ? "same" : "different"
    if (result.path !== "same") return result

    const stopKeys = <M extends { type: string; role: string }>(members: M[], idOf: (member: M) => string | number): string[] => members.filter((member) => !isRouteWay(member)).map((member) => `${member.type}/${idOf(member)}`)
    result.stopList = compareStopLists(
        // TODO(ts-migration): cast to { type: string; ref: number; role: string }[], not checked
        stopKeys(relation.members as { type: string; ref: number; role: string }[], (member) => member.ref),
        stopKeys(route.members, (member) => member.id),
    )

    // the ways that join two junctions of the route, and are not on it
    const junctions = new Set<number>()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    for (const [wayId] of mapped.walk!) for (const node of [query.ways[wayId]!.nodes[0]!, query.ways[wayId]!.nodes.at(-1)!]) junctions.add(node)
    const extraWays = Object.values(query.ways).filter(
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        (way) => !way.member && way.nodes[0] !== way.nodes.at(-1) && junctions.has(way.nodes[0]!) && junctions.has(way.nodes.at(-1)!),
    )
    result.extra = { ways: extraWays.length }
    if (extraWays.length === 0) return result

    const searchWith = (added: DownloadedWay[]) => {
        // the ways as query gave them
        // TODO(ts-migration): cast to Map<string, DownloadedWay>, not checked; a value is asserted not to be null or undefined, not checked
        const ways = new Map(input!.ways as Map<string, DownloadedWay>)
        for (const way of added) ways.set(way.id, { ...way, member: true })
        const trial: { steps: number; limit: number; stopped?: boolean } = { steps: 0, limit: extraLimit }
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const path = searchRoute(ways, start, end, input!.collections, input!.restrictions, trial).path
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const outcome = trial.stopped ? "limit" : outcomeOf(path, mapped.walk!, new Set(added.map((way) => way.id)), end)
        return { outcome, steps: trial.steps }
    }

    const every = Math.max(1, Math.floor(extraWays.length / TRIALS))
    result.extra.one = {}
    result.extra.oneSteps = 0
    for (const way of extraWays.filter((_, i) => i % every === 0).slice(0, TRIALS)) {
        const { outcome, steps } = searchWith([way])
        result.extra.one[outcome] = (result.extra.one[outcome] ?? 0) + 1
        result.extra.oneSteps = Math.max(result.extra.oneSteps, steps)
    }
    result.extra.all = searchWith(extraWays)
    return result
}
