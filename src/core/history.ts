// Undo and redo for the editor: a stack of the changes the user made, and what
// each of them means for the data that is loaded now. Nothing here touches the
// page; session.ts applies the result.
//
// An entry holds, for everything the change touched, its value before and after:
//
// {
//   label: "Remove way",
//   ways: [{ id: "123_2_5", nodes: [1, 2, 3], before: true, after: false }],
//   stops: [{ key: "way,123+node,456", before: false, after: true }],   // a collection key, see stops.ts
//   entryExit: [{ key: "way,123+node,456", before: null, after: "entry_only" }],   // a stop's choice, null for none
//   start: { before: { id, nodes }, after: { id, nodes } },   // the first way of the route
//   stop: { before: { id, nodes }, after: { id, nodes } },    // the last way
//   turnNodes: [{ node: 456, before: false, after: true }],   // a turn-round point (see engine/turnPoints.ts)
//   tags: [{ key: "to", before: null, after: { value: "Harbour" } }],   // the user's change to a tag of the relation:
//                                                      // null for none (the tag is as on OpenStreetMap), and
//                                                      // { value: null } for a tag that is taken off
//   pairs: [{ platform: "way,123", before: null, after: { stop: "node,456" } }],   // a platform paired by hand
//                                                      // (see stops.ts): null for no pair (the engine's
//                                                      // pairing), and { stop: null } for a platform alone
//   memberFixes: [{ key: "node/9", before: null, after: { to: "way/123" } }],   // a member of the relation
//                                                      // that nothing loaded stands for, or whose role
//                                                      // disagrees with its tags (see engine/stops.ts):
//                                                      // null for no fix (the member is kept as it is),
//                                                      // { to: null } for a member taken out, and
//                                                      // { to: "way/123" } for one replaced by that element
// }
//
// Ways are kept with their nodes, as the pieces of a way can be cut differently
// by the time the entry is undone (see wayPieces.ts).
import { isOnWay } from "../engine/newNodes.ts"
import type { NewNode, NewPlatform, NewStopPosition } from "../engine/newNodes.ts"
import { tagValue } from "../engine/tags.ts"
import { typedId } from "../engine/stops.ts"
import type { EntryExitChoice, Pairs, StopCollection, StopElement } from "./stops.ts"
import { applyPairs, carryStopChoices, collectionKey, findCollection, findEntryExitCollections, isEntryExitChoice, isStopMember as isMember, looseElement, newNodeKey, stopKeys } from "./stops.ts"
import type { LatLng, WayPiece, Ways } from "./wayPieces.ts"
import { findPiece, findPieces, nodeLatLng } from "./wayPieces.ts"

// A piece of a way as an entry keeps it: by ID, with its nodes where they are known.
export type PieceRef = { id: string; nodes?: number[] | undefined }

type Change<T> = { before: T; after: T }

// A change to a tag: { value } for the value it is given (null to take it
// off), or null for no change (the tag is as on OpenStreetMap).
export type TagChange = { value: string | null } | null

// A change to a platform's pair: { stop } for the stop position it is paired
// with (null to stand alone), or null for no pair (the engine's pairing).
export type PairChange = { stop: string | null } | null

// A fix of a member of the relation that the route cannot use as it is: { to }
// for the element that takes its place (null to take it out), or null for no
// fix (the member is kept as it is).
export type MemberFixChange = { to: string | null } | null

// The user's fixes of the relation's members: { typed id of the member: typed
// id of the element that takes its place, or null for a member taken out }.
export type MemberFixes = Record<string, string | null>

