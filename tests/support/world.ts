// A tiny made-up map, served by a fake Overpass and a fake OpenStreetMap API,
// so that the engine can be tested from query to osmChange without real data.
//
//   const world = makeWorld({
//       nodes: { 1: [47.605, -122.335], ... },            // id: [lat, lon]
//       nodeTags: { 2: { public_transport: "stop_position", name: "A" } },
//       ways: { 10: { nodes: [1, 2, 3], tags: { highway: "residential" } } },
//       relations: { 1: { tags: {...}, members: [["way", 10, ""], ["node", 2, "stop"]] } },
//   })
//
// Ways are at version 2 and relations at version 3, unless they say another
// (`version`). What was passed
// in is read on every request, so a test can change the map after the engine
// has downloaded it.
//   const engine = createEngine({ transport: world.transport })
//
// A download for a tram route gets the ways whose railway value the request
// asks for, in place of the roads. One that asks for turn restrictions gets
// the relations of a restriction type that have one of the ways as a member.
//
// It answers Postpass at POSTPASS_URL too, roughly: every road and every
// tagged stop, wherever it is, no stop areas, and every relation of
// type=restriction with a road among its members. The engine filters what it
// is given again, as it does with the real server's answers.
//   await engine.call("configure", { usePostpass: true, postpassUrl: POSTPASS_URL })
//
// It also has what the tests build their maps with (at, ROAD, PLATFORM),
// run them with (SOURCES) and read routes with (wayIds, memberList, codes).
import type { CalcRoute } from "../../src/engine/engine.ts"
import type { LatLng } from "../../src/engine/geo.ts"
import type { Transport } from "../../src/engine/net.ts"
import type { Tags } from "../../src/engine/tags.ts"
import { buildXml } from "../../src/engine/xml.ts"

// A made-up map (see above). Ids are object keys, numbers as text.
export type WorldMap = {
    nodes: Record<string, LatLng>
    nodeTags?: Record<string, Tags>
    ways: Record<string, { nodes: number[]; tags: Tags; version?: number }>
    relations: Record<string, { tags: Tags; members: [type: string, ref: number, role: string][]; version?: number }>
}

// A box as the queries give it: minlat, minlon, maxlat, maxlon.
type Box = [minlat: number, minlon: number, maxlat: number, maxlon: number]

// A request the engine made.
export type WorldRequest = { method: string; url: string; body: string | null; headers: Record<string, string> }

const OSM = "https://api.openstreetmap.org/api"
export const POSTPASS_URL = "https://postpass.example/api/interpreter"

export const ROUTE_TAGS: Tags = { type: "route", route: "bus", "public_transport:version": "2", name: "Bus 1", ref: "1" }

// A place on a map, so many steps east and north of a corner in Seattle.
export const LAT = 47.605
export const LON = -122.335
export const STEP = 0.0012 // about 90 m east, 130 m north
export const at = (east: number, north = 0): LatLng => [LAT + north * STEP, LON + east * STEP]

export const ROAD: Tags = { highway: "residential" }
export const PLATFORM = (name: string): Tags => ({ highway: "bus_stop", public_transport: "platform", name })

// The download sources, to run a test with each: [name, configuration].
// How the engine is configured for a download source.
export type SourceSettings = { usePostpass?: boolean; postpassUrl?: string }
export const SOURCES: [name: string, configuration: SourceSettings][] = [
    ["Overpass", {}],
    ["Postpass", { usePostpass: true, postpassUrl: POSTPASS_URL }],
]

// What a calculated route is made of: its way ids, its members as
// "type/id:role", and the codes of its warnings.
export const wayIds = (route: Pick<CalcRoute, "ways">): string[] => route.ways.map((w) => w.way.id)
export const memberList = (route: Pick<CalcRoute, "members">): string[] => route.members.map((m) => `${m.type}/${m.id}:${m.role}`)
export const codes = (route: Pick<CalcRoute, "warnings">): string[] => route.warnings.map((w) => w.code)

const inBox = ([lat, lon]: LatLng, [minlat, minlon, maxlat, maxlon]: Box): boolean => minlat <= lat && lat <= maxlat && minlon <= lon && lon <= maxlon

