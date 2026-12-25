// Everything that is drawn on the map, and the clicks on it. The modules that
// hold the data (waysLayer.ts, busStopsLayer.ts, waysEndpoint.ts) say what to
// show; nothing here decides anything about the route.
import type { AddLayerObject, ExpressionSpecification, GeoJSONSource, LineLayerSpecification, MapMouseEvent, Point, SymbolLayerSpecification } from "maplibre-gl"
import type { FeatureCollection, Feature } from "geojson"
import { Marker } from "maplibre-gl"
import { STOP_KINDS } from "./core/stops.ts"
import type { StopKind } from "./core/stops.ts"
import { isClosed, pinAt } from "./pinAt.ts"
import { hatchNormal, offsetRing } from "./core/area.ts"
import { pillRing } from "./core/pill.ts"
import { metresBetween } from "./core/newStops.ts"
import { platformEnd } from "./core/visibility.ts"
import type { LatLng } from "./engine/geo.ts"
import { addOverlayLayer, isDarkBackground, map, mapReady, onDarkBackgroundChange, openPopup, toLngLat, UNDER_LABELS } from "./map.ts"
import { createHatch } from "./hatchLayer.ts"
import { iconSvg } from "./icons.ts"
import type { HatchShape } from "./hatchLayer.ts"
import { channelsOf, darken, MAP, platformColour, readableOnColour, routeColour, setRouteColourTag } from "./mapStyle.ts"
import { createRouteFlow } from "./routeFlowLayer.ts"
import type { LngLat } from "./routeFlowLayer.ts"

// A way as the map draws it: oneway is 1 along the way, -1 against it, 0 both ways.
export type MapWay = { id: string; latLngs: LatLng[]; member: boolean; oneway?: number | undefined }

// A stop as the map draws it; name is HTML, shown on hover.
export type MapStop = {
    index: number
    latLng: LatLng
    member: boolean | null | undefined
    name: string
    checked?: boolean | null | undefined
    // what a warning of the route says of the stop: an error, or a warning that does not block
    warned?: "error" | "warning" | undefined
    // the pin stands for a platform (see pairDrawing in core/visibility.ts)
    platform?: boolean | undefined
    // the platform as a line or an area, when it is mapped as a way or a multipolygon
    outline?: LatLng[] | null | undefined
    holes?: LatLng[][] | undefined
    // from the platform to the stop position it is paired with
    line?: [LatLng, LatLng] | null | undefined
    // where the stop position of a pair is drawn, when the pin is not on it
    stopAt?: LatLng | null | undefined
    added?: boolean | undefined
    // which of its elements a pick on the map started from (see setPicking)
    source?: PickKind | undefined
}

// A kind of element that a pick on the map asks for.
export type PickKind = "platform" | "stop"

// What the clicks on the map are handed to.
// part: "stop" when the click is on the circle of a pair's stop position, and
// "pin" when it is on the pin.
export type StopPart = "pin" | "stop"
export type MapHandlers = {
    wayClick?: (id: string) => void
    wayContextMenu?: (id: string, latLng: LatLng) => void
    stopClick?: (index: number, part: StopPart) => void
    stopContextMenu?: (index: number, latLng: LatLng, part: StopPart) => void
}

// What is under a point of the map.
type Target = { stop?: MapStop | undefined; part?: StopPart; way?: MapWay | undefined } | null

// [image name, file, width in pixels, file over a dark background (if not the same)]
type Pin = [name: string, url: string, size: number, darkUrl?: string]
// [image name, loaded SVG, width in pixels, loaded SVG over a dark background (if not the same)]
type LoadedPin = [name: string, image: HTMLImageElement, size: number, dark: HTMLImageElement | "" | undefined]
type MapImage = [name: string, data: ImageData, options: { pixelRatio: number }]

// The colours that depend on the background: over a dark one, what is drawn
// dark on a light one would be lost, and is drawn light instead. The route's own colour (its
// colour tag, see mapStyle.ts) is the same on both: it is what a member way, a stop's ring and
// the arrowheads on the route are drawn in.
const PALETTES = {
    light: { other: "#444", otherHover: "#000", otherArrow: "#000", checkedRing: "#1b1b1b", neutral: MAP.neutral, stopFill: "#fff" },
    dark: { other: "#c8c8c8", otherHover: "#fff", otherArrow: "#fff", checkedRing: "#f2f2f2", neutral: "#c8c8c8", stopFill: "#1b1b1b" },
}
const palette = () => (isDarkBackground() ? PALETTES.dark : PALETTES.light)

// the route's ways: 6.5px on the route, 5px off it; under the pointer the route's line is 7.5px inside
// a 15px halo at 24%, and a way off the route is 5px inside a 13px halo at 22%
const MEMBER_WIDTH = 6.5
const MEMBER_HOVER_WIDTH = 7.5
const MEMBER_HALO_WIDTH = 15
const OTHER_WIDTH = 5
const OTHER_HALO_WIDTH = 13
// a platform mapped as a way: the width of its outline
const PLATFORM_WAY_EDGE = 2

// How far from a way a click still counts, beyond the line itself (pixels). A
// way within NEAR wins over any way that is only within FAR, and among those
// equally close a member of the route wins.
const NEAR = 4.5
const FAR = 9

const collection = (features: Feature[] = []): FeatureCollection => ({ type: "FeatureCollection", features })

// What the sources hold; set before the map has loaded, it is drawn once it has.
const data = { ways: collection(), stops: collection(), platformPills: collection(), platformRings: collection(), platformHalos: collection(),platformAreas: collection(), pairLines: collection(), pairStops: collection(), endpoints: collection(), turns: collection(), gaps: collection(), errorWays: collection(), pickSource: collection(), pickRings: collection(), pickTether: collection() }
let ready = false

// (A source is missing for a moment while a new background is put in; it is
// added again with this data then.)
const push = (name: keyof typeof data): void => {
    if (ready) map.getSource<GeoJSONSource>(name)?.setData(data[name])
}

// --- what to show ---

let shownWays = new Map<string, MapWay>() // id -> way
let shownStops: MapStop[] = [] // as given to showStops

// ways: [{ id, latLngs, member, oneway }], oneway: 1 along the way, -1 against it, 0 both ways
export const showWays = (ways: MapWay[]): void => {
    shownWays = new Map(ways.map((way) => [way.id, way]))
    setHoveredWay(null)
    data.ways = collection(
        ways.map((way) => ({
            type: "Feature",
            properties: { id: way.id, member: way.member, oneway: way.oneway ?? 0 },
            geometry: { type: "LineString", coordinates: way.latLngs.map(toLngLat) },
        })),
    )
    push("ways")
}

// A platform's pin shows the vehicle of the route (STOP_KINDS): on the route, a disc in the
// platform colour with a white rim; off it, a white disc with a dashed grey edge. A stop
// position on its own has no pin: it is a small white circle on the road, ringed in the route's
// colour when the route stops there and in grey when not (see addOverlay).
const stopImage = (kind: StopKind, member: boolean | null | undefined): string => (member ? `stop-${kind}-on` : `platform-${kind}-off`)

// Stops off the route are drawn from this zoom on, where they stop being clutter.
// (Leaflet's zoom 14, which is MapLibre's plus one.)
const UNSELECTED_STOPS_MIN_ZOOM = 13

