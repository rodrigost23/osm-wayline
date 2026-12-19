// Places stops along ways: which way each stop is next to, how far from it,
// and on which side.
import { isLeftHandTraffic } from "./drivingSide.ts"
import { EARTH_RADIUS, haversineDistance, lastPoint, latLngKey, radiansPair, sameLatLng } from "./geo.ts"
import type { LatLng, Line } from "./geo.ts"
import { bestOf } from "./stops.ts"
import type { Collection } from "./stops.ts"
import { HaversineIndex } from "./spatial.ts"

// A way the stops are placed along: its id and its coordinates.
export type PathWay = { id: string; latLngs: Line }

// A stop collection placed along a way (see sortStopsOnPath).
export type StopOnPath = {
    collection: Collection
    sortIndex: number
    neighborId: string
    distanceFromNeighbor: number
    rightHandSide: boolean | null
    leftHandTraffic: boolean
    also?: true
}

// For each coordinate: [index in the way's latLngs of the segment it is on,
// way, index of the segment's first coordinate].
type Owner = [segment: number, way: PathWay, from: number]

// Is the test point to the right of the line from start to end? null when it is on an end.
const isRightHandSide = (start: LatLng, end: LatLng, test: LatLng): boolean | null => {
    if (sameLatLng(start, test) || sameLatLng(end, test)) return null
    const v1: [number, number] = [end[0] - start[0], end[1] - start[1]]
    const v2: [number, number] = [test[0] - end[0], test[1] - end[1]]
    return v1[0] * v2[1] - v1[1] * v2[0] > 0
}

// The closest point of the segment from a to b to a point: { distance in
// metres, t: where it is, 0 at a and 1 at b }. In radians; flat, around the
// point, which is plenty for the distances of a stop from a road.
const segmentDistance = (pointRad: LatLng, aRad: LatLng, bRad: LatLng): { distance: number; t: number } => {
    const cosLat = Math.cos(pointRad[0])
    const flat = ([lat, lon]: LatLng): [number, number] => [(lon - pointRad[1]) * cosLat * EARTH_RADIUS, (lat - pointRad[0]) * EARTH_RADIUS]
    const a = flat(aRad)
    const b = flat(bRad)
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
    const lengthSquared = dx * dx + dy * dy
    // the point is at the origin
    const t = lengthSquared > 0 ? Math.min(1, Math.max(0, -(a[0] * dx + a[1] * dy) / lengthSquared)) : 0
    return { distance: Math.hypot(a[0] + t * dx, a[1] + t * dy), t }
}

// How far a point is from a way, measured to its line, in metres, and whether
// it is beside the way: the closest point of the way to it is not one of the
// way's ends, which would put the point past that end. A closed way has no
// ends. -> { distance, beside }
const besideWay = (pointRad: LatLng, way: PathWay): { distance: number; beside: boolean } => {
    const latLngsRad = way.latLngs.map(radiansPair)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (latLngsRad.length < 2) return { distance: haversineDistance(pointRad, latLngsRad[0]!, true), beside: true }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const closed = sameLatLng(way.latLngs[0], lastPoint(way.latLngs))
    let best = Infinity
    let beside = false
    const last = latLngsRad.length - 2
    let start: LatLng | undefined
    for (const [index, end] of latLngsRad.entries()) {
        if (start !== undefined) {
            const i = index - 1
            const { distance, t } = segmentDistance(pointRad, start, end)
            const atEnd = !closed && ((i === 0 && t === 0) || (i === last && t === 1))
            // of equally close points, one that is not an end
            if (distance < best) [best, beside] = [distance, !atEnd]
            else if (distance === best && !atEnd) beside = true
        }
        start = end
    }
    return { distance: best, beside }
}

// How much farther from a platform than the closest way another way through
// its stop position may be, and still be next to the stop (see
// sortStopsOnPath): the two sides of a road, or a road and the one beside it
// at a junction, are a few metres apart. Ways farther off are next to some
// other stop, or the stop position is not the platform's own.
const ALSO_NEXT_TO = 5 // metres

