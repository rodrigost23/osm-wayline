// Which of the loaded ways and stops are shown on the map. No DOM.
import { stopElement, stopKeys } from "./stops.js"
import { stopNameHtml } from "./text.js"

// A stop that is not on the route is shown when it is this close to a way
// that is.
export const STOP_NEAR_WAY_METERS = 250

// The ids of the ways to show: those on the route, and the ways connected to
// them (the candidates for the next click). ways: { id: way }.
export const visibleWayIds = (ways) => {
    const visible = new Set()

    for (const way of Object.values(ways)) {
        if (!way.member) continue

        // the way itself ..
        visible.add(way.id)

        // .. and all the ways it is connected to
        for (const connectedWayId of way.connectedTo) visible.add(connectedWayId)
    }

    return [...visible]
}

// A box around every segment of every way on the route, grown by the distance
// above, for a spatial index: a point inside one of them is "near the route".
// The boxes are { minX, minY, maxX, maxY } with X the latitude and Y the
// longitude, in degrees.
export const memberSegmentBoxes = (ways, maxDistanceMeters = STOP_NEAR_WAY_METERS) => {
    const maxDistance = maxDistanceMeters / 111111
    const boxes = []

    for (const way of Object.values(ways)) {
        if (!way.member) continue

        for (let i = 0; i < way.latLngs.length - 1; i++) {
            const start = way.latLngs[i]
            const end = way.latLngs[i + 1]

            boxes.push({
                minX: Math.min(start[0], end[0]) - maxDistance,
                minY: Math.min(start[1], end[1]) - maxDistance,
                maxX: Math.max(start[0], end[0]) + maxDistance,
                maxY: Math.max(start[1], end[1]) + maxDistance,
            })
        }
    }

    return boxes
}

// Where the pin of each collection goes: on its platform, or on its stop
// position when it has no platform. A platform that is in several collections
// (one for the stop position on each of two tracks, say) would put their pins
// on top of each other, and only one of them could ever be clicked. Such a
// collection is shown on its stop position instead; and where that is shared
// too, halfway between the two, which is a place of its own.
// -> a function (collection) -> latLng
export const pinPlacer = (stops) => {
    const uses = new Map()
    for (const collection of stops) for (const key of stopKeys(collection)) uses.set(key, (uses.get(key) ?? 0) + 1)

    return (collection) => {
        const { platform, stop } = collection
        if (!platform || !stop) return stopElement(collection).latLng

        const [platformKey, stopKey] = stopKeys(collection)
        if (uses.get(platformKey) === 1) return platform.latLng
        if (uses.get(stopKey) === 1) return stop.latLng
        return [(platform.latLng[0] + stop.latLng[0]) / 2, (platform.latLng[1] + stop.latLng[1]) / 2]
    }
}

// The stops to show: those on the route, and the others near it.
// isNearRoute(latLng) answers for one position (see memberSegmentBoxes).
// -> [{ index in stops, latLng, member, name (HTML) }]
export const visibleStops = (stops, isNearRoute) => {
    const shown = []
    const placeOf = pinPlacer(stops)

    for (const [index, collection] of stops.entries()) {
        const stop = stopElement(collection)
        if (!stop) continue

        const latLng = placeOf(collection)
        if (!stop.member && !isNearRoute(latLng)) continue

        shown.push({ index, latLng, member: stop.member, name: stopNameHtml(collection) })
    }

    return shown
}
