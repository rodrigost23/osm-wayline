// Postpass as the download source, in place of Overpass.
//
// Postpass (https://github.com/woodpeck/postpass) answers SQL queries against an
// osm2pgsql database. It lags behind OpenStreetMap by a few minutes and keeps no
// object versions, so it is only asked *which* objects are of interest. The
// objects themselves are then downloaded from the OpenStreetMap API, and filtered
// again on their current tags. What comes out has the same shape as the Overpass
// result, so everything after the download is shared with overpass.ts.
//
// Known differences from the Overpass download:
// - Objects created after the Postpass timestamp are missing until it catches up.
// - A stop area is found through its members that are tagged as public transport
//   or railway objects. One with no such node or way inside the downloaded area
//   is not found.
// - Roads mapped as areas are not looked up; isRoutable() rejects them anyway.
// - Turn restrictions are found by type=restriction. Those with the old
//   type=restriction:bus and the like are not found.
import { DEFAULT_POSTPASS_API_INTERPRETER } from "./config.ts"
import { HttpStatusError } from "./errors.ts"
import { bboxContains, center } from "./geo.ts"
import type { Bbox, LatLng } from "./geo.ts"
import { isList, isNumberList, isObject, isTags } from "./json.ts"
import { membersWithGeometry } from "./platformArea.ts"
import type { Request } from "./net.ts"
import { batches, gatherLimited } from "./openstreetmap.ts"
import type { ApiRelation, OpenStreetMap } from "./openstreetmap.ts"
import { needsAllMemberWays, relationTags } from "./parentRelations.ts"
import { Overpass, RAIL_TRACK, ROUTABLE_HIGHWAY, ROUTABLE_HIGHWAY_DESIGNATED, SUBWAY_TRACK, TRAIN_TRACK, TRAM_TRACK, checkUrl, collectParents, isRoutable, isRoutableMember } from "./overpass.ts"
import type { OverpassElement, StopElement, WayElement, WayLine } from "./overpass.ts"
import type { Parents } from "./relationBuilder.ts"
import type { RouteType, Tags } from "./tags.ts"
import { parseXml } from "./xml.ts"

type ElementType = "node" | "way" | "relation"

// The OSM API's XML: ids, refs and versions as numbers.
const NUMERIC_ATTRIBUTES = new Set(["id", "ref", "changeset", "uid", "version"])

// A relation and a way of the OSM API's XML, as parseParentsXml gives them
// (collectParents in overpass.ts and Parents in relationBuilder.ts take them).
type ParentRelation = {
    "@id": number
    member?: { "@type": string; "@ref": number; "@role": string }[]
    tag?: { "@k": string; "@v": string }[]
    [key: string]: unknown
}
type ParentWay = { "@id": number; nd?: { "@ref": number }[]; [key: string]: unknown }

const isNumber = (value: unknown): value is number => typeof value === "number"
const isString = (value: unknown): value is string => typeof value === "string"
// each of a list of child elements; there is a list where there are any (see forceList below)
const isEach = (value: unknown, isChild: (child: unknown) => boolean): boolean => value === undefined || (isList(value) && value.every(isChild))

const isParentRelation = (value: unknown): value is ParentRelation =>
    isObject(value) &&
    isNumber(value["@id"]) &&
    isEach(value["member"], (member) => isObject(member) && isString(member["@type"]) && isNumber(member["@ref"]) && isString(member["@role"])) &&
    isEach(value["tag"], (tag) => isObject(tag) && isString(tag["@k"]) && isString(tag["@v"]))
const isParentWay = (value: unknown): value is ParentWay =>
    isObject(value) && isNumber(value["@id"]) && isEach(value["nd"], (nd) => isObject(nd) && isNumber(nd["@ref"]))

