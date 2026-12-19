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
import { buildXml } from "../../static/js/engine/xml.js"

const OSM = "https://api.openstreetmap.org/api"
export const POSTPASS_URL = "https://postpass.example/api/interpreter"

export const ROUTE_TAGS = { type: "route", route: "bus", "public_transport:version": "2", name: "Bus 1", ref: "1" }

// A place on a map, so many steps east and north of a corner in Seattle.
export const LAT = 47.605
export const LON = -122.335
export const STEP = 0.0012 // about 90 m east, 130 m north
export const at = (east, north = 0) => [LAT + north * STEP, LON + east * STEP]

export const ROAD = { highway: "residential" }
export const PLATFORM = (name) => ({ highway: "bus_stop", public_transport: "platform", name })

// The download sources, to run a test with each: [name, configuration].
export const SOURCES = [
    ["Overpass", {}],
    ["Postpass", { usePostpass: true, postpassUrl: POSTPASS_URL }],
]

// What a calculated route is made of: its way ids, its members as
// "type/id:role", and the codes of its warnings.
export const wayIds = (route) => route.ways.map((w) => w.way.id)
export const memberList = (route) => route.members.map((m) => `${m.type}/${m.id}:${m.role}`)
export const codes = (route) => route.warnings.map((w) => w.code)

const inBox = ([lat, lon], [minlat, minlon, maxlat, maxlon]) => minlat <= lat && lat <= maxlat && minlon <= lon && lon <= maxlon

