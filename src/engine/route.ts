// Finding the route: the path through the member ways, from the start way to
// the end way, that passes the most member stops and covers the most ways.
//
// Every way has two graph nodes, one for each direction of travel:
//   { way, isStart, opposite, connectedTo, uTurnTo }
// A node with isStart is the way entered at its first point (travelled
// forward); the other one is the way entered at its last point. A node's
// connectedTo lists the nodes that can be entered at the point where this node
// is entered. So the ways that can follow a node are node.opposite.connectedTo.
//
// The search looks at every path that these rules allow:
//   - A way is driven again in the same direction only after the path has
//     passed a member stop it had not passed before. A bus drives a way twice
//     to serve stops (into a transit centre and out again, round a loop at the
//     end of the line), not to take in a way that was selected
//     (https://github.com/watmildon/humPTy-osm/issues/11).
//   - A roundabout is not driven all the way round.
//   - The path turns round only on a two-way way, at an end of it where the
//     map has a turning circle or a turn-round point was chosen (see
//     turnPoints.ts), or by driving round a loop of ways.
//   - The path is no longer than MAX_PATH_LENGTH_FACTOR times all the ways.
// Of those paths the best one is kept: see RANKING. A turn restriction is not
// a rule: a path may break one, and is ranked lower for it (see turnRules).
//
// Only the ways that lead from the start way to the end way are searched (see
// nodesOnTheWay), so a selected side street costs nothing. And a path is
// followed no further once nothing it leads to can be better than the best
// path found (see cannotBeat): a second lap round a loop ends there. Neither
// changes which path is found. What is left to choose between multiplies:
// the search is made for a route with a few ways too many, not for finding a
// route through a neighbourhood. It gives up after
// MAX_SEARCH_STEPS paths, with the best one it has by then, and says so
// (`stopped`). Until then it cannot be interrupted: the page runs it in a
// worker of its own and stops it by ending that worker (see
// src/routeSearcher.ts).
import { degrees, haversineDistance, latLngKey, sameLatLng } from "./geo.ts"
import type { LatLng } from "./geo.ts"
import { bestOf, typedId } from "./stops.ts"
import type { Collection } from "./stops.ts"
import { sortStopsOnPath } from "./stopsOnPath.ts"
import type { PathWay, StopOnPath } from "./stopsOnPath.ts"
import type { Tags } from "./tags.ts"
import type { TurnRestriction } from "./turnRestrictions.ts"

// A member way, as the download gives it. oneway: 1 forward only, -1
// backward only, 0 both ways. connectedTo: the ids of the ways it shares a
// node with. length: in metres.
export type RouteWay = PathWay & {
    nodes: number[]
    oneway: number
    roundabout: boolean
    length: number
    connectedTo: string[]
    turn_in_place_start?: boolean | undefined
    turn_in_place_end?: boolean | undefined
}

// A graph node: a way and the direction it is driven in (see above).
export type GraphNode = {
    way: RouteWay
    isStart: boolean
    opposite: GraphNode
    connectedTo: GraphNode[]
    uTurnTo: Set<GraphNode> | null
}

// way id -> its two graph nodes
export type Graph = Map<string, { start: GraphNode; end: GraphNode }>

// A path and what makes it better than another (see RANKING).
export type Path = {
    path: GraphNode[]
    // stop (type and id, "node/1") -> position on the path where it is reached
    visitedStops: Map<string, number>
    almostVisitedStops: Map<string, number>
    stopsCount: number
    almostStopsCount: number
    length: number
    completeLength: number
    angleSum: number
    broken: number
    drivenAgain: number
}

// How many stops and how many metres of way there are for a path to take in.
export type Within = { stops: number; length: number }

// The stops next to each way, by way id.
type StopsByWay = Map<string, StopOnPath[]>

// A turn restriction as the search reads it (see turnRules).
type Rule = { id: number; only: boolean; before: GraphNode[]; next: GraphNode | null }
type Rules = Map<GraphNode, Rule[]>

// The paths a search may look at, and whether it gave up (see searchPaths).
type Count = { steps: number; limit: number; stopped: boolean }

