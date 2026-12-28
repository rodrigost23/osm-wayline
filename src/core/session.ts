// The editing session: the relation that is open, the map data loaded for it,
// what the user changed, and the route calculated from that. One object holds
// all of it. The page's modules read it and listen for its events; none of
// them keeps a part of it. No DOM.
//
// Events (session.on(event, listener)):
//
//   load     a result of the engine's query was taken in
//            { data, draft, merge, rebase, endpointsMoved }
//              data: the result; draft: the draft restored with it, or null;
//              merge: the user's choices were kept (more map, or a refresh),
//              as opposed to a relation loaded as it is on OpenStreetMap or
//              from a draft; endpointsMoved: the start or the end changed
//   clear    the relation was closed
//   edit     a change by the user was applied, undone or redone
//            { changes }   as returned by resolveEntry (history.ts); when
//              changes.pairs is not empty, the stops were made anew, and
//              what was known of them by index no longer holds
//   route    the calculated route changed
//            { route, error, pending }   route is null when there is none;
//            error is set when the calculation failed; pending says that the
//            route was dropped because something changed, and a new one is
//            being calculated
//   history  what can be undone or redone changed
//
// Answers that come late. Calculating a route and downloading map take time,
// and by the time the answer arrives the session may have moved on. Two
// counters say whether it has:
//
//   revision  goes up with every change to what the route is calculated from.
//             A route is only accepted for the revision it was asked for, and
//             every change drops the route there is: while the session has a
//             route, it is the route of what is on the screen.
//   epoch     goes up when a relation is opened or closed. Map data is only
//             taken in during the epoch it was asked for.
import { buildCalcInput } from "../engine/calcInput.ts"
import { baseWayId } from "../engine/elementId.ts"
import { splitsWays } from "../engine/relationBuilder.ts"
import { applyTagChanges, effectiveTagChanges, nameOrRefOf } from "../engine/tags.ts"
import type { NewNode } from "../engine/newNodes.ts"
import type { UnmatchedMember } from "../engine/stops.ts"
import type { TurnRestriction } from "../engine/turnRestrictions.ts"
import type { NewDraft } from "./drafts.ts"
import { memberFixesOf } from "./drafts.ts"
import type { Direction, HistoryEntry, MemberFixes, ResolvedEntry, SavedHistory } from "./history.ts"
import { createHistory, isEmptyEntry, resolveEntry } from "./history.ts"
import { newNodesOf } from "./newStops.ts"
import type { Pairs, StopCollection } from "./stops.ts"
import { applyPairs, entryExitChoices, newNodeKey, pairsOf, pinnedPlatforms, setEntryExitChoices, setStopMembers, stopMemberKeys } from "./stops.ts"
import type { WayPiece, Ways } from "./wayPieces.ts"
import { carryOverMembership, findPiece, piecesForDraft, piecesFromDraft } from "./wayPieces.ts"

// The engine's answers are not typed yet: these name the parts the session
// reads or sets, and leave the others open.

// A warning about a route (see engine/issues.js).
// TODO(ts-migration): typed as any, not checked
export type Warning = { severity: number; [part: string]: any }

// A route as calc_route gives it (see engine/engine.ts). Its line, ways,
// stops and members are named, but not typed until the engine is.
export type Route = {
    warnings: Warning[]
    relationCheck?: "pending" | "done" | "failed"
    relationCheckError?: CallError
    // TODO(ts-migration): typed as any, not checked
    latLngs?: any
    // TODO(ts-migration): typed as any, not checked
    ways?: any
    // TODO(ts-migration): typed as any, not checked
    busStops?: any
    // TODO(ts-migration): typed as any, not checked
    members?: any
    tagChanges?: Record<string, string | null>
    // TODO(ts-migration): typed as any, not checked
    [part: string]: any
}

// A map cell, as the engine gives and takes them (see engine/overpass.ts).
export type Cell = unknown