// The relations and the ways of an answer of the OSM API in XML, each checked.
const parseParentsXml = (text: string): { relations: ParentRelation[]; ways: ParentWay[] } => {
    const document: unknown = parseXml(text, {
        forceList: ["relation", "way", "member", "tag", "nd"],
        convertAttribute: (name, value) => (NUMERIC_ATTRIBUTES.has(name) ? Number(value) : value),
    })
    const root = isObject(document) ? document["osm"] : undefined
    if (!isObject(root)) throw new Error("OpenStreetMap answered without an osm element")
    const relations = root["relation"] ?? []
    const ways = root["way"] ?? []
    if (!isList(relations) || !relations.every(isParentRelation)) throw new Error("OpenStreetMap sent relations that are not as expected")
    if (!isList(ways) || !ways.every(isParentWay)) throw new Error("OpenStreetMap sent ways that are not as expected")
    return { relations, ways }
}

const SERVICE = "Postpass"
const TYPES: Record<string, ElementType> = { N: "node", W: "way", R: "relation" }

// Tags that put an object on the list of possible stops and platforms. This is
// deliberately wider than what is shown: the exact rules are applied to the
// current tags in isStop(), and the wider set also leads to the stop areas.
const STOP_CANDIDATE_TAGS: [key: string, value: string][] = [
    ["public_transport", "platform"],
    ["public_transport", "stop_position"],
    ["highway", "bus_stop"],
    ["highway", "platform"],
    ["railway", "platform"],
    ["railway", "tram_stop"],
    ["railway", "stop"],
]
const BUS_ACCESS_KEYS = ["bus", "psv", "bus:conditional"]
// Any of these keys makes an object a possible member of a stop area.
const STOP_AREA_MEMBER_KEYS = ["public_transport", "railway", "disused:public_transport", "disused:railway"]

const sqlList = (values: Iterable<string>): string =>
    [...values]
        .sort()
        .map((v) => `'${v.replaceAll("'", "''")}'`)
        .join(",")

const sqlArea = (bbs: Bbox[]): string =>
    `(${bbs
        .map(
            (bb) =>
                `ST_Intersects(geom,ST_MakeEnvelope(${bb.minlon.toFixed(7)},${bb.minlat.toFixed(7)},${bb.maxlon.toFixed(7)},${bb.maxlat.toFixed(7)},4326))`,
        )
        .join(" OR ")})`

const sqlTagEquals = ([k, v]: [key: string, value: string]): string => `tags @> '${JSON.stringify({ [k]: v })}'`

// Ids of the ways that can carry the route. A superset of isRoutable(), and for
// buses of the relation's route ways in the area, whatever their tags; they
// are sorted out with isRoutableMember() (see isRoad). memberWays: their OSM ids.
export const buildRoadsSql = (cellBbs: Bbox[], routeType: RouteType, memberWays: Iterable<number> = []): string => {
    let tags: string
    if (routeType === "bus") {
        const designated = `tags ?| ARRAY[${sqlList(BUS_ACCESS_KEYS)}]`
        tags =
            `(tags->>'highway' IN (${sqlList(ROUTABLE_HIGHWAY)})` +
            ` OR (tags->>'highway' IN (${sqlList(ROUTABLE_HIGHWAY_DESIGNATED)}) AND ${designated}))` +
            " AND NOT tags ? 'footway'"
        const ids = [...memberWays].filter(Number.isSafeInteger).sort((a, b) => a - b)
        if (ids.length > 0) tags = `(${tags} OR osm_id IN (${ids.join(",")}))`
    } else tags = `(${RAIL_TRACK[routeType].map((value) => sqlTagEquals(["railway", value])).join(" OR ")})`

    return `SELECT osm_id FROM postpass_line WHERE osm_type='W' AND ${tags} AND ${sqlArea(cellBbs)}`
}

// Ids of everything that may be a stop or a platform.
export const buildStopsSql = (cellBbsExpanded: Bbox[]): string =>
    `SELECT osm_type, osm_id FROM postpass_pointlinepolygon WHERE (${STOP_CANDIDATE_TAGS.map(sqlTagEquals).join(" OR ")}) AND ${sqlArea(cellBbsExpanded)}`

// The most stop areas one query returns for each member type, and the most
// boxes one query asks for (see below).
export const STOP_AREA_LIMIT = 1000
export const STOP_AREA_BOXES = 10
const STOP_AREA_MEMBER_TYPES = ["N", "W"]