// What the path is like up to one of its nodes (see searchPaths).
type Step = {
    node: GraphNode
    visitedStops: Map<string, number>
    almostVisitedStops: Map<string, number>
    length: number
    completeLength: number
    angleSum: number
    broken: number
    drivenAgain: number
    roundaboutEnter: GraphNode | null
    next: number
    drivenBefore: number | undefined
    turned: GraphNode | null
    turnedAt?: number
    turnedBefore?: number | undefined
}

// A step before it is taken: taking it sets next.
type NewStep = Omit<Step, "next"> & { next?: number }

// The best path through the ways, as searchRoute gives it.
export type FoundRoute = {
    path: [wayId: string, forward: boolean][]
    visitedStops: [stop: string, at: number][]
    brokenRestrictions: [restriction: number, wayId: string][]
    doubledBack: string[]
    stopped: boolean
}

// A route as finalizeRoute gives it.
export type Route = {
    ways: { way: RouteWay; reversed_latLngs: boolean }[]
    latLngs: LatLng[]
    busStops: Collection[]
    tags: Tags
}

const MAX_PATH_LENGTH_FACTOR = 2.2

// The most paths a search looks at before it gives up: a few seconds. On the
// routes of the benchmark (tests/benchmark, 2026-12) a search takes 37,000 at
// the most, and 551,000 with one way too many selected.
export const MAX_SEARCH_STEPS = 10_000_000

// How many metres of driving it is worth to pass a member stop on the kerb
// side and not on the other side of the road.
const KERB_SIDE_WORTH = 1000

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const last = <T>(array: T[]): T => array[array.length - 1]!

const zeroPath = (): Path => ({
    path: [],
    visitedStops: new Map(),
    almostVisitedStops: new Map(),
    stopsCount: 0,
    almostStopsCount: 0,
    length: 0,
    completeLength: 0,
    angleSum: 0,
    broken: 0,
    drivenAgain: 0,
})

// What makes a path better, the most important first. Each gives a number,
// and more is better. Two paths are compared on the first one in which they
// differ. Before any of these, a path that reaches the end way is better than
// one that does not (see searchPaths).
//   stopsCount, almostStopsCount: the member stops passed on the kerb side, and on the other side
//   broken: how many times the path breaks a turn restriction
//   drivenAgain: metres of way driven again in the same direction
//   completeLength: metres of the member ways covered; length: metres driven
//   angleSum: how much the path turns
const RANKING: ((path: Path) => number)[] = [
    // The member stops it passes, on either side. A stop is a reason to break
    // a turn restriction, or to drive a way again.
    (path) => path.stopsCount + path.almostStopsCount,
    (path) => -(path.broken ?? 0),
    // The ways covered, less what is driven again: a lap has to cover more
    // new road than it repeats.
    (path) => path.completeLength - (path.drivenAgain ?? 0),
    // the shorter path, where a stop on the kerb side is worth a detour
    (path) => KERB_SIDE_WORTH * path.stopsCount - path.length,
    (path) => -path.angleSum,
]

// The better of two paths; `current` when they are equal.
export const selectBest = (current: Path, other: Path): Path => {
    if (other.path.length === 0) return current
    if (current.path.length === 0) return other

    for (const value of RANKING) {
        const difference = value(other) - value(current)
        if (Math.abs(difference) < 0.1) continue // avoid floating point errors
        return difference > 0 ? other : current
    }
    return current
}

