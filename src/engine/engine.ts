// The engine: everything the editor does that is not user interface. It has no
// dependency on the browser beyond fetch(), so it also runs under Node.
//
//   const engine = createEngine()
//   await engine.call("configure", { overpassUrls: [...] })
//   const relation = await engine.call("query", { relationId: 123 })
//
// Methods (see each function below): configure, routes_in_view, query,
// calc_route, check_split_relations, download_osm_change, upload_osm. They take and return plain JSON-compatible
// data. calc_route can be stopped: pass { signal } (of an AbortController) as
// the third argument of call() or dispatch(). Failures are thrown as ApiError, HttpStatusError or NetworkError;
// dispatch() turns them into messages for the user instead.
import {
    ERROR_OVERPASS_RATE_LIMITED,
    ERROR_OVERPASS_UNAVAILABLE,
    ERROR_OVERPASS_UNREACHABLE,
    ERROR_POSTPASS_REJECTED,
    ERROR_POSTPASS_UNAVAILABLE,
    ERROR_POSTPASS_UNREACHABLE,
    ERROR_ROUTE_CANCELLED,
} from "./codes.ts"
import { distinctTexts, makeComment } from "./changeset.ts"
import { CREATED_BY } from "./config.ts"
import { cutForUpload } from "./cutWays.ts"
import { baseWayId, splitElementId } from "./elementId.ts"
import { ApiError, AssertionError, HttpStatusError, NetworkError, assert } from "./errors.ts"
import { lengthAndMidpoint } from "./geo.ts"
import type { Cell, LatLng } from "./geo.ts"
import { fetchMemberPlaces, fetchMemberStops } from "./memberStops.ts"
import type { MemberPlace, MemberStop } from "./memberStops.ts"
import { fetchTransport, makeRequest } from "./net.ts"
import type { NewNode } from "./newNodes.ts"
import type { Transport } from "./net.ts"
import { OpenStreetMap } from "./openstreetmap.ts"
import type { ApiWay, ElementsType } from "./openstreetmap.ts"
import type { OsmMember } from "./osm.ts"
import { Overpass, makeSession } from "./overpass.ts"
import type { DownloadHistory, DownloadedWay } from "./overpass.ts"
import { Postpass } from "./postpass.ts"
import { buildMembers, buildOsmChange, buildOsmChangeWithSummary, getRelationMembers, keepHiddenMembers, splitRelationProblems } from "./relationBuilder.ts"
import type { BuiltRoute, RelationMember, RouteStop } from "./relationBuilder.ts"
import { finalizeRoute, searchRoute, stopsOnFirstWay } from "./route.ts"
import type { FoundRoute, RouteWay } from "./route.ts"
import { checkedBox, summarizeRoutes } from "./routesInBox.ts"
import { PLATFORM, STOP_POSITION, addUnplacedMembers, assignMembers, describeElement, findUnmatchedMembers, isStopRole, roleDisagrees, roleKind, typedId } from "./stops.ts"
import type { Collection, Stop, UnmatchedMember } from "./stops.ts"
import { effectiveTagChanges, getRouteType, nameOrRefOf } from "./tags.ts"
import type { TagChanges, Tags } from "./tags.ts"
import { TtlCache } from "./ttlCache.ts"
import { WAY_ROLES, relationTurnNodes, withTurnNodes } from "./turnPoints.ts"
import type { TurnRestriction } from "./turnRestrictions.ts"
import { checkForIssues, checkSplitRelations } from "./warnings.ts"
import type { MemberProblem, Warning } from "./warnings.ts"

// An error as dispatch gives it (see describeError).
export type ErrorDescription = { status: number; detail: string; code?: string; element?: { type: string; id: number } }

// What the route search is given (see createEngine).
export type RouteSearchInput = {
    ways: Map<string, RouteWay>
    startWayId: string
    stopWayId: string
    collections: RouteStop[]
    restrictions: TurnRestriction[]
}

// A way as the page gives it to calc_route: as query gave it, where the
// length and midpoint may be missing.
type GivenWay = Omit<DownloadedWay, "length" | "midpoint"> & { length?: number | null; midpoint?: LatLng | null }

// A route as calc_route gives it.
// unreachedStops: the relation's own stops that the route does not reach, in the order the relation
// lists them, for showing while the route has errors (a gap leaves them off the route). They are
// not on the route: nothing of the relation is built from them.
export type CalcRoute = BuiltRoute & { members: RelationMember[]; warnings: Warning[]; unreachedStops?: Collection[] }

// A stop collection as the page gives it to calc_route, before it is checked
// to have a platform or a stop position.
type GivenStop = { platform: Stop | null; stop: Stop | null; entryExit?: string | null }