// stops: [{ index, latLng, member, name, checked, warned }]; name is HTML,
// shown on hover; checked: checked off in the summary, drawn as a ring round
// the pin; warned: named by a warning, drawn as a halo under it.
// kind: the vehicle on the pins, one of STOP_KINDS (see stopKindOf).
// While a pick waits, whether this part of a stop is neither what it asks for nor what it started from.
const isFaded = (stop: MapStop, part: PickKind): boolean => picking !== null && picking !== part && stop.source !== part
const pinKind = (stop: MapStop): PickKind => (stop.platform !== false ? "platform" : "stop")
// Where a part of a stop is: the circle of a pair's stop position, or the pin.
const placeOf = (stop: MapStop, part: PickKind | StopPart): LatLng => (part === "stop" ? (stop.stopAt ?? pinAt(stop)) : pinAt(stop))

// a platform mapped as an area (a closed outline, as the PTv2 platform tags give it: area=yes or a
// closed way) is its footprint; one mapped as a line is an open outline
export const showStops = (stops: MapStop[], kind: StopKind): void => {
    shownStops = stops
    hideTooltip()
    data.stops = collection(
        stops.map((stop, position) => ({
            type: "Feature",
            properties: {
                position,
                member: stop.member,
                platform: stop.platform !== false,
                icon: stopImage(kind, stop.member),
                checked: Boolean(stop.checked),
                warned: stop.warned ?? "",
                faded: isFaded(stop, pinKind(stop)),
            },
            geometry: { type: "Point", coordinates: toLngLat(pinAt(stop)) },
        })),
    )
    // a platform mapped as a line is a pill (see rebuildPills); one mapped as an area is its footprint
    rebuildPills()
    data.platformAreas = collection(
        stops.flatMap((stop, position): Feature[] =>
            stop.outline && isClosed(stop.outline)
                ? [{ type: "Feature", properties: { position, member: stop.member, faded: isFaded(stop, "platform") }, geometry: { type: "Polygon", coordinates: [stop.outline, ...(stop.holes ?? [])].map((ring) => ring.map(toLngLat)) } }]
                : [],
        ),
    )
    // the line from each platform to its stop position, and the circle on the stop position
    data.pairLines = collection(
        stops.flatMap((stop, position): Feature[] =>
            stop.line ? [{ type: "Feature", properties: { position, member: stop.member, faded: picking !== null }, geometry: { type: "LineString", coordinates: stop.line.map(toLngLat) } }] : [],
        ),
    )
    data.pairStops = collection(
        stops.flatMap((stop, position): Feature[] =>
            stop.stopAt ? [{ type: "Feature", properties: { position, member: stop.member, faded: isFaded(stop, "stop"), added: Boolean(stop.added) }, geometry: { type: "Point", coordinates: toLngLat(stop.stopAt) } }] : [],
        ),
    )
    // a dashed ring round what a pick started from; one mapped as a way or an area has its ring in pickRings
    data.pickSource = collection(
        stops.flatMap((stop): Feature[] =>
            stop.source && !(stop.source === "platform" && stop.outline)
                ? [{ type: "Feature", properties: { size: stop.source === "platform" ? 1.3 : 1 }, geometry: { type: "Point", coordinates: toLngLat(placeOf(stop, stop.source)) } }]
                : [],
        ),
    )
    setHoveredPair(null)
    push("pickSource")
    push("stops")
    push("platformAreas")
    push("pairLines")
    push("pairStops")
}

// The shapes of the platforms, built once for each set of stops, in lat/lon so that they scale with the
// map like the streets. A platform mapped as a line is a pill, 2m across, with its outline on its edge;
// one mapped as an area has the same edge round its own shape. Both get a halo outside their edge.
const PILL_HALF_WIDTH_M = 1
// the hover halo: a band this far beyond the pill's or area's edge
const PILL_HALO_M = 0.5
const rebuildPills = (): void => {
    const fills: Feature[] = []
    const edges: Feature[] = []
    const halos: Feature[] = []
    const rings: Feature[] = []
    const hatched: { off: HatchShape[]; on: HatchShape[] } = { off: [], on: [] }
    shownStops.forEach((stop, position) => {
        const outline = stop.outline
        if (!outline || outline.length < 2) return
        const faded = isFaded(stop, "platform")
        const properties = { position, member: stop.member, faded }
        // a faded platform goes without its hatch, which would hardly show
        const side = faded ? [] : hatched[stop.member ? "on" : "off"]
        if (stop.source === "platform") {
            const around = isClosed(outline) ? offsetRing(outline, PILL_HALO_M) : pillRing(outline, PILL_HALF_WIDTH_M + PILL_HALO_M)
            rings.push({ type: "Feature", properties, geometry: { type: "LineString", coordinates: around.map(toLngLat) } })
        }
        if (isClosed(outline)) {
            side.push({ rings: [outline, ...(stop.holes ?? [])].map((ring) => ring.map(toLngLat)), normal: hatchNormal(outline) })
            // an area: its edge is drawn as a pill's is, round its outline and its holes
            for (const ring of [outline, ...(stop.holes ?? [])]) edges.push({ type: "Feature", properties, geometry: { type: "LineString", coordinates: ring.map(toLngLat) } })
            // the halo is the band outside its outline
            halos.push({ type: "Feature", properties, geometry: { type: "Polygon", coordinates: [offsetRing(outline, PILL_HALO_M).map(toLngLat), outline.map(toLngLat)] } })
            // and inside each hole, which is outside the area too
            for (const hole of stop.holes ?? [])
                halos.push({ type: "Feature", properties, geometry: { type: "Polygon", coordinates: [hole.map(toLngLat), offsetRing(hole, -PILL_HALO_M).map(toLngLat)] } })
            return
        }
        const shape = pillRing(outline, PILL_HALF_WIDTH_M)
        const edge = shape.map(toLngLat)
        side.push({ rings: [edge], normal: hatchNormal(shape) })
        fills.push({ type: "Feature", properties, geometry: { type: "Polygon", coordinates: [edge] } })
        edges.push({ type: "Feature", properties, geometry: { type: "LineString", coordinates: edge } })
        // the band between the pill's edge and the halo's: the pill is a hole in the halo's outer ring
        const outer = pillRing(outline, PILL_HALF_WIDTH_M + PILL_HALO_M).map(toLngLat)
        halos.push({ type: "Feature", properties, geometry: { type: "Polygon", coordinates: [outer, edge] } })
    })
    data.platformPills = collection(fills)
    data.platformRings = collection(edges)
    data.platformHalos = collection(halos)
    data.pickRings = collection(rings)
    push("pickRings")
    push("platformPills")
    push("platformRings")
    push("platformHalos")
    hatches.off.setShapes(hatched.off)
    hatches.on.setShapes(hatched.on)
}

// The first and the last way of the route: positions, or null.
export const showEndpoints = (start: LatLng | null, stop: LatLng | null): void => {
    data.endpoints = collection(
        (
            [
                [start, "start"],
                [stop, "finish"],
            // TODO(ts-migration): cast to [LatLng | null, string][], not checked
            ] as [LatLng | null, string][]
        )
            .filter(([latLng]) => latLng)
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            .map(([latLng, icon]) => ({ type: "Feature", properties: { icon }, geometry: { type: "Point", coordinates: toLngLat(latLng!) } })),
    )
    push("endpoints")
}