// ways: Map of id -> way (members only). Returns a Map of way id -> its two
// graph nodes, { start, end }.
export const buildGraph = (ways: Map<string, RouteWay>): Graph => {
    const graph: Graph = new Map()
    for (const way of ways.values()) {
        // opposite is set just below
        // TODO(ts-migration): cast to unknown as GraphNode, not checked
        const start = { way, isStart: true, connectedTo: [], uTurnTo: null } as unknown as GraphNode
        // TODO(ts-migration): cast to unknown as GraphNode, not checked
        const end = { way, isStart: false, connectedTo: [], uTurnTo: null } as unknown as GraphNode
        start.opposite = end
        end.opposite = start
        graph.set(way.id, { start, end })
    }

    for (const way of ways.values()) {
        const connectionsAt = (latLng: LatLng): GraphNode[] => {
            const connections: GraphNode[] = []
            for (const connectedId of way.connectedTo) {
                const connected = ways.get(connectedId)
                if (!connected) continue // not a member
                // entered at its first node it is driven forwards, at its last backwards
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                if (sameLatLng(latLng, connected.latLngs[0]!) && connected.oneway !== -1) connections.push(graph.get(connectedId)!.start)
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                else if (sameLatLng(latLng, last(connected.latLngs)) && connected.oneway !== 1) connections.push(graph.get(connectedId)!.end)
            }
            return connections
        }

        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const { start, end } = graph.get(way.id)!
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const closed = sameLatLng(way.latLngs[0]!, last(way.latLngs))

        // A way may be turned on at an end where the map has a turning circle,
        // or where a turn-round point was chosen (see turnPoints.ts).
        // A U-turn at an end drives the way back the other way, so only a
        // two-way way may be turned on (https://github.com/watmildon/humPTy-osm/issues/36).
        // uTurnTo: the nodes that are reached that way, by driving this node
        // after the turn.
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        start.connectedTo = connectionsAt(way.latLngs[0]!)
        // U-turn at the start: also connect to ways at the end
        if (way.turn_in_place_start && way.oneway === 0) {
            const beyond = connectionsAt(last(way.latLngs))
            start.connectedTo.push(...beyond)
            if (!closed) start.uTurnTo = new Set(beyond)
        }

        end.connectedTo = connectionsAt(last(way.latLngs))
        // U-turn at the end: also connect to ways at the start
        if (way.turn_in_place_end && way.oneway === 0) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const beyond = connectionsAt(way.latLngs[0]!)
            end.connectedTo.push(...beyond)
            if (!closed) end.uTurnTo = new Set(beyond)
        }
    }

    return graph
}

// The angle in degrees between two connected ways, at the point where they meet.
export const angleBetweenWays = (latLngs1: LatLng[], latLngs2: LatLng[]): number => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const start1 = latLngs1[0]!
    const end1 = last(latLngs1)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const start2 = latLngs2[0]!
    const end2 = last(latLngs2)

    // only the segments next to the meeting point are considered; the angle is
    // at b (https://github.com/watmildon/humPTy-osm/issues/38)
    // a and c are missing only on a way with a single point
    let a: LatLng | undefined
    let b: LatLng
    let c: LatLng | undefined
    if (sameLatLng(end1, start2)) [a, b, c] = [latLngs1[latLngs1.length - 2], end1, latLngs2[1]]
    else if (sameLatLng(end1, end2)) [a, b, c] = [latLngs1[latLngs1.length - 2], end1, latLngs2[latLngs2.length - 2]]
    else if (sameLatLng(start1, start2)) [a, b, c] = [latLngs1[1], start1, latLngs2[1]]
    else if (sameLatLng(start1, end2)) [a, b, c] = [latLngs1[1], start1, latLngs2[latLngs2.length - 2]]
    else throw new Error("Ways are not connected")

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const d12 = haversineDistance(a!, b)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const d23 = haversineDistance(b, c!)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const d13 = haversineDistance(a!, c!)

    // repeated points: treat as going straight on
    if (!(d12 > 0 && d23 > 0)) return 180

    // law of cosines
    const cosAngle = (d12 * d12 + d23 * d23 - d13 * d13) / (2 * d12 * d23)
    return degrees(Math.acos(Math.min(Math.max(cosAngle, -1), 1)))
}

// A node's points in the order it is driven.
const inTravelOrder = (node: GraphNode): LatLng[] => (node.isStart ? node.way.latLngs : [...node.way.latLngs].reverse())

// The ways that can follow a node: [neighbor, how much the path turns to take
// it, in degrees]. Going straight on is 0, a right-angle turn 90 and going
// straight back the way it came 180
// (https://github.com/watmildon/humPTy-osm/issues/55). The turn is measured
// in the direction of travel, so where two ways meet at both ends it is
// measured at the end that is driven to. A neighbor that is reached by
// turning round at the end of the way is the 180 of turning round, and the
// turn from driving the way back into the neighbor.
export const selectNeighbors = (node: GraphNode): [neighbor: GraphNode, angle: number][] => {
    const neighbors = node.opposite.connectedTo
    if (neighbors.length === 0) return []
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (neighbors.length === 1) return [[neighbors[0]!, 0]]
    const driven = inTravelOrder(node)
    const drivenBack = [...driven].reverse()
    return neighbors.map((neighbor): [GraphNode, number] => {
        const next = inTravelOrder(neighbor)
        if (node.opposite.uTurnTo?.has(neighbor)) return [neighbor, 180 + 180 - angleBetweenWays(drivenBack, next)]
        return [neighbor, 180 - angleBetweenWays(driven, next)]
    })
}