// Which map cells were downloaded: the cells of each query, in one session of
// the map server's (see engine/overpass.ts).
export type DownloadHistory = { session: string; history: Cell[][] }

// A result of the engine's query (see engine/engine.ts).
export type QueryResult = {
    relationVersion?: number | null
    fetchMerge?: boolean
    nameOrRef?: string | null
    tags: Record<string, string>
    ways: Ways
    startWay?: WayPiece | null | undefined
    stopWay?: WayPiece | null | undefined
    busStops: StopCollection[]
    restrictions?: TurnRestriction[] | null
    turnNodes?: unknown
    downloadHistory: DownloadHistory | null
    // the map cells to download when a way is added to the route, by way ID
    downloadTriggers: Record<string, Cell[]> | null
    // the members of the relation with a stop or platform role that the
    // route cannot use as they are (see engine/stops.ts)
    unmatchedMembers?: UnmatchedMember[] | null | undefined
    // TODO(ts-migration): typed as any, not checked
    [part: string]: any
}

// What a failed engine call rejects with: an ApiError (see engineClient.ts),
// or another error, as when the worker could not be started.
export type CallError = Error & { code?: string | null }

// Runs an engine method (see engineClient.ts). What it gives is not typed yet.
// TODO(ts-migration): typed as any, not checked
export type EngineCall = (method: string, model: object, options?: { signal?: AbortSignal | null }) => Promise<any>

// The session's events and what each listener is given (see above).
export type SessionEvents = {
    load: { data: QueryResult; draft: NewDraft | null; merge: boolean; rebase: boolean; endpointsMoved: boolean }
    clear: Record<string, never>
    edit: { changes: ResolvedEntry }
    route: { route: Route | null; error: CallError | null; pending: boolean }
    history: Record<string, never>
}

type Listener<E extends keyof SessionEvents> = (detail: SessionEvents[E]) => void

// The parts of the session that a loaded relation always has: they are set
// together when a relation is loaded, and are all null when none is (see
// loaded()). The start and the end of the route, the route and the relation's
// ID are not among them: each can be missing while a relation is loaded.
export type Loaded = {
    // the relation's tags as they are on OpenStreetMap
    relationTags: Record<string, string>
    // the same, with the user's changes made
    tags: Record<string, string>
    ways: Ways
    stops: StopCollection[]
    // the stops as the engine paired them, without the user's pairs
    baseStops: StopCollection[]
}

// The turn-round points of a query result or a draft, or null where it has none.
const turnNodesOf = (list: unknown): number[] | null => (Array.isArray(list) ? list.filter(Number.isSafeInteger) : null)

// The changes to the tags in a draft, or none where they cannot be read.
const tagChangesOf = (changes: unknown): [string, string | null][] =>
    typeof changes === "object" && changes !== null && !Array.isArray(changes)
        ? Object.entries(changes).filter(([, value]) => value === null || typeof value === "string")
        : []

// What a draft keeps of the entry and exit choices: nothing when there are
// none, so that a draft without them is as it was before they were added.
const entryExitDraft = (stops: StopCollection[] | null) => {
    const choices = entryExitChoices(stops)
    return Object.keys(choices).length > 0 ? { entryExit: choices } : {}
}