export type HistoryEntry = {
    label: string
    ways?: (PieceRef & Change<boolean>)[]
    stops?: ({ key: string } & Change<boolean>)[]
    entryExit?: ({ key: string } & Change<EntryExitChoice | null>)[]
    start?: Change<PieceRef | null>
    stop?: Change<PieceRef | null>
    turnNodes?: ({ node: number } & Change<boolean>)[]
    tags?: ({ key: string } & Change<TagChange>)[]
    pairs?: ({ platform: string } & Change<PairChange>)[]
    memberFixes?: ({ key: string } & Change<MemberFixChange>)[]
    // the stops the change adds (see newStops.ts): what they are is kept for
    // redo, and whether one exists is up to the pairs
    newNodes?: NewNode[]
    // the aerial imagery on the map when the change was made
    imagery?: string
}

// The stacks as a draft keeps them.
export type SavedHistory = { undo: HistoryEntry[]; redo: HistoryEntry[] }

export type Direction = "undo" | "redo"

// The loaded data an entry is resolved against (see resolveEntry).
export type HistoryState = {
    ways: Ways
    stops: StopCollection[]
    startWay?: WayPiece | null | undefined
    stopWay?: WayPiece | null | undefined
    turnNodes?: number[] | null | undefined
    tagChanges?: Record<string, string | null> | null | undefined
    // the user's pairs, and the engine's collections they are laid over
    // (see stops.ts); without these, stops are taken as the engine's
    pairs?: Pairs | null | undefined
    baseStops?: StopCollection[] | null | undefined
    newNodes?: NewNode[] | undefined
    // the user's fixes of the relation's members, and where those members
    // are, for showing a fix on the map (see engine/stops.ts)
    memberFixes?: MemberFixes | null | undefined
    unmatchedMembers?: { key: string; latLng: LatLng | null }[] | null | undefined
}

// What an entry means for the loaded data (see resolveEntry).
export type ResolvedEntry = {
    ways: [id: string, member: boolean][]
    stops: [collection: StopCollection, member: boolean][]
    entryExit?: [collection: StopCollection, choice: EntryExitChoice | null][]
    turnNodes?: [node: number, turn: boolean][]
    tags?: [key: string, change: TagChange][]
    // The pairs that change. When there are any, the stops are made anew:
    // rebuiltStops is the new list, which holds the collections of `stops`
    // and `entryExit`, and what the page knows of the stops by index no
    // longer holds.
    pairs?: [platform: string, change: PairChange][]
    rebuiltStops?: StopCollection[]
    memberFixes?: [key: string, change: MemberFixChange][]
    start?: WayPiece
    stop?: WayPiece
    points: LatLng[]
}

export const HISTORY_LIMIT = 100

const pieceRef = (way: PieceRef | null | undefined): PieceRef | null => (way ? { id: way.id, nodes: way.nodes } : null)

// Where a stop is: a collection that an entry finds has an element, and the
// engine gives every element its position.
const placeOf = (collection: StopCollection): LatLng => (collection.platform ?? collection.stop).latLng

// The collection at an index that findEntryExitCollections gave for the same list.
const collectionAt = (stops: StopCollection[], index: number): StopCollection => {
    const collection = stops[index]
    if (!collection) throw new Error(`There is no stop ${index} among the stops`)
    return collection
}

// --- entries ---

// The given pieces become members, or stop being members.
export const waysEntry = (label: string, pieces: WayPiece[], member: boolean): HistoryEntry => ({
    label,
    ways: pieces.filter((p) => p.member !== member).map((p) => ({ id: p.id, nodes: p.nodes, before: p.member, after: member })),
})

// The user only changes a stop that has an element, so it has a key.
export const stopEntry = (label: string, collection: StopCollection, member: boolean, state?: Parameters<typeof pairEntry>[3]): HistoryEntry => {
    // TODO(ts-migration): cast to string, not checked
    const entry: HistoryEntry = { label, stops: isMember(collection) === member ? [] : [{ key: collectionKey(collection) as string, before: !member, after: member }] }
    const { platform, stop } = collection
    // what was added for the stop, its stop position or its platform, goes with it
    if (member || !state?.stops || !platform || !stop || (Number(stop.id) >= 0 && Number(platform.id) >= 0)) return entry
    const off = { platform: { ...platform, member: false }, stop: { ...stop, member: false } }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const unpair = pairEntry(label, platformKeyOf(collection)!, null, { ...state, stops: state.stops.map((other) => (other === collection ? { ...other, ...off } : other)) })
    return { ...unpair, stops: [...(entry.stops ?? []), ...(unpair.stops ?? [])] }
}

