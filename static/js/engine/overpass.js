// Downloading the map around a route from Overpass, and turning it into the
// ways (cut at intersections) and stop collections the editor works with.
import { DEFAULT_OVERPASS_API_INTERPRETER, DOWNLOAD_RELATION_GRID_CELL_EXPAND, DOWNLOAD_RELATION_WAY_BB_EXPAND } from "./config.js"
import { elementId } from "./elementId.js"
import { ApiError, HttpStatusError, NetworkError, assert } from "./errors.js"
import { bboxContains, bboxFromGridCells, bboxString, cellKey, extendBboxDegrees, extendBboxMeters, gridCells, haversineDistance } from "./geo.js"
import { bestOf, buildStopCollections, stopFromData } from "./stops.js"
import { TtlCache } from "./ttlCache.js"
import { buildTurnRestrictions } from "./turnRestrictions.js"

// Splits a list of elements at the "count" elements that end each part.
export const splitByCount = (elements) => {
    const result = []
    let current = []
    for (const e of elements) {
        if (e.type === "count") {
            result.push(current)
            current = []
        } else current.push(e)
    }
    assert(current.length === 0, "Last element must be count type")
    return result
}

export const buildBbQuery = (relationId, timeout) => `[out:json][timeout:${timeout}];rel(${relationId});way(r);out ids bb qt;`

const STOP_AREA_QUERY =
    ".r out body qt;" +
    ".r out count;" +
    "node(r.r:platform);" +
    "out tags center qt;" +
    "way(r.r:platform);" +
    "out tags center qt;" +
    "rel(r.r:platform);" +
    "out tags center qt;" +
    "out count;" +
    "node(r.r:stop);" +
    "out tags center qt;" +
    "out count;"

// The turn restrictions of the ways in the default set, kept in a set of
// their own, and their output. type=restriction:hgv and the like are an old
// way of tagging them.
const RESTRICTIONS_QUERY = 'rel(bw)[type~"^restriction"]->.t;'
const RESTRICTIONS_OUT = ".t out body qt;.t out count;"

// The railway values of the track a tram route can run on: tram track, and
// light rail track, which trams share in places (a bridge, a tunnel, a trunk
// line). Other track (rail, narrow gauge, subway) is not loaded. The stops
// that are offered on light rail track are still those tagged
// railway=tram_stop.
export const TRAM_TRACK = ["tram", "light_rail"]

// Parts, each ended by a count: ways, their nodes, turning circles, stops and
// platforms, stop areas, stop area platforms, stop area stop positions. For a
// bus route there is an eighth: the turn restrictions of the ways (see
// turnRestrictions.js), which are picked up while the ways are at hand, and
// written last.
export const buildQuery = (cellBbs, cellBbsExpanded, timeout, routeType) => {
    const each = (bbs, statement) => bbs.map((bb) => statement(bboxString(bb))).join("")

    let waysFilter
    let stopsFilter
    let restrictions = false
    if (routeType === "bus") {
        restrictions = true
        waysFilter = (bb) => `way[highway][!footway](${bb});`
        // named or not, and whatever their highway tag
        // (https://github.com/watmildon/humPTy-osm/issues/20); those of other
        // kinds of transport are left out on their tags, by isBusElement()
        stopsFilter = (bb) =>
            `nwr[public_transport=platform](${bb});` +
            "out tags center qt;" +
            `node[public_transport=stop_position](${bb});` +
            "out tags center qt;"
    } else if (routeType === "tram") {
        waysFilter = (bb) => `way[railway~"^(${TRAM_TRACK.join("|")})$"](${bb});`
        stopsFilter = (bb) =>
            `node[railway=tram_stop][public_transport=stop_position][name](${bb});` +
            "out tags center qt;" +
            `nwr[railway=platform][public_transport=platform][name](${bb});` +
            "out tags center qt;" +
            `nwr[railway=platform][public_transport=platform][ref](${bb});` +
            "out tags center qt;" +
            `nwr[tram][public_transport=platform][name](${bb});` +
            "out tags center qt;"
    } else throw new Error(`Unsupported route type '${routeType}'`)

    return (
        `[out:json][timeout:${timeout}];` +
        `(${each(cellBbs, waysFilter)});` +
        "out body qt;" +
        "out count;" +
        (restrictions ? RESTRICTIONS_QUERY : "") +
        ">;" +
        "out skel qt;" +
        "out count;" +
        `(${each(cellBbs, (bb) => `node[highway=turning_circle](${bb});`)});` +
        "out tags qt;" +
        "out count;" +
        each(cellBbsExpanded, stopsFilter) +
        "out count;" +
        `(${each(cellBbsExpanded, (bb) => `rel[public_transport=stop_area](${bb});`)})->.r;` +
        STOP_AREA_QUERY +
        (restrictions ? RESTRICTIONS_OUT : "")
    )
}