export const createSession = () => {
    // TODO(ts-migration): typed as any, not checked
    const listeners = new Map<keyof SessionEvents, Set<Listener<any>>>()

    // clear and history come with nothing to tell
    // TODO(ts-migration): cast to SessionEvents[E], not checked
    const emit = <E extends keyof SessionEvents>(event: E, detail = {} as SessionEvents[E]) => {
        for (const listener of [...(listeners.get(event) ?? [])]) listener(detail)
    }

    // the relation
    let relationId: number | null = null
    let relationTags: Record<string, string> | null = null // as on OpenStreetMap, by the last result
    let tagChanges = new Map<string, string | null>() // the user's changes to them: key -> value, or null for a tag taken off
    let tags: Record<string, string> | null = null // the first with the second made
    let nameOrRef = ""
    let baseVersion: number | null = null // the relation version the changes started from
    let edited = false

    // the map data, with the user's choices: `member` on ways and stops
    let ways: Ways | null = null // { id: way }
    let stops: StopCollection[] | null = null // [collection], see stops.ts
    // The stops as the engine paired them, by the last result, and the
    // user's pairs (see stops.ts): `stops` is the first with the second laid
    // over it.
    let baseStops: StopCollection[] | null = null
    let pairs = new Map<string, string | null>()
    // the stops the user added, by id, among them those no pair says there are
    // (undone, or unpaired), which redo may bring back
    let newNodes = new Map<number, NewNode>()
    // those that are among the stops
    const pairedNodes = () => [...newNodes.values()].filter((node) => [...pairs.values()].includes(newNodeKey(node)) || Boolean(pairs.get(newNodeKey(node))))
    let startWay: WayPiece | null = null
    let stopWay: WayPiece | null = null
    // the turn restrictions on the loaded ways (see engine/turnRestrictions.ts)
    let restrictions: TurnRestriction[] = []
    // The turn-round points: the nodes where the route may turn round and
    // drive back the way it came (see engine/turnPoints.ts). A choice of the
    // user's, as `member` is: those the relation says, with what the user
    // changed.
    let turnNodes = new Set<number>()
    let relationTurnNodes: number[] = [] // those the relation says, by the last result

    // The members of the relation with a stop or platform role that the
    // route cannot use as they are, by the last result, and the user's fixes
    // of them: typed id of the member -> typed id of the element that takes
    // its place, or null for a member taken out (see history.ts).
    let unmatchedMembers: UnmatchedMember[] = []
    let memberFixes = new Map<string, string | null>()

    // which map cells were downloaded, and which to download when a way is added
    let downloadHistory: DownloadHistory | null = null
    let downloadTriggers: QueryResult["downloadTriggers"] = null

    // the route calculated from the above
    let route: Route | null = null

    let revision = 0
    let epoch = 0

    const history = createHistory({ onChange: () => emit("history") })

    const currentTagChanges = () => effectiveTagChanges(relationTags ?? {}, Object.fromEntries(tagChanges))
    // called once a relation's tags are loaded, with those tags
    const updateTags = (loadedTags: Record<string, string>) => {
        tags = applyTagChanges(loadedTags, currentTagChanges())
    }
    // There are changes only to the tags of a loaded relation.
    const currentName = () => {
        const changes = currentTagChanges()
        if (!Object.hasOwn(changes, "name") && !Object.hasOwn(changes, "ref")) return nameOrRef
        if (tags === null) throw new Error("The name of the relation is changed, but no relation is loaded")
        return nameOrRefOf(tags)
    }

    // What the route was calculated from has changed: the route goes. Called
    // before the change itself is announced.
    const dropRoute = (pending: boolean) => {
        route = null
        emit("route", { route: null, error: null, pending })
    }

    const apply = (entry: HistoryEntry, direction: Direction): ResolvedEntry | null => {
        if (!ways || !stops) return null

        for (const node of entry.newNodes ?? []) newNodes.set(node.id, node)

        const changes = resolveEntry(entry, direction, {
            ways,
            stops,
            startWay,
            stopWay,
            turnNodes: [...turnNodes],
            tagChanges: Object.fromEntries(tagChanges),
            pairs: Object.fromEntries(pairs),
            baseStops,
            newNodes: [...newNodes.values()],
            memberFixes: Object.fromEntries(memberFixes),
            unmatchedMembers,
        })

        if (changes.start) startWay = changes.start
        if (changes.stop) stopWay = changes.stop

        // the pairs, and the stops made anew for them, which hold the collections the changes below are to
        for (const [platform, change] of changes.pairs ?? []) {
            if (change) pairs.set(platform, change.stop)
            else pairs.delete(platform)
        }
        if (changes.rebuiltStops) stops = changes.rebuiltStops

        for (const [collection, member] of changes.stops) {
            if (collection.platform) collection.platform.member = member
            if (collection.stop) collection.stop.member = member
        }

        for (const [collection, choice] of changes.entryExit ?? []) {
            if (choice === null) delete collection.entryExit
            else collection.entryExit = choice
        }

        for (const [id, member] of changes.ways) {
            const way = ways[id]
            if (!way) throw new Error(`Way ${id} is changed but not loaded`)
            way.member = member
        }

        for (const [node, turn] of changes.turnNodes ?? []) {
            if (turn) turnNodes.add(node)
            else turnNodes.delete(node)
        }

        for (const [key, change] of changes.tags ?? []) {
            if (change) tagChanges.set(key, change.value)
            else tagChanges.delete(key)
        }
        if (changes.tags?.length) {
            if (relationTags === null) throw new Error("The tags are changed, but no relation is loaded")
            updateTags(relationTags)
        }

        for (const [key, change] of changes.memberFixes ?? []) {
            if (change) memberFixes.set(key, change.to)
            else memberFixes.delete(key)
        }

        edited = true
        revision++
        dropRoute(true)
        emit("edit", { changes })
        return changes
    }

    return {
        // Returns a function that removes the listener again.
        on<E extends keyof SessionEvents>(event: E, listener: Listener<E>): () => void {
            let eventListeners = listeners.get(event)
            if (!eventListeners) listeners.set(event, (eventListeners = new Set()))
            eventListeners.add(listener)
            return () => eventListeners.delete(listener)
        },

        get relationId() {
            return relationId
        },
        // The parts of the loaded relation, or null when no relation is
        // loaded. They are read as they are now: a change can replace them.
        loaded(): Loaded | null {
            if (relationTags === null || tags === null || ways === null || stops === null || baseStops === null) return null
            return { relationTags, tags, ways, stops, baseStops }
        },
        // the relation's tags, with the user's changes made
        get tags() {
            return tags
        },
        // the relation's tags as they are on OpenStreetMap
        get relationTags() {
            return relationTags
        },
        // what the user changed in them: { key: value, or null for a tag taken off }
        get tagChanges() {
            return currentTagChanges()
        },
        get nameOrRef() {
            return currentName()
        },
        get baseVersion() {
            return baseVersion
        },
        get edited() {
            return edited
        },
        get ways() {
            return ways
        },
        get stops() {
            return stops
        },
        // the stops as the engine paired them, without the user's pairs
        get baseStops() {
            return baseStops
        },
        // the user's pairs: { platform key: stop position key, or null for a
        // platform alone } (see stops.ts)
        get pairs(): Pairs {
            return Object.fromEntries(pairs)
        },
        // the stops the user added (see newStops.ts)
        get newNodes(): NewNode[] {
            return [...newNodes.values()]
        },
        // the members of the relation that the route cannot use as they are,
        // by the last result (see engine/stops.ts)
        get unmatchedMembers(): UnmatchedMember[] {
            return unmatchedMembers
        },
        // the user's fixes of them: { typed id of the member: typed id of the
        // element that takes its place, or null for a member taken out }
        get memberFixes(): MemberFixes {
            return Object.fromEntries(memberFixes)
        },
        get startWay() {
            return startWay
        },
        get stopWay() {
            return stopWay
        },
        // the turn-round points: [node id]
        get turnNodes() {
            return [...turnNodes]
        },
        get downloadHistory() {
            return downloadHistory
        },
        get downloadTriggers() {
            return downloadTriggers
        },
        get route() {
            return route
        },
        get revision() {
            return revision
        },
        get epoch() {
            return epoch
        },

        // The relation that is being loaded. Its data follows with load().
        open(id: number) {
            epoch++
            relationId = id
        },

        // Takes in a result of the engine's query.
        //
        // With a draft (see drafts.ts), the user's choices saved in it replace
        // those in data. Without one, a result that adds to what is loaded
        // (data.fetchMerge: more map, or the same map downloaded again) keeps
        // the choices made so far, and any other result is the relation as it
        // is on OpenStreetMap. Choices are carried over by position, as the
        // ways may be cut into other pieces than before (see wayPieces.ts).
        //
        // The changes are an edit of one version of the relation, and an
        // upload is refused when OpenStreetMap has another (see baseVersion).
        // More map does not move that version on. rebase: true does: for a
        // refresh that the user asked for, to carry on from the relation as
        // it is now.
        load(data: QueryResult, draft: NewDraft | null = null, { rebase = false }: { rebase?: boolean } = {}) {
            const merge = Boolean(data.fetchMerge) && !draft

            if (draft) {
                edited = true
                baseVersion = draft.relationVersion ?? null
                history.load(draft.history)
            } else if (!edited || rebase) baseVersion = data.relationVersion ?? null

            // loaded as on OpenStreetMap: nothing to undo
            if (!draft && !merge) history.clear()

            nameOrRef = data.nameOrRef ?? ""

            // The tags are those on OpenStreetMap now, with the user's
            // changes: a tag the user did not touch follows OpenStreetMap.
            relationTags = data.tags
            if (draft) tagChanges = new Map(tagChangesOf(draft.tagChanges))
            else if (!merge) tagChanges = new Map()
            updateTags(data.tags)

            // The start and the end of the route. One whose piece is gone
            // moves to the new piece covering most of it, and when there is
            // none (the way was deleted on OpenStreetMap), to where the
            // relation starts or ends there.
            const loaded = (way: WayPiece | null | undefined) => (way ? (data.ways[way.id] ?? way) : null)
            const before = [startWay?.id, stopWay?.id]
            if (draft) {
                const savedPiece = (id: string | null | undefined) => (id ? findPiece({ id, nodes: draft.nodes?.[id] }, data.ways) : null)
                startWay = savedPiece(draft.startWay) ?? loaded(data.startWay)
                stopWay = savedPiece(draft.stopWay) ?? loaded(data.stopWay)
            } else if (merge) {
                const carried = (way: WayPiece | null) => (way ? (data.ways[way.id] ?? findPiece(way, data.ways)) : null)
                startWay = carried(startWay) ?? loaded(data.startWay)
                stopWay = carried(stopWay) ?? loaded(data.stopWay)
            } else {
                startWay = loaded(data.startWay)
                stopWay = loaded(data.stopWay)
            }
            const endpointsMoved = !merge || before[0] !== startWay?.id || before[1] !== stopWay?.id

            // the ways
            if (draft || merge) {
                const previous = draft ? piecesFromDraft(draft) : Object.values(ways ?? {})
                ways = data.ways
                carryOverMembership(previous, ways)
            } else ways = data.ways

            // the first and the last way are on the route, whatever was carried over
            for (const way of [startWay, stopWay]) if (way) way.member = true

            // The stops. In the result, platforms that are served from the
            // same stop position share the one object for it. Here every
            // collection gets elements of its own, as each is on the route or
            // not by itself: `member` is set on its elements. The user's pairs
            // are laid over the engine's: a relation loaded as it is on
            // OpenStreetMap has none. A platform paired by hand decides alone
            // whether its pair is on the route (see setStopMembers).
            const members = draft ? draft.stops : merge ? stopMemberKeys(stops) : null
            // the user's entry and exit choices, kept in the same way
            const choices = draft ? draft.entryExit : merge ? entryExitChoices(stops) : null
            if (draft) pairs = new Map(Object.entries(pairsOf(draft.pairs)))
            else if (!merge) pairs = new Map()
            if (draft) newNodes = new Map(newNodesOf(draft.newNodes).map((node) => [node.id, node]))
            else if (!merge) newNodes = new Map()
            baseStops = data.busStops
            stops = applyPairs(baseStops, Object.fromEntries(pairs), [...newNodes.values()])
            const pinned = pinnedPlatforms(stops, Object.fromEntries(pairs))
            if (members) setStopMembers(stops, members, pinned)
            if (choices) setEntryExitChoices(stops, choices, members ?? [], pinned)

            // map data, as the ways are: every result has all of them
            restrictions = data.restrictions ?? []

            // The turn-round points: the saved ones, the ones there are, or
            // those the relation says. A draft has them only where they are
            // not what the relation says (see toDraft).
            relationTurnNodes = turnNodesOf(data.turnNodes) ?? []
            if (draft) turnNodes = new Set(turnNodesOf(draft.turnNodes) ?? relationTurnNodes)
            else if (!merge) turnNodes = new Set(relationTurnNodes)

            // The members the route cannot use, as the result says, and the
            // user's fixes of them: kept from the draft, or through more map,
            // for each member that the result still names. A member that
            // more map stands for now needs no fix.
            const namedBefore = new Set(unmatchedMembers.map((member) => member.key))
            unmatchedMembers = Array.isArray(data.unmatchedMembers) ? data.unmatchedMembers : []
            const fixes = draft ? Object.entries(memberFixesOf(draft.memberFixes)) : merge ? [...memberFixes] : []
            const named = new Set(unmatchedMembers.map((member) => member.key))
            // The removal of a member that is no stop or way (an "other member" of
            // the relation) was never named, and stays.
            const inResult = new Set([
                ...(data.busStops ?? []).flatMap((c) => [c.platform, c.stop]).flatMap((element) => (element ? [`${element.type}/${element.id}`] : [])),
                ...Object.keys(data.ways).map((id) => `way/${baseWayId(id)}`),
            ])
            const isOther = (key: string): boolean => !inResult.has(key) && !(merge && namedBefore.has(key))
            memberFixes = new Map(fixes.filter(([key, to]) => named.has(key) || (to === null && isOther(key))))

            downloadHistory = data.downloadHistory
            downloadTriggers = data.downloadTriggers

            revision++
            dropRoute(true)
            emit("load", { data, draft, merge, rebase, endpointsMoved })
        },

        // Closes the relation.
        clear() {
            relationId = null
            relationTags = null
            tagChanges = new Map()
            tags = null
            nameOrRef = ""
            baseVersion = null
            edited = false
            ways = null
            stops = null
            baseStops = null
            pairs = new Map()
            newNodes = new Map()
            startWay = null
            stopWay = null
            restrictions = []
            turnNodes = new Set()
            relationTurnNodes = []
            unmatchedMembers = []
            memberFixes = new Map()
            downloadHistory = null
            downloadTriggers = null
            history.clear()

            epoch++
            revision++
            dropRoute(false)
            emit("clear")
        },

        // A new change by the user (an entry from history.ts). Returns what
        // changed (see resolveEntry), or null when nothing was done.
        commit(entry: HistoryEntry) {
            if (isEmptyEntry(entry)) return null
            history.push(this.imageryShown === null ? entry : { ...entry, imagery: this.imageryShown })
            return apply(entry, "redo")
        },

        // The name of the aerial imagery on the map, which the page keeps here: null for none.
        // TODO(ts-migration): cast to string | null, not checked
        imageryShown: null as string | null,
        get imageryUsed() {
            return history.imageryUsed
        },

        undo() {
            const entry = history.undo()
            return entry ? apply(entry, "undo") : null
        },

        redo() {
            const entry = history.redo()
            return entry ? apply(entry, "redo") : null
        },

        // What can be undone and redone: the labels of the changes, or null.
        get undoLabel() {
            return history.undoLabel
        },
        get redoLabel() {
            return history.redoLabel
        },
        // the labels of the changes made, the oldest first (a draft may have come without them)
        get changeLabels() {
            return history.undoLabels
        },
        // how many changes there are to undo (a draft may have come without them)
        get undoCount() {
            return history.undoCount
        },

        // What calc_route needs to calculate the route as it is now, or null
        // when there is nothing to calculate from.
        calcInput() {
            if (!startWay || !stopWay || !ways || !stops) return null
            return buildCalcInput({ relationId, ways, busStops: stops, startWay: startWay.id, stopWay: stopWay.id, tags, restrictions, turnNodes: [...turnNodes], tagChanges: currentTagChanges(), memberFixes: Object.fromEntries(memberFixes), newNodes: pairedNodes() })
        },

        // The result of a calculation asked for at the given revision: the
        // route, nothing, or an error. Returns false, and changes nothing,
        // when the session has changed since.
        //
        // A route that splits ways gets relationCheck "pending" until
        // setRelationCheck: its warnings are not complete before.
        setRoute(forRevision: number, newRoute: Route | null, error: CallError | null = null): boolean {
            if (forRevision !== revision) return false
            route = newRoute
            if (route && splitsWays(route)) route.relationCheck = "pending"
            emit("route", { route, error, pending: false })
            return true
        },

        // The result of checking the other relations of the ways the route
        // splits: their warnings, or an error. The route gets relationCheck
        // "done", with the warnings added, or "failed", with relationCheckError.
        // Returns false, and changes nothing, when it is not for the route
        // there is now.
        // warnings: given when there is no error
        setRelationCheck(forRevision: number, warnings: Warning[] | null, error: CallError | null = null): boolean {
            if (forRevision !== revision || route?.relationCheck !== "pending") return false
            if (error) {
                route.relationCheck = "failed"
                route.relationCheckError = error
            } else {
                route.relationCheck = "done"
                // TODO(ts-migration): cast to Warning[], not checked
                route.warnings = [...route.warnings, ...(warnings as Warning[])].sort((a, b) => b.severity - a.severity)
            }
            emit("route", { route, error: null, pending: false })
            return true
        },

        // What a draft keeps: the user's choices, not the map data. null when
        // there is nothing to keep. history: what can be undone, which a
        // draft can also do without.
        toDraft(): { draft: NewDraft; history: SavedHistory } | null {
            if (!edited || relationId === null || !ways) return null

            // The turn-round points, when the user changed them: without a
            // change, a draft is as it was before they were added, and gets
            // those the relation says when it is restored.
            const unchanged = turnNodes.size === new Set(relationTurnNodes).size && relationTurnNodes.every((node) => turnNodes.has(node))

            const changes = currentTagChanges()

            return {
                draft: {
                    relationId: relationId,
                    nameOrRef: currentName(),
                    relationVersion: baseVersion,
                    downloadHistory: downloadHistory,
                    ...piecesForDraft(ways, [startWay?.id, stopWay?.id]),
                    stops: stopMemberKeys(stops),
                    ...entryExitDraft(stops),
                    ...(unchanged ? {} : { turnNodes: [...turnNodes] }),
                    ...(Object.keys(changes).length > 0 ? { tagChanges: changes } : {}),
                    // likewise the pairs
                    ...(pairs.size > 0 ? { pairs: Object.fromEntries(pairs) } : {}),
                    // all of them: an undo can pair one again
                    ...(newNodes.size > 0 ? { newNodes: [...newNodes.values()] } : {}),
                    // and the fixes of the relation's members
                    ...(memberFixes.size > 0 ? { memberFixes: Object.fromEntries(memberFixes) } : {}),
                    startWay: startWay?.id ?? null,
                    stopWay: stopWay?.id ?? null,
                },
                history: history.save(),
            }
        },
    }
}

export type Session = ReturnType<typeof createSession>