// Ids of the stop_area relations with a member in the area: rows of
// { osm_id, via }, where via is the type of the member that led to it. A
// relation can be in the result more than once.
//
// Relations of this kind have no geometry in the database, so they are found
// through their members: anything in the area that looks like public
// transport. One branch per member type, with the ids as an array from a
// sub-select: this is the form for which the database uses its member indexes.
//
// The LIMIT is there for the server's scheduling. Postpass sorts queries into
// queues by the cost the database estimates, and the estimate for a search by
// member is far too high: without a limit this query, which takes a second,
// is queued with the slowest ones and can wait behind them until it times
// out. When a branch returns as many rows as the limit allows there may be
// more, and the area has to be asked for in parts (see _stopAreaIds). The
// estimate also grows with the number of boxes, so those are limited too.
export const buildStopAreasSql = (cellBbsExpanded: Bbox[]): string => {
    const tags = [`tags ?| ARRAY[${sqlList(STOP_AREA_MEMBER_KEYS)}]`, ...STOP_CANDIDATE_TAGS.map(sqlTagEquals)].join(" OR ")
    return (
        "WITH c AS (SELECT osm_type, osm_id FROM postpass_pointlinepolygon" +
        ` WHERE (${tags}) AND ${sqlArea(cellBbsExpanded)}) ` +
        STOP_AREA_MEMBER_TYPES.map(
            (memberType) =>
                `(SELECT id AS osm_id, '${memberType}' AS via FROM planet_osm_rels` +
                ` WHERE planet_osm_member_ids(members,'${memberType}'::character(1))` +
                ` && (SELECT array_agg(osm_id) FROM c WHERE osm_type='${memberType}')` +
                ` AND tags @> '{"public_transport":"stop_area"}'` +
                ` LIMIT ${STOP_AREA_LIMIT})`,
        ).join(" UNION ALL ")
    )
}

// The most turn restrictions one query returns (see STOP_AREA_LIMIT).
export const RESTRICTIONS_LIMIT = 1000

// Ids of the turn restrictions with a road in the area among their members
// (see turnRestrictions.ts). They have no geometry in the database either,
// and are found through their ways, in the form that the stop areas are.
export const buildRestrictionsSql = (cellBbs: Bbox[]): string =>
    "WITH c AS (SELECT osm_id FROM postpass_line" +
    ` WHERE osm_type='W' AND tags ? 'highway' AND ${sqlArea(cellBbs)}) ` +
    "SELECT id AS osm_id FROM planet_osm_rels" +
    " WHERE planet_osm_member_ids(members,'W'::character(1)) && (SELECT array_agg(osm_id) FROM c)" +
    ` AND tags @> '{"type":"restriction"}'` +
    ` LIMIT ${RESTRICTIONS_LIMIT}`

// The most routes, and the most route masters, one search returns.
export const ROUTES_LIMIT = 1000

// The PTv2 route relations with a member way in the box: rows of { id, tags }.
// Route relations have no geometry in the database either, so they are found
// through the roads and the tram, metro and railway tracks in the box, as the stop
// areas are through their stops. The LIMIT is there for the same reason as above.
const ROUTE_TRACK_SQL = `tags->>'railway' IN (${sqlList(new Set([...TRAM_TRACK, ...SUBWAY_TRACK, ...TRAIN_TRACK]))})`
export const buildRoutesInBoxSql = (bb: Bbox): string =>
    "WITH w AS (SELECT osm_id FROM postpass_line" +
    ` WHERE osm_type='W' AND (tags ? 'highway' OR ${ROUTE_TRACK_SQL}) AND ${sqlArea([bb])}) ` +
    "SELECT id, tags FROM planet_osm_rels" +
    " WHERE planet_osm_member_ids(members,'W'::character(1)) && (SELECT array_agg(osm_id) FROM w)" +
    ` AND tags @> '{"public_transport:version":"2"}'` +
    " AND tags->>'type' IN ('route','disused:route','was:route')" +
    ` LIMIT ${ROUTES_LIMIT}`