// The stops along a way in the direction of travel: [on the kerb side, on the
// other side]. The kerb is on the right, or on the left where traffic keeps
// to the left.
const stopsAt = (node: GraphNode, stopsByWay: StopsByWay): [visited: StopOnPath[], almostVisited: StopOnPath[]] => {
    const visited: StopOnPath[] = []
    const almostVisited: StopOnPath[] = []
    for (const entry of stopsByWay.get(node.way.id) ?? []) {
        if (entry.rightHandSide === null || node.isStart === (entry.rightHandSide !== entry.leftHandTraffic)) visited.push(entry)
        else almostVisited.push(entry)
    }
    if (!node.isStart) {
        visited.reverse()
        almostVisited.reverse()
    }
    return [visited, almostVisited]
}

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const stopId = (entry: StopOnPath): string => typedId(bestOf(entry.collection)!)

// Turn restrictions, as the search reads them: Map of graph node -> the rules
// for the path when that node is its last one,
//   { id, only, before, next }
// The rule applies when the nodes before the last one are those in `before`.
// Then the path breaks restriction `id` by going on to `next`, or, for
// `only`, by going on to any other node.
//
// restrictions: [{ id, kind: "no" or "only", from, via, to }], see
// turnRestrictions.ts. from and to are a way and how it is driven,
// [way id, forward]; via is a list of them, empty for a restriction with a via
// node. Only member ways are in the graph. A "no" restriction with a way that
// is not a member cannot be broken, and is left out. An "only" restriction
// whose from way is a member stays: the path breaks it wherever it goes from
// there, when the way it has to take is not a member. With via ways, an "only"
// restriction applies to a path that has taken the first of them.
const turnRules = (graph: Graph, restrictions: Pick<TurnRestriction, "id" | "kind" | "from" | "via" | "to">[]): Rules => {
    const rules: Rules = new Map()
    const add = (node: GraphNode, rule: Rule): void => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (rules.has(node)) rules.get(node)!.push(rule)
        else rules.set(node, [rule])
    }

    for (const { id, kind, from, via, to } of restrictions) {
        const nodes = [from, ...via, to].map(([wayId, forward]) => graph.get(wayId)?.[forward ? "start" : "end"] ?? null)
        if (kind === "no") {
            // TODO(ts-migration): cast to GraphNode[], not checked; a value is asserted not to be null or undefined, not checked
            if (nodes.every(Boolean)) add(nodes.at(-2)!, { id, only: false, before: nodes.slice(0, -2) as GraphNode[], next: last(nodes) })
        } else if (kind === "only") {
            for (let i = 0; i < nodes.length - 1 && nodes[i]; i++)
                // TODO(ts-migration): cast to GraphNode[], not checked; a value is asserted not to be null or undefined, not checked
                if (i >= Math.min(via.length, 1)) add(nodes[i]!, { id, only: true, before: nodes.slice(0, i) as GraphNode[], next: nodes[i + 1] as GraphNode | null })
        }
    }
    return rules
}

// Whether a path breaks the rule by going on to `next`. at: the index of the
// path's last node, the one the rule is for.
const breaksRule = (rule: Rule, path: GraphNode[], at: number, next: GraphNode): boolean => {
    if (rule.only === (next === rule.next)) return false
    const before = rule.before
    for (let k = 1; k <= before.length; k++) if (path[at - k] !== before[before.length - k]) return false
    return true
}

// The nodes that a path from the start to the end way can pass: those that
// can be reached from `from`, and from which a node of the end way can be.
// Nothing else is of use to a path that reaches the end, and leaving it out
// is what keeps a side street from doubling the search. Empty when the end
// way cannot be reached.
const nodesOnTheWay = (graph: Graph, from: GraphNode[], endWayId: string): Set<GraphNode> => {
    const reached = new Set<GraphNode>()
    const before = new Map<GraphNode, GraphNode[]>()
    let todo = [...from]
    while (todo.length > 0) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const node = todo.pop()!
        if (reached.has(node)) continue
        reached.add(node)
        for (const next of node.opposite.connectedTo) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if (before.has(next)) before.get(next)!.push(node)
            else before.set(next, [node])
            todo.push(next)
        }
    }

    const onTheWay = new Set<GraphNode>()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { start, end } = graph.get(endWayId)!
    todo = [start, end].filter((node) => reached.has(node))
    while (todo.length > 0) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const node = todo.pop()!
        if (onTheWay.has(node)) continue
        onTheWay.add(node)
        todo.push(...(before.get(node) ?? []))
    }
    return onTheWay
}

