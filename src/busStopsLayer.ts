// The stops on the map: draws those of the session, and turns clicks on them
// into changes.
import RBush from "rbush"
import { clearBusStopsPopup, entryExitText, markEntryExit, showContextMenu, stopMenu } from "./stopPopup.ts"
import type { StopAction, StopMenu } from "./stopPopup.ts"
import { entryExitEntry, newPlatformEntry, newStopEntry, pairEntry, replaceMemberEntry, stopEntry } from "./core/history.ts"
import { newPlatformNode, newStopNode, offersNewPlatform, offersNewStop, placementAt, platformPlacementAt } from "./core/newStops.ts"
import { collectionKey, entryExitInEffect, isEntryExitChoice, isStopMember, stopElement, stopKeys, stopKindOf } from "./core/stops.ts"
import { routeRefsHtml, stopLabel } from "./core/text.ts"
import { memberSegmentBoxes, pairDrawing, visibleStops } from "./core/visibility.ts"
import { WARNING_STOPS_FAR_AWAY, WARNING_STOPS_NOT_REACHED } from "./engine/codes.ts"
import { PLATFORM, typedId } from "./engine/stops.ts"
import type { UnmatchedMember } from "./engine/stops.ts"
import type { RouteStop } from "./engine/relationBuilder.ts"
import { map, showOnMap } from "./map.ts"
import { setMapHandlers, setPicking, showStops } from "./mapView.ts"
import type { NewStopAt, PickKind, StopPart } from "./mapView.ts"
import { session } from "./session.ts"
import { byId } from "./elements.ts"
import type { Box, ShownStop } from "./core/visibility.ts"
import type { EntryExitChoice, StopCollection, StopElement } from "./core/stops.ts"
import type { LatLng } from "./engine/geo.ts"

// A spatial index of the surroundings of the route (see core/visibility.ts), for
// showing the stops near it. It follows the ways on the route.
let surroundings: RBush<Box> | null = null

const indexSurroundings = () => {
    if (!session.ways) {
        surroundings = null
        return
    }

    surroundings = new RBush<Box>()
    surroundings.load(memberSegmentBoxes(session.ways))
}

// The stops checked off in the summary, while it is shown: the keys of their
// elements, as stopKeys gives them (see stopList.tsx).
let checkedKeys: Set<string> = new Set()

export const showCheckedStops = (keys: Set<string>): void => {
    checkedKeys = keys
    draw()
}

// The stops that the warnings of the route name, as they name them ("node/104"): an error
// for one the route does not reach, a warning for one far from it.
const STOP_WARNINGS = [WARNING_STOPS_NOT_REACHED, WARNING_STOPS_FAR_AWAY]
let warnedIds: Map<string, "error" | "warning"> = new Map()

// Each stop pin has a ring when it is checked off, and a halo when a warning names it.
// stops: the session's, which the shown stops index.
const withRings = (stops: StopCollection[]) => (shownStop: ShownStop) => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const collection = stops[shownStop.index]!
    const elements = [collection.platform, collection.stop].filter((element) => element !== null)
    return {
        ...shownStop,
        checked: shownStop.member && stopKeys(collection).some((key) => checkedKeys.has(key)),
        // the worse of the two, when the platform and the stop position differ
        warned: (["error", "warning"] as const).find((level) => elements.some((element) => warnedIds.get(typedId(element)) === level)),
    }
}

// Under the name that shows when a stop is pointed at, the lines that serve it.
// stops: as for withRings.
const withRouteRefs = (stops: StopCollection[]) => <S extends ShownStop>(shownStop: S) => ({
    ...shownStop,
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    name: shownStop.name + routeRefsHtml(stops[shownStop.index]!, session.tags?.["ref"]),
})

// What tells a platform from a stop position on the map, and a pair's line and circle.
// stops: as for withRings.
const withPair = (stops: StopCollection[]) => <S extends ShownStop>(shownStop: S) => ({
    ...shownStop,
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    ...pairDrawing(stops[shownStop.index]!, shownStop.latLng),
})

