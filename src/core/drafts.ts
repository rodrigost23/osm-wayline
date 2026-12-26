// Unsaved changes, kept in localStorage, so that they survive a page reload,
// a crash or a power cut. There is a draft for each relation with changes, so
// that relations edited in different tabs keep theirs. A draft is removed when its changes are uploaded or the user
// discards them.
//
// A draft holds only what the user decided, not the map data: that is fetched
// again on restore (from the same map cells) and the decisions are put back on.
//
// {
//   format: 1,
//   relationId: 123,
//   nameOrRef: "Line 5",
//   savedAt: "2026-12-03T10:00:00.000Z",
//   relationVersion: 42,             // the relation version the changes started from
//   downloadHistory: {...},          // which map cells were downloaded
//   ways: { "123": true, ... },      // membership of every loaded way
//   nodes: { "123": [1, 2, 3], ... },  // nodes of the pieces of ways in use (see wayPieces.ts);
//                                    // absent in drafts saved before it was added
//   stops: ["node,456", ...],        // member stops, by collection key (see stops.ts)
//   entryExit: { "node,456": "entry_only", ... },  // the user's entry and exit choices, by
//                                    // collection key (see stops.ts); absent in drafts saved
//                                    // before it was added
//   turnNodes: [456, ...],           // the nodes where the route may turn round and drive back
//                                    // (see engine/turnPoints.ts); absent when they are those the
//                                    // relation says, and in drafts saved before it was added
//   tagChanges: { "to": "Harbour", "note": null },  // the user's changes to the relation's tags
//                                    // (see engine/tags.ts); absent when there are none, and in
//                                    // drafts saved before it was added
//   pairs: { "way,123": "node,456", "way,124": null },  // platforms paired by hand with a stop
//                                    // position, or standing alone (null), by key (see stops.ts);
//                                    // absent when there are none, and in drafts saved before it
//                                    // was added
//   memberFixes: { "node/9": "way/123", "way/8": null },  // members of the relation that the
//                                    // route cannot use as they are, replaced by another element
//                                    // or taken out (null), by typed id (see history.ts); absent
//                                    // when there are none, and in drafts saved before it was added
//   newNodes: [{ id: -1, wayId: 123, afterNode: 1, beforeNode: 2, at: 0.5, latLng: [...], tags: {...} }],
//                                    // the stops the user added (see newStops.ts); a
//                                    // platform has only id, latLng and tags
//   startWay: "123", stopWay: "789",
//   history: { undo: [...], redo: [...] },  // what can be undone (see history.ts); may be absent
// }

import type { NewNode } from "../engine/newNodes.ts"
import type { SavedHistory } from "./history.ts"
import { KEY_PREFIX } from "./storageKeys.ts"

// A draft as described above. What is left open is read by the code that
// restores it, which checks each part.
export type Draft = {
    format: number
    relationId: number
    nameOrRef?: string | null | undefined
    savedAt: string
    relationVersion?: number | null
    downloadHistory?: unknown
    ways: Record<string, boolean>
    nodes?: Record<string, number[]>
    stops: string[]
    entryExit?: Record<string, string>
    turnNodes?: number[]
    tagChanges?: Record<string, string | null>
    pairs?: Record<string, string | null>
    memberFixes?: Record<string, string | null>
    // the stops the user added, paired or not (see newStops.ts)
    newNodes?: NewNode[]
    startWay?: string | null
    stopWay?: string | null
    history?: SavedHistory
}

// A draft as it is given to be saved: the format and time are added then.
export type NewDraft = Omit<Draft, "format" | "savedAt">

export type DraftListing = Pick<Draft, "relationId" | "nameOrRef" | "savedAt">

// The fixes of the relation's members in a draft, or none where they cannot be read.
export const memberFixesOf = (saved: unknown): Record<string, string | null> =>
    typeof saved === "object" && saved !== null && !Array.isArray(saved)
        ? Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, string | null] => entry[1] === null || typeof entry[1] === "string"))
        : {}

const DRAFT_KEY_PREFIX = `${KEY_PREFIX}draft.`
const FORMAT = 1

const keyFor = (relationId: number): string => `${DRAFT_KEY_PREFIX}${relationId}`

// The relation whose draft is kept under a storage key, or null for a key
// that is not a draft's (as a storage event names it).
export const relationIdOfDraftKey = (key: unknown): number | null => {
    if (typeof key !== "string" || !key.startsWith(DRAFT_KEY_PREFIX)) return null
    const rest = key.slice(DRAFT_KEY_PREFIX.length)
    return /^[1-9]\d*$/.test(rest) ? Number(rest) : null
}

const parse = (text: string | null): Draft | null => {
    try {
        // null, for no draft, parses as null
        // TODO(ts-migration): cast to string, not checked
        const draft = JSON.parse(text as string)
        if (draft?.format !== FORMAT || !Number.isInteger(draft.relationId)) return null
        if (typeof draft.ways !== "object" || draft.ways === null || !Array.isArray(draft.stops)) return null
        if (typeof draft.savedAt !== "string") return null
        return draft
    } catch {
        return null
    }
}

const allKeys = (): string[] => {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (key?.startsWith(DRAFT_KEY_PREFIX)) keys.push(key)
    }
    return keys
}

// Every readable draft, newest first. Unreadable ones are removed.
const allDrafts = (): Draft[] => {
    const drafts: Draft[] = []
    for (const key of allKeys()) {
        const draft = parse(localStorage.getItem(key))
        if (draft && key === keyFor(draft.relationId)) drafts.push(draft)
        else localStorage.removeItem(key)
    }
    return drafts.sort((a, b) => b.savedAt.localeCompare(a.savedAt))
}

export const loadDraft = (relationId: number): Draft | null => {
    const text = localStorage.getItem(keyFor(relationId))
    if (text === null) return null

    const draft = parse(text)
    if (draft?.relationId !== relationId) {
        console.warn(`Ignoring an unreadable draft for relation ${relationId}`)
        localStorage.removeItem(keyFor(relationId))
        return null
    }
    return draft
}

export const listDrafts = (): DraftListing[] =>
    allDrafts().map(({ relationId, nameOrRef, savedAt }) => ({ relationId, nameOrRef, savedAt }))

export const removeDraft = (relationId: number): void => localStorage.removeItem(keyFor(relationId))

// Returns false if the draft could not be stored.
export const saveDraft = (draft: NewDraft): boolean => {
    const key = keyFor(draft.relationId)
    const text = JSON.stringify({ ...draft, format: FORMAT, savedAt: new Date().toISOString() })

    try {
        localStorage.setItem(key, text)
        return true
    } catch (error) {
        // storage is full or turned off
        console.error(error)
        return false
    }
}
