// Stop positions that the user adds on a road, for a platform that has none.
// One exists while a pair points at it (see stops.ts): unpairing, pairing with
// another, or undoing takes it away. No DOM.
//
// The placement is that of the stop creation of OSM Relatify's fork by Ryan
// Bush (https://github.com/ryan-bush/osm-relatify, AGPL-3.0).
import { baseWayId } from "../engine/elementId.ts"
import type { NewNode } from "../engine/newNodes.ts"
import { nearestOnOutline } from "../engine/stops.ts"
import type { StopElement } from "./stops.ts"
import type { LatLng, WayPiece, Ways } from "./wayPieces.ts"

// how far a platform may be from the road it stops on
export const NEW_STOP_REACH = 30 // metres
// never on top of a node the way already has
const MIN_NODE_GAP = 0.5 // metres

// where a new stop position goes: all of a NewNode but its id and tags
export type Placement = Omit<NewNode, "id" | "tags">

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

    for (const way of Object.values(ways) as WayPiece[]) {
        if (!way.member || !way.nodes) continue
        for (let i = 0; i < way.latLngs.length - 1; i++) {
            const a = way.latLngs[i]!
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
            best = { wayId: Number(baseWayId(way.id)), afterNode: way.nodes[i]!, beforeNode: way.nodes[i + 1]!, at: t, latLng }
        }
    }
    return best
}

// How far a point is from a platform: from its nearest point when it is a way
// or an area (outline), and else from where it is.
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

// Whether a new stop position is offered for a platform: on a bus or
// trolleybus route, with a road of the route beside it.
export const offersNewStop = (platform: StopElement, ways: Ways, tags: Record<string, string> | null): boolean =>
    ["bus", "trolleybus"].includes(tags?.["route"] ?? "") && besidePlatform(platform, ways) !== null

// The node for a new stop position of a platform, with an id no other has.
export const newStopNode = (placement: Placement, platform: StopElement, existing: NewNode[], routeType: string): NewNode => {
    const name = platform.tags?.["name"]?.trim()
    return {
        id: Math.min(0, ...existing.map((node) => node.id)) - 1,
        ...placement,
        tags: { public_transport: "stop_position", [routeType]: "yes", ...(name ? { name } : {}) },
    }
}

const isNewNode = (node: unknown): node is NewNode => {
    if (typeof node !== "object" || node === null) return false
    const { id, wayId, afterNode, beforeNode, at, latLng, tags } = node as Record<string, unknown>
    return (
        [id, wayId, afterNode, beforeNode].every(Number.isSafeInteger) &&
        typeof at === "number" &&
        Array.isArray(latLng) &&
        latLng.length === 2 &&
        latLng.every(Number.isFinite) &&
        typeof tags === "object" &&
        tags !== null &&
        Object.values(tags).every((value) => typeof value === "string")
    )
}

// The new nodes of a draft, those that can be read.
export const newNodesOf = (saved: unknown): NewNode[] => (Array.isArray(saved) ? saved.filter(isNewNode) : [])
