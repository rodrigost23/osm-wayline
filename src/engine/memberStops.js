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
import { gatherLimited } from "./openstreetmap.ts"
import { PLATFORM, STOP_POSITION, isStopRole, memberKey, typedId } from "./stops.ts"

// Whether a member is a platform or a stop position: by its tags (a bus stop
// is a platform), and when they do not say, by its role. null: neither.
export const memberStopKind = (tags, role) => {
    const publicTransport = tags.public_transport
    if (publicTransport === PLATFORM || publicTransport === STOP_POSITION) return publicTransport
    if (tags.highway === "bus_stop" || tags.highway === "platform" || tags.railway === "platform") return PLATFORM
    if (tags.railway === "tram_stop") return STOP_POSITION
    if (/^platform(_|$)/.test(role)) return PLATFORM
    if (/^stop(_|$)/.test(role)) return STOP_POSITION
    return null
}

const ascending = (a, b) => a - b

// The relation's members that are stops or platforms, as the download gives
// stops: { type, id, lat, lon, tags }, with the kind in tags.public_transport.
// relation: as OpenStreetMap.getRelation gives it. roadIds: the OSM ids of the
// ways that were downloaded as roads; the relation's other ways may be
// platforms. Every node member is read, and the way and relation members that
// are not roads. A road is never a stop, whatever its role: it stays a way
// member, with its role. A member that is gone is left out; a failed read
// fails the whole.
export const fetchMemberStops = async (osm, relation, roadIds) => {
    // the role of each member: a stop or platform role if it has one
    const roles = new Map()
    for (const member of relation.members ?? []) {
        const key = memberKey(member)
        const known = roles.get(key)
        if (known === undefined || (!isStopRole(known) && isStopRole(member.role))) roles.set(key, member.role)
    }
    const roleOf = (element) => roles.get(typedId(element)) ?? ""

    const wanted = { node: [], way: [], relation: [] }
    for (const [key, role] of roles) {
        const [type, ref] = key.split("/")
        const id = Number(ref)
        if (!(type in wanted) || (type === "way" && roadIds.has(id))) continue
        wanted[type].push(id)
    }

    const kindOf = (element) => memberStopKind(element.tags ?? {}, roleOf(element))

    const ways = wanted.way.length > 0 ? await osm.fetchElements("ways", wanted.way) : new Map()
    const relations = wanted.relation.length > 0 ? await osm.fetchElements("relations", wanted.relation) : new Map()
    const stopWays = [...ways.values()].filter((way) => kindOf(way) !== null).sort((a, b) => a.id - b.id)
    const stopRelations = [...relations.values()].filter((r) => kindOf(r) !== null).sort((a, b) => a.id - b.id)

    const nodeIds = [...wanted.node, ...stopWays.flatMap((way) => way.nodes ?? [])]
    const nodes = nodeIds.length > 0 ? await osm.fetchElements("nodes", nodeIds) : new Map()
    // relations shown as a point (multipolygon platforms); rare, so one call each
    const fulls = await gatherLimited(stopRelations.map((r) => () => osm.getRelationFull(r.id)))

    const result = []
    const add = (element, latLng) => {
        const kind = kindOf(element)
        if (kind === null || latLng === null) return
        result.push({ type: element.type, id: element.id, lat: latLng[0], lon: latLng[1], tags: { ...element.tags, public_transport: kind } })
    }

    for (const id of [...wanted.node].sort(ascending)) {
        const node = nodes.get(id)
        if (node) add(node, [node.lat, node.lon])
    }
    for (const [i, r] of stopRelations.entries()) add(r, center((fulls[i] ?? []).filter((e) => e.type === "node")))
    for (const way of stopWays) add(way, center((way.nodes ?? []).map((n) => nodes.get(n)).filter(Boolean)))
    return result
}
