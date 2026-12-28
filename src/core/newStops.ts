// Stops that the user adds: a stop position on a road, for a platform that has
// none, and a platform beside a road, for a stop position that has none. One
// exists while a pair says so (see stops.ts): unpairing, pairing with another,
// or undoing takes it away. No DOM.
//
// The placement of a stop position is that of the stop creation of OSM
// Relatify's fork by Ryan Bush (https://github.com/ryan-bush/osm-relatify,
// AGPL-3.0).
import { baseWayId } from "../engine/elementId.ts"
import { latLngKey } from "../engine/geo.ts"
import { isOnWay } from "../engine/newNodes.ts"
import type { NewNode, NewPlatform, NewStopPosition } from "../engine/newNodes.ts"
import { nearestOnOutline } from "../engine/stops.ts"
import type { StopElement } from "./stops.ts"
import type { LatLng, WayPiece, Ways } from "./wayPieces.ts"

// how far a platform may be from the road it stops on
export const NEW_STOP_REACH = 30 // metres
// never on top of a node the way already has
const MIN_NODE_GAP = 0.5 // metres
// how near the road a new platform may be
const MIN_PLATFORM_OFFSET = 2 // metres
// how close to straight across the road the pointer is for a new platform to snap there
const SNAP_ANGLE = 15 // degrees

// where a new stop position goes: all of its node but the id and the tags
export type Placement = Omit<NewStopPosition, "id" | "tags">

// flat enough over the few tens of metres that matter
const scales = (lat: number): [number, number] => [110_540, 111_320 * Math.cos((lat * Math.PI) / 180)]

export const metresBetween = (a: LatLng, b: LatLng): number => {
    const [latScale, lonScale] = scales(a[0])
    return Math.hypot((b[0] - a[0]) * latScale, (b[1] - a[1]) * lonScale)
}

// The point of the route's ways nearest to `at`, at most `within` metres from
// it, or null.
export const nearestOnRoute = (at: LatLng, ways: Ways, within: number): Placement | null => {
    const [latScale, lonScale] = scales(at[0])
    let best: Placement | null = null
    let bestDistance = within

    // TODO(ts-migration): cast to WayPiece[], not checked
    for (const way of Object.values(ways) as WayPiece[]) {
        if (!way.member || !way.nodes) continue
        for (let i = 0; i < way.latLngs.length - 1; i++) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const a = way.latLngs[i]!
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const b = way.latLngs[i + 1]!
            const dLat = (b[0] - a[0]) * latScale
            const dLon = (b[1] - a[1]) * lonScale
            const length = Math.hypot(dLat, dLon)
            if (length < MIN_NODE_GAP * 2) continue

            const along = ((at[0] - a[0]) * latScale * dLat + (at[1] - a[1]) * lonScale * dLon) / (length * length)
            const gap = MIN_NODE_GAP / length
            const t = Math.max(gap, Math.min(1 - gap, along))
            const latLng: LatLng = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
            const distance = metresBetween(at, latLng)
            if (distance > bestDistance) continue

            bestDistance = distance
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            best = { wayId: Number(baseWayId(way.id)), afterNode: way.nodes[i]!, beforeNode: way.nodes[i + 1]!, at: t, latLng }
        }
    }
    return best
}

// How far a point is from a platform: from its nearest point when it is a way
// or an area (outline), and else from where it is.
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const metresFrom = (platform: StopElement, point: LatLng): number => (platform.outline && nearestOnOutline(point, platform.outline)?.distance) ?? metresBetween(platform.latLng!, point)

// points of the route as close to the platform as each other
const AS_CLOSE = 0.5 // metres