// What calc_route takes (see calcInput.ts).
export type CalcModel = {
    relationId: number | string | null
    startWay: string
    stopWay: string
    ways: Map<string, GivenWay> | [string, GivenWay][] | Record<string, GivenWay>
    busStops: GivenStop[]
    tags: Tags
    loaded: { stops: string[]; ways: string[]; platforms?: string[] | undefined }
    restrictions: TurnRestriction[]
    turnNodes: number[]
    tagChanges?: TagChanges | undefined
    // the user's answers to the members the route cannot use as they are
    // (see stops.UnmatchedMember): typed id -> null to remove it, or the
    // typed id of the stop or platform that takes its place
    memberFixes?: Record<string, string | null> | undefined
    // the stops the user added (see newNodes.ts)
    newNodes?: NewNode[] | undefined
}

// The members that findUnmatchedMembers could not place, with a place and a
// name from what was read of the relation's stops, where it was read.
// A member that is not found takes its place and what it is from what was read
// of the relation's stops, or else from the API (see fetchMemberPlaces).
const locateUnmatched = (members: UnmatchedMember[], read: MemberStop[], places: Map<string, MemberPlace>): UnmatchedMember[] => {
    const byKey = new Map(read.map((stop) => [typedId(stop), stop]))
    return members.map((member) => {
        if (member.reason !== "not_found") return member
        const stop = byKey.get(member.key)
        if (stop) return { ...member, latLng: [stop.lat, stop.lon], name: stop.tags["name"] ?? "", description: describeElement(stop.tags) }
        const place = places.get(member.key)
        if (place) return { ...member, latLng: place.latLng, name: place.name, description: describeElement(place.tags) }
        return member
    })
}

// The options of call().
type CallOptions = { signal?: AbortSignal | null }

// The first and the last way of the relation that were downloaded, as the
// start and end of the route.
const findStartStopWays = (
    ways: Map<string, DownloadedWay>,
    idMap: Map<number, string[]>,
    relation: { members: OsmMember[] },
): [DownloadedWay, DownloadedWay] => {
    const memberIds = relation.members.filter((m) => m.type === "way" && WAY_ROLES.includes(m.role)).map((m) => m.ref)
    assert(memberIds.length > 0, "Relation has no way members")

    // of the way's pieces: one at an end of the route
    const endpointId = (wayId: number): string | null => {
        const pieceIds = idMap.get(wayId) ?? []
        if (pieceIds.length === 0) return null
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (pieceIds.length === 1) return pieceIds[0]!

        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        for (const pieceId of [pieceIds[0]!, pieceIds.at(-1)!]) {
            const piece = ways.get(pieceId)
            if (!piece) throw new Error(`Way ${pieceId} was not downloaded`)
            const memberNeighbours = piece.connectedTo.filter((id) => {
                const connected = ways.get(id)
                if (!connected) throw new Error(`Way ${id} was not downloaded`)
                return connected.member
            })
            if (memberNeighbours.length <= 1) return pieceId
        }

        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        return pieceIds[pieceIds.length >> 1]!
    }

    let startId: string | null = null
    for (const id of memberIds) if ((startId = endpointId(id)) !== null) break
    let stopId: string | null = null
    for (const id of [...memberIds].reverse()) if ((stopId = endpointId(id)) !== null) break

    // there are ways
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    startId ??= ways.keys().next().value!
    stopId ??= startId

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    return [ways.get(startId)!, ways.get(stopId)!]
}

export { makeComment }

// -> [detail, code]: what went wrong, in words that can be shown to the user,
// and which error it is (see codes.ts). What to do about it in the page is
// for the page to say.
const describeHttpError = (e: HttpStatusError): [detail: string, code: string | null] => {
    if (e.service === "Overpass") {
        if (e.statusCode === 429) return ["The Overpass server is rate limiting requests (429). Wait a minute and try again.", ERROR_OVERPASS_RATE_LIMITED]
        if (e.statusCode >= 500 || e.statusCode === 408)
            return [`The Overpass server is overloaded or unavailable (${e.statusCode}). Try again later.`, ERROR_OVERPASS_UNAVAILABLE]
        return [`The Overpass server rejected the request (${e.statusCode}).`, null]
    }
    if (e.service === "Postpass") {
        if (e.statusCode === 400) {
            // the database's own message; the server sometimes sends it twice
            const lines = new Set(
                e.text
                    .split(/\r?\n/)
                    .map((line) => line.trim())
                    .filter(Boolean),
            )
            const reason = [...lines].join(" ").slice(0, 300)
            return [`The Postpass server rejected the query (400).${reason ? ` ${reason}.` : ""} Try again later.`, ERROR_POSTPASS_REJECTED]
        }
        return [`The Postpass server is overloaded or unavailable (${e.statusCode}). Try again later.`, ERROR_POSTPASS_UNAVAILABLE]
    }
    const detail = e.text.trim().slice(0, 500)
    return [`${e.service} responded with status ${e.statusCode}.${detail ? ` ${detail}` : ""}`, null]
}