// Which of a stop's elements the waiting pick started from, if any.
const withPickSource = (stops: StopCollection[]) => <S extends ShownStop>(shownStop: S) => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { platform, stop } = stops[shownStop.index]!
    const isSource = (element: StopElement | null | undefined) => Boolean(element && pending?.mode === "pair" && elementKey(element) === pending.key)
    return { ...shownStop, source: isSource(platform) ? ("platform" as const) : isSource(stop) ? ("stop" as const) : undefined }
}

// Shown are the member stops, and the others near a member way.
const draw = () => {
    const isNearRoute = (latLng: LatLng) =>
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        surroundings!.search({ minX: latLng[0], minY: latLng[1], maxX: latLng[0], maxY: latLng[1] }).length > 0

    const stops = session.stops
    const shown = stops && surroundings ? visibleStops(stops, isNearRoute).map(withRings(stops)).map(withRouteRefs(stops)).map(withPair(stops)).map(withPickSource(stops)) : []

    // the pins show the vehicle of the route: route=bus, trolleybus, tram, subway or train
    showStops(shown, stopKindOf(session.tags))
}

const redrawAll = () => {
    clearBusStopsPopup()
    indexSurroundings()
    draw()
}

session.on("load", () => {
    // a download makes the collections anew, so the one waiting for its partner is gone,
    // and the members the route cannot use are found anew
    setPending(null)
    redrawAll()
})
session.on("clear", () => {
    warnedIds = new Map()
    setPending(null)
    redrawAll()
})

// The halos of the warnings follow the route. While a change is being
// calculated, those of the route before stay, rather than blink.
session.on("route", ({ route, pending }) => {
    if (pending) return
    const ids = new Map<string, "error" | "warning">()
    // the errors last, so that they win for a stop both name
    for (const code of [...STOP_WARNINGS].reverse())
        for (const warning of route?.warnings ?? [])
            if (warning["code"] === code)
                // TODO(ts-migration): cast to string[], not checked
                for (const id of warning["extra"] as string[]) ids.set(id, code === WARNING_STOPS_NOT_REACHED ? "error" : "warning")
    if (ids.size === warnedIds.size && [...ids].every(([id, level]) => warnedIds.get(id) === level)) return
    warnedIds = ids
    draw()
})

session.on("edit", ({ changes }) => {
    if (changes.stops.length > 0 || (changes.entryExit?.length ?? 0) > 0 || changes.pairs?.length) clearBusStopsPopup()
    // a pairing makes the list of collections anew, so a pick that was waiting is let go
    if (changes.pairs?.length) setPending(null)
    if (changes.ways.length > 0) indexSurroundings()
    // the tags say which vehicle the pins show
    if (changes.ways.length > 0 || changes.stops.length > 0 || (changes.tags?.length ?? 0) > 0 || changes.pairs?.length) draw()
})

const stopAt = (index: number) => (session.stops?.[index] ? stopElement(session.stops[index]) : null)

// The choice in effect at a stop on the route, as its popup marks it: read
// from the route's members, which have the roles the engine gave; without a
// route, the user's own choice if there is one.
// a route stop carries the choice as the page gave it, which is one of the choices or none
const entryExitOf = (collection: RouteStop): EntryExitChoice | null =>
    entryExitInEffect(collection, session.route?.members) ?? (isEntryExitChoice(collection.entryExit) ? collection.entryExit : null)

// The choice in effect at a stop, for the stop list to mark it (see entryExitOf).
export const entryExitChoiceOf = (collection: RouteStop): EntryExitChoice | null => entryExitOf(collection)

// The stop's number in the stop list (its first pass, for a stop the route passes twice), or
// null while there is no route or the route does not reach it.
const routeNumberOf = (collection: RouteStop): number | null => {
    const key = collectionKey(collection)
    const index = session.route?.busStops.findIndex((other) => collectionKey(other) === key) ?? -1
    return index === -1 ? null : index + 1
}

