// Downloading the map around a route from Overpass, and turning it into the
// ways (cut at intersections) and stop collections the editor works with.
import {
    DEFAULT_OVERPASS_API_INTERPRETER,
    DOWNLOAD_MAX_CELLS,
    DOWNLOAD_MAX_MIB,
    DOWNLOAD_MIB_PER_CELL,
    DOWNLOAD_MIN_MIB,
    DOWNLOAD_RELATION_GRID_CELL_EXPAND,
    DOWNLOAD_RELATION_GRID_SIZE,
    DOWNLOAD_RELATION_WAY_BB_EXPAND,
    randomHex,
} from "./config.ts"
import { baseWayId, elementId } from "./elementId.ts"
import { ApiError, HttpStatusError, NetworkError, assert } from "./errors.ts"
import { bboxContains, bboxFromGridCells, bboxString, cellKey, chunkCells, corridorCells, extendBboxDegrees, gridCells, isLine, lengthAndMidpoint } from "./geo.ts"
import type { Bbox, Cell, LatLng } from "./geo.ts"
import { isList, isNumberList, isObject, isTags } from "./json.ts"
import type { MemberStop } from "./memberStops.ts"
import { relationArea } from "./platformArea.ts"
import type { AreaMember } from "./platformArea.ts"
import type { Request } from "./net.ts"
import type { OsmMember } from "./osm.ts"
import type { XmlRelation } from "./parentRelations.ts"
import type { Parents, XmlMember, XmlParent, XmlWay } from "./relationBuilder.ts"
import type { RouteWay } from "./route.ts"
import { bestOf, buildStopCollections, memberKey, stopFromData, typedId } from "./stops.ts"
import type { Collection, Stop } from "./stops.ts"
import { isRailRouteType, isStation } from "./tags.ts"
import type { RailRouteType, RouteType, Tags } from "./tags.ts"
import { TtlCache } from "./ttlCache.ts"
import { buildTurnRestrictions } from "./turnRestrictions.ts"
import type { TurnRestriction } from "./turnRestrictions.ts"

// Elements as Overpass's JSON gives them, with the fields the queries ask
// for. A way or relation output with its center has it under "center", which
// preprocessElements copies into lat and lon. One output with its geometry
// (out geom) has its "bounds" instead, and a way its points under "geometry".
// stopArea: the stop area relation the element is a member of, if any (see mergeRelationsTags)
type Tagged = { type: string; id: number; tags: Tags; stopArea?: number }
export type WayElement = Tagged & { nodes: number[] }
export type NodeElement = { type: string; id: number; lat: number; lon: number }
type Point = { lat: number; lon: number }

// A way of the relation and its points, which decide what is downloaded around it.
export type WayLine = { id: number; points: LatLng[] }
export type StopElement = MemberStop & { center?: Point; bounds?: Bbox }
export type RelationElement = Tagged & { members: OsmMember[] }

// A piece of a way, cut where it meets others (see organizeWays).
type WayPiece = Omit<WayElement, "id"> & { id: string; turnInPlaceStart: boolean; turnInPlaceEnd: boolean; connectedTo: Set<string> }

// The grid cells downloaded so far, a set for each download, and the
// editing session they were downloaded in.
export type DownloadHistory = { session: string; history: Cell[][] }

// A downloaded way: a route way, whether it is a member, its midpoint, and the
// name it has on the map, if any.
export type DownloadedWay = RouteWay & { member: boolean; midpoint: LatLng; name?: string }

// What queryRelation gives.
export type RelationData = {
    bounds: Bbox
    downloadHistory: DownloadHistory
    downloadTriggers: Record<string, Cell[]>
    ways: Map<string, DownloadedWay>
    idMap: Map<number, string[]>
    stopCollections: Collection[]
    restrictions: TurnRestriction[]
}

// A relation as the OSM API's XML would give it, before collectParents
// gives it a member list.
type XmlRelationIn = XmlRelation & { "@id": number; member?: XmlMember[]; [key: string]: unknown }

// The parents of one way, as the cache keeps them.
type ParentsEntry = { relations: XmlParent[]; ways: Parents["ways"] }

// An element as Overpass's JSON gives it, with every field that some query
// asks for, and its metadata; checked as it comes in (see isOverpassElement).
// The element lists of a download (see buildQuery) hold these, and so do
// those that postpass.ts makes. An element with no tags has none.
export type OverpassElement = {
    type: string
    id: number
    tags?: Tags | undefined
    nodes?: number[]
    members?: AreaMember[]
    lat?: number
    lon?: number
    center?: Point
    bounds?: Bbox
    geometry?: (Point | null)[]
    version?: number
    timestamp?: string
    changeset?: number
    uid?: number
    user?: string
}

const isNumber = (value: unknown): value is number => typeof value === "number"
const isString = (value: unknown): value is string => typeof value === "string"
// a field that an element may leave out
const optional = (value: unknown, check: (value: unknown) => boolean): boolean => value === undefined || check(value)

const isPoint = (value: unknown): value is Point => isObject(value) && isNumber(value["lat"]) && isNumber(value["lon"])
const isBbox = (value: unknown): value is Bbox =>
    isObject(value) && isNumber(value["minlat"]) && isNumber(value["minlon"]) && isNumber(value["maxlat"]) && isNumber(value["maxlon"])
// a point that is gone is null
const isGeometry = (value: unknown): value is (Point | null)[] => isList(value) && value.every((point) => point === null || isPoint(point))
const isMember = (value: unknown): value is AreaMember =>
    isObject(value) && isString(value["type"]) && isNumber(value["ref"]) && isString(value["role"]) && optional(value["geometry"], isGeometry)