// The PTv2 route relations with a member in the box, with their tags, and
// then the route masters those are members of, with tags and members. Which of
// the routes can be edited is decided on the tags, in the engine.
export const buildRoutesInBoxQuery = (bb, timeout) =>
    `[out:json][timeout:${timeout}];` +
    `rel["public_transport:version"="2"][type~"^(disused:|was:)?route$"](${bboxString(bb)})->.r;` +
    ".r out tags qt;" +
    "rel(br.r)[type=route_master];" +
    "out body qt;"

// The relations the given ways are members of, and the ways of those relations.
export const buildParentsQuery = (wayIds, timeout) =>
    `[out:json][timeout:${timeout}];` +
    "._->.r;" +
    wayIds.map((wayId) => `way(${wayId});(rel(bw);.r;)->.r;`).join("") +
    ".r out meta qt;" +
    "way(r.r);" +
    "out skel qt;"

export const ROUTABLE_HIGHWAY = new Set([
    "residential",
    "service",
    "unclassified",
    "tertiary",
    "tertiary_link",
    "secondary",
    "secondary_link",
    "primary",
    "primary_link",
    "living_street",
    "trunk",
    "trunk_link",
    "motorway",
    "motorway_link",
    "motorway_junction",
    "road",
    "busway",
    "bus_guideway",
])
// routable only when buses are explicitly allowed
export const ROUTABLE_HIGHWAY_DESIGNATED = new Set(["pedestrian"])
// Service roads of every kind are routable, driveways, parking aisles, alleys
// and emergency access roads too: bus terminals and turning loops are often
// mapped so (https://github.com/watmildon/humPTy-osm/issues/67). Those closed
// to traffic are left out by their access tags, as other roads are.

const NO_ACCESS = new Set(["private", "customers", "no"])

export const isRoutable = (tags, routeType) => {
    if (routeType === "tram") return true // everything the query returns is routable
    if (routeType !== "bus") throw new Error(`Unsupported route type '${routeType}'`)

    const highwayValid = ROUTABLE_HIGHWAY.has(tags.highway)
    const highwayDesignatedValid = ROUTABLE_HIGHWAY_DESIGNATED.has(tags.highway)

    let accessDesignated = false
    let accessValid = true

    if ("bus:conditional" in tags) accessDesignated = accessValid = true
    else if ("bus" in tags) accessDesignated = accessValid = tags.bus !== "no"
    else if ("psv" in tags) accessDesignated = accessValid = tags.psv !== "no"
    else if ("motor_vehicle" in tags) accessValid = !NO_ACCESS.has(tags.motor_vehicle)
    else if ("access" in tags) accessValid = !NO_ACCESS.has(tags.access)

    const noAreaValid = (tags.area ?? "no") === "no"

    return (highwayValid || (highwayDesignatedValid && accessDesignated)) && accessValid && noAreaValid
}

// A way of the relation's route is loaded when it is a road, whatever its
// access tags say: the mapper put it on the route, and a way the editor cannot
// show would stop the route there. Footways, paths and the like stay out, kept
// in the member list where they are (see relationBuilder.keepHiddenMembers).
export const isRoutableMember = (tags, routeType) => {
    if (routeType === "tram") return true
    if (routeType !== "bus") throw new Error(`Unsupported route type '${routeType}'`)
    return (ROUTABLE_HIGHWAY.has(tags.highway) || ROUTABLE_HIGHWAY_DESIGNATED.has(tags.highway)) && (tags.area ?? "no") === "no"
}

