// The relation's own stops and platforms (https://github.com/watmildon/humPTy-osm/issues/19).
//
// The map download only finds stops that fit the route's kind (bus or tram;
// for a tram route, only those with a name or a number), in the downloaded
// area. The relation may have others: a bus stop without a public_transport
// tag, a tram stop on a bus route, one far away. Those are read
// from the OpenStreetMap API, whatever their name, kind or place, so that they
// are shown and can be kept, changed or removed like any other stop. What is
// read here is the same for both download sources.
import { center } from "./geo.ts"
import type { LatLng } from "./geo.ts"
import { gatherLimited } from "./openstreetmap.ts"
import type { OpenStreetMap } from "./openstreetmap.ts"
import type { OsmRelation } from "./osm.ts"
import { membersWithGeometry } from "./platformArea.ts"
import type { AreaMember } from "./platformArea.ts"
import { PLATFORM, STOP_POSITION, isStopRole, memberKey, typedId } from "./stops.ts"
import { isStation } from "./tags.ts"
import type { Tags } from "./tags.ts"

export type StopKind = typeof PLATFORM | typeof STOP_POSITION

// A member stop as the download gives stops. A way has its outline under
// geometry, as Overpass gives it with out geom, to pair it by its nearest
// point (see pairingCost in stops.ts).
// A multipolygon has its member ways under members, each with its points.
export type MemberStop = { type: string; id: number; lat: number; lon: number; tags: Tags; geometry?: { lat: number; lon: number }[]; members?: AreaMember[] }

// An element as the OpenStreetMap API gives it.
type ApiElement = { type: string; id: number; tags?: Tags; nodes?: number[]; members?: { type: string; ref: number; role: string }[] }
type ApiNode = ApiElement & { lat: number; lon: number }

// Whether a member is a platform or a stop position: by its tags (a bus stop
// is a platform), and when they do not say, by its role. null: neither.
export const memberStopKind = (tags: Tags, role: string): StopKind | null => {
    const publicTransport = tags["public_transport"]
    if (publicTransport === PLATFORM || publicTransport === STOP_POSITION) return publicTransport
    // a station is neither, whatever its role says
    if (isStation(tags)) return null
    if (tags["highway"] === "bus_stop" || tags["highway"] === "platform" || tags["railway"] === "platform") return PLATFORM
    if (tags["railway"] === "tram_stop" || tags["railway"] === "stop") return STOP_POSITION
    if (/^platform(_|$)/.test(role)) return PLATFORM
    if (/^stop(_|$)/.test(role)) return STOP_POSITION
    return null
}

const ascending = (a: number, b: number): number => a - b