// A box as a query writes it: "minlat,minlon,maxlat,maxlon".
const boxOf = (text: string | undefined): Box => {
    const [minlat, minlon, maxlat, maxlon] = text?.split(",").map(Number) ?? []
    if (minlat === undefined || minlon === undefined || maxlat === undefined || maxlon === undefined) throw new Error(`Not a box: ${text}`)
    return [minlat, minlon, maxlat, maxlon]
}

// The query of a request to Overpass or Postpass, which is sent as a form.
const queryOf = (body: string | null): string => {
    const query = body === null ? null : new URLSearchParams(body).get("data")
    if (query === null) throw new Error("A request to Overpass or Postpass without a query")
    return query
}

export const makeWorld = ({ nodes, nodeTags = {}, ways, relations }: WorldMap): { transport: Transport; requests: WorldRequest[] } => {
    const requests: WorldRequest[] = []

    // The objects of the map by id: the map's relations and ways name only
    // objects it has, and so do the requests the engine makes.
    const relationOf = (id: number | string) => {
        const relation = relations[id]
        if (!relation) throw new Error(`Relation ${id} is not in the world`)
        return relation
    }
    const wayOf = (id: number | string) => {
        const way = ways[id]
        if (!way) throw new Error(`Way ${id} is not in the world`)
        return way
    }
    const nodeOf = (id: number | string) => {
        const node = nodes[id]
        if (!node) throw new Error(`Node ${id} is not in the world`)
        return node
    }

    const relationJson = (id: number | string) => {
        const relation = relationOf(id)
        return {
            type: "relation",
            id: Number(id),
            version: relation.version ?? 3,
            members: relation.members.map(([type, ref, role]) => ({ type, ref, role })),
            tags: relation.tags,
        }
    }

    const relationXml = (id: number | string) => {
        const relation = relationOf(id)
        return {
            "@id": String(id),
            "@visible": "true",
            "@version": String(relation.version ?? 3),
            "@changeset": "5",
            "@timestamp": "2026-01-01T00:00:00Z",
            "@user": "u",
            "@uid": "7",
            member: relation.members.map(([type, ref, role]) => ({ "@type": type, "@ref": String(ref), "@role": role })),
            tag: Object.entries(relation.tags).map(([k, v]) => ({ "@k": k, "@v": v })),
        }
    }

    const nodeXml = (id: number | string) => {
        const [lat, lon] = nodeOf(id)
        return {
            "@id": String(id),
            "@visible": "true",
            "@version": "2",
            "@changeset": "4",
            "@timestamp": "2026-01-01T00:00:00Z",
            "@user": "u",
            "@uid": "7",
            "@lat": String(lat),
            "@lon": String(lon),
            tag: Object.entries(nodeTags[id] ?? {}).map(([k, v]) => ({ "@k": k, "@v": v })),
        }
    }

    const wayXml = (id: number | string) => {
        const way = wayOf(id)
        return {
            "@id": String(id),
            "@visible": "true",
            "@version": String(way.version ?? 2),
            "@changeset": "4",
            "@timestamp": "2026-01-01T00:00:00Z",
            "@user": "u",
            "@uid": "7",
            nd: way.nodes.map((n) => ({ "@ref": String(n) })),
            tag: Object.entries(way.tags).map(([k, v]) => ({ "@k": k, "@v": v })),
        }
    }

    const boxesOf = (query: string, statement: string): Box[] =>
        [...query.matchAll(new RegExp(`${statement.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\(([-\\d.,]+)\\)`, "g"))].map((m) => boxOf(m[1]))

    const overpass = (query: string): string => {
        // the points of the relation's ways
        const linesId = query.match(/^\[out:json\]\[timeout:\d+\];rel\((\d+)\);way\(r\);out ids geom qt;$/)?.[1]
        if (linesId !== undefined) {
            const elements = relationOf(linesId)
                .members.filter(([type]) => type === "way")
                .map(([, ref]) => ({ type: "way", id: ref, geometry: wayOf(ref).nodes.map((n) => {
                    const [lat, lon] = nodeOf(n)
                    return { lat, lon }
                }) }))
            return JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements })
        }

        // the routes with a way in a box, and their route masters
        const routesIn = query.match(/^\[out:json\]\[timeout:\d+\];rel\["public_transport:version"="2"\]\[type~"[^"]+"\]\(([-\d.,]+)\)->\.r;/)
        if (routesIn) {
            const box = boxOf(routesIn[1])
            const routes = Object.entries(relations).filter(([, { tags, members }]) => {
                if (tags["public_transport:version"] !== "2" || !/^(disused:|was:)?route$/.test(tags["type"] ?? "")) return false
                return members.some(([type, ref]) => type === "way" && wayOf(ref).nodes.some((n) => inBox(nodeOf(n), box)))
            })
            const routeIds = routes.map(([id]) => Number(id))
            const masterIds = Object.entries(relations)
                .filter(([, { tags, members }]) => tags["type"] === "route_master" && members.some(([type, ref]) => type === "relation" && routeIds.includes(ref)))
                .map(([id]) => Number(id))
            const elements = [
                ...routes.map(([id, { tags }]) => ({ type: "relation", id: Number(id), tags })),
                ...masterIds.map((id) => ({ ...relationJson(id), version: undefined })),
            ]
            return JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements })
        }

        // the relations of ways that are split
        const splitWayIds = [...query.matchAll(/way\((\d+)\);\(rel\(bw\)/g)].map((m) => Number(m[1]))
        if (splitWayIds.length > 0) {
            const parents = Object.entries(relations).filter(([, { members }]) => members.some(([type, ref]) => type === "way" && splitWayIds.includes(ref)))
            const memberWays = new Set(parents.flatMap(([, { members }]) => members.filter(([type]) => type === "way").map(([, ref]) => ref)))
            const elements = [
                ...parents.map(([id]) => ({ ...relationJson(id), timestamp: "2026-01-01T00:00:00Z", changeset: 5, uid: 7, user: "u" })),
                ...[...memberWays].map((id) => ({ type: "way", id: Number(id), nodes: wayOf(id).nodes })),
            ]
            return JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements })
        }

        // the map in the given boxes
        // roads, or for a tram route the track of the kinds the query asks for
        const track = query.match(/way\[railway~"\^\(([^)]*)\)\$"\]/)
        const trackKinds = track?.[1]?.split("|")
        const asked = trackKinds
            ? (way: { tags: Tags }) => {
                  const railway = way.tags["railway"]
                  return railway !== undefined && trackKinds.includes(railway)
              }
            : (way: { tags: Tags }) => way.tags["highway"]
        const roadBoxes = boxesOf(query, track ? track[0] : "way[highway][!footway]")
        const count = { type: "count" }
        const foundWays = Object.entries(ways)
            .filter(([, way]) => asked(way) && way.nodes.some((n) => roadBoxes.some((box) => inBox(nodeOf(n), box))))
            .map(([id, way]) => ({ type: "way", id: Number(id), nodes: way.nodes, tags: way.tags }))
        const wayNodes = [...new Set(foundWays.flatMap((way) => way.nodes))].map((n) => {
            const [lat, lon] = nodeOf(n)
            return { type: "node", id: n, lat, lon }
        })
        const tagged = Object.entries(nodeTags).map(([id, tags]) => {
            const [lat, lon] = nodeOf(id)
            return { type: "node", id: Number(id), lat, lon, tags }
        })
        const turningCircles = tagged.filter((n) => n.tags["highway"] === "turning_circle" && roadBoxes.some((box) => inBox([n.lat, n.lon], box)))
        // a bus or train route's stops are asked for named or not, a tram or subway route's by name; every
        // query asks only for platforms and stop positions, never for a station
        const isStopKind = (n: { tags: Tags }) => n.tags["public_transport"] === "platform" || n.tags["public_transport"] === "stop_position"
        const stops = tagged.filter((n) => isStopKind(n) && (n.tags["name"] || query.includes(`[public_transport=${n.tags["public_transport"]}](`)))
        const elements = [...foundWays, count, ...wayNodes, count, ...turningCircles, count, ...stops, count, count, count, count]
        // the turn restrictions of those ways, where the query asks for them
        if (query.includes('rel(bw)[type~"^restriction"]->.t;')) {
            const found = new Set(foundWays.map((way) => way.id))
            const restrictions = Object.entries(relations).filter(
                ([, { tags, members }]) => (tags["type"] ?? "").startsWith("restriction") && members.some(([type, ref]) => type === "way" && found.has(ref)),
            )
            elements.push(...restrictions.map(([id]) => ({ ...relationJson(id), version: undefined })), count)
        }
        return JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements })
    }

    const postpass = (sql: string): string => {
        let result: object[] = []
        if (sql.includes("planet_osm_rels")) {
            // the turn restrictions of the roads; of the other relations, none
            if (sql.includes('{"type":"restriction"}'))
                result = Object.entries(relations)
                    .filter(([, { tags, members }]) => tags["type"] === "restriction" && members.some(([type, ref]) => type === "way" && ways[ref]?.tags["highway"]))
                    .map(([id]) => ({ osm_id: Number(id) }))
        } else if (sql.includes("postpass_line")) {
            // roads, or the track of the kinds the request asks for
            const track = [...sql.matchAll(/"railway":"([^"]+)"/g)].map((m) => m[1])
            result = Object.entries(ways)
                .filter(([, way]) => (track.length > 0 ? track.includes(way.tags["railway"]) : way.tags["highway"]))
                .map(([id]) => ({ osm_id: Number(id) }))
        }
        else
            result = Object.entries(nodeTags)
                .filter(([, tags]) => tags["public_transport"] || tags["highway"] === "bus_stop")
                .map(([id]) => ({ osm_type: "N", osm_id: Number(id) }))
        return JSON.stringify({ postpass_properties: { timestamp: "2026-01-01T00:00:00Z" }, result })
    }

    const transport: Transport = async (method, url, body, headers) => {
        requests.push({ method, url, body, headers })

        if (url === POSTPASS_URL) return { status: 200, text: postpass(queryOf(body)) }
        if (!url.startsWith(OSM)) return { status: 200, text: overpass(queryOf(body)) }

        const parsed = new URL(url)
        const path = parsed.pathname.replace(/^\/api/, "")
        // several at once, as the API does: one unknown id fails the whole call
        const known = { nodes, ways, relations }
        // the ids a request for several objects asks for
        const idsOf = (list: string): string[] => {
            const ids = parsed.searchParams.get(list)
            if (ids === null) throw new Error(`A request for ${list} without their ids`)
            return ids.split(",")
        }
        const jsonOf = {
            nodes: (id: number | string) => {
                const [lat, lon] = nodeOf(id)
                const tags = nodeTags[id]
                return { type: "node", id: Number(id), lat, lon, ...(tags && { tags }) }
            },
            ways: (id: number | string) => {
                const way = wayOf(id)
                return { type: "way", id: Number(id), version: way.version ?? 2, nodes: way.nodes, tags: way.tags }
            },
            relations: relationJson,
        }
        const list = path.match(/^\/0\.6\/(nodes|ways|relations)\.json$/)?.[1]
        if (list === "nodes" || list === "ways" || list === "relations") {
            const ids = idsOf(list)
            if (ids.some((id) => !(id in known[list]))) return { status: 404, text: "" }
            return { status: 200, text: JSON.stringify({ elements: ids.map((id) => jsonOf[list](id)) }) }
        }
        const fullId = path.match(/^\/0\.6\/relation\/(\d+)\/full\.json$/)?.[1]
        if (fullId !== undefined) {
            const relation = relations[fullId]
            if (!relation) return { status: 404, text: "" }
            const { members } = relation
            const wayIds = members.filter(([type]) => type === "way").map(([, ref]) => ref)
            const nodeIds = new Set([...members.filter(([type]) => type === "node").map(([, ref]) => ref), ...wayIds.flatMap((id) => wayOf(id).nodes)])
            const elements = [...[...nodeIds].map(jsonOf.nodes), ...wayIds.map(jsonOf.ways), relationJson(fullId)]
            return { status: 200, text: JSON.stringify({ elements }) }
        }
        if (path === "/0.6/relations") {
            const id = parsed.searchParams.get("relations")
            if (id === null) throw new Error("A request for relations without their ids")
            return { status: 200, text: buildXml({ osm: { "@version": "0.6", relation: [relationXml(id)] } }) }
        }
        if (path === "/0.6/nodes") {
            const ids = idsOf("nodes")
            return { status: 200, text: buildXml({ osm: { "@version": "0.6", node: ids.map((id) => nodeXml(id)) } }) }
        }
        if (path === "/0.6/ways") {
            const ids = idsOf("ways")
            return { status: 200, text: buildXml({ osm: { "@version": "0.6", way: ids.map((id) => wayXml(id)) } }) }
        }
        return { status: 404, text: "Not found" }
    }

    return { transport, requests }
}
