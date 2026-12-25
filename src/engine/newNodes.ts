// Nodes that the change creates on a road: stop positions that the user added.
// Until the upload they have negative ids, and the way does not list them.
import { splitElementId } from "./elementId.ts"

export type NewNode = {
    id: number
    // the OSM way it goes into, between two of its nodes that follow each other
    wayId: number
    afterNode: number
    beforeNode: number
    // how far from the first to the second, 0 to 1
    at: number
    latLng: [number, number]
    tags: Record<string, string>
}

const follows = (refs: number[], node: NewNode): boolean => refs.some((ref, i) => ref === node.afterNode && refs[i + 1] === node.beforeNode)

// The node list with each new node that belongs in it put between its two
// neighbours, and those placed. Nodes in one segment keep their order along it.
export const insertNewNodes = (refs: number[], nodes: NewNode[]): { refs: number[]; placed: NewNode[] } => {
    const placed = nodes.filter((node) => follows(refs, node))
    if (placed.length === 0) return { refs, placed }
    const inserted = refs.flatMap((ref, i) => [
        ref,
        ...placed
            .filter((node) => node.afterNode === ref && node.beforeNode === refs[i + 1])
            .sort((a, b) => a.at - b.at)
            .map((node) => node.id),
    ])
    return { refs: inserted, placed }
}

// A way of the route as far as the direction needs it (see route.ts).
type DrivenWay = { way: { id: string; nodes?: number[]; oneway?: unknown }; reversed_latLngs?: unknown }

// Which way the route drives over the segment of a new node, relative to the
// way: "forward", "backward" or "both"; "" on a one-way road, where there is
// only one to tell; null when the route does not drive over it.
export const travelDirection = (node: NewNode, routeWays: DrivenWay[]): "forward" | "backward" | "both" | "" | null => {
    const uses = routeWays.filter(({ way }) => splitElementId(way.id).id === node.wayId && follows(way.nodes ?? [], node))
    if (uses.length === 0) return null
    if (uses.some(({ way }) => way.oneway)) return ""
    const backwards = new Set(uses.map((use) => Boolean(use.reversed_latLngs)))
    if (backwards.size > 1) return "both"
    return backwards.has(true) ? "backward" : "forward"
}