// Which way a route's vehicles may go along a way: 1 in the direction it is
// drawn, -1 against it, 0 both ways (https://github.com/watmildon/humPTy-osm/issues/17).
// Buses (and trolleybuses): oneway:bus, then oneway:psv, then oneway.
// Trams: oneway:tram, then oneway, then railway:preferred_direction (forward,
// backward or both). The wiki calls that a preferred direction, not a strict
// one, but a tram in service keeps to it; and tram tracks are mostly tagged
// with it rather than with oneway.
// Of oneway values, yes is 1 and -1 is -1. no, alternating and reversible (the
// direction changes during the day), and any other value, are both ways. A
// roundabout is one-way unless tagged otherwise.
const ONEWAY_KEYS = { bus: ["oneway:bus", "oneway:psv", "oneway"], tram: ["oneway:tram", "oneway"] }
const ONEWAY_VALUES = { yes: 1, "-1": -1 }
const PREFERRED_DIRECTIONS = { forward: 1, backward: -1 }
export const onewayOf = (tags, routeType = "bus") => {
    const keys = ONEWAY_KEYS[routeType]
    if (!keys) throw new Error(`Unsupported route type '${routeType}'`)
    for (const key of keys) if (key in tags) return ONEWAY_VALUES[tags[key]] ?? 0
    if (routeType === "tram" && "railway:preferred_direction" in tags) return PREFERRED_DIRECTIONS[tags["railway:preferred_direction"]] ?? 0
    return tags.junction === "roundabout" ? 1 : 0
}

export const isRoundabout = (tags) => tags.junction === "roundabout"

const isBusExplicit = (tags) => tags.bus === "yes" || tags.trolleybus === "yes"

// The other kinds of transport a stop can be tagged for.
const OTHER_MODES = ["tram", "train", "subway", "light_rail", "monorail", "funicular", "ferry", "aerialway"]

// A stop or platform that a bus route can use: tagged for buses, or not
// tagged for anything else.
export const isBusElement = (tags) => isBusExplicit(tags) || !("railway" in tags || tags.bus === "no" || OTHER_MODES.some((mode) => tags[mode] === "yes"))

const isTramElement = (tags) => tags.tram === "yes" || ("railway" in tags && tags.train !== "yes" && tags.subway !== "yes")

// Gives the stop areas' tags (such as the name) to their members with the
// given role. Changes the elements.
export const mergeRelationsTags = (relations, elements, role, publicTransport) => {
    const elementMap = new Map(elements.map((e) => [`${e.type}/${e.id}`, e]))

    for (const relation of [...relations].sort((a, b) => a.id - b.id)) {
        for (const member of relation.members) {
            if (member.role !== role) continue
            const element = elementMap.get(`${member.type}/${member.ref}`)
            if (!element) continue // outside of the downloaded area
            element.tags = { ...relation.tags, ...element.tags, public_transport: publicTransport }
        }
    }
}

const splitWayOnIntersection = (way, nodeCounts) => {
    const segments = []
    let current = []
    for (const node of way.nodes) {
        current.push(node)
        if (nodeCounts.get(node) > 1 && current.length > 1) {
            segments.push(current)
            current = [node]
        }
    }
    if (current.length > 1) segments.push(current)
    return segments
}