const describeNetworkError = (e: NetworkError): [message: string, code: string | null] => {
    let message = `Could not reach ${e.service} (${e.reason}). Check your connection.`
    if (e.service === "Overpass")
        message +=
            " If you set a custom Overpass endpoint, check the URL, that it allows cross-origin requests," +
            " and that it is served over https when this page is."
    if (e.service === "Postpass") message += " If you set a custom Postpass endpoint, check the URL and that it allows cross-origin requests."

    // TODO(ts-migration): cast to Record<string, string>, not checked
    const code = ({ Overpass: ERROR_OVERPASS_UNREACHABLE, Postpass: ERROR_POSTPASS_UNREACHABLE } as Record<string, string>)[e.service] ?? null
    return [message, code]
}

// The error as { status, detail }, with a detail that can be shown to the
// user. Errors that the caller may want to tell apart also have a code (see
// codes.ts); the others have no such property. An error about one object of
// OpenStreetMap names it in `element`, as { type, id }.
const describeError = (error: unknown): ErrorDescription => {
    const described = (status: number, detail: string, code?: string | null): ErrorDescription => (code ? { status, detail, code } : { status, detail })

    if (error instanceof ApiError) return { ...described(error.status, error.detail, error.code), ...(error.element && { element: error.element }) }
    if (error instanceof HttpStatusError) return described(error.statusCode, ...describeHttpError(error))
    if (error instanceof NetworkError) return described(0, ...describeNetworkError(error))
    if (error instanceof AssertionError) return described(400, error.message)
    // TODO(ts-migration): the thrown value is assumed to have this shape, not checked
    return described(500, `${(error as Error | null)?.name ?? "Error"}: ${(error as Error | null)?.message ?? error}`)
}

// What a way is, by its main tag: "highway=footway". null for a way without tags.
const kindOfWay = (tags: Tags = {}): string | null => {
    const key = ["highway", "railway", "public_transport"].find((k) => k in tags) ?? Object.keys(tags)[0]
    return key === undefined ? null : `${key}=${tags[key]}`
}

// The relation's route ways (its way members that are not stops or
// platforms; memberWays, OSM ids in member order) that were loaded neither as
// roads nor as platforms: footways, paths, and other ways the route's vehicles
// do not drive on. The editor cannot route along them. They are kept where they
// are in the member list (see relationBuilder.keepHiddenMembers), but a route
// that runs along one stops there. -> [{ id, kind }], kind as kindOfWay says,
// or null when the way cannot be read. read: ways read already, by id.
const waysNotLoaded = async (
    osm: OpenStreetMap,
    memberWays: Set<number>,
    loadedWays: Map<string, unknown>,
    busStops: Collection[],
    read: Map<number, ApiWay>,
): Promise<{ id: number; kind: string | null }[]> => {
    const loaded = new Set([...loadedWays.keys()].map(baseWayId))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const shownAsStops = new Set(busStops.flatMap((c) => [c.platform, c.stop]).filter((e) => e?.type === "way").map((e) => String(e!.id)))
    const missing = [...memberWays].filter((id) => !loaded.has(String(id)) && !shownAsStops.has(String(id)))
    if (missing.length === 0) return []

    const found = new Map<number, ApiWay>()
    for (const id of missing) {
        const way = read.get(id)
        if (way !== undefined) found.set(id, way)
    }
    const unread = missing.filter((id) => !found.has(id))
    try {
        if (unread.length > 0) for (const [id, way] of await osm.fetchElements("ways", unread)) found.set(id, way)
    } catch (error) {
        // only what they are is missing then: they are still listed
        // TODO(ts-migration): the thrown value is assumed to have this shape, not checked
        console.warn(`Could not read the ways the route cannot use: ${(error as Error | null)?.name ?? error}`)
    }
    return missing.map((id) => {
        const way = found.get(id)
        return { id, kind: way ? kindOfWay(way.tags) : null }
    })
}

// The members with a stop or platform role that the route cannot use as they
// are (see stops.findUnmatchedMembers), as calc_route has them: not loaded at
// all, or loaded as the other kind and not on the route. The user puts one
// right by putting it on the route, by replacing it, or by removing it. platforms: the typed ids of the
// loaded platforms; without them no role is checked.
const memberProblems = (
    route: BuiltRoute,
    collections: Collection[],
    relationMembers: RelationMember[],
    keptMembers: RelationMember[],
    isHidden: (member: RelationMember) => boolean,
    platforms: string[] | undefined,
) => {
    const onRoute = new Set(collections.flatMap((c) => [c.platform, c.stop]).flatMap((element) => (element ? [typedId(element)] : [])))
    const loadedPlatforms = platforms === undefined ? null : new Set(platforms)

    // the stop or platform on the route that the relation lists last before each member
    const reached = new Set(route.busStops.flatMap((c) => [c.platform, c.stop]).flatMap((element) => (element ? [typedId(element)] : [])))
    const after = new Map<string, string | null>()
    let last: string | null = null
    for (const member of relationMembers) {
        const key = typedId(member)
        if (!after.has(key)) after.set(key, last)
        if (isStopRole(member.role) && reached.has(key)) last = key
    }

    const notFound: MemberProblem[] = []
    const wrongRole: MemberProblem[] = []
    const seen = new Set<string>()
    for (const member of keptMembers) {
        const key = typedId(member)
        const kind = roleKind(member.role)
        if (kind === null || seen.has(key)) continue
        seen.add(key)
        const problem = { type: member.type, id: Number(member.id), role: member.role, after: after.get(key) ?? null }
        if (isHidden(member)) notFound.push(problem)
        else if (loadedPlatforms && !onRoute.has(key) && roleDisagrees(member.role, loadedPlatforms.has(key) ? PLATFORM : STOP_POSITION)) wrongRole.push(problem)
    }

    return { notFound, wrongRole }
}

