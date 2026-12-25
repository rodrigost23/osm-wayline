// Stop positions that the user adds on a road, for a platform that has none.
// One exists while a pair points at it (see stops.ts): unpairing, pairing with
// another, or undoing takes it away. No DOM.
//
// The placement is that of the stop creation of OSM Relatify's fork by Ryan
// Bush (https://github.com/ryan-bush/osm-relatify, AGPL-3.0).
import { baseWayId } from "../engine/elementId.ts"
import type { NewNode } from "../engine/newNodes.ts"
import type { StopCollection, StopElement } from "./stops.ts"
import type { LatLng, WayPiece, Ways } from "./wayPieces.ts"

// how far a platform may be from the road it stops on, and from a stop
// position for that one to be what it should be paired with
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

// Where a new stop position of a platform goes for a pointer at most `within`
// metres from a road of the route, or null: on the road under the pointer, but
// snapped to the point of the route beside the platform when that is as close.
export const placementAt = (pointer: LatLng, platform: LatLng, ways: Ways, within: number): Placement | null => {
    const under = nearestOnRoute(pointer, ways, within)
    if (!under) return null
    const beside = nearestOnRoute(platform, ways, NEW_STOP_REACH)
    if (beside && metresBetween(under.latLng, beside.latLng) <= within) return beside
    return metresBetween(platform, under.latLng) <= NEW_STOP_REACH ? under : null
}

// Whether a new stop position is offered for a platform: on a bus or
// trolleybus route that calls there, with a road of the route beside it and no
// stop position nearby that is still without a platform.
export const offersNewStop = (platform: StopElement, stops: StopCollection[], ways: Ways, tags: Record<string, string> | null): boolean => {
    const at = platform.latLng
    if (!at || !platform.member || !["bus", "trolleybus"].includes(tags?.["route"] ?? "")) return false
    const free = stops.some((collection) => !collection.platform && collection.stop.latLng && metresBetween(at, collection.stop.latLng) <= NEW_STOP_REACH)
    return !free && nearestOnRoute(at, ways, NEW_STOP_REACH) !== null
}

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