export const isOverpassElement = (value: unknown): value is OverpassElement =>
    isObject(value) &&
    isString(value["type"]) &&
    isNumber(value["id"]) &&
    optional(value["tags"], isTags) &&
    optional(value["nodes"], isNumberList) &&
    optional(value["members"], (members) => isList(members) && members.every(isMember)) &&
    optional(value["lat"], isNumber) &&
    optional(value["lon"], isNumber) &&
    optional(value["center"], isPoint) &&
    optional(value["bounds"], isBbox) &&
    optional(value["geometry"], isGeometry) &&
    optional(value["version"], isNumber) &&
    optional(value["timestamp"], isString) &&
    optional(value["changeset"], isNumber) &&
    optional(value["uid"], isNumber) &&
    optional(value["user"], isString)

// What a message says an element is: its type and id, where it has them.
const describe = (value: unknown): string =>
    isObject(value) && isString(value["type"]) && isNumber(value["id"]) ? `${value["type"]} ${value["id"]}` : "an element without a type and id"

const checkedElement = (value: unknown): OverpassElement => {
    if (!isOverpassElement(value)) throw new Error(`Overpass sent ${describe(value)}, which is not as expected`)
    return value
}

// The elements of a list of the download, each checked to have what the
// list's elements have (has); what: the list, missing: what has checks.
const checkedList = <T extends OverpassElement, E extends T>(list: T[], has: (element: T) => element is E, what: string, missing: string): E[] =>
    list.map((element) => {
        if (!has(element)) throw new Error(`The download's ${what} include ${typedId(element)}, which has no ${missing}`)
        return element
    })

// with its tags
const isTagged = <T extends OverpassElement>(element: T): element is T & { tags: Tags } => element.tags !== undefined
const isWayElement = (element: OverpassElement): element is OverpassElement & { tags: Tags; nodes: number[] } => element.tags !== undefined && element.nodes !== undefined
const isNodeElement = (element: OverpassElement): element is OverpassElement & { lat: number; lon: number } => element.lat !== undefined && element.lon !== undefined
const isStopAreaElement = (element: OverpassElement): element is OverpassElement & { tags: Tags; members: AreaMember[] } =>
    element.tags !== undefined && element.members !== undefined
// with its members; with its tags too, or none at all
const isRelationElement = (element: OverpassElement): element is OverpassElement & { members: AreaMember[]; tags?: Tags } =>
    element.members !== undefined && (element.tags !== undefined || !("tags" in element))
// with its place, and an outline with no point missing
const isPlacedStop = <T extends OverpassElement>(element: T): element is T & { lat: number; lon: number; geometry?: Point[] } =>
    element.lat !== undefined && element.lon !== undefined && (element.geometry === undefined || element.geometry.every((point) => point !== null))

// [x, y, xMax, yMax] of a box of grid cells
type CellBounds = [x: number, y: number, xMax: number, yMax: number]

// Splits a list of elements at the "count" elements that end each part, and
// checks the others.
const splitByCount = (elements: unknown[]): OverpassElement[][] => {
    const result: OverpassElement[][] = []
    let current: OverpassElement[] = []
    for (const e of elements) {
        if (isObject(e) && e["type"] === "count") {
            result.push(current)
            current = []
        } else current.push(checkedElement(e))
    }
    assert(current.length === 0, "Last element must be count type")
    return result
}

const buildWayLinesQuery = (relationId: number | string, timeout: number): string => `[out:json][timeout:${timeout}];rel(${relationId});way(r);out ids geom qt;`

// A platform that can be a way or an area comes with its outline (geom, which
// replaces center; with body, which lists a multipolygon's ways):a platform is measured to by its nearest point, and the
// middle of a long one can be further from its stop position than the other
// platform's is. preprocessElements works the middle out from its bounds.
const STOP_AREA_QUERY =
    ".r out body qt;" +
    ".r out count;" +
    "node(r.r:platform);" +
    "out tags center qt;" +
    "way(r.r:platform);" +
    "out tags geom qt;" +
    "rel(r.r:platform);" +
    "out body geom qt;" +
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

// The railway values of the track a subway route can run on: subway track, and
// light rail track, which the metro wiki page gives for light metro lines
// (https://wiki.openstreetmap.org/wiki/Metro_Mapping).
export const SUBWAY_TRACK = ["subway", "light_rail"]

// The railway values of the track a train route can run on: standard and narrow
// gauge railway (https://wiki.openstreetmap.org/wiki/Tag:route=train).
export const TRAIN_TRACK = ["rail", "narrow_gauge"]

// The track a route of a kind that runs on rails can use, by its kind.
export const RAIL_TRACK: Record<RailRouteType, string[]> = { tram: TRAM_TRACK, subway: SUBWAY_TRACK, train: TRAIN_TRACK }

// What a download of these boxes tells Overpass it may need, in bytes: so much
// for each grid cell in them, within DOWNLOAD_MIN_MIB and DOWNLOAD_MAX_MIB. Asking
// for what the download plausibly needs, and not the server's default, gets it
// past a busy server's check of what it has left.
export const downloadMaxsize = (cellBbs: Bbox[]): number => {
    const cellsAcross = (from: number, to: number): number => Math.max(1, Math.round((to - from) / DOWNLOAD_RELATION_GRID_SIZE))
    let cells = 0
    for (const bb of cellBbs) cells += cellsAcross(bb.minlon, bb.maxlon) * cellsAcross(bb.minlat, bb.maxlat)
    const mib = Math.min(DOWNLOAD_MAX_MIB, Math.max(DOWNLOAD_MIN_MIB, DOWNLOAD_MIB_PER_CELL * cells))
    return mib * 1024 * 1024
}