// The stop gets the given entry and exit choice (see stops.ts).
export const entryExitEntry = (label: string, collection: StopCollection, choice: EntryExitChoice | null): HistoryEntry => {
    const before = collection.entryExit ?? null
    // TODO(ts-migration): cast to string, not checked
    return { label, entryExit: before === choice ? [] : [{ key: collectionKey(collection) as string, before, after: choice }] }
}

// which: "start" or "stop"
export const endpointEntry = (label: string, which: "start" | "stop", before: PieceRef | null | undefined, after: PieceRef | null | undefined): HistoryEntry =>
    before?.id === after?.id ? { label } : { label, [which]: { before: pieceRef(before), after: pieceRef(after) } }

// The route may turn round at the node (see engine/turnPoints.ts), or no
// longer may. marked: whether it may so far.
export const turnEntry = (label: string, node: number, turn: boolean, marked: boolean): HistoryEntry => ({ label, turnNodes: marked === turn ? [] : [{ node, before: !turn, after: turn }] })

// TODO(ts-migration): cast to string | null, not checked
const tagChange = (changes: Record<string, string | null>, key: string): TagChange => (Object.hasOwn(changes, key) ? { value: changes[key] as string | null } : null)

const sameTagChange = (a: TagChange, b: TagChange): boolean => a === b || (a !== null && b !== null && a.value === b.value)

// The tag gets the given value, or is taken off (null). relationTags: the
// tags on OpenStreetMap; changes: the user's changes to them so far (see
// engine/tags.ts). The value it has on OpenStreetMap is no change.
export const tagEntry = (
    label: string,
    key: string,
    value: string | null,
    { relationTags, tagChanges }: { relationTags: Record<string, string>; tagChanges: Record<string, string | null> },
): HistoryEntry => {
    const before = tagChange(tagChanges, key)
    const after: TagChange = tagValue(relationTags, key) === value ? null : { value }
    return { label, tags: sameTagChange(before, after) ? [] : [{ key, before, after }] }
}

// --- pairs ---

// TODO(ts-migration): cast to string, not checked
const pairChange = (pairs: Pairs, platform: string): PairChange => (Object.hasOwn(pairs, platform) ? { stop: pairs[platform] as string | null } : null)

const samePairChange = (a: PairChange, b: PairChange): boolean => a === b || (a !== null && b !== null && a.stop === b.stop)

// The pairs with the given changes made.
const withPairChanges = (pairs: Pairs, changes: [platform: string, change: PairChange][]): Pairs => {
    const next = { ...pairs }
    for (const [platform, change] of changes) {
        if (change) next[platform] = change.stop
        else delete next[platform]
    }
    return next
}

const platformKeyOf = (collection: StopCollection): string | null => (collection.platform ? (stopKeys(collection)[0] ?? null) : null)