// The turn-round points of the route: positions.
export const showTurnPoints = (latLngs: LatLng[]): void => {
    data.turns = collection(latLngs.map((latLng) => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: toLngLat(latLng) } })))
    push("turns")
}

// The ends of the ways on either side of each gap in the route (see engine/codes.ts,
// WARNING_ROUTE_GAP): positions, each marked; nothing is drawn across the gap.
export const showGaps = (latLngs: LatLng[]): void => {
    data.gaps = collection(latLngs.map((latLng) => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: toLngLat(latLng) } })))
    push("gaps")
}

// The ways that are wrong, those the list of ways shows as errors: each with a red halo.
export const showErrorWays = (lines: LatLng[][]): void => {
    data.errorWays = collection(lines.map((latLngs) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: latLngs.map(toLngLat) } })))
    push("errorWays")
}

// The calculated route, drawn as a line of dashes moving along it; null for none.
export const showRoute = (latLngs: LatLng[] | null): void => {
    // TODO(ts-migration): cast to LngLat[], not checked
    routePoints = latLngs && latLngs.length > 1 ? (latLngs.map(toLngLat) as LngLat[]) : null
    flow.setRoute(picking ? null : routePoints)
    animateRoute()
}

// --- a pick on the map ---

// A stop position that a click here would add: where, and what adds it.
export type NewStop = { latLng: LatLng; create: () => void }
// The one for the pointer, when it is at most `within` metres from a road that
// takes one, or null.
export type NewStopAt = (pointer: LatLng, within: number) => NewStop | null

// While a pick waits, the map fades all but what can be picked and what the pick started from
// (showStops says which), and only what can be picked answers the pointer (see pick), and where
// newStopAt allows, a road, which shows the stop position a click there would add.
let picking: PickKind | null = null
let newStopAt: NewStopAt | null = null
export const setPicking = (kind: PickKind | null, offer: NewStopAt | null = null): void => {
    picking = kind
    newStopAt = offer
    showNewStop(null)
    hideTooltip()
    setHoveredWay(null)
    setHoveredPair(null)
    setHoveredPin(null)
    showPickTether(null)
    flow.setRoute(kind ? null : routePoints)
    applyFading()
}

// The ends of the line between two stops' elements, drawn as that of a pair is: a platform's end
// is as platformEnd says, not at its badge.
const tetherEnds = (from: MapStop, fromPart: PickKind, to: MapStop, toPart: StopPart): [LatLng, LatLng] => {
    const fromPlace = placeOf(from, fromPart)
    const toPlace = placeOf(to, toPart)
    return fromPart === "platform" ? [platformEnd(from.outline, fromPlace, toPlace), toPlace] : [fromPlace, platformEnd(to.outline, toPlace, fromPlace)]
}

// From what the pick started at to what is under the pointer.
const showPickTether = (target: Target, newStop: NewStop | null = null): void => {
    const from = shownStops.find((stop) => stop.source)
    let line: [LatLng, LatLng] | null = null
    if (from?.source && target?.stop) line = tetherEnds(from, from.source, target.stop, target.part ?? "pin")
    else if (from && newStop) line = [platformEnd(from.outline, placeOf(from, "platform"), newStop.latLng), newStop.latLng]
    data.pickTether = collection(line ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line.map(toLngLat) } }] : [])
    push("pickTether")
}

// The stop position a click would add, drawn faintly with a "+" in it, and named.
const newStopElement = document.createElement("div")
newStopElement.className = "new-stop-preview"
newStopElement.innerHTML = `<span class="new-stop-preview-dot"><span class="icon" aria-hidden="true">${iconSvg("add")}</span></span><span class="new-stop-preview-label">New stop position</span>`
const newStopMarker = new Marker({ element: newStopElement })
const showNewStop = (newStop: NewStop | null): void => {
    if (!newStop) {
        newStopMarker.remove()
        return
    }
    newStopElement.style.setProperty("--route-colour", routeColour())
    newStopMarker.setLngLat(toLngLat(newStop.latLng) as LngLat).addTo(map)
}

// what a click at the event would add, when nothing to pick is under it
const newStopUnder = (e: MapMouseEvent, target: Target): NewStop | null => {
    if (!newStopAt || target) return null
    const reach = map.unproject([e.point.x + MEMBER_WIDTH / 2 + FAR, e.point.y])
    return newStopAt(latLngOf(e), metresBetween(latLngOf(e), [e.lngLat.lat, reach.lng]))
}

const FADED = 0.25
type OpacityProperty = "line-opacity" | "fill-opacity" | "circle-opacity" | "circle-stroke-opacity" | "icon-opacity"
const OPACITY_PROPERTIES: Partial<Record<string, OpacityProperty[]>> = { line: ["line-opacity"], fill: ["fill-opacity"], circle: ["circle-opacity", "circle-stroke-opacity"], symbol: ["icon-opacity"] }
const opacities = new Map<string, number | ExpressionSpecification>() // "layer property" -> its value outside a pick

// Fades every layer of the overlay while a pick waits, but for the features that say they are not faded.
const applyFading = (): void => {
    if (!ready) return
    for (const id of map.getLayersOrder()) {
        const layer = map.getLayer(id)
        if (!layer?.source || !(layer.source in data) || layer.source.startsWith("pick")) continue
        for (const property of OPACITY_PROPERTIES[layer.type] ?? []) {
            const key = `${id} ${property}`
            const base = opacities.get(key) ?? (map.getPaintProperty(id, property) as number | ExpressionSpecification | undefined) ?? 1
            opacities.set(key, base)
            map.setPaintProperty(id, property, picking ? ["*", base, ["case", ["boolean", ["get", "faded"], true], FADED, 1]] : base)
        }
    }
}

// For tests: how much is on the map, and how many of the pin images loaded.
export const shownCounts = () => ({
    ways: shownWays.size,
    stops: shownStops.length,
    checkedStops: shownStops.filter((stop) => stop.checked).length,
    warnedStops: shownStops.filter((stop) => stop.warned).length,
    endpoints: data.endpoints.features.length,
    turnPoints: data.turns.features.length,
    gapEnds: data.gaps.features.length,
    ready,
    pinImages: PINS.filter(([name]) => map.hasImage(name)).length,
    pinImagesExpected: PINS.length,
})

// --- clicks ---

// { wayClick(id), wayContextMenu(id, latLng), stopClick(index), stopContextMenu(index, latLng) }
const handlers: MapHandlers = {}
export const setMapHandlers = (more: MapHandlers): MapHandlers => Object.assign(handlers, more)

const distanceToSegment = (p: Point, a: Point, b: Point): number => {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lengthSquared = dx * dx + dy * dy
    const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared))
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

const distanceToWay = (point: Point, way: MapWay): number => {
    // TODO(ts-migration): cast to LngLat, not checked
    const pixels = way.latLngs.map((latLng) => map.project(toLngLat(latLng) as LngLat))
    let best = Number.POSITIVE_INFINITY
    let previous: Point | undefined
    for (const pixel of pixels) {
        if (previous !== undefined) best = Math.min(best, distanceToSegment(point, previous, pixel))
        previous = pixel
    }
    return best
}