// Cuts the ways at the nodes they share. Returns:
//   pieces: the ways' pieces, with "id" and "nodes" replaced, and turnInPlaceStart/End
//   connectedTo: Map of piece id -> Set of the piece ids it shares a node with
//   idMap: Map of OSM way id -> piece ids, in order
export const organizeWays = (ways, turnInPlaceNodes) => {
    const nodeCounts = new Map()
    for (const way of ways) for (const node of way.nodes) nodeCounts.set(node, (nodeCounts.get(node) ?? 0) + 1)

    const nodeToPieces = new Map()
    const pieces = []
    const connectedTo = new Map()
    const idMap = new Map()

    for (const way of ways) {
        const segments = splitWayOnIntersection(way, nodeCounts)
        const pieceIds = []
        idMap.set(way.id, pieceIds)

        for (const [i, segment] of segments.entries()) {
            const id = segments.length > 1 ? elementId(way.id, i + 1, segments.length) : elementId(way.id)
            pieces.push({
                ...way,
                id: id,
                nodes: segment,
                turnInPlaceStart: turnInPlaceNodes.has(segment[0]),
                turnInPlaceEnd: turnInPlaceNodes.has(segment[segment.length - 1]),
            })
            pieceIds.push(id)
            connectedTo.set(id, new Set())
        }
    }

    for (const piece of pieces) {
        for (const node of piece.nodes) {
            if (nodeCounts.get(node) <= 1) continue
            let others = nodeToPieces.get(node)
            if (!others) nodeToPieces.set(node, (others = new Set()))
            for (const other of others) {
                connectedTo.get(piece.id).add(other)
                connectedTo.get(other).add(piece.id)
            }
            others.add(piece.id)
        }
    }

    return { pieces, connectedTo, idMap }
}

// Removes duplicates (the last one wins) and puts the center of ways and
// relations in lat and lon. Returns new elements.
export const preprocessElements = (elements) => {
    const byKey = new Map()
    for (const e of elements) byKey.set(`${e.type}/${e.id}`, e)
    return [...byKey.values()].map((e) => (e.center ? { ...e, ...e.center } : { ...e }))
}

// Merges neighbouring grid cells into larger boxes, to keep the query short:
// along rows and then columns, or the other way round, whichever gives fewer
// boxes. -> [boxes, the same boxes slightly enlarged]
export const optimizeCellsAndGetBbs = (cells) => {
    const merge = (sorted) => {
        const result = []
        let current = sorted[0]
        for (const next of sorted.slice(1)) {
            if (current[2] + 1 === next[0] && current[1] === next[1] && current[3] === next[3]) {
                current = [current[0], current[1], next[2], current[3]] // merge horizontally
            } else if (current[3] + 1 === next[1] && current[0] === next[0] && current[2] === next[2]) {
                current = [current[0], current[1], current[2], next[3]] // merge vertically
            } else {
                result.push(current)
                current = next
            }
        }
        result.push(current)
        return result
    }

    const byRow = (a, b) => a[1] - b[1] || a[0] - b[0]
    const byColumn = (a, b) => a[0] - b[0] || a[1] - b[1]

    const mergeBoth = (first, second) => merge(merge(cells.map((c) => [c.x, c.y, c.x, c.y]).sort(first)).sort(second))
    const rowsFirst = mergeBoth(byRow, byColumn)
    const columnsFirst = mergeBoth(byColumn, byRow)
    const bounds = columnsFirst.length < rowsFirst.length ? columnsFirst : rowsFirst

    const bbs = bounds.map((b) => bboxFromGridCells(...b))
    return [bbs, bbs.map((bb) => extendBboxDegrees(bb, DOWNLOAD_RELATION_GRID_CELL_EXPAND))]
}

// For each way that leaves the downloaded area: the grid cells to download
// when the user adds that way to the route.
export const getDownloadTriggers = (bbs, cells, ways) => {
    const known = new Set(cells.map(cellKey))
    const result = {}

    for (const way of ways.values()) {
        const newCells = new Map()
        for (const latLng of way.latLngs) {
            if (bbs.some((bb) => bboxContains(bb, latLng))) continue
            const point = { minlat: latLng[0], minlon: latLng[1], maxlat: latLng[0], maxlon: latLng[1] }
            for (const cell of gridCells(point, 1)) if (!known.has(cellKey(cell))) newCells.set(cellKey(cell), cell) // 3x3 grid
        }
        if (newCells.size > 0) result[way.id] = [...newCells.values()]
    }

    return result
}

export const lengthAndMidpoint = (latLngs) => {
    const distances = []
    let total = 0
    for (let i = 0; i + 1 < latLngs.length; i++) {
        distances.push(haversineDistance(latLngs[i], latLngs[i + 1]))
        total += distances[i]
    }

    const half = total / 2
    let accumulated = 0
    for (const [i, distance] of distances.entries()) {
        accumulated += distance
        if (accumulated >= half) {
            const ratio = distance > 0 ? 1 - (accumulated - half) / distance : 0
            const [lat1, lon1] = latLngs[i]
            const [lat2, lon2] = latLngs[i + 1]
            return [total, [lat1 + (lat2 - lat1) * ratio, lon1 + (lon2 - lon1) * ratio]]
        }
    }
    throw new Error("A way needs at least two nodes")
}