// The platform with the given key is paired with the stop position with the
// given key, or stands alone (null), whatever either was paired with before.
// state: the user's pairs so far, the engine's collections, and the stops as
// they are now (see session.ts).
//
// What else changes with it is in the entry too, so that undoing it gives
// back the stops exactly as they were. Another platform that was paired with
// the stop position by hand stands alone now. Which collections are on the
// route: the new pair is on the route when the platform or the stop position
// was, so that pairing adds the one to the other; a stop position left on its
// own is off it; any other collection that the pairing makes anew is as its
// platform was. A platform's entry and exit choice goes with the platform in
// the same way; a pair on the route for its stop position takes that one's.
// The stops are made anew when the entry is applied, and take on what was
// chosen of each collection whose key they still have (see
// carryStopChoices); the entry holds the rest, by key.
export const pairEntry = (
    label: string,
    platformKey: string,
    stopKey: string | null,
    { pairs, baseStops, stops, newNodes = [] }: { pairs: Pairs; baseStops: StopCollection[] | null; stops: StopCollection[] | null; newNodes?: NewNode[] },
): HistoryEntry => {
    const before = stops ?? []
    const newPlatforms = new Set(newNodes.filter((node) => !isOnWay(node)).map(newNodeKey))
    // a new platform is among the stops only once it is paired
    if (!newPlatforms.has(platformKey) && !before.some((collection) => platformKeyOf(collection) === platformKey)) return { label }
    const known = (): boolean =>
        newNodes.some((node) => newNodeKey(node) === stopKey) || before.some((collection) => collection.stop && collectionKey({ platform: null, stop: collection.stop }) === stopKey)
    if (stopKey !== null && !known()) return { label }

    const changes: [string, PairChange][] = [[platformKey, { stop: stopKey }]]
    if (stopKey !== null)
        for (const [platform, stop] of Object.entries(pairs)) if (platform !== platformKey && stop === stopKey) changes.push([platform, { stop: null }])

    const items = changes
        .map(([platform, after]) => ({ platform, before: pairChange(pairs, platform), after }))
        .filter((item) => !samePairChange(item.before, item.after))
    if (items.length === 0) return { label }

    const after = applyPairs(baseStops ?? before, withPairChanges(pairs, changes), newNodes)

    const beforeByKey = new Map(before.map((collection) => [collectionKey(collection), collection]))
    const ofPlatform = (key: string | null) => before.filter((collection) => platformKeyOf(collection) === key)
    const ofStop = before.filter((collection) => collection.stop && collectionKey({ platform: null, stop: collection.stop }) === stopKey)
    // the pairs whose new platform the pairing does away with
    const undone = before.filter((collection) => {
        const platform = platformKeyOf(collection)
        return platform !== null && newPlatforms.has(platform) && !after.some((other) => platformKeyOf(other) === platform)
    })

    // what each collection after the pairing should have
    const wanted = (collection: StopCollection): { member: boolean; choice: EntryExitChoice | null } => {
        const key = collectionKey(collection)
        const platform = platformKeyOf(collection)
        const same = beforeByKey.get(key)
        if (same && platform !== platformKey) return { member: isMember(same), choice: same.entryExit ?? null }
        if (!platform) {
            // the stop position of a new platform that is done away with stays as the pair was
            const left = undone.find((other) => other.stop && collectionKey({ platform: null, stop: other.stop }) === key)
            return left ? { member: isMember(left), choice: left.entryExit ?? null } : { member: false, choice: null }
        }
        const own = ofPlatform(platform)
        // the collections that are one stop now: the platform's, and for the
        // new pair the stop position's
        const joined = platform === platformKey ? [...own, ...ofStop] : own
        const onRoute = own.some(isMember) ? own : joined.filter(isMember)
        // a stop is added to be on the route, and the other half of it with it
        const added = platform === platformKey && (newPlatforms.has(platformKey) || newNodes.some((node) => newNodeKey(node) === stopKey))
        const choice = same?.entryExit ?? [...own, ...onRoute].find((c) => isEntryExitChoice(c.entryExit))?.entryExit ?? null
        return { member: added || joined.some(isMember), choice }
    }

    // TODO(ts-migration): cast to string, not checked
    const membersBefore = new Map(before.map((collection) => [collectionKey(collection) as string, isMember(collection)]))
    // TODO(ts-migration): cast to string, not checked
    const choicesBefore = new Map(before.map((collection) => [collectionKey(collection) as string, collection.entryExit ?? null]))
    const membersAfter = new Map<string, boolean>()
    const choicesAfter = new Map<string, EntryExitChoice | null>()
    for (const collection of after) {
        const key = collectionKey(collection)
        if (key === null) continue
        const { member, choice } = wanted(collection)
        membersAfter.set(key, member)
        choicesAfter.set(key, choice)
    }

    const keys = [...new Set([...membersBefore.keys(), ...membersAfter.keys()])]
    return {
        label,
        pairs: items,
        stops: keys
            .filter((key) => (membersBefore.get(key) ?? false) !== (membersAfter.get(key) ?? false))
            .map((key) => ({ key, before: membersBefore.get(key) ?? false, after: membersAfter.get(key) ?? false })),
        entryExit: keys
            .filter((key) => (choicesBefore.get(key) ?? null) !== (choicesAfter.get(key) ?? null))
            .map((key) => ({ key, before: choicesBefore.get(key) ?? null, after: choicesAfter.get(key) ?? null })),
    }
}

