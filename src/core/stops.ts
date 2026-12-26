// Stops as the page holds them: a list of collections { platform, stop }, each
// a stop position, a platform, or a pair of the two that belong together. A
// collection is on the route or not as a whole, and is known by the platform,
// or by the stop position when there is no platform. No DOM.
//
// An element can be in several collections. Platforms served from the same
// stop position each form a collection with it; a platform between two tracks
// forms one with the stop position on each. So what tells collections apart
// is the pair, and that is what is remembered of a stop on the route (in a
// draft, in the undo history, across a download): the key of the collection,
// which names both elements.
//
// Which platform goes with which stop position is worked out anew from every
// download, so a collection can come back in another grouping: most often, a
// stop position that stood alone at the edge of the map gets the platform that
// was just downloaded. A remembered collection that is no longer there as it
// was is therefore looked for by one element: its platform, or its stop
// position when it had no platform. Keys saved before pairs were remembered
// (a platform's key for a pair) are found the same way.

import { ENTRY_EXIT_CHOICES } from "../engine/calcInput.ts"
import { isOnWay } from "../engine/newNodes.ts"
import type { NewNode } from "../engine/newNodes.ts"
import { stopFromData } from "../engine/stops.ts"

// A stop position or a platform, as the engine gives it (see stopFromData in engine/stops.ts).
export type StopElement = {
    type: string
    id: number
    member?: boolean | null
    latLng?: [number, number]
    tags?: Record<string, string>
    name?: string
    groupName?: string
    highway?: string | null
    public_transport?: string
    // the stop area relation it is a member of, if any
    stopArea?: number | null
    // a platform mapped as a way: its points (see engine/stops.ts)
    outline?: [number, number][] | undefined
    holes?: [number, number][][] | undefined
}

// The user's choice of entry and exit at a stop.
export type EntryExitChoice = "entry_and_exit" | "entry_only" | "exit_only"

// A platform, with the stop position it is paired with or none, or a stop
// position alone. entryExit: the user's choice, if any
export type StopCollection =
    | { platform: StopElement; stop: StopElement | null; entryExit?: EntryExitChoice | null }
    | { platform: null; stop: StopElement; entryExit?: EntryExitChoice | null }

// A collection with neither element. The engine makes none, but the functions
// below that only read what a collection has take one as having nothing.
export type EmptyCollection = { platform: null; stop: null; entryExit?: EntryExitChoice | null }

// A member of a relation, as the engine gives a route's members.
export type RouteMember = { type: string; id: number; role: string }

// The element a collection is known by.
export const stopElement = (collection: StopCollection | EmptyCollection): StopElement | null => collection.platform ?? collection.stop ?? null

// The keys of all elements of a collection: the platform's, the stop position's.
export const stopKeys = (collection: StopCollection | EmptyCollection): string[] =>
    [collection.platform, collection.stop].filter((element): element is StopElement => Boolean(element)).map((element) => `${element.type},${element.id}`)

// The key of a collection: of both elements for a pair ("way,1+node,2"),
// otherwise of the one there is. null for an empty collection.
export const collectionKey = (collection: StopCollection | EmptyCollection): string | null => stopKeys(collection).join("+") || null

// The element by which a collection with the given key is looked for when it
// is no longer there as it was.
export const looseElement = (key: string): string => key.split("+")[0] ?? ""

// The index of the collection that a remembered key stands for, or -1.
export const findCollection = (stops: StopCollection[], key: string): number => {
    const exact = stops.findIndex((collection) => collectionKey(collection) === key)
    return exact !== -1 ? exact : stops.findIndex((collection) => stopKeys(collection).includes(looseElement(key)))
}

export const isStopMember = (collection: StopCollection | EmptyCollection): boolean => stopElement(collection)?.member === true

// The keys of the collections on the route. One on the route has an element, so a key.
// TODO(ts-migration): cast to string[], not checked
export const stopMemberKeys = (stops: (StopCollection | EmptyCollection)[] | null | undefined): string[] => (stops ?? []).filter(isStopMember).map(collectionKey) as string[]

// The keys by which a collection takes on what is remembered of a collection
// that is no longer there as it was. A platform that the user paired by hand
// (see pinned in applyPairs) decides alone: its stop position may have been
// on the route by itself before, and the pair is not on the route for that.
const looseKeys = (collection: StopCollection | EmptyCollection, pinned: ReadonlySet<string>): string[] => {
    const keys = stopKeys(collection)
    return collection.platform && pinned.has(keys[0] ?? "") ? keys.slice(0, 1) : keys
}

