// Which of the loaded ways and stops are shown on the map. No DOM.
import type { EmptyCollection, StopCollection, StopElement } from "./stops.ts"
import { stopElement, stopKeys } from "./stops.ts"
import { nearestOnOutline } from "../engine/stops.ts"
import { stopNameHtml } from "./text.ts"
import type { LatLng, Ways } from "./wayPieces.ts"

// The engine gives every stop element its position.
// TODO(ts-migration): cast to LatLng, not checked
const at = (element: StopElement): LatLng => element.latLng as LatLng

// A stop that is not on the route is shown when it is this close to a way
// that is.
export const STOP_NEAR_WAY_METERS = 250

// The ids of the ways to show: those on the route, and the ways connected to
// them (the candidates for the next click). ways: { id: way }.
export const visibleWayIds = (ways: Ways): string[] => {
    const visible = new Set<string>()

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
export type Box = { minX: number; minY: number; maxX: number; maxY: number }

export const memberSegmentBoxes = (ways: Ways, maxDistanceMeters: number = STOP_NEAR_WAY_METERS): Box[] => {
    const maxDistance = maxDistanceMeters / 111111
    const boxes: Box[] = []

    for (const way of Object.values(ways)) {
        if (!way.member) continue

        for (let i = 0; i < way.latLngs.length - 1; i++) {
            // TODO(ts-migration): cast to LatLng, not checked
            const start = way.latLngs[i] as LatLng
            // TODO(ts-migration): cast to LatLng, not checked
            const end = way.latLngs[i + 1] as LatLng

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
export const pinPlacer = (stops: (StopCollection | EmptyCollection)[]): ((collection: StopCollection) => LatLng) => {
    const uses = new Map<string, number>()
    for (const collection of stops) for (const key of stopKeys(collection)) uses.set(key, (uses.get(key) ?? 0) + 1)

    return (collection) => {
        const { platform, stop } = collection
        // a collection always has one of the two
        // TODO(ts-migration): core's stop types and the engine's disagree (ids are numbers in one, text in the other), so they are cast
        if (!platform || !stop) return at(stopElement(collection) as StopElement)

        // TODO(ts-migration): cast to [string, string], not checked
        const [platformKey, stopKey] = stopKeys(collection) as [string, string]
        if (uses.get(platformKey) === 1) return at(platform)
        if (uses.get(stopKey) === 1) return at(stop)
        return [(at(platform)[0] + at(stop)[0]) / 2, (at(platform)[1] + at(stop)[1]) / 2]
    }
}

// The stops to show: those on the route, and the others near it.
// isNearRoute(latLng) answers for one position (see memberSegmentBoxes).
// -> [{ index in stops, latLng, member, name (HTML) }]
export type ShownStop = { index: number; latLng: LatLng; member: boolean | null | undefined; name: string }

export const visibleStops = (stops: (StopCollection | EmptyCollection)[], isNearRoute: (latLng: LatLng) => boolean): ShownStop[] => {
    const shown: ShownStop[] = []
    const placeOf = pinPlacer(stops)

    for (const [index, collection] of stops.entries()) {
        if (!collection.platform && !collection.stop) continue
        const stop = collection.platform ?? collection.stop

        const latLng = placeOf(collection)
        if (!stop.member && !isNearRoute(latLng)) continue

        shown.push({ index, latLng, member: stop.member, name: stopNameHtml(collection) })
    }

    return shown
}

// How a shown stop is drawn besides its pin, which tells a platform from a stop
// position on the map. A pin stands for a platform when its collection has one,
// and for a stop position otherwise. When a collection pairs the two, a dashed
// line joins them, and the stop position gets a small circle of its own where
// the pin is not on it, so that it can be seen which one the platform goes
// with, and picked.
export type PairDrawing = {
    // the pin stands for a platform
    platform: boolean
    // the platform as the line it is, when it is mapped as a way, as the
    // design draws it; left out for a platform node or no platform
    outline?: LatLng[]
    // the holes in a platform mapped as a multipolygon
    holes?: LatLng[][]
    // from the platform to its stop position, for a pair: from the platform's
    // nearest point when it is a way, from its middle when it is a node
    line: [LatLng, LatLng] | null
    // where the stop position of a pair is drawn, when the pin is not on it
    stopAt: LatLng | null
    // the stop position of the pair is one the user added
    added?: true
    // the platform of the pair is one the user added
    addedPlatform?: true
}

const sameLatLng = (a: LatLng, b: LatLng): boolean => a[0] === b[0] && a[1] === b[1]

// Where a line to a stop position leaves its platform: from the platform's nearest point when it
// is a way or an area (outline), and else from where it is (middle).
export const platformEnd = (outline: LatLng[] | null | undefined, middle: LatLng, stopAt: LatLng): LatLng => (outline && nearestOnOutline(stopAt, outline)?.at) ?? middle

// placedAt: where the collection's pin is, as pinPlacer puts it.
export const pairDrawing = (collection: StopCollection, placedAt: LatLng): PairDrawing => {
    const { platform, stop } = collection
    const outline = platform?.outline && platform.outline.length >= 2 ? platform.outline : null
    const drawn = outline ? { outline, ...(platform?.holes && { holes: platform.holes }) } : {}
    if (!platform || !stop) return { platform: Boolean(platform), ...drawn, line: null, stopAt: null }

    const to = at(stop)
    const from = platformEnd(outline, at(platform), to)
    return { platform: true, ...drawn, line: sameLatLng(from, to) ? null : [from, to], stopAt: sameLatLng(placedAt, to) ? null : to, ...(Number(stop.id) < 0 && { added: true }), ...(Number(platform.id) < 0 && { addedPlatform: true }) }
}