// The way closest to a point, and its coordinate closest to the point.
//
// The way is the one closest to the point measured to its line, not to the
// coordinates along it, which are up to `spacing` metres apart: two ways close
// together, such as the way out of a terminus and the way back in, can differ
// by less than that, and the way that is not closest would serve the stop at
// the other time (https://github.com/Zaczero/osm-relatify/issues/67,
// https://github.com/watmildon/humPTy-osm/issues/29). Where
// the stop is along the way, and on which side, is still read at the
// coordinate.
//
// The closest point of the closest segment is no farther than half the spacing
// from a coordinate of that segment or from the next node, which is the first
// coordinate of the next segment. So that coordinate is no farther than the
// closest coordinate and half the spacing, and only the segments of those
// coordinates, and those before them, are measured.
// pointRad, coordinates: in radians; tree: the HaversineIndex of the
// coordinates; owners: see sortStopsOnPath.
// -> { index: of the coordinate, distance: from the line, in metres }. Of
// ways equally close, the one whose closest coordinate has the highest index,
// as HaversineIndex.nearest picks.
const closestWay = (
    pointRad: LatLng,
    tree: HaversineIndex,
    coordinates: LatLng[],
    owners: Owner[],
    spacing: number,
): { index: number; distance: number } | null => {
    const [nearest] = tree.nearest(pointRad)
    const candidates = tree.within(pointRad, nearest + spacing / 2 / EARTH_RADIUS)
    // the distance of the point from a segment, by its first coordinate
    const fromSegment = (from: number): number => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [i, way] = owners[from]!
        const end = way.latLngs[i + 1]
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        return segmentDistance(pointRad, coordinates[from]!, end ? radiansPair(end) : coordinates[from]!).distance
    }

    const distances = new Map<PathWay, number>() // way -> distance from its line
    const measured = new Set()
    for (const index of candidates) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [, way, from] = owners[index]!
        // this segment, and the one before it, of the same way
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        for (const segment of from > 0 && owners[from - 1]![1] === way ? [from, owners[from - 1]![2]] : [from]) {
            if (measured.has(segment)) continue
            measured.add(segment)
            distances.set(way, Math.min(distances.get(way) ?? Infinity, fromSegment(segment)))
        }
    }
    // each way's closest coordinate; of equally close ones, the highest index
    const closest = new Map<PathWay, [distance: number, index: number]>() // way -> [distance in radians, index]
    for (const index of candidates) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const way = owners[index]![1]
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const distance = haversineDistance(pointRad, coordinates[index]!, true)
        const known = closest.get(way)
        if (!known || distance < known[0] || (distance === known[0] && index > known[1])) closest.set(way, [distance, index])
    }
    let best: { index: number; distance: number } | null = null
    for (const [way, [, index]] of closest) {
        // every way with a candidate coordinate was measured
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const distance = distances.get(way)!
        if (!best || distance < best.distance || (distance === best.distance && index > best.index)) best = { index, distance }
    }
    return best
}

// Points from start towards stop (not included), at most threshold meters apart. In radians.
const interpolate = (startRad: LatLng, stopRad: LatLng, threshold: number): LatLng[] => {
    const distance = haversineDistance(startRad, stopRad, true)
    const size = Math.trunc(distance / threshold) + 1
    if (size === 1) return [startRad]
    const deltaLat = (stopRad[0] - startRad[0]) / size
    const deltaLon = (stopRad[1] - startRad[1]) / size
    return Array.from({ length: size }, (_, i): LatLng => [startRad[0] + deltaLat * i, startRad[1] + deltaLon * i])
}