// the stop whose popup offers the choices, while it may be open
let choicesFor: number | null = null

// A new route can change the choice in effect: the popup follows it.
session.on("route", () => {
    if (choicesFor === null) return
    const collection = session.stops?.[choicesFor]
    if (collection && isStopMember(collection)) markEntryExit(entryExitOf(collection))
    else {
        clearBusStopsPopup()
        choicesFor = null
    }
})

// --- pairing a platform and a stop position by hand ---

// The engine pairs each platform with a stop position, and sometimes picks the
// wrong one. The menu of a platform or of a stop position on its own offers
// "Pair with stop" or "Pair with platform", the first marked "✓ Paired" on a
// platform that has a stop position, which can also be unpaired. So does the
// badge of the missing one in the stop list. Pairing then waits for a click on
// the other kind: a banner over the map says so, the map fades all else, and
// the panel is locked but for the row it started from. Escape or a Cancel
// button lets it go. A stop position is picked by its circle beside a platform,
// or by its own circle when it stands alone; a platform by its pin, line or
// area. The pair replaces whatever either was paired with, and is on the route
// when either of the two was (see pairEntry in history.ts).
//
// A platform with no stop position near it can also be given a new one, by a
// click on the road of the route beside it, and a stop position with no
// platform a new platform, by a click beside its road (see core/newStops.ts).

// A member of the relation that the route cannot use as it is (see
// engine/stops.ts) is replaced the same way: its warning's Replace button
// waits for a click on a platform or a stop position, whichever its role asks
// for, to take its place (see replaceMemberEntry in history.ts).

// What waits for a click on the map: a platform or stop position waiting for
// its partner, with the key of its element ("way,123", as stopKeys gives it),
// its name for the banner, and which kind it is; or a member of the relation
// waiting for the element that replaces it.
type Pending = { mode: "pair"; key: string; name: string; kind: PickKind } | { mode: "replace"; member: UnmatchedMember }
let pending: Pending | null = null

const pickBanner = byId("pick-banner", HTMLElement)
byId("pick-banner-cancel", HTMLButtonElement).onclick = () => setPending(null)

// The kind of element a click has to pick for what waits.
const wantedKind = (waiting: Pending): PickKind => {
    if (waiting.mode === "replace") return waiting.member.kind === PLATFORM ? "platform" : "stop"
    return waiting.kind === "platform" ? "stop" : "platform"
}

const KIND_NAMES: Record<PickKind, string> = { platform: "platform", stop: "stop position" }

// What the pick is for, as the banner says it under what to pick.
const purposeOf = (waiting: Pending): string => {
    if (waiting.mode === "pair") return `To pair with ${waiting.name} (${KIND_NAMES[waiting.kind]})`
    const { name, key } = waiting.member
    return `To replace ${name || `Unnamed ${KIND_NAMES[wantedKind(waiting)]}`} (${key})`
}

// The stop list marks the row a pick started from, and locks the rest of the panel (see stopList.tsx):
// the kind wanted, and the key of the element or of the member it started from.
export type Picking = { wanted: PickKind; element: string } | { wanted: PickKind; member: string }
const pickListeners: ((picking: Picking | null) => void)[] = []
export const onPickChange = (listener: (picking: Picking | null) => void): number => pickListeners.push(listener)

export const currentPick = (): Picking | null => {
    if (!pending) return null
    const wanted = wantedKind(pending)
    return pending.mode === "pair" ? { wanted, element: pending.key } : { wanted, member: pending.member.key }
}

// The platform that waits for a stop position, when it can be given a new one.
const platformForNewStop = (waiting: Pending): StopElement | null => {
    if (waiting.mode !== "pair" || waiting.kind !== "platform" || !session.stops || !session.ways) return null
    const platform = session.stops.flatMap((c) => c.platform ?? []).find((element) => elementKey(element) === waiting.key)
    return platform && offersNewStop(platform, session.ways, session.tags) ? platform : null
}