// Where stops are looked for under a point, and what a click there is on. The circle of a pair's
// stop position is under the pins: a pin at the same place wins. A platform mapped as a way, or as
// an area, is the platform by its line, or by its area.
const STOP_LAYERS: [string[], StopPart][] = [
    [["stops-on", "stop-positions-on", "stops-off", "stop-positions-off"], "pin"],
    [["pair-stops-on", "pair-stops-off"], "stop"],
    [["platform-pills-on", "platform-pills-off", "platform-rings-on", "platform-rings-off", "platform-areas-fill-on", "platform-areas-fill-off"], "pin"],
]

// What is under a point of the map: { stop } (as given to showStops), { way } or null. While a
// pick waits, only what it can pick.
const pick = (point: Point): Target => {
    if (!ready) return null

    for (const [layers, part] of STOP_LAYERS) {
        const targets = map.queryRenderedFeatures(point, { layers }).map((feature) => ({ stop: shownStops[feature.properties["position"]], part }))
        const target = targets.find(({ stop }) => stop && (!picking || picking === (part === "stop" ? "stop" : pinKind(stop))))
        if (target) return target
    }
    if (picking) return null

    const reach = MEMBER_WIDTH / 2 + FAR
    const nearby = map.queryRenderedFeatures(
        [
            [point.x - reach, point.y - reach],
            [point.x + reach, point.y + reach],
        ],
        { layers: ["ways-member", "ways-other"] },
    )

    let best: { way: MapWay; rank: number[] } | null = null
    for (const id of new Set(nearby.map((feature) => feature.properties["id"]))) {
        const way = shownWays.get(id)
        if (!way) continue
        const distance = distanceToWay(point, way) - (way.member ? MEMBER_WIDTH : OTHER_WIDTH) / 2
        const tier = distance <= 0 ? 0 : distance <= NEAR ? 1 : distance <= FAR ? 2 : null
        if (tier === null) continue
        const rank = [tier, way.member ? 0 : 1, distance]
        if (best === null || lessThan(rank, best.rank)) best = { way, rank }
    }
    return best && { way: best.way }
}

let hoveredWayId: string | null = null
const setHoveredWay = (id: string | null): void => {
    if (id === hoveredWayId) return
    if (ready && hoveredWayId !== null) map.removeFeatureState({ source: "ways", id: hoveredWayId })
    hoveredWayId = id
    if (ready && id !== null) map.setFeatureState({ source: "ways", id }, { hover: true })
}

// The pair under the pointer: its pin gets a ring, and its line and circle are drawn in the
// same colour, so that it can be seen which stop position goes with which platform.
let hoveredPair: number | null = null
const PAIR_PARTS = ["stops", "platformPills", "platformRings", "platformHalos", "pairLines", "pairStops"] as const
const setHoveredPair = (position: number | null): void => {
    if (position === hoveredPair) return
    if (ready && hoveredPair !== null) for (const source of PAIR_PARTS) map.removeFeatureState({ source, id: hoveredPair })
    hoveredPair = position
    if (ready && position !== null) for (const source of PAIR_PARTS) map.setFeatureState({ source, id: position }, { hover: true })
}

// The stop under the pointer, whether or not it has a pair: its platform pin turns opaque
// (see the stops layers, which read pinHover; the pair's ring keeps to hover).
let hoveredPin: number | null = null
const setHoveredPin = (position: number | null): void => {
    if (position === hoveredPin) return
    if (ready && hoveredPin !== null) map.removeFeatureState({ source: "stops", id: hoveredPin })
    hoveredPin = position
    if (ready && position !== null) map.setFeatureState({ source: "stops", id: position }, { pinHover: true })
}

let tooltip: (() => void) | null = null
let tooltipStop: MapStop | null = null
const hideTooltip = () => {
    tooltip?.()
    tooltip = null
    tooltipStop = null
}
const showTooltip = (stop: MapStop, at: LatLng = pinAt(stop)): void => {
    if (stop === tooltipStop) return
    hideTooltip()
    tooltipStop = stop
    // TODO(ts-migration): cast to Parameters<typeof openPopup>[2], not checked
    tooltip = openPopup(at, stop.name, { className: "map-tooltip", closeOnClick: false, offset: 14, anchor: "bottom" } as Parameters<typeof openPopup>[2])
}

const latLngOf = (e: MapMouseEvent): LatLng => [e.lngLat.lat, e.lngLat.lng]

map.on("mousemove", (e) => {
    const target = pick(e.point)
    setHoveredWay(target?.way ? target.way.id : null)
    setHoveredPair(target?.stop ? shownStops.indexOf(target.stop) : null)
    setHoveredPin(target?.stop ? shownStops.indexOf(target.stop) : null)
    // a pick is of one element, so its name is by that element rather than by the stop's pin
    if (target?.stop) showTooltip(target.stop, picking ? placeOf(target.stop, target.part ?? "pin") : undefined)
    else hideTooltip()
    const newStop = newStopUnder(e, target)
    showNewStop(newStop)
    if (picking) showPickTether(target, newStop)
    map.getCanvas().style.cursor = target || newStop ? "pointer" : ""
})

map.on("mouseout", () => {
    setHoveredWay(null)
    setHoveredPair(null)
    setHoveredPin(null)
    hideTooltip()
    showNewStop(null)
})

map.on("click", (e) => {
    const target = pick(e.point)
    if (target?.stop) handlers.stopClick?.(target.stop.index, target.part ?? "pin")
    else if (target?.way) handlers.wayClick?.(target.way.id)
    else newStopUnder(e, target)?.create()
})

map.on("contextmenu", (e) => {
    if (picking) return
    const target = pick(e.point)
    if (target?.stop) handlers.stopContextMenu?.(target.stop.index, latLngOf(e), target.part ?? "pin")
    else if (target?.way) handlers.wayContextMenu?.(target.way.id, latLngOf(e))
})

// Rank arrays compare element by element.
// (JavaScript compares arrays as strings, so this is done by hand.)
const lessThan = (a: number[], b: number[]): boolean => {
    for (const [i, x] of a.entries()) {
        const y = b[i]
        // a number is never less than a missing one
        if (x !== y) return y !== undefined && x < y
    }
    return false
}

// --- the moving dashes of the route ---

// White dashes flow along the route, over its line, the way an ant trail does. The GPU draws them
// (see routeFlowLayer.ts): the route goes to it once, and each frame only moves the dashes, so
// they keep their size in pixels whatever the zoom and the map has no data to rebuild.
// They move a fixed distance per cycle, the cycle taking 1 + 3500 / (3 * zoom) seconds, where the
// distance is the map's normalised diagonal: the same speed across the map at any zoom.
const FLOW_DELAY = 3500
const DASH_PERIOD_PX = 32
const FLOW_ID = "route-flow"
const flow = createRouteFlow(FLOW_ID, { color: [1, 1, 1], opacity: 0.72, width: 2.5, dashOn: 12, dashPeriod: DASH_PERIOD_PX })

let routePoints: LngLat[] | null = null // [lng, lat] along the route, or null for none
let dashPhase = 0
let dashLast: number | null = null
let dashFrame: number | null = null

// pixels the dashes move per second, at the map's current zoom (Leaflet's zoom is MapLibre's plus one)
const flowSpeed = () => {
    const { clientWidth, clientHeight } = map.getContainer()
    const diagonal = Math.hypot(clientWidth, clientHeight) / Math.SQRT2
    const zoom = Math.max(map.getZoom() + 1, 1)
    return diagonal / (1 + FLOW_DELAY / (3 * zoom))
}