// The pairing of a stop that is added with the node (see newStops.ts).
const addingEntry = (label: string, platformKey: string, stopKey: string, node: NewNode, state: Parameters<typeof pairEntry>[3]): HistoryEntry => {
    const entry = pairEntry(label, platformKey, stopKey, { ...state, newNodes: [...(state.newNodes ?? []), node] })
    return isEmptyEntry(entry) ? entry : { ...entry, newNodes: [node] }
}

// The platform gets a stop position that is added on a road.
export const newStopEntry = (label: string, platformKey: string, node: NewStopPosition, state: Parameters<typeof pairEntry>[3]): HistoryEntry =>
    addingEntry(label, platformKey, newNodeKey(node), node, state)

// The stop position gets a platform that is added beside its road.
export const newPlatformEntry = (label: string, stopKey: string, node: NewPlatform, state: Parameters<typeof pairEntry>[3]): HistoryEntry =>
    addingEntry(label, newNodeKey(node), stopKey, node, state)

// --- members of the relation ---

const memberFixChange = (fixes: MemberFixes, key: string): MemberFixChange => {
    const to = fixes[key]
    return to === undefined ? null : { to }
}

const sameMemberFix = (a: MemberFixChange, b: MemberFixChange): boolean => a === b || (a !== null && b !== null && a.to === b.to)

// The member of the relation with the given typed id ("node/9") is taken out
// of it. current: the user's fixes so far (see session.ts).
export const removeMemberEntry = (label: string, key: string, { memberFixes }: { memberFixes: MemberFixes }): HistoryEntry => {
    const before = memberFixChange(memberFixes, key)
    const after: MemberFixChange = { to: null }
    return { label, memberFixes: sameMemberFix(before, after) ? [] : [{ key, before, after }] }
}

// The member of the relation with the given typed id takes the place of the
// picked element, and the stop the element belongs to goes on the route, in
// the one change, so that undoing it gives back both. current: the user's
// fixes so far (see session.ts); picked: the element, and the collection it
// was picked in (a stop position can be in several).
export const replaceMemberEntry = (
    label: string,
    key: string,
    { memberFixes }: { memberFixes: MemberFixes },
    { collection, element }: { collection: StopCollection; element: StopElement },
): HistoryEntry => {
    const before = memberFixChange(memberFixes, key)
    const after: MemberFixChange = { to: typedId(element) }
    const collectionId = collectionKey(collection)
    return {
        label,
        memberFixes: sameMemberFix(before, after) ? [] : [{ key, before, after }],
        stops: isMember(collection) || collectionId === null ? [] : [{ key: collectionId, before: false, after: true }],
    }
}

export const isEmptyEntry = (entry: HistoryEntry): boolean =>
    !(
        entry.ways?.length ||
        entry.stops?.length ||
        entry.entryExit?.length ||
        entry.turnNodes?.length ||
        entry.tags?.length ||
        entry.pairs?.length ||
        entry.memberFixes?.length ||
        entry.start ||
        entry.stop
    )

// --- what an entry means for the loaded data ---