// Makes exactly the collections that the given keys stand for members,
// platform and stop position alike. pinned: the platforms the user paired by
// hand (see pinnedPlatforms).
export const setStopMembers = (stops: (StopCollection | EmptyCollection)[], memberKeys: Iterable<string | null>, pinned: ReadonlySet<string> = new Set()): void => {
    const remembered = new Set(memberKeys)
    const present = new Set(stops.map(collectionKey))

    // what is remembered but not there as it was is looked for by one element
    const loose = new Set([...remembered].filter((key): key is string => key !== null && !present.has(key)).map(looseElement))

    for (const collection of stops) {
        if (!stopElement(collection)) continue

        const member = remembered.has(collectionKey(collection)) || looseKeys(collection, pinned).some((key) => loose.has(key))
        if (collection.platform) collection.platform.member = member
        if (collection.stop) collection.stop.member = member
    }
}

// --- entry and exit ---

// The user's choice of entry and exit at a stop (see ENTRY_EXIT_CHOICES), kept
// on the collection as `entryExit`, and remembered like membership: by the
// collection's key. It stays with the stop when the stop is taken off the
// route, and applies again when it is put back.
//
// Finding a remembered choice again is more careful than finding membership:
// a choice that lands on the wrong stop is uploaded as that stop's role. A
// collection that is there as it was gets its own choice. One that is not
// there any more hands its choice on only as its membership is handed on (see
// setStopMembers): to the collections with its loose element, if it was on the
// route, and never to a collection that is remembered itself or already has a
// choice. Otherwise the choice is dropped.

// TODO(ts-migration): cast to readonly unknown[], not checked
export const isEntryExitChoice = (choice: unknown): choice is EntryExitChoice => (ENTRY_EXIT_CHOICES as readonly unknown[]).includes(choice)

// { collection key: choice } of the collections that have one.
export const entryExitChoices = (stops: StopCollection[] | null | undefined): Record<string, EntryExitChoice> =>
    Object.fromEntries(
        // TODO(ts-migration): cast to EntryExitChoice, not checked
        (stops ?? []).filter((collection) => isEntryExitChoice(collection.entryExit)).map((collection) => [collectionKey(collection), collection.entryExit as EntryExitChoice]),
    )

// Gives the collections their remembered choices (as above). memberKeys: the
// keys of the collections that were on the route, as setStopMembers takes
// them; pinned: as there. Unreadable choices are left out.
export const setEntryExitChoices = (
    stops: StopCollection[],
    choices: Record<string, unknown> | null | undefined,
    memberKeys: (string | null)[] = [],
    pinned: ReadonlySet<string> = new Set(),
): void => {
    const remembered = Object.entries(choices ?? {}).filter((entry): entry is [string, EntryExitChoice] => isEntryExitChoice(entry[1]))
    const present = new Set(stops.map(collectionKey))
    const known = new Set([...remembered.map(([key]) => key), ...memberKeys])
    const members = new Set(memberKeys)

    const byKey = new Map<string | null, EntryExitChoice>(remembered)
    for (const collection of stops) {
        const choice = byKey.get(collectionKey(collection))
        if (choice) collection.entryExit = choice
    }

    for (const [key, choice] of remembered) {
        if (present.has(key) || !members.has(key)) continue
        const loose = looseElement(key)
        for (const collection of stops) {
            if (collection.entryExit || known.has(collectionKey(collection)) || !looseKeys(collection, pinned).includes(loose)) continue
            collection.entryExit = choice
        }
    }
}

// The collections that an entry and exit change to the given key is to be
// applied to, given the choice they should have now (before the change is
// done or undone): the collection with that key, if it is there. Otherwise
// those with its loose element that have that choice, as only a choice that
// is still as the change left it can be told to be this one; when that is no
// choice, only those on the route, as a choice is only made for those.
export const findEntryExitCollections = (stops: StopCollection[], key: string, current: EntryExitChoice | null): number[] => {
    const exact = stops.findIndex((collection) => collectionKey(collection) === key)
    if (exact !== -1) return [exact]
    const loose = looseElement(key)
    const indexes: number[] = []
    for (const [index, collection] of stops.entries()) {
        if (!stopKeys(collection).includes(loose) || (collection.entryExit ?? null) !== current) continue
        if (current === null && !isStopMember(collection)) continue
        indexes.push(index)
    }
    return indexes
}