const SERVICE = "Overpass"
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504])

export const makeSession = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("")

const checkUrl = (url, message) => {
    if (!url.startsWith("https://") && !url.startsWith("http://")) throw new ApiError(400, message)
}

export class Overpass {
    name = "Overpass"

    constructor(request, { log = () => {} } = {}) {
        this.request = request
        this.log = log
        this.urls = [DEFAULT_OVERPASS_API_INTERPRETER]
        // timestamp_osm_base of the most recent JSON response
        this.lastTimestamp = null
        this.cellsCache = new TtlCache({ maxsize: 1024, ttl: 7200 }) // 2 hours
        this.relationCache = new TtlCache({ maxsize: 128, ttl: 60 })
        this.parentsCache = new TtlCache({ maxsize: 1024, ttl: 60 }) // by way
    }

    clearCaches() {
        this.cellsCache.clear()
        this.relationCache.clear()
        this.parentsCache.clear()
    }

    setUrls(urls) {
        urls = (urls ?? []).map((u) => (u ?? "").trim()).filter(Boolean)
        for (const url of urls) checkUrl(url, "Overpass URLs must start with https:// or http://")
        this.urls = urls.length > 0 ? urls : [DEFAULT_OVERPASS_API_INTERPRETER]
    }

    // Runs a query, trying each configured endpoint in order. Returns the
    // decoded JSON document: every query asks for JSON, so that there is one
    // way of reading answers. Overpass reports some failures (timeouts, out of
    // memory) with status 200 and a "remark", so those are treated like server
    // errors: read as they are, they would look like an answer with nothing in it.
    async _post(query, timeout) {
        let lastError = null
        for (const [i, url] of this.urls.entries()) {
            const label = `[OVERPASS] Endpoint ${i + 1}/${this.urls.length}`
            let r
            try {
                r = await this.request(SERVICE, "POST", url, { form: { data: query }, timeout })
            } catch (error) {
                if (!(error instanceof NetworkError)) throw error
                this.log(`${label} unreachable (${error.reason})`)
                lastError = error
                continue
            }
            if (RETRYABLE_STATUS.has(r.statusCode)) {
                this.log(`${label} responded with status ${r.statusCode}`)
                lastError = new HttpStatusError(SERVICE, r.statusCode)
                continue
            }
            r.raiseForStatus()

            let data
            try {
                data = r.json()
            } catch {
                this.log(`${label} returned a response that is not JSON`)
                lastError = new HttpStatusError(SERVICE, 502)
                continue
            }
            const remark = data.remark ?? ""
            if (remark.startsWith("runtime error")) {
                this.log(`${label} failed: ${remark.slice(0, 200)}`)
                lastError = new HttpStatusError(SERVICE, 504)
                continue
            }

            this.lastTimestamp = data.osm3s?.timestamp_osm_base || null
            return data
        }
        throw lastError
    }

    // The two methods below are the data source: postpass.js overrides them.

    // The relation's member ways, as objects with "id" and "bounds".
    async _queryRelationWayBounds(relationId) {
        const timeout = 60
        const data = await this._post(buildBbQuery(relationId, timeout), timeout * 2)
        return data.elements
    }

    // Everything in the given boxes, as the element lists of buildQuery().
    // The session only keeps the cache of one editing session apart from the next.
    // It is also given the relation's route ways (see queryRelation), which
    // this query does not need: it gets every road, whatever its tags.
    _downloadCells(session, cellBbs, cellBbsExpanded, routeType) {
        const timeout = 180
        const query = buildQuery(cellBbs, cellBbsExpanded, timeout, routeType)
        return this.cellsCache.get(`${session}\n${query}`, async () => splitByCount((await this._post(query, timeout * 2)).elements))
    }