// Whether no path that goes on from this one can be better than `best`, a
// path that reaches the end way. However it goes on, it passes no more stops
// than there are, breaks the restrictions it has broken, and covers no more
// than all the ways, less what it has driven again. When that is worse than
// `best` by the first three of RANKING, so is every path it leads to.
// within: { stops, length }, how many stops and how many metres of way there
// are for a path to take in.
export const cannotBeat = (best: Path, within: Within, broken: number, drivenAgain: number): boolean => {
    if (within.stops > best.stopsCount + best.almostStopsCount) return false
    if (broken !== best.broken) return broken > best.broken
    return within.length - drivenAgain < best.completeLength - best.drivenAgain - 0.1
}

// Depth-first search over the paths that start on one of the nodes `from`.
// Returns the best paths found: { valid, invalid }.
//
// One path is kept and changed as the search goes: a step adds a node to it,
// and is taken back when every path that goes on from there has been looked
// at. So a step costs as much on a long path as on a short one. `steps` has,
// for each node of the path, what the path is like up to there:
//   { node, visitedStops, almostVisitedStops, length, completeLength,
//     angleSum, broken, drivenAgain, roundaboutEnter,
//     next: the index of the next neighbor to go on to, from the last one down,
//     drivenBefore, turned, turnedAt, turnedBefore: for taking the step back }
//
// only: the nodes a path may take, or null for all of them.
// within: see cannotBeat; null to leave no path out for it.
// count: { steps, limit }. Adds to steps the paths it looks at; past limit it
// stops and sets count.stopped.
const searchPaths = (
    endWayId: string,
    stopsByWay: StopsByWay,
    rules: Rules,
    from: GraphNode[],
    maxLength: number,
    only: Set<GraphNode> | null,
    within: Within | null,
    count: Count,
): { valid: Path; invalid: Path } => {
    let valid = zeroPath()
    let invalid = zeroPath()

    const path: GraphNode[] = []
    const steps: Step[] = []
    // For each node the path has driven, how many stops it had passed by
    // then. The ways it has covered are those of these nodes.
    const driven = new Map<GraphNode, number>()

    const neighbors = new Map<GraphNode, [GraphNode, number][]>()
    const neighborsOf = (node: GraphNode): [GraphNode, number][] => {
        let found = neighbors.get(node)
        if (!found) neighbors.set(node, (found = selectNeighbors(node)))
        return found
    }

    // Adds the step to the path, which is then a path to look at.
    // -> false when the search has to stop instead
    const take = (step: NewStep): boolean => {
        if (++count.steps > count.limit) {
            count.stopped = true
            return false
        }

        const node = step.node
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (step.turned) driven.set(step.turned, step.turnedAt!)
        driven.set(node, step.visitedStops.size + step.almostVisitedStops.size)
        path.push(node)
        // TODO(ts-migration): cast to Step, not checked
        steps.push(step as Step)
        step.next = neighborsOf(node).length - 1

        const candidate: Path = {
            path: path,
            visitedStops: step.visitedStops,
            almostVisitedStops: step.almostVisitedStops,
            stopsCount: step.visitedStops.size,
            almostStopsCount: step.almostVisitedStops.size,
            length: step.length,
            completeLength: step.completeLength,
            angleSum: step.angleSum,
            broken: step.broken,
            drivenAgain: step.drivenAgain,
        }
        // the best path is kept as it is now: `path` goes on changing
        if (node.way.id === endWayId) {
            if (selectBest(valid, candidate) === candidate) valid = { ...candidate, path: [...path] }
        } else if (selectBest(invalid, candidate) === candidate) invalid = { ...candidate, path: [...path] }
        return true
    }

    const restore = (node: GraphNode, value: number | undefined): void => {
        if (value === undefined) driven.delete(node)
        else driven.set(node, value)
    }
    const takeBack = () => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const step = steps.pop()!
        path.pop()
        restore(step.node, step.drivenBefore)
        if (step.turned) restore(step.turned, step.turnedBefore)
    }

    // the last node first: the order of a stack
    for (const start of [...from].reverse()) {
        const [visited, almostVisited] = stopsAt(start, stopsByWay)
        const first: NewStep = {
            node: start,
            visitedStops: new Map(visited.map((entry) => [stopId(entry), 1])),
            almostVisitedStops: new Map(almostVisited.map((entry) => [stopId(entry), 1])),
            length: start.way.length,
            completeLength: start.way.length,
            angleSum: 0,
            broken: 0,
            drivenAgain: 0,
            roundaboutEnter: null,
            drivenBefore: undefined,
            turned: null,
        }
        if (!take(first)) return { valid, invalid }

        while (steps.length > 0) {
            const s = last(steps)
            if (s.next < 0) {
                takeBack()
                continue
            }

            const current = s.node
            const exit = current.opposite
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const [neighbor, neighborAngle] = neighborsOf(current)[s.next--]!
            if (only && !only.has(neighbor)) continue

            const neighborWay = neighbor.way
            const newPathLength = path.length + 1
            const stopsSoFar = s.visitedStops.size + s.almostVisitedStops.size

            // A way is driven again in the same direction only after a new stop.
            const drivenAt = driven.get(neighbor)
            if (drivenAt !== undefined && drivenAt >= stopsSoFar) continue

            // After a U-turn at its far end, the way the path is on is driven
            // back before the next one: the same rule holds for that.
            const uTurn = exit.uTurnTo !== null && exit.uTurnTo.has(neighbor)
            const drivenBackAt = uTurn ? driven.get(exit) : undefined
            if (drivenBackAt !== undefined && drivenBackAt >= stopsSoFar) continue

            const newLength = s.length + neighborWay.length
            if (newLength > maxLength) continue

            let newRoundaboutEnter: GraphNode | null = null
            if (neighborWay.roundabout) {
                // stop the path if it goes around a roundabout
                if (s.roundaboutEnter === neighbor) continue
                newRoundaboutEnter = s.roundaboutEnter ?? neighbor
            }

            let newDrivenAgain = s.drivenAgain
            if (drivenAt !== undefined) newDrivenAgain += neighborWay.length
            if (drivenBackAt !== undefined) newDrivenAgain += current.way.length

            let newBroken = s.broken
            for (const rule of rules.get(current) ?? []) if (breaksRule(rule, path, path.length - 1, neighbor)) newBroken++

            if (within && valid.path.length > 0 && cannotBeat(valid, within, newBroken, newDrivenAgain)) continue

            const [visited, almostVisited] = stopsAt(neighbor, stopsByWay)
            let newVisitedStops = s.visitedStops
            let newAlmostVisitedStops = s.almostVisitedStops

            if (visited.length > 0 || almostVisited.length > 0) {
                newVisitedStops = new Map(s.visitedStops)
                for (const entry of visited) if (!newVisitedStops.has(stopId(entry))) newVisitedStops.set(stopId(entry), newPathLength)

                newAlmostVisitedStops = new Map()
                for (const [id, at] of s.almostVisitedStops) if (!newVisitedStops.has(id)) newAlmostVisitedStops.set(id, at)
                for (const entry of almostVisited) {
                    const id = stopId(entry)
                    if (!newVisitedStops.has(id) && !newAlmostVisitedStops.has(id)) newAlmostVisitedStops.set(id, newPathLength)
                }
            }

            const covered = drivenAt !== undefined || driven.has(neighbor.opposite)

            const step: NewStep = {
                node: neighbor,
                visitedStops: newVisitedStops,
                almostVisitedStops: newAlmostVisitedStops,
                length: newLength,
                completeLength: covered ? s.completeLength : s.completeLength + neighborWay.length,
                // roundabout looping and exits are free
                angleSum: current.way.roundabout ? s.angleSum : s.angleSum + neighborAngle,
                broken: newBroken,
                drivenAgain: newDrivenAgain,
                roundaboutEnter: newRoundaboutEnter,
                drivenBefore: drivenAt,
                // the node driven back after a U-turn, and how many stops the path had passed by then
                turned: uTurn ? exit : null,
                turnedAt: stopsSoFar,
                turnedBefore: drivenBackAt,
            }
            if (!take(step)) return { valid, invalid }
        }
    }

    return { valid, invalid }
}