// A role as the engine gives it for entry and exit: the kind, and the choice.
const ROLE_FORM = /^(stop|platform)(_entry_only|_exit_only)?$/

// The choice in effect at a stop, by the roles its members have in a
// calculated route: one of ENTRY_EXIT_CHOICES, or null when the stop is not
// in the route's members, or its members do not all say the same in those
// plain forms (another role, such as "platform_on_demand", is none of the
// three).
export const entryExitInEffect = (collection: StopCollection, routeMembers: RouteMember[] | null | undefined): EntryExitChoice | null => {
    const keys = new Set(stopKeys(collection))
    const roles = (routeMembers ?? []).filter((m) => keys.has(`${m.type},${m.id}`)).map((m) => ROLE_FORM.exec(m.role))
    if (roles.length === 0 || roles.some((match) => !match)) return null
    // every role matched, as checked above; the pattern only allows these choices
    // TODO(ts-migration): cast to RegExpExecArray, not checked
    const choices = new Set(roles.map((match) => ((match as RegExpExecArray)[2] ? (match as RegExpExecArray)[2]?.slice(1) : "entry_and_exit") as EntryExitChoice))
    return choices.size === 1 ? ([...choices][0] ?? null) : null
}

// --- stops the user added (see newStops.ts) ---

export const newNodeKey = (node: NewNode): string => `node,${node.id}`

// The node as a stop element, as the engine gives those it downloads.
export const newStopElement = (node: NewNode): StopElement => {
    const [lat, lon] = node.latLng
    const { name, groupName, highway, public_transport } = stopFromData({ type: "node", id: node.id, lat, lon, tags: node.tags })
    return { type: "node", id: node.id, latLng: node.latLng, tags: node.tags, name, groupName, highway, public_transport }
}

// --- pairs made by hand ---

// The engine pairs platforms with stop positions anew on every download, and
// sometimes puts a platform with the wrong one. The user can then pair them by
// hand: a pair, kept by the platform's key, says which stop position the
// platform goes with ("node,456"), or null for none, the platform standing
// alone. A platform without one keeps the engine's pairing.
//
// A pair is laid over the engine's collections (see applyPairs) after every
// download, so it holds whatever the engine makes of the map. One whose
// platform or stop position is not loaded waits for a download that brings
// it.
export type Pairs = Record<string, string | null>

const keyOf = (element: StopElement): string => `${element.type},${element.id}`

const copyCollection = (collection: StopCollection): StopCollection =>
    collection.platform
        ? { ...collection, platform: { ...collection.platform }, stop: collection.stop ? { ...collection.stop } : collection.stop }
        : { ...collection, platform: collection.platform, stop: { ...collection.stop } }

// Lays one pair over the collections, in place.
const applyPair = (stops: StopCollection[], platformKey: string, stopKey: string | null): void => {
    const own = stops.flatMap((collection) => (collection.platform && keyOf(collection.platform) === platformKey ? [collection] : []))
    const [first] = own
    if (first === undefined) return

    const stop = stopKey === null ? null : stops.find((collection) => collection.stop && keyOf(collection.stop) === stopKey)?.stop
    if (stop === undefined) return

    // The platform ends up in one collection: the one that already has the
    // stop position, so that what stays as it was stays where it was, or else
    // the first. A platform between two tracks loses the other.
    const kept = own.find((collection) => (collection.stop ? keyOf(collection.stop) : null) === stopKey) ?? first
    const before = own.map((collection) => collection.stop).filter((element): element is StopElement => Boolean(element))

    for (let index = stops.length - 1; index >= 0; index--) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const collection = stops[index]!
        if (collection === kept) continue
        if (own.some((element) => element === collection)) {
            stops.splice(index, 1)
            continue
        }
        // Whatever else had the stop position loses it: a platform stays on
        // its own, a stop position on its own goes, as it is in the pair now.
        if (stop && collection.stop && keyOf(collection.stop) === stopKey) {
            if (collection.platform) collection.stop = null
            else stops.splice(index, 1)
        }
    }

    // The stop position goes on the route or off it with its platform: the
    // two are one stop.
    kept.stop = stop ? { ...stop, member: kept.platform.member ?? null } : null

    // The platform's stop positions that are now in no collection stand alone,
    // off the route until the user puts them there.
    for (const element of before) {
        const key = keyOf(element)
        if (key === stopKey || stops.some((collection) => collection.stop && keyOf(collection.stop) === key)) continue
        stops.push({ platform: null, stop: { ...element, member: false } })
    }
}

