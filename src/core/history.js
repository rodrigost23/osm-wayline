// Undo and redo for the editor: a stack of the changes the user made, and what
// each of them means for the data that is loaded now. Nothing here touches the
// page; session.js applies the result.
//
// An entry holds, for everything the change touched, its value before and after:
//
// {
//   label: "Remove way",
//   ways: [{ id: "123_2_5", nodes: [1, 2, 3], before: true, after: false }],
//   stops: [{ key: "way,123+node,456", before: false, after: true }],   // a collection key, see stops.js
//   entryExit: [{ key: "way,123+node,456", before: null, after: "entry_only" }],   // a stop's choice, null for none
//   start: { before: { id, nodes }, after: { id, nodes } },   // the first way of the route
//   stop: { before: { id, nodes }, after: { id, nodes } },    // the last way
//   turnNodes: [{ node: 456, before: false, after: true }],   // a turn-round point (see engine/turnPoints.js)
//   tags: [{ key: "to", before: null, after: { value: "Harbour" } }],   // the user's change to a tag of the relation:
//                                                      // null for none (the tag is as on OpenStreetMap), and
//                                                      // { value: null } for a tag that is taken off
// }
//
// Ways are kept with their nodes, as the pieces of a way can be cut differently
// by the time the entry is undone (see wayPieces.js).
import { tagValue } from "../engine/tags.js"
import { collectionKey, findCollection, findEntryExitCollections, isEntryExitChoice, isStopMember as isMember } from "./stops.js"
import { findPiece, findPieces, nodeLatLng } from "./wayPieces.js"

export const HISTORY_LIMIT = 100

const pieceRef = (way) => (way ? { id: way.id, nodes: way.nodes } : null)

// --- entries ---

// The given pieces become members, or stop being members.
export const waysEntry = (label, pieces, member) => ({
    label,
    ways: pieces.filter((p) => p.member !== member).map((p) => ({ id: p.id, nodes: p.nodes, before: p.member, after: member })),
})

export const stopEntry = (label, collection, member) => ({
    label,
    stops: isMember(collection) === member ? [] : [{ key: collectionKey(collection), before: !member, after: member }],
})

// The stop gets the given entry and exit choice (see stops.js).
export const entryExitEntry = (label, collection, choice) => {
    const before = collection.entryExit ?? null
    return { label, entryExit: before === choice ? [] : [{ key: collectionKey(collection), before, after: choice }] }
}

// which: "start" or "stop"
export const endpointEntry = (label, which, before, after) =>
    before?.id === after?.id ? { label } : { label, [which]: { before: pieceRef(before), after: pieceRef(after) } }

// The route may turn round at the node (see engine/turnPoints.js), or no
// longer may. marked: whether it may so far.
export const turnEntry = (label, node, turn, marked) => ({ label, turnNodes: marked === turn ? [] : [{ node, before: !turn, after: turn }] })

const tagChange = (changes, key) => (Object.hasOwn(changes, key) ? { value: changes[key] } : null)

const sameTagChange = (a, b) => a === b || (a !== null && b !== null && a.value === b.value)

// The tag gets the given value, or is taken off (null). relationTags: the
// tags on OpenStreetMap; changes: the user's changes to them so far (see
// engine/tags.js). The value it has on OpenStreetMap is no change.
export const tagEntry = (label, key, value, { relationTags, tagChanges }) => {
    const before = tagChange(tagChanges, key)
    const after = tagValue(relationTags, key) === value ? null : { value }
    return { label, tags: sameTagChange(before, after) ? [] : [{ key, before, after }] }
}