// The route masters the given routes are members of: rows of { id, tags, routes },
// where routes is the ids of all the relations in the master. The database has
// no index for this, so it takes some seconds however few routes there are.
export const buildRouteMastersSql = (routeIds: number[]): string =>
    "SELECT id, tags, planet_osm_member_ids(members,'R'::character(1)) AS routes FROM planet_osm_rels" +
    ` WHERE planet_osm_member_ids(members,'R'::character(1)) && ARRAY[${routeIds.map(Number).join(",")}]::bigint[]` +
    ` AND tags @> '{"type":"route_master"}'` +
    ` LIMIT ${ROUTES_LIMIT}`

// The two halves of a box, cut across its longer side.
const halveBox = (bb: Bbox): [Bbox, Bbox] => {
    if (bb.maxlon - bb.minlon >= bb.maxlat - bb.minlat) {
        const lon = (bb.minlon + bb.maxlon) / 2
        return [{ ...bb, maxlon: lon }, { ...bb, minlon: lon }]
    }
    const lat = (bb.minlat + bb.maxlat) / 2
    return [{ ...bb, maxlat: lat }, { ...bb, minlat: lat }]
}

// Below this size (in degrees; about 100 m) a box is not cut further.
const SMALLEST_BOX = 0.001

// The Overpass road filter and isRoutable(), on the way's current tags; for a
// route way of the relation (memberWays, OSM ids), isRoutableMember().
// A road has tags.
const isRoad = <W extends { id: number; tags?: Tags; nodes?: number[] }>(way: W, routeType: RouteType, memberWays: Set<number>): way is W & { tags: Tags } => {
    const tags = way.tags ?? {}
    if (!way.nodes?.length) return false
    if (routeType === "bus")
        return "highway" in tags && !("footway" in tags) && (isRoutable(tags, routeType) || (memberWays.has(way.id) && isRoutableMember(tags, routeType)))
    // a way with no railway tag is no track
    const railway = tags["railway"]
    return railway !== undefined && RAIL_TRACK[routeType].includes(railway)
}

// The Overpass stop and platform filters of buildQuery(), on the current tags.
const isStop = (element: { type: string; tags?: Tags }, routeType: RouteType): boolean => {
    const tags = element.tags ?? {}
    const isNode = element.type === "node"
    const publicTransport = tags["public_transport"]
    const named = "name" in tags
    const labelled = named || "ref" in tags

    // a bus or train route's stops are loaded named or not; the element filters
    // of overpass.ts leave out those of other kinds of transport
    if (routeType === "bus" || routeType === "train") return publicTransport === "platform" || (isNode && publicTransport === "stop_position")
    if (routeType === "tram") {
        if (publicTransport === "platform") return (tags["railway"] === "platform" && labelled) || ("tram" in tags && named)
        return isNode && publicTransport === "stop_position" && tags["railway"] === "tram_stop" && named
    }
    if (publicTransport === "platform") return (tags["railway"] === "platform" && labelled) || ("subway" in tags && named)
    return isNode && publicTransport === "stop_position" && (tags["subway"] === "yes" || tags["railway"] === "stop") && named
}

const contains = (bbs: Bbox[], node: { lat: number; lon: number }): boolean => bbs.some((bb) => bboxContains(bb, [node.lat, node.lon]))

// A field of a row of an answer of Postpass.
const fieldOf = (row: unknown, key: string): unknown => {
    if (!isObject(row)) throw new Error("Postpass sent a row that is not an object")
    return row[key]
}

const osmIdOf = (row: unknown): number => {
    const id = fieldOf(row, "osm_id")
    if (!isNumber(id)) throw new Error("Postpass sent a row without an osm_id")
    return id
}

// A route or a route master: its id, its tags and, for a master, the ids of its relations.
const relationRowOf = (row: unknown): { id: number; tags: Tags; routes: number[] } => {
    const id = fieldOf(row, "id")
    const tags = fieldOf(row, "tags") ?? {}
    const routes = fieldOf(row, "routes") ?? []
    if (!isNumber(id) || !isTags(tags) || !isNumberList(routes)) throw new Error("Postpass sent a relation that is not as expected")
    return { id, tags, routes }
}