// The engine's collections with the user's pairs laid over them: each paired
// platform in exactly one collection, with the stop position it was paired
// with, or alone. Collections keep their order; stop positions left on their
// own come last. Every collection and element is a copy, as each collection
// is on the route or not by itself; the engine's collections are left as they
// were. Pairs are laid in the order of their platforms' keys, so the result
// is the same however they were made. newNodes: the stops the user added (see
// newStops.ts). A stop position is among the stops when a pair points at it,
// a platform when its pair names a stop position that is there.
export const applyPairs = (collections: StopCollection[], pairs: Pairs | null | undefined, newNodes: NewNode[] = []): StopCollection[] => {
    const stops = collections.map(copyCollection)
    const paired = new Set(Object.values(pairs ?? {}))
    for (const node of newNodes.filter(isOnWay)) if (paired.has(newNodeKey(node))) stops.push({ platform: null, stop: newStopElement(node) })
    // after the stop positions: a new platform may be paired with a new one
    for (const node of newNodes.filter((node) => !isOnWay(node)))
        if (stops.some((collection) => collection.stop && keyOf(collection.stop) === pairs?.[newNodeKey(node)])) stops.push({ platform: newStopElement(node), stop: null })
    for (const [platformKey, stopKey] of Object.entries(pairs ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) applyPair(stops, platformKey, stopKey)
    return stops
}

// The platforms whose pair is laid over the collections as it says: the
// pairs that wait for a download do not count.
export const pinnedPlatforms = (stops: StopCollection[], pairs: Pairs | null | undefined): Set<string> => {
    const pinned = new Set<string>()
    for (const [platformKey, stopKey] of Object.entries(pairs ?? {})) {
        const own = stops.filter((collection) => collection.platform && keyOf(collection.platform) === platformKey)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (own.length === 1 && (own[0]!.stop ? keyOf(own[0]!.stop) : null) === stopKey) pinned.add(platformKey)
    }
    return pinned
}

// The pairs of a draft, or none where they cannot be read.
export const pairsOf = (saved: unknown): Pairs =>
    typeof saved === "object" && saved !== null && !Array.isArray(saved)
        ? Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, string | null] => entry[1] === null || typeof entry[1] === "string"))
        : {}

// Carries what the user chose of each collection, membership and entry and
// exit, from one list of collections to another, by the collection's key
// alone: a collection that the pairs made anew is off the route and has no
// choice, for the caller to give it what it should have. The collections of
// `to` are changed in place.
export const carryStopChoices = (from: StopCollection[], to: StopCollection[]): StopCollection[] => {
    const byKey = new Map(from.map((collection) => [collectionKey(collection), collection]))
    // as the element had it, also where it had none
    const carry = (element: StopElement, old: StopElement | null | undefined) => {
        if (old?.member === undefined) delete element.member
        else element.member = old.member
    }
    for (const collection of to) {
        const old = byKey.get(collectionKey(collection))
        if (collection.platform) {
            if (old) carry(collection.platform, old.platform)
            else collection.platform.member = false
        }
        if (collection.stop) {
            if (old) carry(collection.stop, old.stop)
            else collection.stop.member = false
        }
        if (old && isEntryExitChoice(old.entryExit)) collection.entryExit = old.entryExit
        else delete collection.entryExit
    }
    return to
}

// --- the vehicle ---

// The vehicles there are stop pins for.
export const STOP_KINDS = ["bus", "trolleybus", "tram", "subway", "train"] as const
export type StopKind = (typeof STOP_KINDS)[number]

// The vehicle that the stops of a route show, by its tags (route=bus,
// trolleybus, tram, subway or train): one of STOP_KINDS, and a bus for any other or none.
export const stopKindOf = (tags: Record<string, string> | null | undefined): StopKind => {
    // TODO(ts-migration): cast to string, not checked
    const vehicle = tags?.[tags["type"] as string]
    // TODO(ts-migration): cast to readonly unknown[], not checked
    return (STOP_KINDS as readonly unknown[]).includes(vehicle) ? (vehicle as StopKind) : "bus"
}