// state: { ways: { id: piece }, stops: [collection], startWay, stopWay,
//          turnNodes: [node id], the turn-round points there are (none when left out),
//          tagChanges: { key: value or null }, the user's changes to the tags (likewise) }
// direction: "undo" or "redo" (also for doing it the first time)
// -> {
//   ways: [[id, member]], stops: [[collection, member]],   only those that change
//   entryExit: [[collection, choice or null]],         likewise; only for an entry
//                                                      that changes a choice
//   turnNodes: [[node id, whether the route may turn round there]],   likewise;
//                                                      only for an entry that changes one
//   tags: [[key, { value } or null]],                  likewise
//   start, stop: the piece to move to, when it changes
//   points: [latLng] of everything that changes
// }
export const resolveEntry = (entry: HistoryEntry, direction: Direction, state: HistoryState): ResolvedEntry => {
    const side = direction === "undo" ? "before" : "after"
    const result: ResolvedEntry = { ways: [], stops: [], points: [] }

    for (const which of ["start", "stop"] as const) {
        const ref = entry[which]?.[side]
        if (!ref) continue
        const piece = findPiece(ref, state.ways)
        const current = which === "start" ? state.startWay : state.stopWay
        if (!piece || piece.id === current?.id) continue
        result[which] = piece
        // TODO(ts-migration): cast to LatLng, not checked
        result.points.push(piece.midpoint ?? (piece.latLngs[0] as LatLng))
    }

    // the first and the last way of the route stay members
    const endpointIds = new Set([(result.start ?? state.startWay)?.id, (result.stop ?? state.stopWay)?.id])

    const members = new Map<string, boolean>()
    for (const item of entry.ways ?? []) for (const piece of findPieces(item, state.ways)) members.set(piece.id, item[side])
    for (const [id, member] of members) {
        // found on the loaded ways above
        // TODO(ts-migration): cast to WayPiece, not checked
        const piece = state.ways[id] as WayPiece
        if (piece.member === member || (!member && endpointIds.has(id))) continue
        result.ways.push([id, member])
        result.points.push(...piece.latLngs)
    }

    // Pairs made by hand: the stops are made anew from the engine's
    // collections, and take on what was chosen of those that keep their key.
    // The entry says the rest, by the keys of the collections before and
    // after the pairing. A key that is not there is most often of a
    // collection that the pairing did away with, and looking for it by one
    // element would find the new pair, which the entry names itself. So it is
    // looked for only among the collections made anew that the entry does
    // not name: those are there when a download has paired the stops
    // differently since.
    let stops = state.stops
    const pairing = Boolean(entry.pairs?.length)
    let fresh: (collection: StopCollection) => boolean = () => false
    if (pairing) {
        const pairs = state.pairs ?? {}
        result.pairs = (entry.pairs ?? []).filter((item) => !samePairChange(pairChange(pairs, item.platform), item[side])).map((item) => [item.platform, item[side]])
        if (result.pairs.length > 0) {
            stops = carryStopChoices(state.stops, applyPairs(state.baseStops ?? state.stops, withPairChanges(pairs, result.pairs), state.newNodes))
            result.rebuiltStops = stops

            // where the collections changed
            const keysBefore = new Set(state.stops.map(collectionKey))
            const keysAfter = new Set(stops.map(collectionKey))
            const changed = [...state.stops.filter((c) => !keysAfter.has(collectionKey(c))), ...stops.filter((c) => !keysBefore.has(collectionKey(c)))]
            for (const collection of changed) for (const element of [collection.platform, collection.stop]) if (element?.latLng) result.points.push(element.latLng)

            const named = new Set([...(entry.stops ?? []).map((item) => item.key), ...(entry.entryExit ?? []).map((item) => item.key)])
            // TODO(ts-migration): cast to string, not checked
            fresh = (collection) => !keysBefore.has(collectionKey(collection)) && !named.has(collectionKey(collection) as string)
        }
    }
    const findPaired = (key: string): StopCollection[] => {
        const exact = stops.find((collection) => collectionKey(collection) === key)
        if (exact) return [exact]
        const loose = looseElement(key)
        return stops.filter((collection) => fresh(collection) && stopKeys(collection).includes(loose))
    }

    // the one collection the key stands for: it may be grouped differently
    // by now (see stops.ts)
    for (const item of entry.stops ?? []) {
        // no collection when the key is found nowhere (index -1)
        const collections = pairing ? findPaired(item.key) : [stops[findCollection(stops, item.key)]]
        for (const collection of collections) {
            if (collection === undefined || isMember(collection) === item[side]) continue
            result.stops.push([collection, item[side]])
            result.points.push(placeOf(collection))
        }
    }

    // the collections the key stands for, with care (see stops.ts): a choice
    // on the wrong stop would be uploaded as its role
    if (entry.entryExit?.length) result.entryExit = []
    const otherSide = direction === "undo" ? "after" : "before"
    for (const item of entry.entryExit ?? []) {
        const collections = pairing ? findPaired(item.key) : findEntryExitCollections(stops, item.key, item[otherSide]).map((index) => collectionAt(stops, index))
        for (const collection of collections) {
            if ((collection.entryExit ?? null) === item[side]) continue
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            result.entryExit!.push([collection, item[side]])
            result.points.push(placeOf(collection))
        }
    }

    // A turn-round point is a node, which is the same node however the ways
    // are cut. One that is on no loaded way (any more) changes all the same.
    if (entry.turnNodes?.length) result.turnNodes = []
    const marked = new Set(state.turnNodes ?? [])
    for (const item of entry.turnNodes ?? []) {
        if (marked.has(item.node) === item[side]) continue
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        result.turnNodes!.push([item.node, item[side]])
        const latLng = nodeLatLng(state.ways, item.node)
        if (latLng) result.points.push(latLng)
    }

    if (entry.tags?.length) result.tags = []
    for (const item of entry.tags ?? [])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (!sameTagChange(tagChange(state.tagChanges ?? {}, item.key), item[side])) result.tags!.push([item.key, item[side]])

    // A fix is of a member by its id, which does not change with a download.
    if (entry.memberFixes?.length) {
        const fixes = state.memberFixes ?? {}
        const changed: [string, MemberFixChange][] = []
        for (const item of entry.memberFixes) {
            if (sameMemberFix(memberFixChange(fixes, item.key), item[side])) continue
            changed.push([item.key, item[side]])
            const latLng = state.unmatchedMembers?.find((member) => member.key === item.key)?.latLng
            if (latLng) result.points.push(latLng)
        }
        result.memberFixes = changed
    }

    return result
}

