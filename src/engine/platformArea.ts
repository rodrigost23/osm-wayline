// The shape of a platform mapped as a multipolygon relation: the ring its outer
// ways make, and the holes its inner ones make in it.
import { inRing, joinedLines } from "./geo.ts"
import type { LatLng } from "./geo.ts"

type Point = { lat: number; lon: number }

// A member of the relation, a way with its points, as Overpass gives it with
// out geom.
export type AreaMember = { type: string; ref: number; role: string; geometry?: (Point | null)[] }

export type Area = { outline: LatLng[]; holes: LatLng[][] }

// The points of each way of a relation, from the relation and what it is made
// of as the OpenStreetMap API gives them in full.
export const membersWithGeometry = (
    members: { type: string; ref: number; role: string }[],
    elements: { type: string; id: number; lat?: number; lon?: number; nodes?: number[] }[],
): AreaMember[] => {
    const byKey = new Map(elements.map((element) => [`${element.type}/${element.id}`, element]))
    return members.map(({ type, ref, role }) => {
        if (type !== "way") return { type, ref, role }
        const geometry = (byKey.get(`way/${ref}`)?.nodes ?? []).map((id) => {
            const node = byKey.get(`node/${id}`)
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            return node ? { lat: node.lat!, lon: node.lon! } : null
        })
        return { type, ref, role, geometry }
    })
}

// What a ring encloses, in square degrees: to tell the largest of them.
const sizeOf = (ring: LatLng[]): number =>
    // the shoelace formula, on a ring closed by its last point
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    Math.abs(ring.slice(1).reduce((sum, [lat, lon], i) => sum + ring[i]![1] * lat - lon * ring[i]![0], 0)) / 2

// The area the ways of a multipolygon make; null when its outer ways close no
// ring. Of several outer rings, the largest is taken.
export const relationArea = (members: AreaMember[] = []): Area | null => {
    const rings = (inner: boolean): LatLng[][] =>
        joinedLines(
            members
                .filter((member) => member.type === "way" && (member.role === "inner") === inner)
                .map((member) => (member.geometry ?? []).filter((p): p is Point => p !== null).map((p): LatLng => [p.lat, p.lon])),
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        ).filter((ring) => ring.length >= 4 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1])
    const [outline] = rings(false).sort((a, b) => sizeOf(b) - sizeOf(a))
    if (!outline) return null
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    return { outline, holes: rings(true).filter((hole) => inRing(hole[0]!, outline)) }
}