const point = (element: { type: string; id: number; tags?: Tags }, lat: number, lon: number): StopElement => ({ type: element.type, id: element.id, lat, lon, tags: { ...element.tags } })

const ascending = (a: number, b: number): number => a - b

export class Postpass extends Overpass {
    override name = "Postpass"
    declare osm: OpenStreetMap
    declare url: string

    constructor(request: Request, osm: OpenStreetMap, options?: { log?: (message: string) => void }) {
        super(request, options)
        this.osm = osm
        this.url = DEFAULT_POSTPASS_API_INTERPRETER
    }

    setUrl(url: string | null | undefined): void {
        url = (url ?? "").trim() || DEFAULT_POSTPASS_API_INTERPRETER
        checkUrl(url, "The Postpass URL must start with https:// or http://")
        this.url = url
    }

    // the rows are the server's: each is checked where it is read
    async _sql(sql: string): Promise<unknown[]> {
        // A form-encoded POST without extra headers is a "simple" cross-origin
        // request. The server does not answer preflight requests, so keep it so.
        const r = await this.request(SERVICE, "POST", this.url, { form: { data: sql, "options[geojson]": "false" }, timeout: 120 })
        r.raiseForStatus()
        let data
        try {
            data = r.json()
        } catch {
            throw new HttpStatusError(SERVICE, 502)
        }
        const result = isObject(data) ? data["result"] : undefined
        if (!isObject(data) || !isList(result)) throw new HttpStatusError(SERVICE, 502)
        const properties = data["postpass_properties"]
        const timestamp = isObject(properties) ? properties["timestamp"] : undefined
        this.lastTimestamp = isString(timestamp) && timestamp ? timestamp : null
        return result
    }

    override async _queryRelationWayLines(relationId: number | string): Promise<WayLine[]> {
        // No index needed for this: the relation's own ways come from the OSM API.
        const elements = (await this.osm.getRelationFull(relationId)) ?? []
        const nodes = new Map<number, { lat: number; lon: number }>()
        for (const e of elements) if (e.type === "node") nodes.set(e.id, e)
        const result: WayLine[] = []
        for (const way of elements) {
            if (way.type !== "way") continue
            const points: LatLng[] = []
            for (const id of way.nodes ?? []) {
                const node = nodes.get(id)
                if (node) points.push([node.lat, node.lon])
            }
            if (points.length > 0) result.push({ id: way.id, points })
        }
        return result
    }

    override _downloadCells(
        session: string,
        cellBbs: Bbox[],
        cellBbsExpanded: Bbox[],
        routeType: RouteType,
        memberWays: Set<number> = new Set(),
    ): Promise<OverpassElement[][]> {
        const key = JSON.stringify([session, cellBbs, cellBbsExpanded, routeType, [...memberWays].sort((a, b) => a - b)])
        return this.cellsCache.get(key, () => this._downloadCellsNow(cellBbs, cellBbsExpanded, routeType, memberWays))
    }

    // Ids of relations found through their members in the boxes.
    // search: (boxes) -> { ids: Set, cutOff }, one query; cutOff says that the
    // limit of the query may have cut the answer off. Then the boxes are asked
    // for in two parts, and so on. what: the relations, for the log.
    async _idsInBoxes(bbs: Bbox[], search: (boxes: Bbox[]) => Promise<{ ids: Set<number>; cutOff: boolean }>, what: string): Promise<Set<number>> {
        if (bbs.length > STOP_AREA_BOXES) {
            const ids = new Set<number>()
            for (let i = 0; i < bbs.length; i += STOP_AREA_BOXES)
                for (const id of await this._idsInBoxes(bbs.slice(i, i + STOP_AREA_BOXES), search, what)) ids.add(id)
            return ids
        }

        const { ids, cutOff } = await search(bbs)
        if (!cutOff) return ids

        let parts: Bbox[][]
        // with one box, this is it
        const [box] = bbs
        if (bbs.length > 1) parts = [bbs.slice(0, Math.ceil(bbs.length / 2)), bbs.slice(Math.ceil(bbs.length / 2))]
        else if (box === undefined) throw new Error(`No boxes to look for ${what} in`)
        else if (Math.max(box.maxlon - box.minlon, box.maxlat - box.minlat) > SMALLEST_BOX) parts = halveBox(box).map((bb) => [bb])
        else {
            this.log(`[POSTPASS] More ${what} in one small box than a query returns, some are left out`)
            return ids
        }

        for (const part of parts) for (const id of await this._idsInBoxes(part, search, what)) ids.add(id)
        return ids
    }