// The point of the route's ways closest to the platform, within reach of it, or
// null. Along a platform that runs beside the road many are as close: then the
// one beside its middle.
export const besidePlatform = (platform: StopElement, ways: Ways): Placement | null => {
    const middle = platform.latLng
    if (!middle) return null
    // Two lines are closest at a corner of one of them: those of the platform,
    // and the nodes of the ways near it.
    // TODO(ts-migration): cast to WayPiece[], not checked
    const nodes = (Object.values(ways) as WayPiece[]).flatMap((way) => (way.member ? way.latLngs.filter((latLng) => metresFrom(platform, latLng) <= NEW_STOP_REACH) : []))
    const found = [middle, ...(platform.outline ?? []), ...nodes].flatMap((point) => {
        const placement = nearestOnRoute(point, ways, NEW_STOP_REACH)
        const distance = placement ? metresFrom(platform, placement.latLng) : Infinity
        return placement && distance <= NEW_STOP_REACH ? [{ placement, distance }] : []
    })
    const closest = Math.min(...found.map(({ distance }) => distance))
    const [best] = found
        .filter(({ distance }) => distance <= closest + AS_CLOSE)
        .sort((a, b) => metresBetween(middle, a.placement.latLng) - metresBetween(middle, b.placement.latLng))
    return best?.placement ?? null
}

// Where a new stop position of a platform goes for a pointer at most `within`
// metres from a road of the route, or null: on the road under the pointer, but
// snapped to the point of the route beside the platform when that is as close.
export const placementAt = (pointer: LatLng, platform: StopElement, ways: Ways, within: number): Placement | null => {
    const under = nearestOnRoute(pointer, ways, within)
    if (!under || !platform.latLng) return null
    const beside = besidePlatform(platform, ways)
    if (beside && metresBetween(under.latLng, beside.latLng) <= within) return beside
    return metresFrom(platform, under.latLng) <= NEW_STOP_REACH ? under : null
}

// Whether new stops are offered on a route with these tags.
const takesNewStops = (tags: Record<string, string> | null): boolean => ["bus", "trolleybus"].includes(tags?.["route"] ?? "")

// Whether a new stop position is offered for a platform: on a bus or
// trolleybus route, with a road of the route beside it.
export const offersNewStop = (platform: StopElement, ways: Ways, tags: Record<string, string> | null): boolean => takesNewStops(tags) && besidePlatform(platform, ways) !== null

// --- platforms ---

// a way there, or a direction, as metres to the north and to the east
type Offset = [number, number]

const unit = ([north, east]: Offset): Offset => {
    const length = Math.hypot(north, east) || 1
    return [north / length, east / length]
}

const dot = (a: Offset, b: Offset): number => a[0] * b[0] + a[1] * b[1]

const offsetOf = (from: LatLng, to: LatLng): Offset => {
    const [latScale, lonScale] = scales(from[0])
    return [(to[0] - from[0]) * latScale, (to[1] - from[1]) * lonScale]
}

// Which way the route's road runs through a node of it, or null when the point
// is no node of the route: at a bend the mean of the two segments, and at a
// junction that of the two that are closest to straight on.
const roadDirection = (at: LatLng, ways: Ways): Offset | null => {
    const here = latLngKey(at)
    // TODO(ts-migration): cast to WayPiece[], not checked
    const towards = (Object.values(ways) as WayPiece[])
        .filter((way) => way.member)
        .flatMap((way) => way.latLngs.flatMap((latLng, i) => (latLngKey(latLng) === here ? [way.latLngs[i - 1], way.latLngs[i + 1]] : [])))
        .filter((latLng): latLng is LatLng => Boolean(latLng))
        .map((latLng) => unit(offsetOf(at, latLng)))
    const [first] = towards
    if (!first) return null

    const pairs = towards.flatMap((a, i) => towards.slice(i + 1).map((b) => [a, b] as const))
    const [straightest] = pairs.sort((x, y) => dot(...x) - dot(...y))
    if (!straightest) return first
    const [a, b] = straightest
    // the two can run the same way, where the road doubles back
    return dot(a, b) > 0.999 ? a : unit([b[0] - a[0], b[1] - a[1]])
}