    // Downloads every set of cells in the history (the cache holds all but the
    // newest) and joins the results. -> [the element lists, the downloaded boxes]
    async _queryRelationHistory(relationId, downloadHistory, routeType, memberWays) {
        if (downloadHistory.history.length === 0 || downloadHistory.history.some((cells) => cells.length === 0))
            throw new Error("No grid cells to download")

        let allElements = null
        const allBbs = []

        for (const cells of downloadHistory.history) {
            const [cellBbs, cellBbsExpanded] = optimizeCellsAndGetBbs(cells)
            allBbs.push(...cellBbs)

            this.log(`[${this.name.toUpperCase()}] Downloading ${cellBbs.length} cells for relation ${relationId}`)

            const elements = await this._downloadCells(downloadHistory.session, cellBbs, cellBbsExpanded, routeType, memberWays)
            // copies: the downloaded lists stay in the cache
            if (allElements === null) allElements = elements.map((list) => [...list])
            else for (const [i, list] of elements.entries()) allElements[i].push(...list)
        }

        return [allElements, allBbs]
    }

    // Downloads the area of the relation (downloadTargets null), or the given
    // cells in addition to the ones in downloadHistory.
    // version: the relation's version, so that a changed relation is not
    // answered from the cache. memberStops: (Set of the OSM ids of the ways
    // downloaded as roads) -> promise of the relation's own stops and
    // platforms, as the download gives stops (see memberStops.js). They are
    // shown whatever their name, kind or place. memberWays: the OSM ids of the
    // relation's route ways (its way members that are not stops or platforms),
    // which are loaded when they are roads, whatever their access tags (see
    // isRoutableMember; https://github.com/watmildon/humPTy-osm/issues/67).
    // -> { bounds, downloadHistory, downloadTriggers, ways (Map), idMap (Map), stopCollections, restrictions }
    // restrictions: the turn restrictions that hold for the route's vehicles (see turnRestrictions.js)
    queryRelation(relationId, downloadHistory, downloadTargets, routeType, { version = null, memberStops = async () => [], memberWays = new Set() } = {}) {
        const key = JSON.stringify([relationId, version, downloadHistory, downloadTargets, routeType])
        return this.relationCache.get(key, () => this._queryRelation(relationId, downloadHistory, downloadTargets, routeType, memberStops, memberWays))
    }