export const isEmptyEntry = (entry) =>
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
export const resolveEntry = (entry, direction, state) => {
    const side = direction === "undo" ? "before" : "after"
    const result = { ways: [], stops: [], points: [] }

    for (const which of ["start", "stop"]) {
        const ref = entry[which]?.[side]
        if (!ref) continue
        const piece = findPiece(ref, state.ways)
        const current = which === "start" ? state.startWay : state.stopWay
        if (!piece || piece.id === current?.id) continue
        result[which] = piece
        result.points.push(piece.midpoint ?? piece.latLngs[0])
    }

    // the first and the last way of the route stay members
    const endpointIds = new Set([(result.start ?? state.startWay)?.id, (result.stop ?? state.stopWay)?.id])

    const members = new Map()
    for (const item of entry.ways ?? []) for (const piece of findPieces(item, state.ways)) members.set(piece.id, item[side])
    for (const [id, member] of members) {
        const piece = state.ways[id]
        if (piece.member === member || (!member && endpointIds.has(id))) continue
        result.ways.push([id, member])
        result.points.push(...piece.latLngs)
    }

    // the one collection the key stands for: it may be grouped differently
    // by now (see stops.js)
    for (const item of entry.stops ?? []) {
        const index = findCollection(state.stops, item.key)
        if (index === -1 || isMember(state.stops[index]) === item[side]) continue
        result.stops.push([index, item[side]])
        result.points.push((state.stops[index].platform ?? state.stops[index].stop).latLng)
    }

    // the collections the key stands for, with care (see stops.js): a choice
    // on the wrong stop would be uploaded as its role
    if (entry.entryExit?.length) result.entryExit = []
    const otherSide = direction === "undo" ? "after" : "before"
    for (const item of entry.entryExit ?? []) {
        for (const index of findEntryExitCollections(state.stops, item.key, item[otherSide])) {
            if ((state.stops[index].entryExit ?? null) === item[side]) continue
            result.entryExit.push([index, item[side]])
            result.points.push((state.stops[index].platform ?? state.stops[index].stop).latLng)
        }
    }

    // A turn-round point is a node, which is the same node however the ways
    // are cut. One that is on no loaded way (any more) changes all the same.
    if (entry.turnNodes?.length) result.turnNodes = []
    const marked = new Set(state.turnNodes ?? [])
    for (const item of entry.turnNodes ?? []) {
        if (marked.has(item.node) === item[side]) continue
        result.turnNodes.push([item.node, item[side]])
        const latLng = nodeLatLng(state.ways, item.node)
        if (latLng) result.points.push(latLng)
    }

    if (entry.tags?.length) result.tags = []
    for (const item of entry.tags ?? [])
        if (!sameTagChange(tagChange(state.tagChanges ?? {}, item.key), item[side])) result.tags.push([item.key, item[side]])

    return result
}

// --- the stack ---

const isRef = (ref) => ref === null || (typeof ref?.id === "string" && (ref.nodes === undefined || Array.isArray(ref.nodes)))
const isChange = (change) => change === undefined || (isRef(change?.before) && isRef(change?.after))
const isChoice = (choice) => choice === null || isEntryExitChoice(choice)

const isTagChange = (change) => change === null || (typeof change === "object" && (change.value === null || typeof change.value === "string"))

const isEntry = (entry) =>
    typeof entry?.label === "string" &&
    (entry.ways ?? []).every?.((w) => isRef(w) && w !== null && typeof w.before === "boolean" && typeof w.after === "boolean") &&
    (entry.stops ?? []).every?.((s) => typeof s?.key === "string" && typeof s.before === "boolean" && typeof s.after === "boolean") &&
    (entry.entryExit ?? []).every?.((s) => typeof s?.key === "string" && isChoice(s.before) && isChoice(s.after)) &&
    (entry.turnNodes ?? []).every?.((t) => Number.isSafeInteger(t?.node) && typeof t.before === "boolean" && typeof t.after === "boolean") &&
    (entry.tags ?? []).every?.((t) => typeof t?.key === "string" && isTagChange(t.before) && isTagChange(t.after)) &&
    isChange(entry.start) &&
    isChange(entry.stop)

// onChange is called whenever what can be undone or redone changes.
export const createHistory = ({ limit = HISTORY_LIMIT, onChange = () => {} } = {}) => {
    let undoStack = []
    let redoStack = []

    const move = (from, to) => {
        const entry = from.pop() ?? null
        if (entry) {
            to.push(entry)
            onChange()
        }
        return entry
    }

    return {
        // A new change: what was undone before it can no longer be redone.
        push(entry) {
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
        save: () => ({ undo: undoStack, redo: redoStack }),
        // Replaces the stacks with saved ones, or with nothing if those cannot be read.
        load(saved) {
            const readable = [saved?.undo, saved?.redo].every((entries) => Array.isArray(entries) && entries.every(isEntry))
            undoStack = readable ? saved.undo.slice(-limit) : []
            redoStack = readable ? saved.redo.slice(-limit) : []
            onChange()
        },
    }
}