export const makeWorld = ({ nodes, nodeTags = {}, ways, relations }) => {
    const requests = []

    const relationJson = (id) => ({
        type: "relation",
        id: Number(id),
        version: relations[id].version ?? 3,
        members: relations[id].members.map(([type, ref, role]) => ({ type, ref, role })),
        tags: relations[id].tags,
    })

    const relationXml = (id) => ({
        "@id": String(id),
        "@visible": "true",
        "@version": String(relations[id].version ?? 3),
        "@changeset": "5",
        "@timestamp": "2026-01-01T00:00:00Z",
        "@user": "u",
        "@uid": "7",
        member: relations[id].members.map(([type, ref, role]) => ({ "@type": type, "@ref": String(ref), "@role": role })),
        tag: Object.entries(relations[id].tags).map(([k, v]) => ({ "@k": k, "@v": v })),
    })

    const wayXml = (id) => ({
        "@id": String(id),
        "@visible": "true",
        "@version": String(ways[id].version ?? 2),
        "@changeset": "4",
        "@timestamp": "2026-01-01T00:00:00Z",
        "@user": "u",
        "@uid": "7",
        nd: ways[id].nodes.map((n) => ({ "@ref": String(n) })),
        tag: Object.entries(ways[id].tags).map(([k, v]) => ({ "@k": k, "@v": v })),
    })

    const boxesOf = (query, statement) =>
        [...query.matchAll(new RegExp(`${statement.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\(([-\\d.,]+)\\)`, "g"))].map((m) => m[1].split(",").map(Number))

    const overpass = (query) => {
        // the bounds of the relation's ways
        const bounds = query.match(/^\[out:json\]\[timeout:\d+\];rel\((\d+)\);way\(r\);out ids bb qt;$/)
        if (bounds) {
            const elements = relations[bounds[1]].members
                .filter(([type]) => type === "way")
                .map(([, ref]) => {
                    const points = ways[ref].nodes.map((n) => nodes[n])
                    return {
                        type: "way",
                        id: ref,
                        bounds: {
                            minlat: Math.min(...points.map((p) => p[0])),
                            minlon: Math.min(...points.map((p) => p[1])),
                            maxlat: Math.max(...points.map((p) => p[0])),
                            maxlon: Math.max(...points.map((p) => p[1])),
                        },
                    }
                })
            return JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements })
        }

        // the routes with a way in a box, and their route masters
        const routesIn = query.match(/^\[out:json\]\[timeout:\d+\];rel\["public_transport:version"="2"\]\[type~"[^"]+"\]\(([-\d.,]+)\)->\.r;/)
        if (routesIn) {
            const box = routesIn[1].split(",").map(Number)
            const ids = Object.keys(relations).map(Number)
            const routeIds = ids.filter((id) => {
                const { tags, members } = relations[id]
                if (tags["public_transport:version"] !== "2" || !/^(disused:|was:)?route$/.test(tags.type ?? "")) return false
                return members.some(([type, ref]) => type === "way" && ways[ref].nodes.some((n) => inBox(nodes[n], box)))
            })
            const masterIds = ids.filter(
                (id) => relations[id].tags.type === "route_master" && relations[id].members.some(([type, ref]) => type === "relation" && routeIds.includes(ref)),
            )
            const elements = [
                ...routeIds.map((id) => ({ type: "relation", id, tags: relations[id].tags })),
                ...masterIds.map((id) => ({ ...relationJson(id), version: undefined })),
            ]
            return JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements })
        }

        // the relations of ways that are split
        const splitWayIds = [...query.matchAll(/way\((\d+)\);\(rel\(bw\)/g)].map((m) => Number(m[1]))
        if (splitWayIds.length > 0) {
            const parentIds = Object.keys(relations).filter((id) => relations[id].members.some(([type, ref]) => type === "way" && splitWayIds.includes(ref)))
            const memberWays = new Set(parentIds.flatMap((id) => relations[id].members.filter(([type]) => type === "way").map(([, ref]) => ref)))
            const elements = [
                ...parentIds.map((id) => ({ ...relationJson(id), timestamp: "2026-01-01T00:00:00Z", changeset: 5, uid: 7, user: "u" })),
                ...[...memberWays].map((id) => ({ type: "way", id: Number(id), nodes: ways[id].nodes })),
            ]
            return JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements })
        }

        // the map in the given boxes
        // roads, or for a tram route the track of the kinds the query asks for
        const track = query.match(/way\[railway~"\^\(([^)]*)\)\$"\]/)
        const asked = track ? (way) => track[1].split("|").includes(way.tags.railway) : (way) => way.tags.highway
        const roadBoxes = boxesOf(query, track ? track[0] : "way[highway][!footway]")
        const count = { type: "count" }
        const foundWays = Object.entries(ways)
            .filter(([, way]) => asked(way) && way.nodes.some((n) => roadBoxes.some((box) => inBox(nodes[n], box))))
            .map(([id, way]) => ({ type: "way", id: Number(id), nodes: way.nodes, tags: way.tags }))
        const wayNodes = [...new Set(foundWays.flatMap((way) => way.nodes))].map((n) => ({ type: "node", id: n, lat: nodes[n][0], lon: nodes[n][1] }))
        const tagged = Object.entries(nodeTags).map(([id, tags]) => ({ type: "node", id: Number(id), lat: nodes[id][0], lon: nodes[id][1], tags }))
        const turningCircles = tagged.filter((n) => n.tags.highway === "turning_circle" && roadBoxes.some((box) => inBox([n.lat, n.lon], box)))
        // a bus route's stops are asked for named or not, a tram route's by name
        const stops = tagged.filter((n) => n.tags.public_transport && (n.tags.name || query.includes(`[public_transport=${n.tags.public_transport}](`)))
        const elements = [...foundWays, count, ...wayNodes, count, ...turningCircles, count, ...stops, count, count, count, count]
        // the turn restrictions of those ways, where the query asks for them
        if (query.includes('rel(bw)[type~"^restriction"]->.t;')) {
            const found = new Set(foundWays.map((way) => way.id))
            const restrictions = Object.keys(relations).filter(
                (id) => (relations[id].tags.type ?? "").startsWith("restriction") && relations[id].members.some(([type, ref]) => type === "way" && found.has(ref)),
            )
            elements.push(...restrictions.map((id) => ({ ...relationJson(id), version: undefined })), count)
        }
        return JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements })
    }

    const postpass = (sql) => {
        let result = []
        if (sql.includes("planet_osm_rels")) {
            // the turn restrictions of the roads; of the other relations, none
            if (sql.includes('{"type":"restriction"}'))
                result = Object.keys(relations)
                    .filter((id) => relations[id].tags.type === "restriction" && relations[id].members.some(([type, ref]) => type === "way" && ways[ref]?.tags.highway))
                    .map((id) => ({ osm_id: Number(id) }))
        } else if (sql.includes("postpass_line")) {
            // roads, or the track of the kinds the request asks for
            const track = [...sql.matchAll(/"railway":"([^"]+)"/g)].map((m) => m[1])
            result = Object.entries(ways)
                .filter(([, way]) => (track.length > 0 ? track.includes(way.tags.railway) : way.tags.highway))
                .map(([id]) => ({ osm_id: Number(id) }))
        }
        else
            result = Object.entries(nodeTags)
                .filter(([, tags]) => tags.public_transport || tags.highway === "bus_stop")
                .map(([id]) => ({ osm_type: "N", osm_id: Number(id) }))
        return JSON.stringify({ postpass_properties: { timestamp: "2026-01-01T00:00:00Z" }, result })
    }

    const transport = async (method, url, body, headers) => {
        requests.push({ method, url, body, headers })

        if (url === POSTPASS_URL) return { status: 200, text: postpass(new URLSearchParams(body).get("data")) }
        if (!url.startsWith(OSM)) return { status: 200, text: overpass(new URLSearchParams(body).get("data")) }

        const parsed = new URL(url)
        const path = parsed.pathname.replace(/^\/api/, "")
        // several at once, as the API does: one unknown id fails the whole call
        const known = { nodes, ways, relations }
        const jsonOf = {
            nodes: (id) => ({ type: "node", id: Number(id), lat: nodes[id][0], lon: nodes[id][1], ...(nodeTags[id] && { tags: nodeTags[id] }) }),
            ways: (id) => ({ type: "way", id: Number(id), version: ways[id].version ?? 2, nodes: ways[id].nodes, tags: ways[id].tags }),
            relations: relationJson,
        }
        const multi = path.match(/^\/0\.6\/(nodes|ways|relations)\.json$/)
        if (multi) {
            const ids = parsed.searchParams.get(multi[1]).split(",")
            if (ids.some((id) => !(id in known[multi[1]]))) return { status: 404, text: "" }
            return { status: 200, text: JSON.stringify({ elements: ids.map(jsonOf[multi[1]]) }) }
        }
        const full = path.match(/^\/0\.6\/relation\/(\d+)\/full\.json$/)
        if (full) {
            if (!(full[1] in relations)) return { status: 404, text: "" }
            const members = relations[full[1]].members
            const wayIds = members.filter(([type]) => type === "way").map(([, ref]) => ref)
            const nodeIds = new Set([...members.filter(([type]) => type === "node").map(([, ref]) => ref), ...wayIds.flatMap((id) => ways[id].nodes)])
            const elements = [...[...nodeIds].map(jsonOf.nodes), ...wayIds.map(jsonOf.ways), relationJson(full[1])]
            return { status: 200, text: JSON.stringify({ elements }) }
        }
        if (path === "/0.6/relations") return { status: 200, text: buildXml({ osm: { "@version": "0.6", relation: [relationXml(parsed.searchParams.get("relations"))] } }) }
        if (path === "/0.6/ways") {
            const ids = parsed.searchParams.get("ways").split(",")
            return { status: 200, text: buildXml({ osm: { "@version": "0.6", way: ids.map((id) => wayXml(id)) } }) }
        }
        return { status: 404, text: "Not found" }
    }

    return { transport, requests }
}