// Whether a new platform is offered for a stop position: on a bus or trolleybus
// route, with the stop position a node of one of its roads.
export const offersNewPlatform = (stop: StopElement, ways: Ways, tags: Record<string, string> | null): boolean =>
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    takesNewStops(tags) && Boolean(stop.latLng) && roadDirection(stop.latLng!, ways) !== null

// Where a new platform of a stop position goes for a pointer, or null: under
// the pointer, within reach of the stop position and off the road, but turned
// onto the line straight across the road when it is close to it, at the same
// distance. Either side of the road will do.
export const platformPlacementAt = (pointer: LatLng, stop: StopElement, ways: Ways): LatLng | null => {
    const from = stop.latLng
    const along = from && roadDirection(from, ways)
    if (!from || !along) return null

    let offset = offsetOf(from, pointer)
    const distance = Math.hypot(...offset)
    if (distance > NEW_STOP_REACH) return null

    const across: Offset = [-along[1], along[0]]
    const side = dot(offset, across)
    if (Math.abs(side) >= distance * Math.cos((SNAP_ANGLE * Math.PI) / 180)) offset = [across[0] * Math.sign(side) * distance, across[1] * Math.sign(side) * distance]

    const [latScale, lonScale] = scales(from[0])
    const latLng: LatLng = [from[0] + offset[0] / latScale, from[1] + offset[1] / lonScale]
    return nearestOnRoute(latLng, ways, MIN_PLATFORM_OFFSET) ? null : latLng
}

// --- the nodes ---

// an id that none of the new nodes has
const nextId = (existing: NewNode[]): number => Math.min(0, ...existing.map((node) => node.id)) - 1

// the tags of an element that say what the other half of its stop is called
const namingTags = (element: StopElement, keys: string[]): Record<string, string> =>
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    Object.fromEntries(keys.flatMap((key) => (element.tags?.[key]?.trim() ? [[key, element.tags[key]!.trim()]] : [])))

// The node for a new stop position of a platform.
export const newStopNode = (placement: Placement, platform: StopElement, existing: NewNode[], routeType: string): NewStopPosition => ({
    id: nextId(existing),
    ...placement,
    tags: { public_transport: "stop_position", [routeType]: "yes", ...namingTags(platform, ["name"]) },
})

// The node for a new platform of a stop position.
export const newPlatformNode = (latLng: LatLng, stop: StopElement, existing: NewNode[], routeType: string): NewPlatform => ({
    id: nextId(existing),
    latLng,
    tags: { public_transport: "platform", highway: "bus_stop", [routeType]: "yes", ...namingTags(stop, ["name", "ref", "local_ref"]) },
})

const isNewNode = (node: unknown): node is NewNode => {
    if (typeof node !== "object" || node === null) return false
    // TODO(ts-migration): cast to Record<string, unknown>, not checked
    const { id, wayId, afterNode, beforeNode, at, latLng, tags } = node as Record<string, unknown>
    const way = [wayId, afterNode, beforeNode, at]
    return (
        Number.isSafeInteger(id) &&
        Array.isArray(latLng) &&
        latLng.length === 2 &&
        latLng.every(Number.isFinite) &&
        typeof tags === "object" &&
        tags !== null &&
        Object.values(tags).every((value) => typeof value === "string") &&
        // TODO(ts-migration): cast to Record<string, string>, not checked
        ["platform", "stop_position"].includes((tags as Record<string, string>)["public_transport"] ?? "") &&
        // a stop position says where on its way it is; a platform is in none
        // TODO(ts-migration): cast to NewNode, not checked
        (isOnWay(node as NewNode) ? [wayId, afterNode, beforeNode].every(Number.isSafeInteger) && typeof at === "number" : way.every((value) => value === undefined))
    )
}

// The new nodes of a draft, those that can be read.
export const newNodesOf = (saved: unknown): NewNode[] => (Array.isArray(saved) ? saved.filter(isNewNode) : [])