const flowFrame = (now: number): void => {
    dashFrame = requestAnimationFrame(flowFrame)
    if (dashLast !== null) dashPhase = (dashPhase + ((now - dashLast) / 1000) * flowSpeed()) % DASH_PERIOD_PX
    dashLast = now
    flow.setPhase(dashPhase)
    map.triggerRepaint()
}

// The dashes stand still for those who ask for less motion, and nothing runs
// while there is no route or the page cannot be seen. Still, the map draws them
// as it moves, where they are then.
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)")
const animateRoute = () => {
    const on = ready && routePoints !== null && !reduceMotion.matches && !document.hidden
    if (on) {
        dashFrame ??= requestAnimationFrame(flowFrame)
        return
    }
    if (dashFrame !== null) cancelAnimationFrame(dashFrame)
    dashFrame = null
    dashLast = null
    if (ready) map.triggerRepaint()
}
reduceMotion.addEventListener("change", animateRoute)
document.addEventListener("visibilitychange", animateRoute)

// The dashes' layer, over the route's ways and under the background's labels (see UNDER_LABELS).
// A custom layer is not part of the style MapLibre keeps, so a new background can leave it out or
// put it anywhere: it is taken out and added again in its place.
const addFlowLayer = () => {
    if (map.getLayer(FLOW_ID)) map.removeLayer(FLOW_ID)
    // TODO(ts-migration): cast to AddLayerObject, not checked
    addOverlayLayer({ ...flow.layer, metadata: { [UNDER_LABELS]: true } } as AddLayerObject)
}

// --- the platforms' hatch ---
// Drawn by custom layers too (see hatchLayer.ts), one for the platforms off the route and one for
// those on it, each under its platforms' edges.

const hatches = { off: createHatch("platform-hatch-off", UNSELECTED_STOPS_MIN_ZOOM), on: createHatch("platform-hatch-on", 0) }

// a colour as the layer takes it
const fractions = (colour: string): [number, number, number] => {
    const [red, green, blue] = channelsOf(colour) ?? [0, 0, 0]
    return [red / 255, green / 255, blue / 255]
}

const colourHatches = () => {
    hatches.off.setColor(fractions(palette().neutral))
    hatches.on.setColor(fractions(platformColour()))
}

const addHatchLayers = () => {
    colourHatches()
    for (const side of ["off", "on"] as const) {
        const { layer } = hatches[side]
        if (map.getLayer(layer.id)) map.removeLayer(layer.id)
        map.addLayer(layer, `platform-rings-${side}`)
    }
}

// --- images and layers ---

// The images on the map are drawn at the pixel density of the screen, and
// again when it changes (browser zoom, or the window moved to another
// screen). Drawn denser and shrunk by the map, small symbols come out jagged;
// drawn less dense and enlarged, they come out blurred.

// A square canvas for an image size pixels wide, and its pixels per pixel.
const imageCanvas = (size: number, density: number): [HTMLCanvasElement, number] => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = Math.max(1, Math.round(size * density))
    return [canvas, canvas.width / size]
}

// An arrowhead pointing right (along the line), size pixels long.
const arrowImage = (color: string, density: number, size: number = 12): [ImageData, { pixelRatio: number }] => {
    const [canvas, scale] = imageCanvas(size, density)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const context = canvas.getContext("2d")!
    context.scale(scale, scale)
    context.fillStyle = color
    context.beginPath()
    context.moveTo(size, size / 2)
    context.lineTo(size * 0.15, size * 0.08)
    context.lineTo(size * 0.15, size * 0.92)
    context.closePath()
    context.fill()
    return [context.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: scale }]
}

// The dashed ring round what a pick on the map started from.
const ringImage = (color: string, density: number, size: number = 28): [ImageData, { pixelRatio: number }] => {
    const [canvas, scale] = imageCanvas(size, density)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const context = canvas.getContext("2d")!
    context.scale(scale, scale)
    context.strokeStyle = color
    context.lineWidth = 2
    context.setLineDash([4, 3])
    context.beginPath()
    context.arc(size / 2, size / 2, size / 2 - 1, 0, 2 * Math.PI)
    context.stroke()
    return [context.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: scale }]
}

// A stop position the user added: its circle with a plus in it, as the preview shows it.
const newStopImage = (color: string, density: number, size: number = 22): [ImageData, { pixelRatio: number }] => {
    const [canvas, scale] = imageCanvas(size, density)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const context = canvas.getContext("2d")!
    context.scale(scale, scale)
    const middle = size / 2
    context.fillStyle = "#fff"
    context.strokeStyle = color
    context.lineWidth = 3
    context.beginPath()
    context.arc(middle, middle, middle - 1.5, 0, 2 * Math.PI)
    context.fill()
    context.stroke()
    context.lineWidth = 2
    context.beginPath()
    context.moveTo(middle - 4, middle)
    context.lineTo(middle + 4, middle)
    context.moveTo(middle, middle - 4)
    context.lineTo(middle, middle + 4)
    context.stroke()
    return [context.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: scale }]
}

// An SVG file, ready to be drawn.
const fetchSvgText = async (url: string): Promise<string> => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`)
    return response.text()
}

// The text of an SVG file, ready to be drawn. It is handed over as a data: URL that says it is
// SVG, so that it also works on a server that does not send the SVG content type. (Not a blob:
// URL, which the page's content security policy blocks.)
const imageOfSvg = async (text: string, name: string): Promise<HTMLImageElement> => {
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`

    // not image.decode(): Firefox refuses to decode SVG that way
    const image = new Image()
    await new Promise((resolve, reject) => {
        image.onload = resolve
        image.onerror = () => reject(new Error(`Could not read ${name}`))
        image.src = dataUrl
    })
    return image
}

const loadSvg = async (url: string): Promise<HTMLImageElement> => imageOfSvg(await fetchSvgText(url), url)

// The pins of the stops on the route are filed in green; they are drawn in the platform colour
// (the route's colour tag, or blue), with a glyph that reads on it.
const FILED_PIN_FILL = "#0a9a1c"
const isRoutePin = (name: string): boolean => STOP_KINDS.some((kind) => name === stopImage(kind, true))
const colouredPin = (text: string): string => {
    const fill = platformColour()
    const glyph = readableOnColour(fill)
    const coloured = text.replaceAll(`fill="${FILED_PIN_FILL}"`, `fill="${fill}"`)
    return glyph === "#fff" ? coloured : coloured.replaceAll('<path fill="#fff"', `<path fill="${glyph}"`)
}
const pinTexts = new Map<string, string>() // name -> the file's text, of the pins that are coloured

// Draws the pins of the route's stops again in the current colour.
const recolourPins = async (): Promise<void> => {
    loadedPins = await Promise.all(
        loadedPins.map(async (pin) => {
            const text = pinTexts.get(pin[0])
            // TODO(ts-migration): cast to LoadedPin, not checked
            return text !== undefined ? ([pin[0], await imageOfSvg(colouredPin(text), pin[0]), ...pin.slice(2)] as LoadedPin) : pin
        }),
    ).catch((error) => {
        console.error(error)
        return loadedPins
    })
    drawImages()
}