const newStopFor =
    (platform: StopElement): NewStopAt =>
    (pointer, within) => {
        const placement = session.ways && placementAt(pointer, platform, session.ways, within)
        if (!placement) return null
        const create = () => {
            setPending(null)
            const node = newStopNode(placement, platform, session.newNodes, stopKindOf(session.tags))
            session.commit(newStopEntry(`Add a stop position for ${elementName(platform)}`, elementKey(platform), node, session))
        }
        return { latLng: placement.latLng, create }
    }

// The stop position that waits for a platform, when it can be given a new one.
const stopForNewPlatform = (waiting: Pending): StopElement | null => {
    if (waiting.mode !== "pair" || waiting.kind !== "stop" || !session.stops || !session.ways) return null
    const stop = session.stops.flatMap((c) => (c.platform ? [] : c.stop)).find((element) => elementKey(element) === waiting.key)
    return stop && offersNewPlatform(stop, session.ways, session.tags) ? stop : null
}

const newPlatformFor =
    (stop: StopElement): NewStopAt =>
    (pointer) => {
        const latLng = session.ways && platformPlacementAt(pointer, stop, session.ways)
        if (!latLng) return null
        const create = () => {
            setPending(null)
            const node = newPlatformNode(latLng, stop, session.newNodes, stopKindOf(session.tags))
            session.commit(newPlatformEntry(`Add a platform for ${elementName(stop)}`, elementKey(stop), node, session))
        }
        return { latLng, create, platform: true }
    }

function setPending(next: Pending | null): void {
    if (!next && !pending) return
    pending = next
    pickBanner.classList.toggle("d-none", !next)
    map.getCanvas().classList.toggle("pairing", Boolean(next))
    const platform = next && platformForNewStop(next)
    const stop = next && stopForNewPlatform(next)
    if (next) {
        const what = platform
            ? "Pick a stop position, or click the road to add one"
            : stop
              ? "Pick a platform, or click beside the road to add one"
              : `Pick a ${KIND_NAMES[wantedKind(next)]} on the map`
        // set as text, so a name from OSM is never parsed as HTML
        byId("pick-banner-what", HTMLElement).textContent = what
        byId("pick-banner-for", HTMLElement).textContent = purposeOf(next)
    }
    setPicking(next ? wantedKind(next) : null, platform ? newStopFor(platform) : stop ? newPlatformFor(stop) : null)
    draw()
    for (const listener of pickListeners) listener(currentPick())
}

export const cancelPick = (): void => setPending(null)

document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setPending(null)
})

// Waits for a click on the element that takes the place of the member, with
// the map on where the member is, when that is known.
export const startReplacingMember = (member: UnmatchedMember): void => {
    if (member.latLng) showOnMap(member.latLng, 19)
    setPending({ mode: "replace", member })
}

// The key of an element, as stopKeys gives it.
const elementKey = (element: StopElement): string => `${element.type},${element.id}`
const elementName = (element: StopElement): string =>
    element.name || (Number(element.id) < 0 ? (element.public_transport === PLATFORM ? "new platform" : "new stop position") : typedId(element))

const pair = (platform: StopElement, stop: StopElement | null): void => {
    const label = stop ? `Pair ${elementName(platform)} with ${elementName(stop)}` : `Unpair ${elementName(platform)}`
    session.commit(pairEntry(label, elementKey(platform), stop ? elementKey(stop) : null, session))
}

// Waits for the partner of a collection's platform, or of its stop position when it has no platform.
export const startPairing = (collection: RouteStop): void => {
    const element = stopElement(collection)
    if (element) setPending({ mode: "pair", key: elementKey(element), name: elementName(element), kind: collection.platform ? "platform" : "stop" })
}