    async _queryRelation(relationId, downloadHistory, downloadTargets, routeType, memberStops, memberWays) {
        let relationWayMembers
        let cells

        if (downloadTargets === null) {
            const elements = await this._queryRelationWayBounds(relationId)
            if (elements.length === 0) throw new ApiError(400, "Relation is empty, which is not supported")

            relationWayMembers = new Set(elements.map((e) => e.id))
            const union = new Map()
            for (const way of elements)
                for (const cell of gridCells(extendBboxMeters(way.bounds, DOWNLOAD_RELATION_WAY_BB_EXPAND))) union.set(cellKey(cell), cell)
            cells = [...union.values()]
        } else {
            // in merge mode, members are set by the client
            relationWayMembers = new Set()
            cells = downloadTargets
        }

        if (downloadHistory === null) downloadHistory = { session: makeSession(), history: [cells] }
        else if (cells.length > 0) downloadHistory = { ...downloadHistory, history: [...downloadHistory.history, cells] }

        const [elementsSplit, bbs] = await this._queryRelationHistory(relationId, downloadHistory, routeType, memberWays)

        const maybeRoadElements = preprocessElements(elementsSplit[0])
        const nodeElements = preprocessElements(elementsSplit[1])
        const turnInPlaceElements = preprocessElements(elementsSplit[2])
        const stopElements = elementsSplit[3]
        const stopAreaRelations = elementsSplit[4]
        // copies: their tags are changed below
        const stopAreaPlatformElements = elementsSplit[5].map((e) => ({ ...e }))
        const stopAreaStopPositionElements = elementsSplit[6].map((e) => ({ ...e }))

        mergeRelationsTags(stopAreaRelations, stopAreaPlatformElements, "platform", "platform")
        mergeRelationsTags(stopAreaRelations, stopAreaStopPositionElements, "stop", "stop_position")

        const roadElements = maybeRoadElements.filter(
            (e) => isRoutable(e.tags, routeType) || (memberWays.has(e.id) && isRoutableMember(e.tags, routeType)),
        )
        const nodesMap = new Map(nodeElements.map((e) => [e.id, e]))
        const turnInPlaceNodes = new Set(turnInPlaceElements.map((e) => e.id))

        const { pieces, connectedTo, idMap } = organizeWays(roadElements, turnInPlaceNodes)

        const ways = new Map()
        for (const piece of pieces) {
            const latLngs = piece.nodes.map((nodeId) => {
                const node = nodesMap.get(nodeId)
                return [node.lat, node.lon]
            })
            const [length, midpoint] = lengthAndMidpoint(latLngs)
            ways.set(piece.id, {
                id: piece.id,
                member: relationWayMembers.has(Number(piece.id.split("_")[0])),
                oneway: onewayOf(piece.tags, routeType),
                roundabout: isRoundabout(piece.tags),
                nodes: piece.nodes,
                latLngs: latLngs,
                connectedTo: [...connectedTo.get(piece.id)],
                turn_in_place_start: piece.turnInPlaceStart,
                turn_in_place_end: piece.turnInPlaceEnd,
                length: length,
                midpoint: midpoint,
            })
        }

        // A stop can be in both downloads, and the last one wins: the stop by
        // itself, unless it has no name of its own (those are only downloaded
        // for a bus route). Then it keeps the name its stop area gave it.
        const inStopArea = new Set([...stopAreaPlatformElements, ...stopAreaStopPositionElements].map((e) => `${e.type}/${e.id}`))
        const ownStopElements = routeType === "bus" ? stopElements.filter((e) => "name" in e.tags || !inStopArea.has(`${e.type}/${e.id}`)) : stopElements
        const downloaded = preprocessElements([...stopAreaPlatformElements, ...stopAreaStopPositionElements, ...ownStopElements])
        let elementsEx = downloaded
        if (routeType === "bus") elementsEx = elementsEx.filter((e) => isBusElement(e.tags))
        else if (routeType === "tram") elementsEx = elementsEx.filter((e) => isTramElement(e.tags))

        // The relation's own stops and platforms are shown whatever the
        // filters say. One that was downloaded keeps the tags it got from its
        // stop area.
        const members = await memberStops(new Set(idMap.keys()))
        const memberKeys = new Set(members.map((e) => `${e.type}/${e.id}`))
        const shown = new Set(elementsEx.map((e) => `${e.type}/${e.id}`))
        const downloadedByKey = new Map(downloaded.map((e) => [`${e.type}/${e.id}`, e]))
        for (const member of members) {
            const key = `${member.type}/${member.id}`
            if (!shown.has(key)) elementsEx.push(downloadedByKey.get(key) ?? member)
        }

        const isMember = (element) => element !== null && memberKeys.has(`${element.type}/${element.id}`)
        const stopCollections = buildStopCollections(elementsEx.map(stopFromData), memberKeys).filter(
            (c) => bbs.some((bb) => bboxContains(bb, bestOf(c).latLng)) || isMember(c.platform) || isMember(c.stop),
        )

        const bounds = {
            minlat: Math.min(...bbs.map((bb) => bb.minlat)),
            minlon: Math.min(...bbs.map((bb) => bb.minlon)),
            maxlat: Math.max(...bbs.map((bb) => bb.maxlat)),
            maxlon: Math.max(...bbs.map((bb) => bb.maxlon)),
        }
        const downloadTriggers = getDownloadTriggers(bbs, cells, ways)

        // the eighth list: there is none for a tram route
        const restrictions = buildTurnRestrictions(preprocessElements(elementsSplit[7] ?? []), ways, idMap)

        return { bounds, downloadHistory, downloadTriggers, ways, idMap, stopCollections, restrictions }
    }