// The relation's members that are stops or platforms, as the download gives
// stops: { type, id, lat, lon, tags }, with the kind in tags.public_transport.
// relation: as OpenStreetMap.getRelation gives it. roadIds: the OSM ids of the
// ways that were downloaded as roads; the relation's other ways may be
// platforms. Every node member is read, and the way and relation members that
// are not roads. A road is never a stop, whatever its role: it stays a way
// member, with its role. A member that is gone is left out; a failed read
// fails the whole.
export const fetchMemberStops = async (osm: OpenStreetMap, relation: Pick<OsmRelation, "members">, roadIds: Set<number>): Promise<MemberStop[]> => {
    // the role of each member: a stop or platform role if it has one
    const roles = new Map<string, string>()
    for (const member of relation.members ?? []) {
        const key = memberKey(member)
        const known = roles.get(key)
        if (known === undefined || (!isStopRole(known) && isStopRole(member.role))) roles.set(key, member.role)
    }
    const roleOf = (element: ApiElement): string => roles.get(typedId(element)) ?? ""

    const wanted: Record<"node" | "way" | "relation", number[]> = { node: [], way: [], relation: [] }
    for (const [key] of roles) {
        // TODO(ts-migration): cast to [string, string], not checked
        const [type, ref] = key.split("/") as [string, string]
        const id = Number(ref)
        if (!(type in wanted) || (type === "way" && roadIds.has(id))) continue
        // TODO(ts-migration): cast to keyof typeof wanted, not checked
        wanted[type as keyof typeof wanted].push(id)
    }

    const kindOf = (element: ApiElement): StopKind | null => memberStopKind(element.tags ?? {}, roleOf(element))

    const ways: Map<number, ApiElement> = wanted.way.length > 0 ? await osm.fetchElements("ways", wanted.way) : new Map()
    const relations: Map<number, ApiElement> = wanted.relation.length > 0 ? await osm.fetchElements("relations", wanted.relation) : new Map()
    const stopWays = [...ways.values()].filter((way) => kindOf(way) !== null).sort((a, b) => a.id - b.id)
    const stopRelations = [...relations.values()].filter((r) => kindOf(r) !== null).sort((a, b) => a.id - b.id)

    const nodeIds = [...wanted.node, ...stopWays.flatMap((way) => way.nodes ?? [])]
    const nodes: Map<number, ApiNode> = nodeIds.length > 0 ? await osm.fetchElements("nodes", nodeIds) : new Map()
    // relations shown as a point (multipolygon platforms); rare, so one call each
    const fulls = await gatherLimited(stopRelations.map((r) => () => osm.getRelationFull(r.id)))

    const result: MemberStop[] = []
    const add = (element: ApiElement, latLng: LatLng | null, geometry?: ApiNode[], members?: AreaMember[]): void => {
        const kind = kindOf(element)
        if (kind === null || latLng === null) return
        const stop: MemberStop = { type: element.type, id: element.id, lat: latLng[0], lon: latLng[1], tags: { ...element.tags, public_transport: kind } }
        if (geometry) stop.geometry = geometry.map((node) => ({ lat: node.lat, lon: node.lon }))
        if (members) stop.members = members
        result.push(stop)
    }

    for (const id of [...wanted.node].sort(ascending)) {
        const node = nodes.get(id)
        if (node) add(node, [node.lat, node.lon])
    }
    for (const [i, r] of stopRelations.entries()) {
        const full = fulls[i] ?? []
        add(r, center(full.filter((e) => e.type === "node")), undefined, membersWithGeometry(r.members ?? [], full))
    }
    for (const way of stopWays) {
        // TODO(ts-migration): cast to ApiNode[], not checked
        const wayNodes = (way.nodes ?? []).map((n) => nodes.get(n)).filter(Boolean) as ApiNode[]
        add(way, center(wayNodes), wayNodes)
    }
    return result
}

// Where a member the route cannot use is, and its name and tags, as the API
// has them, whatever its kind: a node's point, a way's centre. A member that is
// gone, or a relation, has no place and is left out. Keys: typed ids ("node/9").
export type MemberPlace = { latLng: LatLng; name: string; tags: Tags }

export const fetchMemberPlaces = async (osm: OpenStreetMap, keys: string[]): Promise<Map<string, MemberPlace>> => {
    const idsOf = (type: string): number[] => keys.filter((key) => key.startsWith(`${type}/`)).map((key) => Number(key.slice(type.length + 1)))
    const nodeIds = idsOf("node")
    const wayIds = idsOf("way")
    const nodes: Map<number, ApiNode> = nodeIds.length > 0 ? await osm.fetchElements("nodes", nodeIds) : new Map()
    const ways: Map<number, ApiElement> = wayIds.length > 0 ? await osm.fetchElements("ways", wayIds) : new Map()
    const wayNodeIds = [...ways.values()].flatMap((way) => way.nodes ?? [])
    const wayNodes: Map<number, ApiNode> = wayNodeIds.length > 0 ? await osm.fetchElements("nodes", wayNodeIds) : new Map()

    const result = new Map<string, MemberPlace>()
    for (const [id, node] of nodes) result.set(`node/${id}`, { latLng: [node.lat, node.lon], name: node.tags?.["name"] ?? "", tags: node.tags ?? {} })
    for (const [id, way] of ways) {
        // TODO(ts-migration): cast to ApiNode[], not checked
        const outline = (way.nodes ?? []).map((n) => wayNodes.get(n)).filter(Boolean) as ApiNode[]
        const latLng = center(outline)
        if (latLng) result.set(`way/${id}`, { latLng, name: way.tags?.["name"] ?? "", tags: way.tags ?? {} })
    }
    return result
}