// The search for the route, right here. It cannot be stopped while it runs.
const searchHere = ({ ways, startWayId, stopWayId, collections, restrictions }: RouteSearchInput): FoundRoute => searchRoute(ways, startWayId, stopWayId, collections, restrictions)

// transport: see net.ts (default: fetch). log: receives progress messages.
// routeSearch: ({ ways, startWayId, stopWayId, collections, restrictions }, signal) -> what
// searchRoute returns (see route.ts), or a promise of it. For running the
// search somewhere it can be stopped; it should reject once the signal aborts.
export const createEngine = ({
    transport = fetchTransport,
    log = () => {},
    routeSearch = searchHere,
}: {
    transport?: Transport
    log?: (message: string) => void
    routeSearch?: (input: RouteSearchInput, signal: AbortSignal | null) => FoundRoute | Promise<FoundRoute>
} = {}) => {
    const request = makeRequest(transport)
    const elementCache = new TtlCache<string, string>({ maxsize: 1024, ttl: 60 })
    const osm = new OpenStreetMap(request, { cache: elementCache })
    const overpass = new Overpass(request, { log })
    const postpass = new Postpass(request, osm, { log })
    const settings = { website: "", usePostpass: false }

    // where map data is downloaded from: the "Download from" choice in Settings
    const source = () => (settings.usePostpass ? postpass : overpass)

    const clearCaches = () => {
        elementCache.clear()
        overpass.clearCaches()
        postpass.clearCaches()
    }

    const timed = async <T>(message: string, work: () => T | Promise<T>): Promise<T> => {
        const started = performance.now()
        try {
            return await work()
        } finally {
            log(`${message} took ${((performance.now() - started) / 1000).toFixed(3)}s`)
        }
    }

    // { overpassUrls?, usePostpass?, postpassUrl?, website? }
    const configure = async (model: { overpassUrls?: string[] | null; usePostpass?: boolean; postpassUrl?: string | null; website?: string | null }) => {
        const previousUrls = overpass.urls.join("\n")
        overpass.setUrls(model.overpassUrls)
        const previousPostpassUrl = postpass.url
        postpass.setUrl(model.postpassUrl)
        const usePostpass = Boolean(model.usePostpass)

        if (overpass.urls.join("\n") !== previousUrls || usePostpass !== settings.usePostpass || postpass.url !== previousPostpassUrl) clearCaches()

        settings.usePostpass = usePostpass
        settings.website = model.website || ""
        return { overpassEndpoints: overpass.urls.length, dataSource: source().name, createdBy: CREATED_BY }
    }

    // The routes that can be opened, in a part of the map:
    // { bounds: { minlat, minlon, maxlat, maxlon } }, no larger than
    // ROUTES_IN_BOX_MAX_SIDE either way.
    // -> { routes, masters, truncated, dataSource } (see summarizeRoutes)
    const routes_in_view = async (model: { bounds?: Parameters<typeof checkedBox>[0] }) => {
        const bb = checkedBox(model.bounds)
        log("Searching for routes")
        const found = await timed("Searching for routes", () => source().queryRoutesInBox(bb))
        const editable = found.routes.filter((route) => getRouteType(route.tags) !== null)
        return { ...summarizeRoutes(editable, found.masters), truncated: found.truncated, dataSource: source().name }
    }

    // Loads a relation and the map around it: { relationId }. To download more
    // map cells for a loaded relation: { relationId, downloadHistory, downloadTargets },
    // and reload: true to download everything in the history again.
    const query = async (model: {
        relationId: number | string
        reload?: boolean
        downloadHistory?: DownloadHistory | null
        downloadTargets?: Cell[] | null
    }) => {
        const relationId = Number(model.relationId)
        const reload = Boolean(model.reload)
        log(`Querying relation (${relationId})`)

        let downloadHistory: DownloadHistory | null = null
        let downloadTargets: Cell[] | null = null
        if (model.downloadHistory != null) {
            assert(model.downloadTargets != null)
            downloadHistory = model.downloadHistory
            downloadTargets = model.downloadTargets
            if (reload) downloadHistory = { session: makeSession(), history: [downloadHistory.history.flat()] }
        }

        let relation
        try {
            relation = await osm.getRelation(relationId)
        } catch (error) {
            if (error instanceof HttpStatusError && error.statusCode === 404) throw new ApiError(404, "Relation not found")
            if (error instanceof HttpStatusError && error.statusCode === 410) throw new ApiError(410, "Relation has been deleted")
            throw error
        }

        const tags: Tags = relation.tags ?? {}
        const version: number | null = relation.version ?? null
        const routeType = getRouteType(tags)
        if (routeType === null) throw new ApiError(400, "Relation must be a PTv2 bus/trolleybus/tram/subway/train route")

        // the relation's own stops and platforms, read from OpenStreetMap; the
        // ways read for it are kept, for waysNotLoaded
        const readWays = new Map<number, ApiWay>()
        const keepingOsm = Object.create(osm, {
            fetchElements: {
                value: async (type: ElementsType, ids: Iterable<number>) => {
                    const found = await osm.fetchElements(type, ids)
                    // the ways are those read as ways
                    for (const [id, element] of found) if (element.type === "way") readWays.set(id, element)
                    return found
                },
            },
        })
        // what was read is kept too, to place the members that are not loaded
        let readStops: MemberStop[] = []
        const memberStops = async (roadIds: Set<number>) => {
            readStops = await timed("Reading the relation's stops", () => fetchMemberStops(keepingOsm, relation, roadIds))
            return readStops
        }
        // its route ways, loaded whatever their tags
        const memberWays = new Set<number>((relation.members ?? []).filter((m: OsmMember) => m.type === "way" && !isStopRole(m.role ?? "")).map((m: OsmMember) => m.ref))
        const data = await timed("Querying relation data", () =>
            source().queryRelation(relationId, downloadHistory, downloadTargets, routeType, { version, memberStops, memberWays }),
        )

        const [startWay, stopWay] = findStartStopWays(data.ways, data.idMap, relation)
        const busStops = addUnplacedMembers(assignMembers(data.stopCollections, relation), relation)
        const unmatchedMembers = findUnmatchedMembers(busStops, relation)
        // where the members not found are, when the stops read do not say (see locateUnmatched)
        const readKeys = new Set(readStops.map(typedId))
        const places = await timed("Reading where the relation's missing members are", () =>
            fetchMemberPlaces(osm, unmatchedMembers.filter((member) => member.reason === "not_found" && !readKeys.has(member.key)).map((member) => member.key)),
        )

        return {
            fetchMerge: data.downloadHistory.history.length > 1 || reload,
            nameOrRef: nameOrRefOf(tags),
            bounds: data.bounds,
            downloadHistory: data.downloadHistory,
            downloadTriggers: data.downloadTriggers,
            tags: tags,
            startWay: startWay,
            stopWay: stopWay,
            ways: Object.fromEntries(data.ways),
            busStops,
            // the stop and platform members the route cannot use as they are
            unmatchedMembers: locateUnmatched(unmatchedMembers, readStops, places),
            // the route's ways that could not be loaded (see waysNotLoaded)
            unsupportedWays: await waysNotLoaded(osm, memberWays, data.ways, busStops, readWays),
            // the turn restrictions that hold for the route's vehicles, on the
            // loaded ways (see turnRestrictions.ts)
            restrictions: data.restrictions,
            // where the relation says the route turns round and drives back
            // (see turnPoints.ts): node ids
            turnNodes: relationTurnNodes(relation, data.ways, data.idMap),
            // lets the page warn about stale data
            overpassTimestamp: source().lastTimestamp,
            dataSource: source().name,
            // saved drafts record it, so the page can tell when the relation
            // was changed on OpenStreetMap after a draft
            relationVersion: version,
        }
    }

    // Calculates the route through the member ways:
    // { relationId, startWay, stopWay, ways: { id: way }, busStops: [collection], tags, loaded, restrictions, turnNodes, tagChanges? }
    // ways holds the members and the other pieces of their ways; busStops the
    // member stops, with the user's entry and exit choices; loaded, what was
    // loaded at all; restrictions, the turn restrictions of the member ways,
    // as query gave them; turnNodes, the nodes where the route may turn round
    // and drive back (see turnPoints.ts); tags, the relation's tags with the
    // user's changes made, and tagChanges, those changes (see tags.ts), which
    // the route carries on to the osmChange (all as calcInput.ts builds them).
    // The route breaks a turn restriction only to reach its end or a member
    // stop, and then comes with a warning. Members of the relation
    // that were not loaded are kept as they are, where they are (see
    // relationBuilder.keepHiddenMembers). Returns the route, with members and warnings. The other
    // relations of the ways it splits (cutWays.cutForUpload) are not
    // looked at here, which needs the network: check_split_relations does that.
    // signal: aborting it stops the calculation, which then fails with
    // ERROR_ROUTE_CANCELLED.
    const calc_route = async (model: CalcModel, { signal = null }: CallOptions = {}) => {
        const stopIfCancelled = () => {
            if (signal?.aborted) throw new ApiError(499, "Route calculation was cancelled", ERROR_ROUTE_CANCELLED)
        }

        const relationId = Number(model.relationId)
        const startWayId = String(model.startWay)
        const stopWayId = String(model.stopWay)
        log(`Calculating route (${relationId})`)

        const turnNodes = new Set(model.turnNodes)

        const members = new Map<string, RouteWay>()
        const given: GivenWay[] = [] // every way, in the order given
        // ways may also be a Map or a list of entries, which keep their order
        const entries = model.ways instanceof Map || Array.isArray(model.ways) ? [...model.ways] : Object.entries(model.ways)
        for (let [id, way] of entries) {
            assert(String(id) === way.id, "Way ids must match")
            if (way.length == null || way.midpoint == null) {
                const [length, midpoint] = lengthAndMidpoint(way.latLngs)
                way = { ...way, length, midpoint }
            }
            way = withTurnNodes(way, turnNodes)
            // with its length and midpoint
            // TODO(ts-migration): cast to RouteWay, not checked
            if (way.member) members.set(way.id, way as RouteWay)
            given.push(way)
        }
        assert(entries.some(([id]) => String(id) === startWayId), "Start way not in ways")
        assert(entries.some(([id]) => String(id) === stopWayId), "Stop way not in ways")
        assert(members.size > 0, "No ways are members of the relation")

        assert(
            model.busStops.every((c) => !c.platform || c.platform.member),
            "All bus platforms must be members of the relation",
        )
        assert(
            model.busStops.every((c) => !c.stop || c.stop.member),
            "All bus stops must be members of the relation",
        )
        // Each has a platform or a stop position: the page gives those on the
        // route (see calcInput.ts).
        const busStops = model.busStops.map((c): RouteStop => {
            if (c.platform) return { ...c, platform: c.platform }
            if (c.stop) return { ...c, platform: c.platform, stop: c.stop }
            throw new AssertionError("A stop collection has neither a platform nor a stop position")
        })
        // A stop or platform on the route alone (a collection of its own,
        // see stops.addUnplacedMembers) and in a pair as well: the pair stands
        // for it, so that it is listed once, with the other half the user
        // chose. Left out here, before everything else, so that the search,
        // the route, its warnings and its members all go by the same stops.
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const inPairs = new Set(model.busStops.filter((c) => c.platform && c.stop).flatMap((c) => [typedId(c.platform!), typedId(c.stop!)]))
        const collections = busStops.filter((c) => (c.platform && c.stop) || !inPairs.has(typedId(c.platform ?? c.stop)))

        const restrictions = model.restrictions

        const relation = await osm.getRelation(relationId)
        const relationMembers = getRelationMembers(relation)
        const tagChanges = effectiveTagChanges(relation.tags ?? {}, model.tagChanges ?? {})

        // The members that were not loaded, as a stop or as a way to drive
        // on: hidden. Loaded and taken off the route is not hidden.
        const loadedStops = new Set(model.loaded.stops)
        const loadedWays = new Set(model.loaded.ways)
        const isHidden = (member: RelationMember): boolean => !loadedStops.has(typedId(member)) && !(member.type === "way" && loadedWays.has(String(member.id)))
        // The members the user removed or replaced leave the relation; the
        // rest go by what was loaded.
        const fixes = new Map(Object.entries(model.memberFixes ?? {}))
        const keptMembers = relationMembers.filter((member) => !fixes.has(typedId(member)))
        const hiddenMembers = keptMembers.filter(isHidden)
        const shownMembers = keptMembers.filter((member) => !isHidden(member))

        stopIfCancelled()

        let found: FoundRoute
        try {
            found = await timed("Searching for the route", async () => routeSearch({ ways: members, startWayId, stopWayId, collections, restrictions }, signal))
        } catch (error) {
            stopIfCancelled()
            throw error
        }
        stopIfCancelled()

        // the page gives the relation's tags; the tag changes, members and
        // warnings are added below
        const route: BuiltRoute & Pick<CalcRoute, "unreachedStops"> = finalizeRoute(found, members, collections, model.tags, model.newNodes)
        if (Object.keys(tagChanges).length > 0) route.tagChanges = tagChanges
        if (model.newNodes?.length) route.newNodes = model.newNodes

        // the relation's stops that the route does not reach, in the relation's order
        const reachedKeys = new Set(route.busStops.flatMap((c) => [c.platform, c.stop]).flatMap((element) => (element ? [typedId(element)] : [])))
        const listedAt = new Map<string, number>()
        for (const [index, member] of relationMembers.entries()) if (!listedAt.has(typedId(member))) listedAt.set(typedId(member), index)
        const placeOf = (c: Collection): number => Math.min(...[c.platform, c.stop].flatMap((element) => (element ? [listedAt.get(typedId(element)) ?? Infinity] : [])))
        route.unreachedStops = collections
            .filter((c) => [c.platform, c.stop].some((element) => element?.member) && ![c.platform, c.stop].some((element) => element && reachedKeys.has(typedId(element))))
            .sort((a, b) => placeOf(a) - placeOf(b))

        // The leftover pieces, in the order given: every way that is not
        // selected; and the selected pieces the path does not
        // drive of a way the path is on. The cut needs every piece of a way it
        // cuts, as it joins the ones the route does not drive into the
        // uploaded pieces (see cutWays.ts). Nothing else: no selected whole
        // way, no selected piece of a way the path does not touch.
        const onPath = new Set(route.ways.map((routeWay) => routeWay.way.id))
        const pathWays = new Set(route.ways.map((routeWay) => splitElementId(routeWay.way.id).id))
        route.extraWaysToUpdate = given.filter((way) => {
            if (!way.member) return true
            if (onPath.has(way.id)) return false
            const parts = splitElementId(way.id)
            return parts.extraNum !== null && pathWays.has(parts.id)
        })
        // the hidden members take no part in the rules for the others
        const withMembers = Object.assign(route, {
            members: keepHiddenMembers(buildMembers(route, shownMembers, { firstWayStopIds: stopsOnFirstWay(found), collections }), keptMembers, isHidden),
        })
        const warnings = checkForIssues(
            withMembers,
            members,
            stopWayId,
            collections,
            relationMembers,
            hiddenMembers,
            {
                restrictions,
                broken: found.brokenRestrictions ?? [],
                doubledBack: found.doubledBack ?? [],
                stopped: found.stopped === true,
            },
            memberProblems(withMembers, collections, relationMembers, keptMembers, isHidden, model.loaded.platforms),
        )
        const calculated: CalcRoute = Object.assign(withMembers, { warnings })
        return calculated
    }

    // Warnings about the other relations of the ways a calculated route splits,
    // which this editor would leave as they are (see parentRelations.ts):
    // { relationId, route } -> { warnings }, none when it splits no way. These
    // relations are downloaded, one way at a time, and kept for a minute; the
    // change asks for the same.
    const check_split_relations = async (model: { relationId: number | string | null; route: CalcRoute }) => {
        const relationId = Number(model.relationId)
        const wayIds = [...cutForUpload(model.route).splitWays].sort((a, b) => a - b)
        if (wayIds.length === 0) return { warnings: [] }
        const parents = await timed("Querying relations of split ways", () => source().queryParents(wayIds))
        return { warnings: checkSplitRelations(splitRelationProblems(relationId, model.route, parents)) }
    }

    // The change as an osmChange (.osc) document: { relationId, route, relationVersion? }
    // The relation gets the route's members and its tagChanges, and keeps its other tags.
    // relationVersion: the version that query gave when the relation was
    // loaded. The change is refused when the relation has another one by now.
    const download_osm_change = async (model: { relationId: number | string; route: CalcRoute; relationVersion?: number | string | null }) => {
        const relationId = Number(model.relationId)
        log(`Downloading OSM change (${relationId})`)
        return timed("Building OSM change", () => buildOsmChange(relationId, model.route, false, source(), osm, model.relationVersion))
    }

    // What the change does, for the review: { relationId, route, relationVersion? } -> a ChangeSummary
    // (see relationBuilder.ts). It is built as the upload builds it, so it fails as the upload
    // does, when OpenStreetMap has another version.
    const review_osm_change = async (model: { relationId: number | string; route: CalcRoute; relationVersion?: number | string | null }) => {
        const relationId = Number(model.relationId)
        log(`Reviewing OSM change (${relationId})`)
        return (await timed("Building OSM change", () => buildOsmChangeWithSummary(relationId, model.route, false, source(), osm, model.relationVersion))).summary
    }

    // What the signed-in user wrote in the comment and the source of their latest changesets on
    // OpenStreetMap, to offer again: { accessToken } -> { comments, sources }, newest first, each
    // text once. Nothing is written.
    const recent_changeset_texts = async (model: { accessToken?: string | null }) => {
        if (!model.accessToken) throw new ApiError(401, "You need to sign in with OpenStreetMap to see your changesets")
        const userOsm = new OpenStreetMap(request, { accessToken: model.accessToken })
        let user
        try {
            user = await userOsm.getAuthorizedUser()
        } catch (error) {
            if (error instanceof HttpStatusError && (error.statusCode === 401 || error.statusCode === 403))
                throw new ApiError(401, "Your OpenStreetMap sign-in is no longer valid. Sign in again.")
            throw error
        }
        const tags = await new OpenStreetMap(request).getUserChangesetTags(Number(user.id))
        return { comments: distinctTexts(tags.map((tag) => tag["comment"])), sources: distinctTexts(tags.map((tag) => tag["source"])) }
    }

    // Uploads the change to OpenStreetMap: { relationId, route, tags, accessToken, relationVersion? }
    // -> { ok, error_code, error_message, changeset_id, changeset_left_open?, uncertain? }
    // (see OpenStreetMap.uploadOsmChange). The caches are emptied afterwards.
    const upload_osm = async (model: {
        relationId: number | string
        route: CalcRoute
        tags: Tags
        accessToken?: string | null
        relationVersion?: number | string | null
        // what the user wrote for the changeset: a comment (else one is made from the
        // relation's name), the source, whether a review is asked for, and the
        // aerial imagery the changes were made over
        changeset?: { comment?: string; source?: string; reviewRequested?: boolean; imageryUsed?: string[] }
    }) => {
        const relationId = Number(model.relationId)
        if (!model.accessToken) throw new ApiError(401, "You need to sign in with OpenStreetMap to upload")
        log(`Uploading OSM change (${relationId})`)

        // The relation and the ways are read again, not taken from the cache:
        // one changed in the last minute would pass the version check here and
        // only be refused by OpenStreetMap, after a changeset has been opened.
        const freshOsm = new OpenStreetMap(request)
        const osmChange = await timed("Building OSM change", () => buildOsmChange(relationId, model.route, true, source(), freshOsm, model.relationVersion))

        const userOsm = new OpenStreetMap(request, { accessToken: model.accessToken })
        let user
        try {
            user = await userOsm.getAuthorizedUser()
        } catch (error) {
            if (error instanceof HttpStatusError && (error.statusCode === 401 || error.statusCode === 403))
                throw new ApiError(401, "Your OpenStreetMap sign-in is no longer valid. Sign in again.")
            throw error
        }

        let result
        try {
            result = await userOsm.uploadOsmChange(osmChange, {
                changesets_count: user.changesets.count + 1,
                comment: model.changeset?.comment?.trim() || makeComment(relationId, model.tags),
                source: model.changeset?.source?.trim() || null,
                review_requested: model.changeset?.reviewRequested ? "yes" : null,
                // a tag holds 255 characters at most
                imagery_used: model.changeset?.imageryUsed?.join(";").slice(0, 255) || null,
                created_by: CREATED_BY,
                host: settings.website,
            })
        } finally {
            // What was read before may have been changed by this upload (or
            // may be why it failed): the next load and upload read it again.
            clearCaches()
        }
        if (result.ok) log(`Changeset upload success: #${result.changeset_id}`)
        else if (result.uncertain) log(`Changeset upload unconfirmed: #${result.changeset_id}`)
        else log(`Changeset upload failure: ${result.error_code}`)
        if (result.changeset_left_open) log(`Changeset #${result.changeset_id} could not be closed`)
        return result
    }

    const methods = { configure, routes_in_view, query, calc_route, check_split_relations, download_osm_change, review_osm_change, recent_changeset_texts, upload_osm }
    type Methods = typeof methods
    // What each method takes and gives. The methods by name, as one type for
    // every name, so that a method and its model go together in call().
    type Models = { [M in keyof Methods]: Parameters<Methods[M]>[0] }
    type Results = { [M in keyof Methods]: ReturnType<Methods[M]> }
    const byName: { [M in keyof Methods]: (model: Models[M], options?: CallOptions) => Results[M] } = methods

    // options: { signal } for calc_route
    const call = <M extends keyof Methods>(method: M, model: Models[M], options?: CallOptions): Results[M] => {
        if (!Object.hasOwn(methods, method)) throw new Error(`Unknown method: ${method}`)
        return byName[method](model, options)
    }

    // Like call(), but never throws:
    // -> { ok: true, result } or { ok: false, error: { status, detail, code? } }
    const dispatch = async <M extends keyof Methods>(
        method: M,
        model: Models[M],
        options?: CallOptions,
    ): Promise<{ ok: true; result: Awaited<Results[M]>; error?: undefined } | { ok: false; error: ErrorDescription; result?: undefined }> => {
        try {
            return { ok: true, result: await call(method, model, options) }
        } catch (error) {
            if (!(error instanceof ApiError || error instanceof HttpStatusError || error instanceof NetworkError)) console.error(error)
            return { ok: false, error: describeError(error) }
        }
    }

    return { call, dispatch, clearCaches, source }
}

export type Engine = ReturnType<typeof createEngine>
export type MethodName = Parameters<Engine["call"]>[0]
// stands for an engine in the types below
declare const anEngine: Engine
// What an engine method takes and what it gives.
export type MethodModel<M extends MethodName> = Parameters<typeof anEngine.call<M>>[1]
export type MethodResult<M extends MethodName> = Awaited<ReturnType<typeof anEngine.call<M>>>