// For each stop collection: the closest of the given ways (see closestWay).
//
// With alongStopPosition, a stop with a platform is also next to each way its
// stop position is a node of, in an entry of its own (also: true). Its
// platform tells on which side of each of them it is. A stop at a junction, or
// on a street the route drives out and back, is next to ways driven at
// different times, and the closest of them to the platform is not always the
// one that serves it: the way out of a terminus can be closer than the way
// back in (https://github.com/Zaczero/osm-relatify/issues/67). The route
// search counts a stop where the route first passes it on the kerb side (see
// route.ts), so it needs them all. The closest way stays one of them: the
// stop position is not always the platform's own, as stops.ts pairs them by
// name and distance.
// -> [{ collection, sortIndex, neighborId, distanceFromNeighbor, rightHandSide, leftHandTraffic, also? }],
// in the order of the ways and along each way.
export const sortStopsOnPath = (
    collections: Collection[],
    ways: PathWay[],
    { alongStopPosition = false }: { alongStopPosition?: boolean } = {},
): StopOnPath[] => {
    if (collections.length === 0) return []

    const interpolateThreshold = 60 // meters
    const coordinates: LatLng[] = []
    // for each coordinate: see Owner
    const owners: Owner[] = []
    const waysAt = new Map<string, [way: PathWay, first: number, end: number][]>() // node position -> [[way, its first coordinate, after its last]]

    for (const way of ways) {
        const first = coordinates.length
        const latLngsRad = way.latLngs.map(radiansPair)
        for (const [i, current] of latLngsRad.entries()) {
            const next = latLngsRad[i + 1] ?? current
            const from = coordinates.length
            for (const latLngRad of interpolate(current, next, interpolateThreshold)) {
                coordinates.push(latLngRad)
                owners.push([i, way, from])
            }
        }
        if (!alongStopPosition) continue
        const range: [PathWay, number, number] = [way, first, coordinates.length]
        for (const key of new Set(way.latLngs.map(latLngKey))) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if (waysAt.has(key)) waysAt.get(key)!.push(range)
            else waysAt.set(key, [range])
        }
    }

    if (coordinates.length === 0) return []

    const tree = new HaversineIndex(coordinates)
    const result: StopOnPath[] = []

    // where the stop is along the way of a coordinate, and on which side;
    // distance: from the way's line, in metres
    const entryAt = (collection: Collection, collectionRad: LatLng, index: number, distance: number): StopOnPath => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const neighborRad = coordinates[index]!
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [latLngsIndex, way] = owners[index]!

        let rightHandSide: boolean | null = null
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (latLngsIndex > 0) rightHandSide = isRightHandSide(radiansPair(way.latLngs[latLngsIndex - 1]!), neighborRad, collectionRad)
        else if (latLngsIndex + 1 < way.latLngs.length)
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            rightHandSide = isRightHandSide(neighborRad, radiansPair(way.latLngs[latLngsIndex + 1]!), collectionRad)

        return {
            collection: collection,
            sortIndex: index,
            neighborId: way.id,
            distanceFromNeighbor: distance,
            rightHandSide: rightHandSide,
            // where the stop is: a bus serves the stops on its left there
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            leftHandTraffic: isLeftHandTraffic(bestOf(collection)!.latLng),
        }
    }

    for (const collection of collections) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const collectionRad = radiansPair(bestOf(collection)!.latLng)
        // there are coordinates, so there is a closest way
        const closest = closestWay(collectionRad, tree, coordinates, owners, interpolateThreshold)
        if (closest === null) throw new Error("no way is close to a stop: there are no ways")
        const { index, distance } = closest
        result.push(entryAt(collection, collectionRad, index, distance))

        const stopWays = collection.platform && collection.stop ? (waysAt.get(latLngKey(collection.stop.latLng)) ?? []) : []
        for (const [way, from, to] of stopWays) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if (way === owners[index]![1]) continue
            const beside = besideWay(collectionRad, way)
            if (!beside.beside || beside.distance > distance + ALSO_NEXT_TO) continue
            // the way's closest coordinate; of equally close ones, the highest index
            let closest = from
            let closestDistance = Infinity
            for (const [offset, coordinate] of coordinates.slice(from, to).entries()) {
                const d = haversineDistance(collectionRad, coordinate, true)
                if (d <= closestDistance) [closest, closestDistance] = [from + offset, d]
            }
            result.push({ ...entryAt(collection, collectionRad, closest, beside.distance), also: true })
        }
    }

    // at the same place: a lone stop position before a lone platform
    const kind = ({ collection }: StopOnPath): number => (collection.stop && !collection.platform ? 0 : collection.platform && !collection.stop ? 2 : 1)
    return result.sort((a, b) => a.sortIndex - b.sortIndex || kind(a) - kind(b))
}