// A loaded SVG file as a square image, size pixels wide.
const svgImage = (image: HTMLImageElement, size: number, density: number): [ImageData, { pixelRatio: number }] => {
    const [canvas, scale] = imageCanvas(size, density)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const context = canvas.getContext("2d")!
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return [context.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: scale }]
}

// [image name, file, width in pixels, file over a dark background (if not the
// same)]: a stop that is not part of the route is drawn smaller
const PINS: Pin[] = [
    ...STOP_KINDS.map((kind): Pin => [stopImage(kind, true), `${import.meta.env.BASE_URL}img/pins/stop_${kind}_on.svg`, 26]),
    ...STOP_KINDS.map((kind): Pin => [
        stopImage(kind, false),
        `${import.meta.env.BASE_URL}img/pins/platform_${kind}_off.svg`,
        24,
        `${import.meta.env.BASE_URL}img/pins/platform_${kind}_off_dark.svg`,
    ]),
    ["start", `${import.meta.env.BASE_URL}img/pins/start.svg`, 24],
    ["finish", `${import.meta.env.BASE_URL}img/pins/finish.svg`, 24],
    ["turn", `${import.meta.env.BASE_URL}img/pins/turn.svg`, 22],
]

// [image name, colour]
const arrows = (): [string, string][] => [
    ["arrow-member", darken(routeColour())],
    ["arrow-other", palette().otherArrow],
]

// [image name, loaded SVG, width in pixels, loaded SVG over a dark background
// (if not the same)], of the pins that could be loaded
let loadedPins: LoadedPin[] = []

// Where a pin can be shown from on the page, such as "start": the data: URL it
// was loaded from, which shows at once; or its file, before it has loaded.
export const pinSource = (name: string): string => {
    const loaded = loadedPins.find(([pin]) => pin === name)?.[1].src
    if (loaded !== undefined) return loaded
    const known = PINS.find(([pin]) => pin === name)
    if (known === undefined) throw new Error(`there is no pin named ${name}`)
    return known[1]
}

// Draws every image for the screen's pixel density now, replacing what there was.
const drawImages = () => {
    const density = window.devicePixelRatio || 1
    const images: MapImage[] = [
        ...arrows().map(([name, color]): MapImage => [name, ...arrowImage(color, density)]),
        ["pick-source", ...ringImage(routeColour(), density)],
        ["new-stop", ...newStopImage(routeColour(), density)],
        ...loadedPins.map(([name, image, size, dark]): MapImage => [name, ...svgImage((isDarkBackground() && dark) || image, size, density)]),
    ]
    for (const [name, data, options] of images) {
        if (map.hasImage(name)) map.removeImage(name)
        map.addImage(name, data, options)
    }
}