    // Ids of the stop areas with a member in the boxes.
    _stopAreaIds(bbs: Bbox[]): Promise<Set<number>> {
        const search = async (boxes: Bbox[]) => {
            const rows = await this._sql(buildStopAreasSql(boxes))
            const cutOff = STOP_AREA_MEMBER_TYPES.some((type) => rows.filter((row) => fieldOf(row, "via") === type).length >= STOP_AREA_LIMIT)
            return { ids: new Set(rows.map(osmIdOf)), cutOff }
        }
        return this._idsInBoxes(bbs, search, "stop areas")
    }

    // Ids of the turn restrictions of the roads in the boxes.
    _restrictionIds(bbs: Bbox[]): Promise<Set<number>> {
        const search = async (boxes: Bbox[]) => {
            const rows = await this._sql(buildRestrictionsSql(boxes))
            return { ids: new Set(rows.map(osmIdOf)), cutOff: rows.length >= RESTRICTIONS_LIMIT }
        }
        return this._idsInBoxes(bbs, search, "turn restrictions")
    }

    // the element lists of buildQuery in overpass.ts
    async _downloadCellsNow(cellBbs: Bbox[], cellBbsExpanded: Bbox[], routeType: RouteType, memberWays: Set<number>): Promise<OverpassElement[][]> {
        const osm = this.osm

        // 1. Postpass: which objects? One query at a time, to go easy on the server.
        const roadIds = new Set<number>((await this._sql(buildRoadsSql(cellBbs, routeType, memberWays))).map(osmIdOf))
        const candidateIds: Record<ElementType, Set<number>> = { node: new Set(), way: new Set(), relation: new Set() }
        // the osm_type of the rows is N, W or R
        for (const row of await this._sql(buildStopsSql(cellBbsExpanded))) {
            const osmType = fieldOf(row, "osm_type")
            const type = isString(osmType) ? TYPES[osmType] : undefined
            if (type === undefined) throw new Error(`Unexpected osm_type '${String(osmType)}' from Postpass`)
            candidateIds[type].add(osmIdOf(row))
        }
        const stopAreaIds = await this._stopAreaIds(cellBbsExpanded)
        // turn restrictions are for buses (see turnRestrictions.ts)
        const restrictionIds: Set<number> = routeType === "bus" ? await this._restrictionIds(cellBbs) : new Set()
        this.log(
            `[POSTPASS] ${roadIds.size} ways, ${candidateIds.node.size + candidateIds.way.size + candidateIds.relation.size} possible stops, ` +
                `${stopAreaIds.size} stop areas, ${restrictionIds.size} turn restrictions`,
        )

        // 2. OpenStreetMap API: the current version of each of them.
        const ways = await osm.fetchElements("ways", [...roadIds, ...candidateIds.way])
        const relations = await osm.fetchElements("relations", new Set([...stopAreaIds, ...restrictionIds]))

        // each with its members: the API lists them, if none
        const stopAreas = [...relations.values()].filter((r) => r.tags?.["public_transport"] === "stop_area").sort((a, b) => a.id - b.id)

        const platformRefs: Record<ElementType, Set<number>> = { node: new Set(), way: new Set(), relation: new Set() }
        const stopRefs = new Set<number>()
        for (const relation of stopAreas)
            for (const m of relation.members) {
                // TODO(ts-migration): cast to ElementType, not checked
                if (m.role === "platform") platformRefs[m.type as ElementType]?.add(m.ref)
                if (m.role === "stop" && m.type === "node") stopRefs.add(m.ref)
            }

        const missingWays = [...platformRefs.way].filter((ref) => !ways.has(ref))
        if (missingWays.length > 0) for (const [id, way] of await osm.fetchElements("ways", missingWays)) ways.set(id, way)

        const roads = [...roadIds].sort(ascending).flatMap((id) => {
            const way = ways.get(id)
            return way && isRoad(way, routeType, memberWays) ? [way] : []
        })
        // ways that are shown as a point: possible platforms and stop area members
        const pointWays = [...new Set([...candidateIds.way, ...platformRefs.way])].sort(ascending).flatMap((id) => {
            const way = ways.get(id)
            return way ? [way] : []
        })

        const nodes = await osm.fetchElements("nodes", [
            ...roads.flatMap((way) => way.nodes),
            ...pointWays.flatMap((way) => way.nodes ?? []),
            ...candidateIds.node,
            ...platformRefs.node,
            ...stopRefs,
        ])

        // relations shown as a point (multipolygon platforms); rare, so one call each
        const pointRelationIds = [...new Set([...candidateIds.relation, ...platformRefs.relation])].sort(ascending)
        const fulls = await gatherLimited(pointRelationIds.map((id) => () => osm.getRelationFull(id)))

        // 3. The same lists as the Overpass query produces.
        const points = new Map<string, StopElement>()
        for (const node of nodes.values()) points.set(`node/${node.id}`, point(node, node.lat, node.lon))
        // a way also has its outline, as Overpass gives it with out geom
        for (const way of pointWays) {
            const wayNodes = (way.nodes ?? []).flatMap((n) => {
                const node = nodes.get(n)
                return node ? [node] : []
            })
            const c = center(wayNodes)
            if (c !== null) points.set(`way/${way.id}`, { ...point(way, ...c), geometry: wayNodes.map((node) => ({ lat: node.lat, lon: node.lon })) })
        }
        for (const [i, relationId] of pointRelationIds.entries()) {
            const full = fulls[i] ?? []
            const relation = full.find((e): e is ApiRelation => e.type === "relation" && e.id === relationId)
            const c = center(full.filter((e) => e.type === "node"))
            if (relation && c !== null) points.set(`relation/${relationId}`, { ...point(relation, ...c), members: membersWithGeometry(relation.members ?? [], full) })
        }

        const roadElements: WayElement[] = []
        const roadNodeIds = new Set<number>()
        for (const way of roads) {
            if (way.nodes.some((n) => !nodes.has(n))) {
                // a node was deleted between the two downloads: the way has changed since
                this.log(`[POSTPASS] Way ${way.id} changed during the download, skipping`)
                continue
            }
            roadElements.push({ type: "way", id: way.id, nodes: way.nodes, tags: way.tags })
            for (const n of way.nodes) roadNodeIds.add(n)
        }

        // the nodes of the roads, which were all read (see above)
        const roadNodes = [...roadNodeIds].map((n) => {
            const node = nodes.get(n)
            if (!node) throw new Error(`Node ${n} of a road was not read`)
            return node
        })
        const nodeElements = roadNodes.map((node) => ({ type: "node", id: node.id, lat: node.lat, lon: node.lon }))
        const turnInPlaceElements = roadNodes
            .filter((node) => node.tags?.["highway"] === "turning_circle" && contains(cellBbs, node))
            .map((node) => {
                // every node that was read is a point
                const p = points.get(`node/${node.id}`)
                if (!p) throw new Error(`Node ${node.id} has no point`)
                return { ...p }
            })

        // Each list gets its own copies: the stop area tags are merged into them later.
        // The elements that were read, of those named.
        const pointsOf = (type: ElementType, ids: Iterable<number>): StopElement[] =>
            [...ids].sort(ascending).flatMap((id) => {
                const p = points.get(`${type}/${id}`)
                return p ? [p] : []
            })
        const typeOrder: ElementType[] = ["node", "relation", "way"] // by name, for a stable order
        const stopElements = typeOrder
            .flatMap((type) => pointsOf(type, candidateIds[type]))
            .filter((p) => isStop(p, routeType) && (p.type !== "node" || contains(cellBbsExpanded, p)))
            .map((p) => ({ ...p }))
        const stopAreaPlatformElements = typeOrder.flatMap((type) => pointsOf(type, platformRefs[type])).map((p) => ({ ...p }))
        const stopAreaStopElements = pointsOf("node", stopRefs).map((p) => ({ ...p }))

        // read again on their current tags, as everything else (see turnRestrictions.ts)
        const restrictions = [...restrictionIds].sort(ascending).flatMap((id) => {
            const relation = relations.get(id)
            return relation ? [relation] : []
        })

        return [roadElements, nodeElements, turnInPlaceElements, stopElements, stopAreas, stopAreaPlatformElements, stopAreaStopElements, restrictions]
    }