// --- the stack ---

// These read what a draft holds, which can be anything, so they take unknown
// and check each field they read.

// A value of a draft as an object, whose fields are still to be checked.
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

const isBoolean = (value: unknown): boolean => typeof value === "boolean"

// A list of an entry: none (undefined or null) counts as empty.
const isListOf = (list: unknown, isItem: (item: unknown) => boolean): boolean => list === undefined || list === null || (Array.isArray(list) && list.every(isItem))

// An item of an entry's list, with a value before and after that pass the check.
const hasChange = (item: Record<string, unknown>, isValue: (value: unknown) => boolean): boolean => isValue(item["before"]) && isValue(item["after"])

const isRef = (ref: unknown): boolean => ref === null || (isRecord(ref) && typeof ref["id"] === "string" && (ref["nodes"] === undefined || Array.isArray(ref["nodes"])))
const isChange = (change: unknown): boolean => change === undefined || (isRecord(change) && isRef(change["before"]) && isRef(change["after"]))
const isChoice = (choice: unknown): boolean => choice === null || isEntryExitChoice(choice)

const isTagChange = (change: unknown): boolean => change === null || (isRecord(change) && (change["value"] === null || typeof change["value"] === "string"))

const isPairChange = (change: unknown): boolean => change === null || (isRecord(change) && (change["stop"] === null || typeof change["stop"] === "string"))

