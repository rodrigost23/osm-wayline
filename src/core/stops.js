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

import { ENTRY_EXIT_CHOICES } from "../engine/calcInput.js"

// The element a collection is known by.
export const stopElement = (collection) => collection.platform ?? collection.stop ?? null

// The keys of all elements of a collection: the platform's, the stop position's.
export const stopKeys = (collection) => [collection.platform, collection.stop].filter(Boolean).map((element) => `${element.type},${element.id}`)

// The key of a collection: of both elements for a pair ("way,1+node,2"),
// otherwise of the one there is. null for an empty collection.
export const collectionKey = (collection) => stopKeys(collection).join("+") || null

// The element by which a collection with the given key is looked for when it
// is no longer there as it was.
const looseElement = (key) => key.split("+")[0]

// The index of the collection that a remembered key stands for, or -1.
export const findCollection = (stops, key) => {
    const exact = stops.findIndex((collection) => collectionKey(collection) === key)
    return exact !== -1 ? exact : stops.findIndex((collection) => stopKeys(collection).includes(looseElement(key)))
}

export const isStopMember = (collection) => stopElement(collection)?.member === true

// The keys of the collections on the route.
export const stopMemberKeys = (stops) => (stops ?? []).filter(isStopMember).map(collectionKey)

// Makes exactly the collections that the given keys stand for members,
// platform and stop position alike.
export const setStopMembers = (stops, memberKeys) => {
    const remembered = new Set(memberKeys)
    const present = new Set(stops.map(collectionKey))

    // what is remembered but not there as it was is looked for by one element
    const loose = new Set([...remembered].filter((key) => !present.has(key)).map(looseElement))

    for (const collection of stops) {
        if (!stopElement(collection)) continue

        const member = remembered.has(collectionKey(collection)) || stopKeys(collection).some((key) => loose.has(key))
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

export const isEntryExitChoice = (choice) => ENTRY_EXIT_CHOICES.includes(choice)

// { collection key: choice } of the collections that have one.
export const entryExitChoices = (stops) =>
    Object.fromEntries((stops ?? []).filter((collection) => isEntryExitChoice(collection.entryExit)).map((collection) => [collectionKey(collection), collection.entryExit]))

// Gives the collections their remembered choices (as above). memberKeys: the
// keys of the collections that were on the route, as setStopMembers takes
// them. Unreadable choices are left out.
export const setEntryExitChoices = (stops, choices, memberKeys = []) => {
    const remembered = Object.entries(choices ?? {}).filter(([, choice]) => isEntryExitChoice(choice))
    const present = new Set(stops.map(collectionKey))
    const known = new Set([...remembered.map(([key]) => key), ...memberKeys])
    const members = new Set(memberKeys)

    const byKey = new Map(remembered)
    for (const collection of stops) {
        const choice = byKey.get(collectionKey(collection))
        if (choice) collection.entryExit = choice
    }

    for (const [key, choice] of remembered) {
        if (present.has(key) || !members.has(key)) continue
        const loose = looseElement(key)
        for (const collection of stops) {
            if (collection.entryExit || known.has(collectionKey(collection)) || !stopKeys(collection).includes(loose)) continue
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
export const findEntryExitCollections = (stops, key, current) => {
    const exact = stops.findIndex((collection) => collectionKey(collection) === key)
    if (exact !== -1) return [exact]
    const loose = looseElement(key)
    const indexes = []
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
export const entryExitInEffect = (collection, routeMembers) => {
    const keys = new Set(stopKeys(collection))
    const roles = (routeMembers ?? []).filter((m) => keys.has(`${m.type},${m.id}`)).map((m) => ROLE_FORM.exec(m.role))
    if (roles.length === 0 || roles.some((match) => !match)) return null
    const choices = new Set(roles.map((match) => (match[2] ? match[2].slice(1) : "entry_and_exit")))
    return choices.size === 1 ? [...choices][0] : null
}

// --- the vehicle ---

// The vehicles there are stop pins for.
export const STOP_KINDS = ["bus", "trolleybus", "tram"]

// The vehicle that the stops of a route show, by its tags (route=bus,
// trolleybus or tram): one of STOP_KINDS, and a bus for any other or none.
export const stopKindOf = (tags) => {
    const vehicle = tags?.[tags.type]
    return STOP_KINDS.includes(vehicle) ? vehicle : "bus"
}