// What the menu of a collection offers for pairing, after the design's stop and
// platform menu.
const pairingActions = (collection: StopCollection): StopAction[] => {
    const { platform, stop } = collection
    if (platform) {
        const actions: StopAction[] = [
            {
                icon: "link",
                label: "Pair with stop position",
                ...(stop ? { done: "Paired" } : {}),
                run: () => startPairing(collection),
            },
        ]
        if (stop) actions.push({ icon: "link_off", label: "Unpair stop position", run: () => pair(platform, null) })
        return actions
    }
    if (stop) return [{ icon: "link", label: "Pair with platform", run: () => startPairing(collection) }]
    return []
}

// The element of the given kind that a click picks: a stop position by the
// circle beside its platform or by the pin of one alone, a platform by its pin.
const pickedElement = (collection: StopCollection, part: StopPart, kind: "platform" | "stop"): StopElement | null => {
    if (kind === "platform") return part === "pin" ? (collection.platform ?? null) : null
    return part === "stop" || !collection.platform ? (collection.stop ?? null) : null
}

// A click while something waits: one on the kind wanted pairs the two, or
// replaces the member, and any other does nothing, so that the choice can
// still be made.
const finishPick = (waiting: Pending, collection: StopCollection, part: StopPart): void => {
    const picked = pickedElement(collection, part, wantedKind(waiting))
    if (!picked) return
    setPending(null)

    if (waiting.mode === "replace") {
        const { key } = waiting.member
        session.commit(replaceMemberEntry(`Replace ${key} with ${elementName(picked)}`, key, session, { collection, element: picked }))
        return
    }

    const partner = [...(session.stops ?? [])].flatMap((c) => [c.platform, c.stop]).find((element) => element && elementKey(element) === waiting.key)
    if (!partner) return
    if (waiting.kind === "platform") pair(partner, picked)
    else pair(picked, partner)
}

// The parts of the menu of a stop (session.stops[index]): its entry and exit when it is on the route,
// and its pairing. The map's popup and the stop list's menu both show them (see stopPopup.ts).
const stopMenuParts = (index: number) => {
    const stop = stopAt(index)
    const collection = session.stops?.[index]
    if (!stop || !collection) return null

    // a stop on the route offers the choice of entry and exit
    const entryExit = isStopMember(collection)
        ? {
              choice: entryExitOf(collection),
              choose: (choice: EntryExitChoice) => {
                  session.commit(entryExitEntry(`Set ${stopLabel(collection)} to ${entryExitText(choice).toLowerCase()}`, collection, choice))
              },
          }
        : null
    return { stop, entryExit, position: entryExit ? routeNumberOf(collection) : null, actions: pairingActions(collection) }
}

// The menu of a stop at a place on the map, as the map's right-click opens it.
export const openStopMenu = (index: number, latLng: LatLng): void => {
    setPending(null)
    const parts = stopMenuParts(index)
    if (!parts) return
    choicesFor = parts.entryExit ? index : null
    showContextMenu(latLng, parts.stop, parts.entryExit, parts.position, parts.actions)
}

// The same menu for the stop list, which shows it where its row was right-clicked (see stopList.tsx).
export const stopMenuFor = (index: number): StopMenu | null => {
    setPending(null)
    const parts = stopMenuParts(index)
    return parts ? stopMenu(parts.stop, parts.entryExit, parts.position, parts.actions) : null
}

setMapHandlers({
    stopClick: (index: number, part: StopPart) => {
        const clicked = session.stops?.[index]
        if (pending && clicked) return finishPick(pending, clicked, part)

        // a stop is found only where its collection is (see stopAt)
        const stop = stopAt(index)
        if (!stop || !clicked) return

        const member = !stop.member
        session.commit(stopEntry(`${member ? "Add" : "Remove"} ${stopLabel(clicked)}`, clicked, member, session))
    },
    stopContextMenu: (index: number, latLng: LatLng) => openStopMenu(index, latLng),
})