const search = (
    graph: Graph,
    ways: Map<string, RouteWay>,
    startWayId: string,
    endWayId: string,
    stopsByWay: StopsByWay,
    rules: Rules,
    count: Count,
): Path => {
    let totalLength = 0
    for (const way of ways.values()) totalLength += way.length
    const maxLength = MAX_PATH_LENGTH_FACTOR * totalLength

    // the start way is driven in the directions it may be: forwards from its
    // first node, backwards from its last (https://github.com/watmildon/humPTy-osm/issues/36)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const startWay = ways.get(startWayId)!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { start, end } = graph.get(startWayId)!
    const from: GraphNode[] = []
    if (startWay.oneway !== -1) from.push(start)
    if (startWay.oneway !== 1) from.push(end)

    // First among the nodes that lead to the end way. When no path reaches it
    // (it is cut off, or the rules above do not allow the way there), the best
    // path is the one that gets furthest: that takes all the nodes.
    const onTheWay = nodesOnTheWay(graph, from, endWayId)

    // what there is for those paths to take in
    const within: Within = { stops: 0, length: 0 }
    const stops = new Set<string>()
    for (const way of new Set([...onTheWay].map((node) => node.way))) {
        within.length += way.length
        for (const entry of stopsByWay.get(way.id) ?? []) stops.add(stopId(entry))
    }
    within.stops = stops.size

    const best = searchPaths(
        endWayId,
        stopsByWay,
        rules,
        from.filter((node) => onTheWay.has(node)),
        maxLength,
        onTheWay,
        within,
        count,
    )
    if (best.valid.path.length > 0) return best.valid
    if (count.stopped) return best.invalid

    return searchPaths(endWayId, stopsByWay, rules, from, maxLength, null, null, count).invalid
}

