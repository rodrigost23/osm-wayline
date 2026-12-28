// The shape of a platform mapped as a multipolygon relation: the ring its outer
// ways make, and the holes its inner ones make in it.
import { inRing, joinedLines } from "./geo.ts"
import type { LatLng, Line } from "./geo.ts"
import type { ApiElement } from "./openstreetmap.ts"

type Point = { lat: number; lon: number }

// A member of the relation, a way with its points, as Overpass gives it with
// out geom.
export type AreaMember = { type: string; ref: number; role: string; geometry?: (Point | null)[] }

export type Area = { outline: LatLng[]; holes: LatLng[][] }

// The points of each way of a relation, from the relation and what it is made
// of as the OpenStreetMap API gives them in full.
export const membersWithGeometry = (
    members: { type: string; ref: number; role: string }[],
    elements: ApiElement[],
): AreaMember[] => {
    const byKey = new Map(elements.map((element) => [`${element.type}/${element.id}`, element]))
    return members.map(({ type, ref, role }) => {
        if (type !== "way") return { type, ref, role }
        const way = byKey.get(`way/${ref}`)
        const geometry = (way?.type === "way" ? way.nodes : []).map((id) => {
            const node = byKey.get(`node/${id}`)
            return node?.type === "node" ? { lat: node.lat, lon: node.lon } : null
        })
        return { type, ref, role, geometry }
    })
}

// What a ring encloses, in square degrees: to tell the largest of them.
const sizeOf = (ring: Line): number => {
    // the shoelace formula, on a ring closed by its last point
    let sum = 0
    let previous = ring[0]
    for (const point of ring.slice(1)) {
        const [lat, lon] = point
        sum = sum + previous[1] * lat - lon * previous[0]
        previous = point
    }
    return Math.abs(sum) / 2
}

// Whether the line is a ring: at least four points, the last one the first.
const isRing = (line: LatLng[]): line is Line => {
    const first = line[0]
    const last = line.at(-1)
    return line.length >= 4 && first !== undefined && last !== undefined && first[0] === last[0] && first[1] === last[1]
}

// The area the ways of a multipolygon make; null when its outer ways close no
// ring. Of several outer rings, the largest is taken.
export const relationArea = (members: AreaMember[] = []): Area | null => {
    const rings = (inner: boolean): Line[] =>
        joinedLines(
            members
                .filter((member) => member.type === "way" && (member.role === "inner") === inner)
                .map((member) => (member.geometry ?? []).filter((p): p is Point => p !== null).map((p): LatLng => [p.lat, p.lon])),
        ).filter(isRing)
    const [outline] = rings(false).sort((a, b) => sizeOf(b) - sizeOf(a))
    if (!outline) return null
    return { outline, holes: rings(true).filter((hole) => inRing(hole[0], outline)) }
}
