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
// }
//
// Ways are kept with their nodes, as the pieces of a way can be cut differently
// by the time the entry is undone (see wayPieces.ts).
import { tagValue } from "../engine/tags.ts"
import type { EntryExitChoice, StopCollection } from "./stops.ts"
import { collectionKey, findCollection, findEntryExitCollections, isEntryExitChoice, isStopMember as isMember } from "./stops.ts"
import type { LatLng, WayPiece, Ways } from "./wayPieces.ts"
import { findPiece, findPieces, nodeLatLng } from "./wayPieces.ts"

// A piece of a way as an entry keeps it: by ID, with its nodes where they are known.
export type PieceRef = { id: string; nodes?: number[] | undefined }

type Change<T> = { before: T; after: T }

// A change to a tag: { value } for the value it is given (null to take it
// off), or null for no change (the tag is as on OpenStreetMap).
export type TagChange = { value: string | null } | null

export type HistoryEntry = {
    label: string
    ways?: (PieceRef & Change<boolean>)[]
    stops?: ({ key: string } & Change<boolean>)[]
    entryExit?: ({ key: string } & Change<EntryExitChoice | null>)[]
    start?: Change<PieceRef | null>
    stop?: Change<PieceRef | null>
    turnNodes?: ({ node: number } & Change<boolean>)[]
    tags?: ({ key: string } & Change<TagChange>)[]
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
}

// What an entry means for the loaded data (see resolveEntry).
export type ResolvedEntry = {
    ways: [id: string, member: boolean][]
    stops: [index: number, member: boolean][]
    entryExit?: [index: number, choice: EntryExitChoice | null][]
    turnNodes?: [node: number, turn: boolean][]
    tags?: [key: string, change: TagChange][]
    start?: WayPiece
    stop?: WayPiece
    points: LatLng[]
}

export const HISTORY_LIMIT = 100

const pieceRef = (way: PieceRef | null | undefined): PieceRef | null => (way ? { id: way.id, nodes: way.nodes } : null)

// Where a stop is: a collection that an entry finds has an element, and the
// engine gives every element its position.
// TODO(ts-migration): cast to LatLng, not checked; a value is asserted not to be null or undefined, not checked
const placeOf = (collection: StopCollection): LatLng => (collection.platform ?? collection.stop)!.latLng as LatLng

// --- entries ---

// The given pieces become members, or stop being members.
export const waysEntry = (label: string, pieces: WayPiece[], member: boolean): HistoryEntry => ({
    label,
    ways: pieces.filter((p) => p.member !== member).map((p) => ({ id: p.id, nodes: p.nodes, before: p.member, after: member })),
})

// The user only changes a stop that has an element, so it has a key.
export const stopEntry = (label: string, collection: StopCollection, member: boolean): HistoryEntry => ({
    label,
    // TODO(ts-migration): cast to string, not checked
    stops: isMember(collection) === member ? [] : [{ key: collectionKey(collection) as string, before: !member, after: member }],
})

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

export const isEmptyEntry = (entry: HistoryEntry): boolean =>
    !(entry.ways?.length || entry.stops?.length || entry.entryExit?.length || entry.turnNodes?.length || entry.tags?.length || entry.start || entry.stop)

// --- what an entry means for the loaded data ---

// state: { ways: { id: piece }, stops: [collection], startWay, stopWay,
//          turnNodes: [node id], the turn-round points there are (none when left out),
//          tagChanges: { key: value or null }, the user's changes to the tags (likewise) }
// direction: "undo" or "redo" (also for doing it the first time)
// -> {
//   ways: [[id, member]], stops: [[index, member]],   only those that change
//   entryExit: [[index, choice or null]],              likewise; only for an entry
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

    // the one collection the key stands for: it may be grouped differently
    // by now (see stops.ts)
    for (const item of entry.stops ?? []) {
        const index = findCollection(state.stops, item.key)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (index === -1 || isMember(state.stops[index]!) === item[side]) continue
        result.stops.push([index, item[side]])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        result.points.push(placeOf(state.stops[index]!))
    }

    // the collections the key stands for, with care (see stops.ts): a choice
    // on the wrong stop would be uploaded as its role
    if (entry.entryExit?.length) result.entryExit = []
    const otherSide = direction === "undo" ? "after" : "before"
    for (const item of entry.entryExit ?? []) {
        for (const index of findEntryExitCollections(state.stops, item.key, item[otherSide])) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if ((state.stops[index]!.entryExit ?? null) === item[side]) continue
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            result.entryExit!.push([index, item[side]])
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            result.points.push(placeOf(state.stops[index]!))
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

    return result
}

// --- the stack ---

// These read what a draft holds, which can be anything, so they take any.
const isRef = (ref: any): boolean => ref === null || (typeof ref?.id === "string" && (ref.nodes === undefined || Array.isArray(ref.nodes)))
const isChange = (change: any): boolean => change === undefined || (isRef(change?.before) && isRef(change?.after))
const isChoice = (choice: any): boolean => choice === null || isEntryExitChoice(choice)

const isTagChange = (change: any): boolean => change === null || (typeof change === "object" && (change.value === null || typeof change.value === "string"))

const isEntry = (entry: any): boolean =>
    typeof entry?.label === "string" &&
    (entry.ways ?? []).every?.((w: any) => isRef(w) && w !== null && typeof w.before === "boolean" && typeof w.after === "boolean") &&
    (entry.stops ?? []).every?.((s: any) => typeof s?.key === "string" && typeof s.before === "boolean" && typeof s.after === "boolean") &&
    (entry.entryExit ?? []).every?.((s: any) => typeof s?.key === "string" && isChoice(s.before) && isChoice(s.after)) &&
    (entry.turnNodes ?? []).every?.((t: any) => Number.isSafeInteger(t?.node) && typeof t.before === "boolean" && typeof t.after === "boolean") &&
    (entry.tags ?? []).every?.((t: any) => typeof t?.key === "string" && isTagChange(t.before) && isTagChange(t.after)) &&
    isChange(entry.start) &&
    isChange(entry.stop)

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
        load(saved: any) {
            const readable = [saved?.undo, saved?.redo].every((entries) => Array.isArray(entries) && entries.every(isEntry))
            undoStack = readable ? saved.undo.slice(-limit) : []
            redoStack = readable ? saved.redo.slice(-limit) : []
            onChange()
        },
    }
}

export type History = ReturnType<typeof createHistory>