// The route of a path that searchRoute found.
// ways: Map of id -> way, the members only.
// -> { ways: [{ way, reversed_latLngs }], latLngs, busStops, tags }
export const finalizeRoute = (found: Pick<FoundRoute, "path" | "visitedStops">, ways: Map<string, RouteWay>, collections: Collection[], tags: Tags): Route => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const routeWays = found.path.map(([wayId, forward]) => ({ way: ways.get(wayId)!, reversed_latLngs: !forward }))

    const latLngs: LatLng[] = []
    for (const [i, routeWay] of routeWays.entries()) {
        const wayLatLngs = routeWay.reversed_latLngs ? [...routeWay.way.latLngs].reverse() : routeWay.way.latLngs
        latLngs.push(...(i === 0 ? wayLatLngs : wayLatLngs.slice(1)))
    }
    const onRoute = new Set(latLngs.map(latLngKey))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const collectionById = new Map(collections.map((c) => [typedId(bestOf(c)!), c]))
    const routeStops: Collection[] = []

    // in the order in which the route reaches them
    for (const [id] of [...found.visitedStops].sort((a, b) => a[1] - b[1])) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        let collection = collectionById.get(id)!
        // a stop position that the route does not pass over is left out
        if (collection.stop && !onRoute.has(latLngKey(collection.stop.latLng))) collection = { ...collection, stop: null }
        if (!collection.platform && !collection.stop) continue
        routeStops.push(collection)
    }

    return { ways: routeWays, latLngs: latLngs, busStops: routeStops, tags: tags }
}

// The stops ("node/1", of the element bestOf gives) that a path searchRoute found
// counts as reached on its first way, which is step 1 of the path. The search
// records a stop at the first step that passes it on the kerb side; one only
// ever passed on the other side, at the first step that passes it at all.
export const stopsOnFirstWay = (found: Pick<FoundRoute, "visitedStops">): Set<string> => new Set(found.visitedStops.filter(([, at]) => at === 1).map(([id]) => id))