// Draws the images again when the pixel density changes.
const redrawOnDensityChange = () => {
    matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`).addEventListener(
        "change",
        () => {
            drawImages()
            redrawOnDensityChange()
        },
        { once: true },
    )
}

const hover: ExpressionSpecification = ["boolean", ["feature-state", "hover"], false]
// the stop under the pointer, paired or not (see setHoveredPin)
const pinHovered: ExpressionSpecification = ["boolean", ["feature-state", "pinHover"], false]
const isMember: ExpressionSpecification = ["boolean", ["get", "member"], false]

mapReady.then(async () => {
    // a pin that cannot be loaded is missing from the map; the rest still works
    const pins = await Promise.all(
        PINS.map(([name, url, size, darkUrl]) =>
            Promise.all([fetchSvgText(url), darkUrl && loadSvg(darkUrl)])
                .then(async ([text, dark]): Promise<LoadedPin> => {
                    if (isRoutePin(name)) pinTexts.set(name, text)
                    return [name, await imageOfSvg(isRoutePin(name) ? colouredPin(text) : text, name), size, dark]
                })
                .catch((error) => console.error(error)),
        ),
    )
    // TODO(ts-migration): cast to LoadedPin[], not checked
    loadedPins = pins.filter(Boolean) as LoadedPin[]
    drawImages()
    redrawOnDensityChange()
    addOverlay()

    ready = true
    animateRoute()
})

// A new background (see showBaseLayer in map.ts) mostly keeps what is drawn
// over it. When MapLibre builds the whole style again instead, the images are
// lost, and so may be the sources and layers: they are put back, with what
// they showed.
map.on("style.load", () => {
    if (!ready) return
    drawImages()
    if (!map.getSource("ways")) addOverlay()
    else {
        // TODO(ts-migration): cast to keyof typeof data, not checked
        for (const name of Object.keys(data)) push(name as keyof typeof data)
        addFlowLayer()
        addHatchLayers()
    }
    applyPalette()
})

// The sources and layers of everything drawn over the background.
const addOverlay = () => {
    map.addSource("ways", { type: "geojson", data: data.ways, promoteId: "id" })
    // by position, the stop's place in the list given to showStops, which the pair's line and
    // circle share with its pin (see setHoveredPair)
    map.addSource("stops", { type: "geojson", data: data.stops, promoteId: "position" })
    map.addSource("platformPills", { type: "geojson", data: data.platformPills, promoteId: "position" })
    map.addSource("platformRings", { type: "geojson", data: data.platformRings, promoteId: "position" })
    map.addSource("platformHalos", { type: "geojson", data: data.platformHalos, promoteId: "position" })
    map.addSource("platformAreas", { type: "geojson", data: data.platformAreas, promoteId: "position" })
    map.addSource("pairLines", { type: "geojson", data: data.pairLines, promoteId: "position" })
    map.addSource("pairStops", { type: "geojson", data: data.pairStops, promoteId: "position" })
    map.addSource("endpoints", { type: "geojson", data: data.endpoints })
    map.addSource("turns", { type: "geojson", data: data.turns })
    map.addSource("gaps", { type: "geojson", data: data.gaps })
    map.addSource("errorWays", { type: "geojson", data: data.errorWays })
    map.addSource("pickSource", { type: "geojson", data: data.pickSource })
    map.addSource("pickRings", { type: "geojson", data: data.pickRings })
    map.addSource("pickTether", { type: "geojson", data: data.pickTether })

    const line: LineLayerSpecification["layout"] = { "line-cap": "round", "line-join": "round" }
    const icon: SymbolLayerSpecification["layout"] = { "icon-allow-overlap": true, "icon-ignore-placement": true }
    // the ways and the route go under the background's labels (see UNDER_LABELS)
    const underLabels = { metadata: { [UNDER_LABELS]: true } }

    // under each way that is wrong: a pale red halo with a thin edge, as at a gap
    addOverlayLayer({
        id: "error-ways-halo",
        type: "line",
        ...underLabels,
        source: "errorWays",
        layout: line,
        paint: { "line-color": MAP.error, "line-width": 22, "line-opacity": 0.18 },
    })
    addOverlayLayer({
        id: "error-ways-halo-edge",
        type: "line",
        ...underLabels,
        source: "errorWays",
        layout: line,
        paint: { "line-color": MAP.error, "line-gap-width": 22, "line-width": 1.5, "line-opacity": 0.5 },
    })
    // the halo under the pointer is 0 wide otherwise, so it is drawn only for the way hovered
    addOverlayLayer({
        id: "ways-other-halo",
        type: "line",
        ...underLabels,
        source: "ways",
        filter: ["!", isMember],
        layout: line,
        paint: { "line-color": otherColor(), "line-width": ["case", hover, OTHER_HALO_WIDTH, 0], "line-opacity": 0.22 },
    })
    addOverlayLayer({
        id: "ways-other",
        type: "line",
        ...underLabels,
        source: "ways",
        filter: ["!", isMember],
        layout: line,
        paint: { "line-color": otherColor(), "line-width": OTHER_WIDTH, "line-opacity": 0.55 },
    })
    addOverlayLayer({
        id: "ways-member-halo",
        type: "line",
        ...underLabels,
        source: "ways",
        filter: isMember,
        layout: line,
        paint: { "line-color": memberColor(), "line-width": ["case", hover, MEMBER_HALO_WIDTH, 0], "line-opacity": 0.24 },
    })
    addOverlayLayer({
        id: "ways-member",
        type: "line",
        ...underLabels,
        source: "ways",
        filter: isMember,
        layout: line,
        paint: { "line-color": memberColor(), "line-width": ["case", hover, MEMBER_HOVER_WIDTH, MEMBER_WIDTH] },
    })
    addOverlayLayer({
        id: "ways-arrows",
        type: "symbol",
        ...underLabels,
        source: "ways",
        filter: ["!=", ["get", "oneway"], 0],
        layout: {
            ...icon,
            // the arrows follow the line as it is drawn: turned round where traffic goes against it
            "icon-rotate": ["case", ["==", ["get", "oneway"], -1], 180, 0],
            "symbol-placement": "line",
            "symbol-spacing": 70,
            "icon-image": ["case", isMember, "arrow-member", "arrow-other"],
            "icon-padding": 0,
        },
        paint: { "icon-opacity": ["case", isMember, 1, 0.55] },
    })
    addFlowLayer()
    // under the stops: a stop at the same place stays in sight, and is what a click there is for
    addOverlayLayer({ id: "turns", type: "symbol", source: "turns", layout: { ...icon, "icon-image": "turn" } })
    // each end of a way at a gap: a pale red halo, and in it a white dot
    // ringed in red; over the route, under the stops
    addOverlayLayer({
        id: "gaps-halo",
        type: "circle",
        source: "gaps",
        paint: { "circle-radius": 16, "circle-color": MAP.error, "circle-opacity": 0.18, "circle-stroke-width": 1.5, "circle-stroke-color": MAP.error, "circle-stroke-opacity": 0.5 },
    })
    addOverlayLayer({
        id: "gaps",
        type: "circle",
        source: "gaps",
        paint: { "circle-radius": 6.5, "circle-color": "#fff", "circle-stroke-width": 3, "circle-stroke-color": MAP.error },
    })
    // under each stop a warning names: a pale halo with a thin edge, as at a gap, red for an
    // error and amber for a warning
    const warnedColour: ExpressionSpecification = ["match", ["get", "warned"], "error", MAP.error, MAP.warning]
    addOverlayLayer({
        id: "stops-warned",
        type: "circle",
        source: "stops",
        filter: ["!=", ["get", "warned"], ""],
        paint: { "circle-radius": 21, "circle-color": warnedColour, "circle-opacity": 0.18, "circle-stroke-width": 1.5, "circle-stroke-color": warnedColour, "circle-stroke-opacity": 0.5 },
    })
    // The stops, off the route under those on it, so that a stop on the route is never covered
    // by one that is not. Each side has, from the bottom: the tether from a platform to the stop
    // position it is paired with, a platform mapped as a way as its line (over the tether, which
    // starts on it), the circle on that stop position, the circle of a stop
    // position on its own, and the platform pins. Those off the route show from
    // UNSELECTED_STOPS_MIN_ZOOM on.
    const isPlatform: ExpressionSpecification = ["boolean", ["get", "platform"], true]
    for (const side of ["off", "on"] as const) {
        const onSide: ExpressionSpecification = side === "on" ? isMember : ["!", isMember]
        const zoom = side === "on" ? {} : { minzoom: UNSELECTED_STOPS_MIN_ZOOM }
        addOverlayLayer({
            id: `pair-lines-${side}`,
            type: "line",
            source: "pairLines",
            filter: onSide,
            ...zoom,
            layout: line,
            // dashes are in units of the line's width: equal dashes and gaps, so that the gaps show
            paint: { "line-color": pairColor(), "line-width": 2.5, "line-dasharray": [1.25, 1.25] },
        })
        // a platform mapped as an area: the tint (its hatch and edge are drawn
        // with the pills', see addHatchLayers and platform-rings)
        addOverlayLayer({
            id: `platform-areas-fill-${side}`,
            type: "fill",
            source: "platformAreas",
            filter: onSide,
            ...zoom,
            paint: { "fill-color": platformWayColor(), "fill-opacity": 0.12 },
        })
        // a platform mapped as a way: a pill (12% fill with the diagonal hatch) and a 2px outline in the
        // platform's colour, which an area has too. Off the route the outline is dashed, and under
        // the pointer a solid one in the route's colour is drawn over the dashes (see rebuildPills).
        // under the pointer, a route-coloured band round the pill, outside its edge
        addOverlayLayer({
            id: `platform-halo-${side}`,
            type: "fill",
            source: "platformHalos",
            filter: onSide,
            ...zoom,
            paint: { "fill-color": routeColour(), "fill-opacity": ["case", hover, side === "on" ? 0.24 : 0.22, 0] },
        })
        addOverlayLayer({
            id: `platform-pills-${side}`,
            type: "fill",
            source: "platformPills",
            filter: onSide,
            ...zoom,
            paint: { "fill-color": platformWayColor(), "fill-opacity": 0.12 },
        })
        addOverlayLayer({
            id: `platform-rings-${side}`,
            type: "line",
            source: "platformRings",
            filter: onSide,
            ...zoom,
            // dashes need square ends: a round cap grows each dash into a dot and closes the gaps
            layout: side === "off" ? { "line-cap": "butt", "line-join": "round" } : line,
            paint: { "line-color": platformWayColor(), "line-width": PLATFORM_WAY_EDGE, ...(side === "off" && { "line-dasharray": [1.5, 1] }) },
        })
        if (side === "off")
            addOverlayLayer({
                id: "platform-rings-solid-off",
                type: "line",
                source: "platformRings",
                filter: onSide,
                ...zoom,
                layout: line,
                paint: { "line-color": routeColour(), "line-width": PLATFORM_WAY_EDGE, "line-opacity": ["case", hover, 1, 0] },
            })
        // under the pointer, a route-coloured halo under a stop position, under its node
        addOverlayLayer({
            id: `pair-stops-halo-${side}`,
            type: "circle",
            source: "pairStops",
            filter: onSide,
            ...zoom,
            paint: { "circle-radius": side === "on" ? 11.5 : 11, "circle-color": routeColour(), "circle-opacity": ["case", hover, side === "on" ? 0.24 : 0.22, 0] },
        })
        addOverlayLayer({
            id: `pair-stops-${side}`,
            type: "circle",
            source: "pairStops",
            filter: onSide,
            ...zoom,
            paint: { "circle-radius": side === "on" ? 6.5 : 5, "circle-stroke-width": side === "on" ? 3 : 2, "circle-color": "#fff", "circle-stroke-color": pairColor() },
        })
        // over the circle of a stop position the user added
        addOverlayLayer({
            id: `pair-stops-new-${side}`,
            type: "symbol",
            source: "pairStops",
            filter: ["all", onSide, ["get", "added"]],
            ...zoom,
            layout: { ...icon, "icon-image": "new-stop" },
        })
        addOverlayLayer({
            id: `stop-positions-halo-${side}`,
            type: "circle",
            source: "stops",
            filter: ["all", onSide, ["!", isPlatform]],
            ...zoom,
            paint: { "circle-radius": side === "on" ? 11.5 : 11, "circle-color": routeColour(), "circle-opacity": ["case", hover, side === "on" ? 0.24 : 0.22, 0] },
        })
        addOverlayLayer({
            id: `stop-positions-${side}`,
            type: "circle",
            source: "stops",
            filter: ["all", onSide, ["!", isPlatform]],
            ...zoom,
            paint: {
                "circle-radius": side === "on" ? 6.5 : 6,
                "circle-stroke-width": side === "on" ? 3 : 2.2,
                "circle-color": side === "on" ? "#fff" : palette().stopFill,
                "circle-stroke-color": pairColor(),
            },
        })
        // behind a platform not on the route: its pin's background, which is see-through, turns
        // solid under the pointer
        if (side === "off")
            addOverlayLayer({
                id: "platform-backdrop-off",
                type: "circle",
                source: "stops",
                filter: ["all", onSide, isPlatform],
                ...zoom,
                paint: { "circle-radius": 11, "circle-color": palette().stopFill, "circle-opacity": ["case", pinHovered, 1, 0] },
            })
        // under the pointer, a 22% route-colour halo behind a platform's badge
        addOverlayLayer({
            id: `stops-halo-${side}`,
            type: "circle",
            source: "stops",
            filter: ["all", onSide, isPlatform],
            ...zoom,
            paint: { "circle-radius": 14.5, "circle-color": routeColour(), "circle-opacity": ["case", hover, 0.22, 0] },
        })
        addOverlayLayer({ id: `stops-${side}`, type: "symbol", source: "stops", filter: ["all", onSide, isPlatform], ...zoom, layout: { ...icon, "icon-image": ["get", "icon"] } })
        // off the route, under the pointer, a solid route-coloured outline round a platform's badge, over its dashed one
        if (side === "off")
            addOverlayLayer({
                id: "stops-hover-ring-off",
                type: "circle",
                source: "stops",
                filter: ["all", onSide, isPlatform],
                ...zoom,
                paint: { "circle-color": "rgba(0, 0, 0, 0)", "circle-radius": 10.5, "circle-stroke-width": 1.8, "circle-stroke-color": routeColour(), "circle-stroke-opacity": ["case", hover, 1, 0] },
            })
    }
    addOverlayLayer({ id: "endpoints", type: "symbol", source: "endpoints", layout: { ...icon, "icon-image": ["get", "icon"] } })
    // over all the pins, a dark ring round each stop checked off in the summary.
    // A pin on the route is 26 pixels across. Over the pins, so that no pin next
    // to it hides a part of a ring; a click goes to the pin under it (see pick).
    const isChecked: ExpressionSpecification = ["boolean", ["get", "checked"], false]
    addOverlayLayer({
        id: "stops-checked",
        type: "circle",
        source: "stops",
        filter: isChecked,
        paint: { "circle-opacity": 0, "circle-stroke-width": 3, "circle-stroke-color": palette().checkedRing, "circle-radius": 14.5 },
    })
    addOverlayLayer({ id: "pick-tether", type: "line", source: "pickTether", paint: { "line-color": routeColour(), "line-width": 2.5, "line-dasharray": [2, 1.6] } })
    addOverlayLayer({ id: "pick-ring", type: "line", source: "pickRings", paint: { "line-color": routeColour(), "line-width": 2, "line-dasharray": [2, 1.5] } })
    addOverlayLayer({ id: "pick-source", type: "symbol", source: "pickSource", layout: { ...icon, "icon-image": "pick-source", "icon-size": ["get", "size"] } })
    addHatchLayers()
    if (picking) applyFading()
}

// a way the route does not use goes black under the pointer (white over a dark background); one
// it uses goes deeper
const otherColor = (): ExpressionSpecification => ["case", hover, palette().otherHover, palette().other]
const memberColor = (): ExpressionSpecification => ["case", hover, darken(routeColour(), 0.75), routeColour()]
// The tether and circle of a pair: the route's colour when the route calls there, grey when not,
// and the route's colour under the pointer.
const pairColor = (): ExpressionSpecification => ["case", hover, routeColour(), isMember, routeColour(), palette().neutral]
// a platform mapped as a way: in the colour of the platform pins when the route stops there
const platformWayColor = (): ExpressionSpecification => ["case", hover, routeColour(), isMember, platformColour(), palette().neutral]

// Gives the overlay the colours for the background and the route. (While MapLibre builds a
// new style its layers are missing, and "style.load" calls this once they are back.)
const applyPalette = () => {
    if (!ready || !map.getLayer("ways-other")) return
    drawImages()
    colourHatches()
    map.setPaintProperty("ways-other", "line-color", otherColor())
    map.setPaintProperty("ways-member", "line-color", memberColor())
    map.setPaintProperty("ways-other-halo", "line-color", otherColor())
    map.setPaintProperty("ways-member-halo", "line-color", memberColor())
    map.setPaintProperty("stops-checked", "circle-stroke-color", palette().checkedRing)
    map.setPaintProperty("pick-tether", "line-color", routeColour())
    map.setPaintProperty("pick-ring", "line-color", routeColour())
    for (const side of ["off", "on"]) {
        map.setPaintProperty(`pair-lines-${side}`, "line-color", pairColor())
        map.setPaintProperty(`platform-rings-${side}`, "line-color", platformWayColor())
        map.setPaintProperty(`platform-pills-${side}`, "fill-color", platformWayColor())
        map.setPaintProperty(`platform-halo-${side}`, "fill-color", routeColour())
        map.setPaintProperty(`stops-halo-${side}`, "circle-color", routeColour())
        map.setPaintProperty(`stop-positions-halo-${side}`, "circle-color", routeColour())
        map.setPaintProperty(`pair-stops-halo-${side}`, "circle-color", routeColour())
        if (side === "off") map.setPaintProperty("stops-hover-ring-off", "circle-stroke-color", routeColour())
        if (side === "off") map.setPaintProperty("platform-rings-solid-off", "line-color", routeColour())
        map.setPaintProperty(`platform-areas-fill-${side}`, "fill-color", platformWayColor())
        map.setPaintProperty(`pair-stops-${side}`, "circle-stroke-color", pairColor())
        map.setPaintProperty(`stop-positions-${side}`, "circle-stroke-color", pairColor())
    }
    map.setPaintProperty("stop-positions-off", "circle-color", palette().stopFill)
}
onDarkBackgroundChange(applyPalette)

// The route's colour changed (its colour tag was set, changed or taken off): everything in it is
// drawn again in the new one.
export const setRouteColour = (value: string | null | undefined): void => {
    const changed = setRouteColourTag(value)
    // the stop list takes the route's colour too (see --route-colour in style.css)
    document.documentElement.style.setProperty("--route-colour", routeColour())
    if (!changed || !ready) return
    recolourPins().then(applyPalette)
}