    // The route relations in a box (see routesInBox.js), for picking one to open.
    // -> { routes: [{ id, tags }], masters: [{ id, tags, routeIds }], truncated }
    // truncated: there are more routes in the box than were returned.
    async queryRoutesInBox(bb) {
        const timeout = 60
        const { elements } = await this._post(buildRoutesInBoxQuery(bb, timeout), timeout * 2)
        const isMaster = (e) => e.tags?.type === "route_master"
        return {
            routes: elements.filter((e) => !isMaster(e)).map((e) => ({ id: e.id, tags: e.tags ?? {} })),
            masters: elements
                .filter(isMaster)
                .map((e) => ({ id: e.id, tags: e.tags, routeIds: (e.members ?? []).filter((m) => m.type === "relation").map((m) => m.ref) })),
            truncated: false,
        }
    }

    // What splitting the given OSM ways affects:
    //   relations: Map of way id -> the relations (XML elements with numeric ids
    //              and refs) it is a member of
    //   ways: Map of way id -> way XML element, for the ways of those relations
    //         that are needed (see parentRelations.js)
    // Kept for each way: as a route is edited, only the ways it newly splits
    // are downloaded. The result is shared with the cache: do not change it.
    async queryParents(wayIds) {
        const entries = new Map()
        for (const wayId of wayIds) {
            const entry = this.parentsCache.peek(wayId)
            if (entry !== undefined) entries.set(wayId, entry)
        }
        const missing = wayIds.filter((wayId) => !entries.has(wayId))
        if (missing.length > 0) {
            const found = await this._queryParents(missing)
            for (const wayId of missing) {
                const entry = { relations: found.relations.get(wayId) ?? [], ways: found.ways }
                this.parentsCache.set(wayId, entry)
                entries.set(wayId, entry)
            }
        }

        const relations = new Map()
        const ways = new Map()
        for (const wayId of wayIds) {
            const entry = entries.get(wayId)
            if (entry.relations.length > 0) relations.set(wayId, entry.relations)
            for (const [id, way] of entry.ways) ways.set(id, way)
        }
        return { relations, ways }
    }

    async _queryParents(wayIds) {
        const timeout = 60
        const { elements } = await this._post(buildParentsQuery(wayIds, timeout), timeout * 2)
        const relations = elements.filter((element) => element.type === "relation").map(relationAsXml)
        const ways = elements.filter((element) => element.type === "way").map(wayAsXml)
        return collectParents(relations, ways, new Set(wayIds))
    }
}

// The relations and ways of a split way, from Overpass's JSON, in the shape
// that parseParentsXml (postpass.js) gives the OSM API's XML, which the change
// is built from: attributes as "@name", ids, refs and versions as numbers,
// attributes in the order Overpass writes them in XML, and no list where there
// is nothing to list. (A tag key that is a number, rare, comes first in JSON.)
const withoutUndefined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined))

export const relationAsXml = (element) => {
    const members = (element.members ?? []).map((m) => ({ "@type": m.type, "@ref": m.ref, "@role": m.role }))
    const tags = Object.entries(element.tags ?? {}).map(([k, v]) => ({ "@k": k, "@v": v }))
    return withoutUndefined({
        "@id": element.id,
        "@version": element.version,
        "@timestamp": element.timestamp,
        "@changeset": element.changeset,
        "@uid": element.uid,
        "@user": element.user,
        member: members.length > 0 ? members : undefined,
        tag: tags.length > 0 ? tags : undefined,
    })
}

export const wayAsXml = (element) => withoutUndefined({ "@id": element.id, nd: element.nodes?.length ? element.nodes.map((ref) => ({ "@ref": ref })) : undefined })

// The relations of the given ways, by way, and the ways they have. A relation
// whose only member is the way counts too: split, it would be left with only
// the first piece.
export const collectParents = (relations, ways, wayIds) => {
    const byWay = new Map()

    for (const relation of relations) {
        relation.member ??= []

        for (const member of relation.member) {
            if (member["@type"] !== "way" || !wayIds.has(member["@ref"])) continue
            let found = byWay.get(member["@ref"])
            if (!found) byWay.set(member["@ref"], (found = new Map()))
            found.set(relation["@id"], relation) // unique relations
        }
    }

    return {
        relations: new Map([...byWay].map(([wayId, found]) => [wayId, [...found.values()]])),
        ways: new Map(ways.map((w) => [w["@id"], w])),
    }
}