const isMemberFixChange = (change: unknown): boolean => change === null || (isRecord(change) && (change["to"] === null || typeof change["to"] === "string"))

// An item of an entry's list that names what it changes by a text field.
const isNamed = (item: unknown, name: string, isValue: (value: unknown) => boolean): boolean => isRecord(item) && typeof item[name] === "string" && hasChange(item, isValue)

const isEntry = (entry: unknown): entry is HistoryEntry =>
    isRecord(entry) &&
    typeof entry["label"] === "string" &&
    isListOf(entry["ways"], (w) => isRef(w) && isRecord(w) && hasChange(w, isBoolean)) &&
    isListOf(entry["stops"], (s) => isNamed(s, "key", isBoolean)) &&
    isListOf(entry["entryExit"], (s) => isNamed(s, "key", isChoice)) &&
    isListOf(entry["turnNodes"], (t) => isRecord(t) && Number.isSafeInteger(t["node"]) && hasChange(t, isBoolean)) &&
    isListOf(entry["tags"], (t) => isNamed(t, "key", isTagChange)) &&
    isListOf(entry["pairs"], (p) => isNamed(p, "platform", isPairChange)) &&
    isListOf(entry["memberFixes"], (m) => isNamed(m, "key", isMemberFixChange)) &&
    isChange(entry["start"]) &&
    isChange(entry["stop"]) &&
    (entry["imagery"] === undefined || typeof entry["imagery"] === "string")

// The entries of a saved stack, when every one of them can be read.
const isEntries = (entries: unknown): entries is HistoryEntry[] => Array.isArray(entries) && entries.every(isEntry)

// onChange is called whenever what can be undone or redone changes.
export const createHistory = ({ limit = HISTORY_LIMIT, onChange = () => {} }: { limit?: number; onChange?: () => void } = {}) => {
    let undoStack: HistoryEntry[] = []
    let redoStack: HistoryEntry[] = []

    const move = (from: HistoryEntry[], to: HistoryEntry[]): HistoryEntry | null => {
        const entry = from.pop() ?? null
        if (entry) {
            to.push(entry)
            onChange()
        }
        return entry
    }

    return {
        // A new change: what was undone before it can no longer be redone.
        push(entry: HistoryEntry) {
            undoStack.push(entry)
            if (undoStack.length > limit) undoStack.splice(0, undoStack.length - limit)
            redoStack = []
            onChange()
        },
        // -> the entry to undo (or redo), or null
        undo: () => move(undoStack, redoStack),
        redo: () => move(redoStack, undoStack),
        get undoLabel() {
            return undoStack.at(-1)?.label ?? null
        },
        get redoLabel() {
            return redoStack.at(-1)?.label ?? null
        },
        // the labels of the changes that can be undone, the oldest first
        get undoLabels(): string[] {
            return undoStack.map((entry) => entry.label)
        },
        // the imagery the changes that can be undone were made over, each once
        get imageryUsed(): string[] {
            return [...new Set(undoStack.flatMap((entry) => entry.imagery ?? []))]
        },
        // how many changes can be undone: up to the limit
        get undoCount() {
            return undoStack.length
        },
        clear() {
            undoStack = []
            redoStack = []
            onChange()
        },
        // for a draft
        save: (): SavedHistory => ({ undo: undoStack, redo: redoStack }),
        // Replaces the stacks with saved ones, or with nothing if those cannot be read.
        // A draft can hold anything here, so the stacks are checked.
        load(saved: unknown) {
            const undo = isRecord(saved) ? saved["undo"] : undefined
            const redo = isRecord(saved) ? saved["redo"] : undefined
            const readable = isEntries(undo) && isEntries(redo)
            undoStack = readable ? undo.slice(-limit) : []
            redoStack = readable ? redo.slice(-limit) : []
            onChange()
        },
    }
}

export type History = ReturnType<typeof createHistory>