// Parts, each ended by a count: ways, their nodes, turning circles, stops and
// platforms, stop areas, stop area platforms, stop area stop positions. For a
// bus route there is an eighth: the turn restrictions of the ways (see
// turnRestrictions.ts), which are picked up while the ways are at hand, and
// written last.
export const buildQuery = (cellBbs: Bbox[], cellBbsExpanded: Bbox[], timeout: number, routeType: RouteType): string => {
    const each = (bbs: Bbox[], statement: (bb: string) => string): string => bbs.map((bb) => statement(bboxString(bb))).join("")

    let waysFilter: (bb: string) => string
    let stopsFilter: (bb: string) => string
    let restrictions = false
    if (routeType === "bus") {
        restrictions = true
        waysFilter = (bb) => `way[highway][!footway](${bb});`
        // named or not, and whatever their highway tag
        // (https://github.com/watmildon/humPTy-osm/issues/20); those of other
        // kinds of transport are left out on their tags, by isBusElement()
        stopsFilter = (bb) =>
            `nwr[public_transport=platform](${bb});` +
            "out body geom qt;" +
            `node[public_transport=stop_position](${bb});` +
            "out tags center qt;"
    } else if (routeType === "tram") {
        waysFilter = (bb) => `way[railway~"^(${TRAM_TRACK.join("|")})$"](${bb});`
        stopsFilter = (bb) =>
            `node[railway=tram_stop][public_transport=stop_position][name](${bb});` +
            "out tags center qt;" +
            `nwr[railway=platform][public_transport=platform][name](${bb});` +
            "out body geom qt;" +
            `nwr[railway=platform][public_transport=platform][ref](${bb});` +
            "out body geom qt;" +
            `nwr[tram][public_transport=platform][name](${bb});` +
            "out body geom qt;"
    } else if (routeType === "subway") {
        // A metro stop position is tagged subway=yes, and sometimes also
        // railway=stop, the train tag for where the cab stops
        // (https://wiki.openstreetmap.org/wiki/Key:subway,
        // https://wiki.openstreetmap.org/wiki/Tag:railway=stop). Those of
        // other trains are left out on their tags, by isSubwayElement().
        waysFilter = (bb) => `way[railway~"^(${SUBWAY_TRACK.join("|")})$"](${bb});`
        stopsFilter = (bb) =>
            `node[public_transport=stop_position][subway=yes][name](${bb});` +
            "out tags center qt;" +
            `node[public_transport=stop_position][railway=stop][name](${bb});` +
            "out tags center qt;" +
            `nwr[railway=platform][public_transport=platform][name](${bb});` +
            "out body geom qt;" +
            `nwr[railway=platform][public_transport=platform][ref](${bb});` +
            "out body geom qt;" +
            `nwr[subway][public_transport=platform][name](${bb});` +
            "out body geom qt;"
    } else {
        // A train's stops as a bus route's: named or not, as the wiki gives a
        // railway=stop no name of its own
        // (https://wiki.openstreetmap.org/wiki/Railway_stations). Those of
        // other kinds of transport are left out on their tags, by isTrainElement().
        waysFilter = (bb) => `way[railway~"^(${TRAIN_TRACK.join("|")})$"](${bb});`
        stopsFilter = (bb) =>
            `nwr[public_transport=platform](${bb});` +
            "out body geom qt;" +
            `node[public_transport=stop_position](${bb});` +
            "out tags center qt;"
    }

    return (
        `[out:json][timeout:${timeout}][maxsize:${downloadMaxsize(cellBbs)}];` +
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
export const buildRoutesInBoxQuery = (bb: Bbox, timeout: number): string =>
    `[out:json][timeout:${timeout}];` +
    `rel["public_transport:version"="2"][type~"^(disused:|was:)?route$"](${bboxString(bb)})->.r;` +
    ".r out tags qt;" +
    "rel(br.r)[type=route_master];" +
    "out body qt;"

// The relations the given ways are members of, and the ways of those relations.
const buildParentsQuery = (wayIds: number[], timeout: number): string =>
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

export const isRoutable = (tags: Tags, routeType: RouteType): boolean => {
    if (isRailRouteType(routeType)) return true // everything the query returns is routable

    // a way with no highway tag is neither
    const highway = tags["highway"]
    const highwayValid = highway !== undefined && ROUTABLE_HIGHWAY.has(highway)
    const highwayDesignatedValid = highway !== undefined && ROUTABLE_HIGHWAY_DESIGNATED.has(highway)

    const motorVehicle = tags["motor_vehicle"]
    const access = tags["access"]
    let accessDesignated = false
    let accessValid = true

    if ("bus:conditional" in tags) accessDesignated = accessValid = true
    else if ("bus" in tags) accessDesignated = accessValid = tags["bus"] !== "no"
    else if ("psv" in tags) accessDesignated = accessValid = tags["psv"] !== "no"
    else if (motorVehicle !== undefined) accessValid = !NO_ACCESS.has(motorVehicle)
    else if (access !== undefined) accessValid = !NO_ACCESS.has(access)

    const noAreaValid = (tags["area"] ?? "no") === "no"

    return (highwayValid || (highwayDesignatedValid && accessDesignated)) && accessValid && noAreaValid
}

// A way of the relation's route is loaded when it is a road, whatever its
// access tags say: the mapper put it on the route, and a way the editor cannot
// show would stop the route there. Footways, paths and the like stay out, kept
// in the member list where they are (see relationBuilder.keepHiddenMembers).
export const isRoutableMember = (tags: Tags, routeType: RouteType): boolean => {
    if (isRailRouteType(routeType)) return true
    const highway = tags["highway"]
    return highway !== undefined && (ROUTABLE_HIGHWAY.has(highway) || ROUTABLE_HIGHWAY_DESIGNATED.has(highway)) && (tags["area"] ?? "no") === "no"
}

// Which way a route's vehicles may go along a way: 1 in the direction it is
// drawn, -1 against it, 0 both ways (https://github.com/watmildon/humPTy-osm/issues/17).
// Buses (and trolleybuses): oneway:bus, then oneway:psv, then oneway.
// Trams: oneway:tram, then oneway, then railway:preferred_direction (forward,
// backward or both). The wiki calls that a preferred direction, not a strict
// one, but a tram in service keeps to it; and tram tracks are mostly tagged
// with it rather than with oneway.
// Subways: oneway, then railway:preferred_direction, as for trams. The metro
// wiki page asks for railway:preferred_direction on metro track instead of
// oneway (https://wiki.openstreetmap.org/wiki/Metro_Mapping).
// Of oneway values, yes is 1 and -1 is -1. no, alternating and reversible (the
// direction changes during the day), and any other value, are both ways. A
// roundabout is one-way unless tagged otherwise.
const ONEWAY_KEYS: Record<RouteType, string[]> = { bus: ["oneway:bus", "oneway:psv", "oneway"], tram: ["oneway:tram", "oneway"], subway: ["oneway"], train: ["oneway"] }
const ONEWAY_VALUES: Record<string, number> = { yes: 1, "-1": -1 }
const PREFERRED_DIRECTIONS: Record<string, number> = { forward: 1, backward: -1 }
export const onewayOf = (tags: Tags, routeType: RouteType = "bus"): number => {
    for (const key of ONEWAY_KEYS[routeType]) {
        const value = tags[key]
        if (value !== undefined) return ONEWAY_VALUES[value] ?? 0
    }
    const preferredDirection = tags["railway:preferred_direction"]
    if (isRailRouteType(routeType) && preferredDirection !== undefined) return PREFERRED_DIRECTIONS[preferredDirection] ?? 0
    return tags["junction"] === "roundabout" ? 1 : 0
}

const isRoundabout = (tags: Tags): boolean => tags["junction"] === "roundabout"

const isBusExplicit = (tags: Tags): boolean => tags["bus"] === "yes" || tags["trolleybus"] === "yes"

// The other kinds of transport a stop can be tagged for.
const OTHER_MODES = ["tram", "train", "subway", "light_rail", "monorail", "funicular", "ferry", "aerialway"]

// A stop or platform that a bus route can use: tagged for buses, or not
// tagged for anything else.
export const isBusElement = (tags: Tags): boolean => isBusExplicit(tags) || !("railway" in tags || tags["bus"] === "no" || OTHER_MODES.some((mode) => tags[mode] === "yes"))

const isTramElement = (tags: Tags): boolean => tags["tram"] === "yes" || ("railway" in tags && tags["train"] !== "yes" && tags["subway"] !== "yes")

// A stop or platform that a subway route can use: tagged for subways, or a
// railway one not tagged for trains or trams. A railway=stop of a train
// station on the same box is left out by its train=yes.
const isSubwayElement = (tags: Tags): boolean => tags["subway"] === "yes" || ("railway" in tags && tags["train"] !== "yes" && tags["tram"] !== "yes")

// A stop or platform that a train route can use: tagged for trains, or a railway
// one not tagged for subways, trams or light rail. A bus stop has no railway
// tag, and is left out.
const isTrainElement = (tags: Tags): boolean =>
    tags["train"] === "yes" || ("railway" in tags && tags["subway"] !== "yes" && tags["tram"] !== "yes" && tags["light_rail"] !== "yes")

// Whether a stop or platform is one a route of the given kind can use.
const ELEMENT_FILTERS: Record<RouteType, (tags: Tags) => boolean> = { bus: isBusElement, tram: isTramElement, subway: isSubwayElement, train: isTrainElement }

// Gives the stop areas' tags (such as the name) to their members with the
// given role. Changes the elements.
const mergeRelationsTags = (relations: RelationElement[], elements: Tagged[], role: string, publicTransport: string): void => {
    const elementMap = new Map(elements.map((e) => [typedId(e), e]))

    for (const relation of [...relations].sort((a, b) => a.id - b.id)) {
        for (const member of relation.members) {
            if (member.role !== role) continue
            const element = elementMap.get(memberKey(member))
            if (!element) continue // outside of the downloaded area
            element.tags = { ...relation.tags, ...element.tags, public_transport: publicTransport }
            // the lowest id wins where a stop is in more than one stop area
            element.stopArea ??= relation.id
        }
    }
}

const splitWayOnIntersection = (way: WayElement, nodeCounts: Map<number, number>): number[][] => {
    const segments: number[][] = []
    let current: number[] = []
    for (const node of way.nodes) {
        current.push(node)
        // every node of the ways is counted
        if ((nodeCounts.get(node) ?? 0) > 1 && current.length > 1) {
            segments.push(current)
            current = [node]
        }
    }
    if (current.length > 1) segments.push(current)
    return segments
}

// Cuts the ways at the nodes they share. Returns:
//   pieces: the ways' pieces, with "id" and "nodes" replaced, turnInPlaceStart/End,
//           and connectedTo: the Set of the piece ids it shares a node with
//   idMap: Map of OSM way id -> piece ids, in order
const organizeWays = (ways: WayElement[], turnInPlaceNodes: Set<number>): { pieces: WayPiece[]; idMap: Map<number, string[]> } => {
    const nodeCounts = new Map<number, number>()
    for (const way of ways) for (const node of way.nodes) nodeCounts.set(node, (nodeCounts.get(node) ?? 0) + 1)

    const nodeToPieces = new Map<number, Set<WayPiece>>()
    const pieces: WayPiece[] = []
    const idMap = new Map<number, string[]>()

    for (const way of ways) {
        const segments = splitWayOnIntersection(way, nodeCounts)
        const pieceIds: string[] = []
        idMap.set(way.id, pieceIds)

        for (const [i, segment] of segments.entries()) {
            const id = segments.length > 1 ? elementId(way.id, i + 1, segments.length) : elementId(way.id)
            // a segment has two nodes or more
            const first = segment[0]
            const last = segment.at(-1)
            if (first === undefined || last === undefined) throw new Error(`A piece of way ${way.id} has no nodes`)
            pieces.push({
                ...way,
                id: id,
                nodes: segment,
                turnInPlaceStart: turnInPlaceNodes.has(first),
                turnInPlaceEnd: turnInPlaceNodes.has(last),
                connectedTo: new Set<string>(),
            })
            pieceIds.push(id)
        }
    }

    for (const piece of pieces) {
        for (const node of piece.nodes) {
            // every node of the ways is counted
            if ((nodeCounts.get(node) ?? 0) <= 1) continue
            let others = nodeToPieces.get(node)
            if (!others) nodeToPieces.set(node, (others = new Set<WayPiece>()))
            for (const other of others) {
                piece.connectedTo.add(other.id)
                other.connectedTo.add(piece.id)
            }
            others.add(piece)
        }
    }

    return { pieces, idMap }
}

// Removes duplicates (the last one wins) and puts the center of ways and
// relations in lat and lon. One downloaded with its outline has no center, but
// the bounds it fits in: their middle is the center, as Overpass works it out
// for a way. Returns new elements.
export const preprocessElements = <E extends { type: string; id: number; center?: Point; bounds?: Bbox }>(elements: E[]): E[] => {
    const byKey = new Map<string, E>()
    for (const e of elements) byKey.set(typedId(e), e)
    return [...byKey.values()].map((e) => {
        if (e.center) return { ...e, ...e.center }
        if (e.bounds && !("lat" in e))
            return { ...e, lat: (e.bounds.minlat + e.bounds.maxlat) / 2, lon: (e.bounds.minlon + e.bounds.maxlon) / 2 }
        return { ...e }
    })
}

// The outline of each platform mapped as a way or a multipolygon, by typed id
// ("way/123"): a multipolygon's is its outer ring. A node has none, and is
// measured to by its center.
export const platformOutlines = (elements: { type: string; id: number; geometry?: Point[]; members?: AreaMember[] }[]): Map<string, LatLng[]> => {
    const outlines = new Map<string, LatLng[]>()
    for (const e of elements) {
        if (e.type === "way" && e.geometry && e.geometry.length >= 2)
            outlines.set(typedId(e), e.geometry.map((p): LatLng => [p.lat, p.lon]))
        const area = e.type === "relation" ? relationArea(e.members) : null
        if (area) outlines.set(typedId(e), area.outline)
    }
    return outlines
}

// Merges neighbouring grid cells into larger boxes, to keep the query short:
// along rows and then columns, or the other way round, whichever gives fewer
// boxes. -> [boxes, the same boxes slightly enlarged]
export const optimizeCellsAndGetBbs = (cells: Cell[]): [Bbox[], Bbox[]] => {
    const merge = (sorted: CellBounds[]): CellBounds[] => {
        const result: CellBounds[] = []
        const [first, ...rest] = sorted
        if (first === undefined) throw new Error("No grid cells to merge")
        let current = first
        for (const next of rest) {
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

    const byRow = (a: CellBounds, b: CellBounds): number => a[1] - b[1] || a[0] - b[0]
    const byColumn = (a: CellBounds, b: CellBounds): number => a[0] - b[0] || a[1] - b[1]

    const mergeBoth = (first: typeof byRow, second: typeof byRow): CellBounds[] => merge(merge(cells.map((c): CellBounds => [c.x, c.y, c.x, c.y]).sort(first)).sort(second))
    const rowsFirst = mergeBoth(byRow, byColumn)
    const columnsFirst = mergeBoth(byColumn, byRow)
    const bounds = columnsFirst.length < rowsFirst.length ? columnsFirst : rowsFirst

    const bbs = bounds.map((b) => bboxFromGridCells(...b))
    return [bbs, bbs.map((bb) => extendBboxDegrees(bb, DOWNLOAD_RELATION_GRID_CELL_EXPAND))]
}

// For each way that leaves the downloaded area: the grid cells to download
// when the user adds that way to the route.
const getDownloadTriggers = (bbs: Bbox[], cells: Cell[], ways: Map<string, { id: string; latLngs: LatLng[] }>): Record<string, Cell[]> => {
    const known = new Set(cells.map(cellKey))
    const result: Record<string, Cell[]> = {}

    for (const way of ways.values()) {
        const newCells = new Map<string, Cell>()
        for (const latLng of way.latLngs) {
            if (bbs.some((bb) => bboxContains(bb, latLng))) continue
            const point = { minlat: latLng[0], minlon: latLng[1], maxlat: latLng[0], maxlon: latLng[1] }
            for (const cell of gridCells(point, 1)) if (!known.has(cellKey(cell))) newCells.set(cellKey(cell), cell) // 3x3 grid
        }
        if (newCells.size > 0) result[way.id] = [...newCells.values()]
    }

    return result
}

const SERVICE = "Overpass"
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504])

export const makeSession = (): string => randomHex(16)

// Fails with the message for a URL that is not http or https.
export const checkUrl = (url: string, message: string): void => {
    if (!url.startsWith("https://") && !url.startsWith("http://")) throw new ApiError(400, message)
}

export class Overpass {
    name = "Overpass"
    declare request: Request
    declare log: (message: string) => void
    declare urls: string[]
    declare lastTimestamp: string | null
    // the element lists of each download, and the data of each relation
    declare cellsCache: TtlCache<OverpassElement[][], string>
    declare relationCache: TtlCache<RelationData, string>
    declare parentsCache: TtlCache<ParentsEntry, number>

    constructor(request: Request, { log = () => {} }: { log?: (message: string) => void } = {}) {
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

    setUrls(urls: string[] | null | undefined): void {
        urls = (urls ?? []).map((u) => (u ?? "").trim()).filter(Boolean)
        for (const url of urls) checkUrl(url, "Overpass URLs must start with https:// or http://")
        this.urls = urls.length > 0 ? urls : [DEFAULT_OVERPASS_API_INTERPRETER]
    }

    // Runs a query, trying each configured endpoint in order. Returns the
    // decoded JSON document: every query asks for JSON, so that there is one
    // way of reading answers. Overpass reports some failures (timeouts, out of
    // memory) with status 200 and a "remark", so those are treated like server
    // errors: read as they are, they would look like an answer with nothing in it.
    // -> its elements, each to be checked
    async _post(query: string, timeout: number): Promise<{ elements: unknown[] }> {
        let lastError: Error | null = null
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
            if (!isObject(data)) throw new Error("Overpass answered with JSON that is not an object")
            const remark = data["remark"] ?? ""
            if (!isString(remark)) throw new Error("Overpass answered with a remark that is not text")
            if (remark.startsWith("runtime error")) {
                this.log(`${label} failed: ${remark.slice(0, 200)}`)
                lastError = new HttpStatusError(SERVICE, 504)
                continue
            }

            const osm3s = data["osm3s"]
            const timestamp = isObject(osm3s) ? osm3s["timestamp_osm_base"] : undefined
            this.lastTimestamp = isString(timestamp) && timestamp ? timestamp : null
            const elements = data["elements"]
            if (!isList(elements)) throw new Error("Overpass answered without a list of elements")
            return { elements }
        }
        throw lastError
    }

    // The two methods below are the data source: postpass.ts overrides them.

    // The relation's member ways, as objects with "id" and "bounds".
    async _queryRelationWayLines(relationId: number | string): Promise<WayLine[]> {
        const timeout = 60
        const { elements } = await this._post(buildWayLinesQuery(relationId, timeout), timeout * 2)
        // a node that is gone leaves a null in the geometry
        return elements.map(checkedElement).map((way) => ({ id: way.id, points: (way.geometry ?? []).filter((p): p is Point => p !== null).map((p): LatLng => [p.lat, p.lon]) }))
    }

    // Everything in the given boxes, as the element lists of buildQuery().
    // The session only keeps the cache of one editing session apart from the next.
    // It is also given the relation's route ways (see queryRelation), which
    // this query does not need: it gets every road, whatever its tags.
    // postpass.ts also takes the relation's route ways
    _downloadCells(session: string, cellBbs: Bbox[], cellBbsExpanded: Bbox[], routeType: RouteType, memberWays?: Set<number>): Promise<OverpassElement[][]>
    _downloadCells(session: string, cellBbs: Bbox[], cellBbsExpanded: Bbox[], routeType: RouteType): Promise<OverpassElement[][]> {
        const timeout = 180
        const query = buildQuery(cellBbs, cellBbsExpanded, timeout, routeType)
        return this.cellsCache.get(`${session}\n${query}`, async () => splitByCount((await this._post(query, timeout * 2)).elements))
    }

    // Downloads every set of cells in the history (the cache holds all but the
    // newest) and joins the results. -> [the element lists, the downloaded boxes]
    async _queryRelationHistory(
        relationId: number | string,
        downloadHistory: DownloadHistory,
        routeType: RouteType,
        memberWays: Set<number>,
    ): Promise<[OverpassElement[][], Bbox[]]> {
        const [first, ...rest] = downloadHistory.history
        if (first === undefined || downloadHistory.history.some((cells) => cells.length === 0)) throw new Error("No grid cells to download")

        const allBbs: Bbox[] = []

        // More cells than one query can take are downloaded in parts, one after
        // the other, and their lists joined as the downloads of the history are.
        const download = async (cells: Cell[]): Promise<OverpassElement[][]> => {
            let joined: OverpassElement[][] | null = null
            for (const part of chunkCells(cells, DOWNLOAD_MAX_CELLS)) {
                const [cellBbs, cellBbsExpanded] = optimizeCellsAndGetBbs(part)
                allBbs.push(...cellBbs)

                this.log(`[${this.name.toUpperCase()}] Downloading ${part.length} cells in ${cellBbs.length} boxes for relation ${relationId}`)

                const elements = await this._downloadCells(downloadHistory.session, cellBbs, cellBbsExpanded, routeType, memberWays)
                if (joined === null) joined = elements.map((list) => [...list])
                else
                    for (const [i, list] of elements.entries()) {
                        const all = joined[i]
                        if (!all) throw new Error(`The download of the cells has no list ${i} of the query`)
                        all.push(...list)
                    }
            }
            if (joined === null) throw new Error("No grid cells to download")
            return joined
        }

        // copies: the downloaded lists stay in the cache
        const allElements = (await download(first)).map((list) => [...list])
        for (const cells of rest) {
            const elements = await download(cells)
            for (const [i, list] of elements.entries()) {
                // the downloads of every cell are the same lists of the query
                const all = allElements[i]
                if (!all) throw new Error(`The download of the cells has no list ${i} of the query`)
                all.push(...list)
            }
        }

        return [allElements, allBbs]
    }

    // Downloads the area of the relation (downloadTargets null), or the given
    // cells in addition to the ones in downloadHistory.
    // version: the relation's version, so that a changed relation is not
    // answered from the cache. memberStops: (Set of the OSM ids of the ways
    // downloaded as roads) -> promise of the relation's own stops and
    // platforms, as the download gives stops (see memberStops.ts). They are
    // shown whatever their name, kind or place. memberWays: the OSM ids of the
    // relation's route ways (its way members that are not stops or platforms),
    // which are loaded when they are roads, whatever their access tags (see
    // isRoutableMember; https://github.com/watmildon/humPTy-osm/issues/67).
    // -> { bounds, downloadHistory, downloadTriggers, ways (Map), idMap (Map), stopCollections, restrictions }
    // restrictions: the turn restrictions that hold for the route's vehicles (see turnRestrictions.ts)
    queryRelation(
        relationId: number | string,
        downloadHistory: DownloadHistory | null,
        downloadTargets: Cell[] | null,
        routeType: RouteType,
        {
            version = null,
            memberStops = async () => [],
            memberWays = new Set(),
        }: { version?: number | string | null; memberStops?: (roadIds: Set<number>) => Promise<StopElement[]>; memberWays?: Set<number> } = {},
    ): Promise<RelationData> {
        const key = JSON.stringify([relationId, version, downloadHistory, downloadTargets, routeType])
        return this.relationCache.get(key, () => this._queryRelation(relationId, downloadHistory, downloadTargets, routeType, memberStops, memberWays))
    }

    async _queryRelation(
        relationId: number | string,
        downloadHistory: DownloadHistory | null,
        downloadTargets: Cell[] | null,
        routeType: RouteType,
        memberStops: (roadIds: Set<number>) => Promise<StopElement[]>,
        memberWays: Set<number> = new Set(),
    ): Promise<RelationData> {
        let relationWayMembers: Set<number>
        let cells: Cell[]

        if (downloadTargets === null) {
            const elements = await this._queryRelationWayLines(relationId)
            if (elements.length === 0) throw new ApiError(400, "Relation is empty, which is not supported")

            relationWayMembers = new Set(elements.map((e) => e.id))
            // the cells along each way, not the square around it, in the order of
            // the relation's ways: a long route is then downloaded a stretch at a time
            const union = new Map<string, Cell>()
            for (const way of elements) for (const cell of corridorCells(way.points, DOWNLOAD_RELATION_WAY_BB_EXPAND)) union.set(cellKey(cell), cell)
            cells = [...union.values()]
        } else {
            // more map for a loaded relation: the page keeps which ways are members
            relationWayMembers = new Set()
            cells = downloadTargets
        }

        if (downloadHistory === null) downloadHistory = { session: makeSession(), history: [cells] }
        else if (cells.length > 0) downloadHistory = { ...downloadHistory, history: [...downloadHistory.history, cells] }

        const [elementsSplit, bbs] = await this._queryRelationHistory(relationId, downloadHistory, routeType, memberWays)

        // the lists of buildQuery; the eighth is there for a bus route only
        const [roadList, nodeList, turnInPlaceList, stopList, stopAreaList, stopAreaPlatformList, stopAreaStopPositionList, restrictionList = []] = elementsSplit
        if (
            roadList === undefined ||
            nodeList === undefined ||
            turnInPlaceList === undefined ||
            stopList === undefined ||
            stopAreaList === undefined ||
            stopAreaPlatformList === undefined ||
            stopAreaStopPositionList === undefined
        )
            throw new Error("The download has fewer element lists than the query makes")
        const maybeRoadElements: WayElement[] = checkedList(preprocessElements(roadList), isWayElement, "ways", "tags or nodes")
        const nodeElements: NodeElement[] = checkedList(preprocessElements(nodeList), isNodeElement, "nodes of the ways", "place")
        // only their ids are read
        const turnInPlaceElements = preprocessElements(turnInPlaceList)
        const stopElements = checkedList(stopList, isTagged, "stops and platforms", "tags")
        const stopAreaRelations: RelationElement[] = checkedList(stopAreaList, isStopAreaElement, "stop areas", "tags or members")
        // copies: their tags are changed below.
        // A stop area's station is listed with the role station; one listed with
        // the role platform or stop is still no platform or stop position, and
        // is not made one by the role.
        const stopAreaPlatformElements = checkedList(stopAreaPlatformList, isTagged, "platforms of the stop areas", "tags")
            .filter((e) => !isStation(e.tags))
            .map((e) => ({ ...e }))
        const stopAreaStopPositionElements = checkedList(stopAreaStopPositionList, isTagged, "stop positions of the stop areas", "tags")
            .filter((e) => !isStation(e.tags))
            .map((e) => ({ ...e }))

        mergeRelationsTags(stopAreaRelations, stopAreaPlatformElements, "platform", "platform")
        mergeRelationsTags(stopAreaRelations, stopAreaStopPositionElements, "stop", "stop_position")

        const roadElements = maybeRoadElements.filter(
            (e) => isRoutable(e.tags, routeType) || (memberWays.has(e.id) && isRoutableMember(e.tags, routeType)),
        )
        const nodesMap = new Map(nodeElements.map((e) => [e.id, e]))
        const turnInPlaceNodes = new Set(turnInPlaceElements.map((e) => e.id))

        const { pieces, idMap } = organizeWays(roadElements, turnInPlaceNodes)

        const ways = new Map<string, DownloadedWay>()
        for (const piece of pieces) {
            const latLngs = piece.nodes.map((nodeId): LatLng => {
                // the nodes of the ways are downloaded
                const node = nodesMap.get(nodeId)
                if (!node) throw new Error(`Node ${nodeId} of way ${piece.id} was not downloaded`)
                return [node.lat, node.lon]
            })
            if (!isLine(latLngs)) throw new Error("A way needs at least two nodes")
            const [length, midpoint] = lengthAndMidpoint(latLngs)
            ways.set(piece.id, {
                id: piece.id,
                member: relationWayMembers.has(Number(baseWayId(piece.id))),
                oneway: onewayOf(piece.tags, routeType),
                roundabout: isRoundabout(piece.tags),
                nodes: piece.nodes,
                latLngs: latLngs,
                connectedTo: [...piece.connectedTo],
                turn_in_place_start: piece.turnInPlaceStart,
                turn_in_place_end: piece.turnInPlaceEnd,
                length: length,
                midpoint: midpoint,
                ...(piece.tags["name"] ? { name: piece.tags["name"] } : {}),
            })
        }

        // A stop can be in both downloads, and the last one wins: the stop by
        // itself, unless it has no name of its own (those are only downloaded
        // for a bus route). Then it keeps the name its stop area gave it.
        const inStopArea = new Set([...stopAreaPlatformElements, ...stopAreaStopPositionElements].map(typedId))
        const ownStopElements = routeType === "bus" || routeType === "train" ? stopElements.filter((e) => "name" in e.tags || !inStopArea.has(typedId(e))) : stopElements
        const downloaded = preprocessElements([...stopAreaPlatformElements, ...stopAreaStopPositionElements, ...ownStopElements])
        // A stop that is shown has a place, and an outline with no point
        // missing. One with no place (an area with no members) cannot be
        // shown: it is left out, and the log says so.
        const placed = (element: (typeof downloaded)[number]): StopElement[] => {
            if (element.lat === undefined || element.lon === undefined) {
                this.log(`[${this.name.toUpperCase()}] ${typedId(element)} has no place, and is left out`)
                return []
            }
            if (!isPlacedStop(element)) throw new Error(`The download has ${typedId(element)} with a point of its outline missing`)
            return [element]
        }
        const isModeElement = ELEMENT_FILTERS[routeType]
        let elementsEx = downloaded.filter((e) => isModeElement(e.tags)).flatMap(placed)

        // The relation's own stops and platforms are shown whatever the
        // filters say. One that was downloaded keeps the tags it got from its
        // stop area.
        const members = await memberStops(new Set(idMap.keys()))
        const memberKeys = new Set(members.map(typedId))
        const shown = new Set(elementsEx.map(typedId))
        const downloadedByKey = new Map(downloaded.map((e) => [typedId(e), e]))
        for (const member of members) {
            const key = typedId(member)
            if (shown.has(key)) continue
            const found = downloadedByKey.get(key)
            const [element = member] = found ? placed(found) : []
            elementsEx.push(element)
        }

        // A stop position on a way the route uses wins over one about as near
        // that it passes by. The route's ways are those the relation lists,
        // which the page passes on every download, so they are the same on a
        // further one.
        const routeNodeIds = new Set<number>()
        for (const piece of pieces) if (memberWays.has(Number(baseWayId(piece.id)))) for (const node of piece.nodes) routeNodeIds.add(node)
        const outlines = platformOutlines(elementsEx)

        const isMember = (element: Stop | null): boolean => element !== null && memberKeys.has(typedId(element))
        // a platform way or area keeps its outline, which the map draws, and an
        // area the holes in it
        const holes = new Map(elementsEx.flatMap((e) => (e.type === "relation" ? [[typedId(e), relationArea(e.members)?.holes ?? []] as const] : [])))
        const withOutline = (stop: Stop): Stop => {
            const outline = outlines.get(typedId(stop))
            const inner = holes.get(typedId(stop))
            return outline ? { ...stop, outline, ...(inner?.length && { holes: inner }) } : stop
        }
        const stopCollections = buildStopCollections(elementsEx.map(stopFromData).map(withOutline), memberKeys, { routeNodeIds, outlines }).filter(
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
        const restrictions = buildTurnRestrictions(checkedList(preprocessElements(restrictionList), isRelationElement, "turn restrictions", "members"), ways, idMap)

        return { bounds, downloadHistory, downloadTriggers, ways, idMap, stopCollections, restrictions }
    }

    // The route relations in a box (see routesInBox.ts), for picking one to open.
    // -> { routes: [{ id, tags }], masters: [{ id, tags, routeIds }], truncated }
    // truncated: there are more routes in the box than were returned.
    async queryRoutesInBox(bb: Bbox): Promise<{
        routes: { id: number; tags: Tags }[]
        masters: { id: number; tags?: Tags | undefined; routeIds: number[] }[]
        truncated: boolean
    }> {
        const timeout = 60
        const elements = (await this._post(buildRoutesInBoxQuery(bb, timeout), timeout * 2)).elements.map(checkedElement)
        const isMaster = (e: { tags?: Tags | undefined }): boolean => e.tags?.["type"] === "route_master"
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
    //         that are needed (see parentRelations.ts)
    // Kept for each way: as a route is edited, only the ways it newly splits
    // are downloaded. The result is shared with the cache: do not change it.
    async queryParents(wayIds: number[]): Promise<Parents> {
        const entries = new Map<number, ParentsEntry>()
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

        const relations = new Map<number, XmlParent[]>()
        const ways: Parents["ways"] = new Map()
        for (const wayId of wayIds) {
            const entry = entries.get(wayId)
            if (!entry) throw new Error(`The parents of way ${wayId} were not found`)
            if (entry.relations.length > 0) relations.set(wayId, entry.relations)
            for (const [id, way] of entry.ways) ways.set(id, way)
        }
        return { relations, ways }
    }

    async _queryParents(wayIds: number[]): Promise<Parents> {
        const timeout = 60
        const elements = (await this._post(buildParentsQuery(wayIds, timeout), timeout * 2)).elements.map(checkedElement)
        const relations = elements.filter((element) => element.type === "relation").map(relationAsXml)
        const ways = elements.filter((element) => element.type === "way").map(wayAsXml)
        return collectParents(relations, ways, new Set(wayIds))
    }
}

const withoutUndefined = (object: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined))

// The relations and ways of a split way, from Overpass's JSON, in the shape
// that parseParentsXml (postpass.ts) gives the OSM API's XML, which the change
// is built from: attributes as "@name", ids, refs and versions as numbers,
// attributes in the order Overpass writes them in XML, and no list where there
// is nothing to list. (A tag key that is a number, rare, comes first in JSON.)
const relationAsXml = (element: OverpassElement): XmlRelationIn => {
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
    // TODO(ts-migration): cast to XmlRelationIn, not checked
    }) as XmlRelationIn
}

const wayAsXml = (element: OverpassElement): XmlWay =>
    // TODO(ts-migration): cast to XmlWay, not checked
    withoutUndefined({ "@id": element.id, nd: element.nodes?.length ? element.nodes.map((ref) => ({ "@ref": ref })) : undefined }) as XmlWay

// The relations of the given ways, by way, and the ways they have. A relation
// whose only member is the way counts too: split, it would be left with only
// the first piece.
export const collectParents = (relations: XmlRelationIn[], ways: XmlWay[], wayIds: Set<number | string>): Parents => {
    const byWay = new Map<number, Map<number, XmlParent>>()

    for (const relation of relations) {
        relation.member ??= []

        for (const member of relation.member) {
            if (member["@type"] !== "way" || !wayIds.has(member["@ref"])) continue
            // the refs of Overpass's JSON are numbers
            // TODO(ts-migration): cast to number, not checked
            let found = byWay.get(member["@ref"] as number)
            // TODO(ts-migration): cast to number, not checked
            if (!found) byWay.set(member["@ref"] as number, (found = new Map<number, XmlParent>()))
            // it has a member list now
            // TODO(ts-migration): cast to XmlParent, not checked
            found.set(relation["@id"], relation as XmlParent) // unique relations
        }
    }

    return {
        relations: new Map([...byWay].map(([wayId, found]) => [wayId, [...found.values()]])),
        ways: new Map(ways.map((w) => [w["@id"], w])),
    }
}
