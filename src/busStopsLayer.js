// The stops on the map: draws those of the session, and turns clicks on them
// into changes.
import RBush from "rbush"
import { clearBusStopsPopup, entryExitText, markEntryExit, showContextMenu } from "./stopPopup.js"
import { entryExitEntry, stopEntry } from "./core/history.js"
import { collectionKey, entryExitInEffect, isStopMember, stopElement, stopKeys, stopKindOf } from "./core/stops.ts"
import { routeRefsHtml, stopLabel } from "./core/text.ts"
import { memberSegmentBoxes, visibleStops } from "./core/visibility.ts"
import { WARNING_STOPS_FAR_AWAY, WARNING_STOPS_NOT_REACHED } from "./engine/codes.js"
import { typedId } from "./engine/stops.js"
import { setMapHandlers, showStops } from "./mapView.js"
import { session } from "./session.js"

// A spatial index of the surroundings of the route (see core/visibility.ts), for
// showing the stops near it. It follows the ways on the route.
let surroundings = null

const indexSurroundings = () => {
    if (!session.ways) {
        surroundings = null
        return
    }

    surroundings = new RBush()
    surroundings.load(memberSegmentBoxes(session.ways))
}

// The stops checked off in the summary, while it is shown: the keys of their
// elements, as stopKeys gives them (see submitView.js).
let checkedKeys = new Set()

export const showCheckedStops = (keys) => {
    checkedKeys = keys
    draw()
}

// The stops that the warnings of the route name, as they name them ("node/104").
const STOP_WARNINGS = [WARNING_STOPS_FAR_AWAY, WARNING_STOPS_NOT_REACHED]
let warnedIds = new Set()

// Each stop pin has a ring when it is checked off, and another when a warning names it.
const withRings = (shownStop) => {
    const collection = session.stops[shownStop.index]
    const elements = [collection.platform, collection.stop].filter(Boolean)
    return {
        ...shownStop,
        checked: shownStop.member && stopKeys(collection).some((key) => checkedKeys.has(key)),
        warned: elements.some((element) => warnedIds.has(typedId(element))),
    }
}

// Under the name that shows when a stop is pointed at, the lines that serve it.
const withRouteRefs = (shownStop) => ({
    ...shownStop,
    name: shownStop.name + routeRefsHtml(session.stops[shownStop.index], session.tags?.ref),
})

// Shown are the member stops, and the others near a member way.
const draw = () => {
    const isNearRoute = (latLng) =>
        surroundings.search({ minX: latLng[0], minY: latLng[1], maxX: latLng[0], maxY: latLng[1] }).length > 0

    const shown = session.stops && surroundings ? visibleStops(session.stops, isNearRoute).map(withRings).map(withRouteRefs) : []

    // the pins show the vehicle of the route: route=bus, trolleybus or tram
    showStops(shown, stopKindOf(session.tags))
}

const redrawAll = () => {
    clearBusStopsPopup()
    indexSurroundings()
    draw()
}

session.on("load", redrawAll)
session.on("clear", () => {
    warnedIds = new Set()
    redrawAll()
})

// The rings of the warnings follow the route. While a change is being
// calculated, those of the route before stay, rather than blink.
session.on("route", ({ route, pending }) => {
    if (pending) return
    const ids = new Set((route?.warnings ?? []).filter((warning) => STOP_WARNINGS.includes(warning.code)).flatMap((warning) => warning.extra))
    if (ids.size === warnedIds.size && [...ids].every((id) => warnedIds.has(id))) return
    warnedIds = ids
    draw()
})

session.on("edit", ({ changes }) => {
    if (changes.stops.length > 0 || changes.entryExit?.length > 0) clearBusStopsPopup()
    if (changes.ways.length > 0) indexSurroundings()
    // the tags say which vehicle the pins show
    if (changes.ways.length > 0 || changes.stops.length > 0 || changes.tags?.length > 0) draw()
})

const stopAt = (index) => (session.stops?.[index] ? stopElement(session.stops[index]) : null)

// The choice in effect at a stop on the route, as its popup marks it: read
// from the route's members, which have the roles the engine gave; without a
// route, the user's own choice if there is one.
const entryExitOf = (collection) => entryExitInEffect(collection, session.route?.members) ?? collection.entryExit ?? null

// The stop's number in the stop list (its first pass, for a stop the route passes twice), or
// null while there is no route or the route does not reach it.
const routeNumberOf = (collection) => {
    const key = collectionKey(collection)
    const index = session.route?.busStops.findIndex((other) => collectionKey(other) === key) ?? -1
    return index === -1 ? null : index + 1
}

// the stop whose popup offers the choices, while it may be open
let choicesFor = null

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

setMapHandlers({
    stopClick: (index) => {
        const stop = stopAt(index)
        if (!stop) return

        const collection = session.stops[index]
        const member = !stop.member
        session.commit(stopEntry(`${member ? "Add" : "Remove"} ${stopLabel(collection)}`, collection, member))
    },
    stopContextMenu: (index, latLng) => {
        const stop = stopAt(index)
        if (!stop) return

        // a stop on the route offers the choice of entry and exit
        const collection = session.stops[index]
        const entryExit = isStopMember(collection)
            ? {
                  choice: entryExitOf(collection),
                  choose: (choice) => {
                      session.commit(entryExitEntry(`Set ${stopLabel(collection)} to ${entryExitText(choice).toLowerCase()}`, collection, choice))
                  },
              }
            : null
        choicesFor = entryExit ? index : null
        showContextMenu(latLng, stop, entryExit, entryExit ? routeNumberOf(collection) : null)
    },
})