    // The route relations in a box (see routesInBox.ts), found through their ways.
    // The tags are those of the index, a few minutes old: enough for a list to
    // pick from. A relation that is opened is read from OpenStreetMap again.
    override async queryRoutesInBox(bb: Bbox): Promise<{
        routes: { id: number; tags: Tags }[]
        masters: { id: number; tags?: Tags | undefined; routeIds: number[] }[]
        truncated: boolean
    }> {
        const routes = (await this._sql(buildRoutesInBoxSql(bb))).map(relationRowOf).map(({ id, tags }) => ({ id, tags }))
        const masters = routes.length === 0 ? [] : (await this._sql(buildRouteMastersSql(routes.map((route) => route.id)))).map(relationRowOf)
        return {
            routes,
            masters: masters.map(({ id, tags, routes }) => ({ id, tags, routeIds: routes })),
            truncated: routes.length >= ROUTES_LIMIT,
        }
    }

    // Relations of the given ways, and the ways next to them in those relations.
    //
    // These relations are about to be edited, so this does not go through
    // Postpass at all: the OSM API lists the relations of a way directly.
    override async _queryParents(wayIds: number[]): Promise<Parents> {
        const osm = this.osm
        const sortedIds = [...wayIds].sort(ascending)
        const wayIdSet = new Set(wayIds)

        const texts = await gatherLimited(sortedIds.map((id) => () => osm.getWayRelationsXmlText(id)))
        const relations = new Map<number, ParentRelation>()
        for (const text of texts)
            for (const relation of parseParentsXml(text).relations) {
                delete relation["@visible"]
                relations.set(relation["@id"], relation)
            }

        const parents = collectParents([...relations.values()], [], wayIdSet)

        // Only the neighbours are looked at (to orient the split parts), so only
        // they are fetched; and every way of a restriction or the like, which
        // is checked as a whole (see parentRelations.ts).
        const neighbourIds = new Set<number>()
        for (const relation of relations.values()) {
            // collectParents gave each relation a member list
            const members = relation.member
            if (members === undefined) throw new Error(`Relation ${relation["@id"]} has no member list`)
            if (members.length <= 1) continue
            if (needsAllMemberWays(relationTags(relation))) {
                for (const member of members) if (member["@type"] === "way") neighbourIds.add(member["@ref"])
            }
            for (const [i, member] of members.entries()) {
                if (member["@type"] !== "way" || !wayIdSet.has(member["@ref"])) continue
                for (const j of [i - 1, i + 1]) {
                    const neighbour = j >= 0 ? members[j] : undefined
                    if (neighbour !== undefined && neighbour["@type"] === "way") neighbourIds.add(neighbour["@ref"])
                }
            }
        }

        const neighbourBatches = batches([...neighbourIds].sort(ascending))
        for (const text of await gatherLimited(neighbourBatches.map((batch) => () => osm.getWaysXmlText(batch)))) {
            if (text === null) continue
            for (const way of parseParentsXml(text).ways) parents.ways.set(way["@id"], way)
        }

        return parents
    }
}