// The best path through the ways, as plain data that can be passed between
// workers: { path: [[way id, travelled forward]], visitedStops: [[stop (type
// and id, "node/1"), position on the path where it is reached]],
// brokenRestrictions: [[restriction id, id of the way the path turns into
// against it]], doubledBack: the ids of the ways the path drives one way and
// then back the other without reaching a member stop in between (see below),
// stopped: whether the search gave up at its limit, so that the path is the
// best it had by then and maybe not the best there is }. Stops go by type and
// id: a node and a way can have the same number.
// ways: Map of id -> way, the members only.
// restrictions: the turn restrictions that hold for the route's vehicles (see
// turnRestrictions.ts).
// count: for measuring the search (tests/benchmark), { steps: 0, limit? }. The
// search adds to steps the paths it looks at, and sets count.stopped when it
// gives up. limit: another limit than MAX_SEARCH_STEPS.
export const searchRoute = (
    ways: Map<string, RouteWay>,
    startWayId: string,
    endWayId: string,
    collections: Collection[],
    restrictions: TurnRestriction[] = [],
    count: { steps: number; limit?: number; stopped?: boolean } | null = null,
): FoundRoute => {
    // a stop can be next to several ways, and is reached on the first that passes it on the kerb side
    const stopsByWay: StopsByWay = new Map()
    for (const entry of sortStopsOnPath(collections, [...ways.values()], { alongStopPosition: true })) {
        const entries = stopsByWay.get(entry.neighborId)
        if (entries) entries.push(entry)
        else stopsByWay.set(entry.neighborId, [entry])
    }

    const graph = buildGraph(ways)
    const rules = turnRules(graph, restrictions)
    const steps: Count = { steps: 0, limit: count?.limit ?? MAX_SEARCH_STEPS, stopped: false }
    const bestPath = search(graph, ways, startWayId, endWayId, stopsByWay, rules, steps)
    if (count) {
        count.steps += steps.steps
        if (steps.stopped) count.stopped = true
    }

    const brokenRestrictions: [number, string][] = []
    for (const [i, node] of bestPath.path.entries())
        for (const rule of rules.get(node) ?? []) {
            const next = bestPath.path[i + 1]
            if (next && breaksRule(rule, bestPath.path, i, next)) brokenRestrictions.push([rule.id, next.way.id])
        }

    // Driving a way out and back is how a bus serves a stop off its line, and
    // also how a path takes in ways that were selected without need: there
    // it reaches no stop on the trip. The rules allow it, as the way is not
    // driven twice in the same direction, so it is for a warning to say.
    //
    // A trip is the ways driven out one after the other and back in the same
    // order reversed, with what is driven between them: from leaving the line
    // to joining it again. A stop anywhere on it is what the trip is for, also
    // one on the way out that the path then drives past to where it can turn
    // round. A stop counts where the path reaches it, on either side.
    //
    // doubled: [index of the step out, index of the step back] of each way
    // driven out and back. A way the path turns round on at its far end (see
    // below) is both in one step.
    const reachedAt = [...bestPath.visitedStops.values(), ...bestPath.almostVisitedStops.values()]
    const lastAt = new Map<GraphNode, number>()
    const doubled: [out: number, back: number][] = []
    for (const [i, node] of bestPath.path.entries()) {
        const out = lastAt.get(node.opposite)
        if (out !== undefined) doubled.push([out, i])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (node.opposite.uTurnTo?.has(bestPath.path[i + 1]!)) doubled.push([i, i])
        lastAt.set(node, i)
    }
    const key = (out: number, back: number): string => `${out}:${back}`
    const pairs = new Set(doubled.map(([out, back]) => key(out, back)))
    const doubledBack = new Set<string>()
    for (let [out, back] of doubled) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const wayId = bestPath.path[back]!.way.id
        // the whole trip: the ways driven just before and just after, while those are out and back too
        while (pairs.has(key(out - 1, back + 1))) [out, back] = [out - 1, back + 1]
        // a stop is reached "at" the number of the step, which is its index and one
        if (!reachedAt.some((at) => at >= out + 1 && at <= back + 1)) doubledBack.add(wayId)
    }

    // A U-turn at the far end of a way (at a turning circle, or a turn-round
    // point: see turnPoints.ts) is a step to a way that starts where this one
    // was entered. The way is driven back to there, so it is listed again,
    // the other way round (https://github.com/watmildon/humPTy-osm/issues/18).
    const path: [string, boolean][] = []
    for (const [i, node] of bestPath.path.entries()) {
        path.push([node.way.id, node.isStart])
        // past the last node there is none, which has() answers false for
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (node.opposite.uTurnTo?.has(bestPath.path[i + 1]!)) path.push([node.way.id, !node.isStart])
    }
    return { path, visitedStops: [...bestPath.visitedStops, ...bestPath.almostVisitedStops], brokenRestrictions, doubledBack: [...doubledBack], stopped: steps.stopped }
}
