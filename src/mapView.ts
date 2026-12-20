// Everything that is drawn on the map, and the clicks on it. The modules that
// hold the data (waysLayer.ts, busStopsLayer.ts, waysEndpoint.ts) say what to
// show; nothing here decides anything about the route.
import type { AddLayerObject, CircleLayerSpecification, ExpressionSpecification, GeoJSONSource, LineLayerSpecification, MapMouseEvent, Point, SymbolLayerSpecification } from "maplibre-gl"
import type { FeatureCollection, Feature } from "geojson"
import { STOP_KINDS } from "./core/stops.ts"
import type { StopKind } from "./core/stops.ts"
import { lengthAndMidpoint, sameLatLng } from "./engine/geo.ts"
import type { LatLng } from "./engine/geo.ts"
import { addOverlayLayer, isDarkBackground, map, mapReady, onDarkBackgroundChange, openPopup, toLngLat, UNDER_LABELS } from "./map.ts"
import { darken, MAP, platformColour, readableOnColour, routeColour, setRouteColourTag } from "./mapStyle.ts"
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
    warned?: boolean | undefined
    // the pin stands for a platform (see pairDrawing in core/visibility.ts)
    platform?: boolean | undefined
    // the platform as a line, when it is mapped as a way
    outline?: LatLng[] | null | undefined
    // from the platform to the stop position it is paired with
    line?: [LatLng, LatLng] | null | undefined
    // where the stop position of a pair is drawn, when the pin is not on it
    stopAt?: LatLng | null | undefined
}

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

const MEMBER_WIDTH = 8
const OTHER_WIDTH = 5
const HOVER_EXTRA_WIDTH = 2

// How far from a way a click still counts, beyond the line itself (pixels). A
// way within NEAR wins over any way that is only within FAR, and among those
// equally close a member of the route wins.
const NEAR = 4.5
const FAR = 9

const collection = (features: Feature[] = []): FeatureCollection => ({ type: "FeatureCollection", features })

// What the sources hold; set before the map has loaded, it is drawn once it has.
const data = { ways: collection(), stops: collection(), platformWays: collection(), platformAreas: collection(), pairLines: collection(), pairStops: collection(), endpoints: collection(), turns: collection(), gaps: collection() }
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
// shown on hover; checked: checked off in the summary, warned: named by a
// warning, each drawn as a ring round the pin.
// kind: the vehicle on the pins, one of STOP_KINDS (see stopKindOf).
// a platform mapped as an area (a closed outline, as the PTv2 platform tags give it: area=yes or a
// closed way) is its footprint; one mapped as a line is an open outline
const isClosed = (outline: LatLng[]): boolean => outline.length >= 4 && sameLatLng(outline[0]!, outline[outline.length - 1]!)

// Where a platform's pin is drawn: a platform mapped as a line has it halfway along the line, by
// its length, so that it follows a curve; any other stop is drawn where it is.
const pinAt = (stop: MapStop): LatLng => (stop.outline && stop.outline.length >= 2 && !isClosed(stop.outline) ? lengthAndMidpoint(stop.outline)[1] : stop.latLng)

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
                warned: Boolean(stop.warned),
            },
            geometry: { type: "Point", coordinates: toLngLat(pinAt(stop)) },
        })),
    )
    // each platform mapped as a way, as its line; one mapped as an area as its footprint
    data.platformWays = collection(
        stops.flatMap((stop, position): Feature[] =>
            stop.outline && !isClosed(stop.outline) ? [{ type: "Feature", properties: { position, member: stop.member }, geometry: { type: "LineString", coordinates: stop.outline.map(toLngLat) } }] : [],
        ),
    )
    data.platformAreas = collection(
        stops.flatMap((stop, position): Feature[] =>
            stop.outline && isClosed(stop.outline) ? [{ type: "Feature", properties: { position, member: stop.member }, geometry: { type: "Polygon", coordinates: [stop.outline.map(toLngLat)] } }] : [],
        ),
    )
    // the line from each platform to its stop position, and the circle on the stop position
    data.pairLines = collection(
        stops.flatMap((stop, position): Feature[] =>
            stop.line ? [{ type: "Feature", properties: { position, member: stop.member }, geometry: { type: "LineString", coordinates: stop.line.map(toLngLat) } }] : [],
        ),
    )
    data.pairStops = collection(
        stops.flatMap((stop, position): Feature[] =>
            stop.stopAt ? [{ type: "Feature", properties: { position, member: stop.member }, geometry: { type: "Point", coordinates: toLngLat(stop.stopAt) } }] : [],
        ),
    )
    setHoveredPair(null)
    push("stops")
    push("platformWays")
    push("platformAreas")
    push("pairLines")
    push("pairStops")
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

// The calculated route, drawn as a line of dashes moving along it; null for none.
export const showRoute = (latLngs: LatLng[] | null): void => {
    // TODO(ts-migration): cast to LngLat[], not checked
    routePoints = latLngs && latLngs.length > 1 ? (latLngs.map(toLngLat) as LngLat[]) : null
    flow.setRoute(routePoints)
    animateRoute()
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

// What is under a point of the map: { stop } (as given to showStops), { way } or null.
const pick = (point: Point): Target => {
    if (!ready) return null

    const stops = map.queryRenderedFeatures(point, { layers: ["stops-on", "stop-positions-on", "stops-off", "stop-positions-off"] })
    const [stop] = stops
    if (stop) return { stop: shownStops[stop.properties["position"]], part: "pin" }

    // the circle of a pair's stop position, under the pins: a pin at the same place wins
    const pairStops = map.queryRenderedFeatures(point, { layers: ["pair-stops-on", "pair-stops-off"] })
    const [pairStop] = pairStops
    if (pairStop) return { stop: shownStops[pairStop.properties["position"]], part: "stop" }

    // a platform mapped as a way, or as an area, is the platform by its line (for an area, its edge)
    const [platformLine] = map.queryRenderedFeatures(point, { layers: ["platform-ways-tint-on", "platform-ways-tint-off", "platform-areas-on", "platform-areas-off"] })
    if (platformLine) return { stop: shownStops[platformLine.properties["position"]], part: "pin" }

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
const PAIR_PARTS = ["stops", "platformWays", "pairLines", "pairStops"] as const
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
const showTooltip = (stop: MapStop): void => {
    if (stop === tooltipStop) return
    hideTooltip()
    tooltipStop = stop
    // TODO(ts-migration): cast to Parameters<typeof openPopup>[2], not checked
    tooltip = openPopup(stop.latLng, stop.name, { className: "map-tooltip", closeOnClick: false, offset: 14, anchor: "bottom" } as Parameters<typeof openPopup>[2])
}

const latLngOf = (e: MapMouseEvent): LatLng => [e.lngLat.lat, e.lngLat.lng]

map.on("mousemove", (e) => {
    const target = pick(e.point)
    setHoveredWay(target?.way ? target.way.id : null)
    setHoveredPair(target?.stop && (target.stop.line || target.stop.stopAt) ? shownStops.indexOf(target.stop) : null)
    setHoveredPin(target?.stop ? shownStops.indexOf(target.stop) : null)
    if (target?.stop) showTooltip(target.stop)
    else hideTooltip()
    map.getCanvas().style.cursor = target ? "pointer" : ""
})

map.on("mouseout", () => {
    setHoveredWay(null)
    setHoveredPair(null)
    setHoveredPin(null)
    hideTooltip()
})

map.on("click", (e) => {
    const target = pick(e.point)
    if (target?.stop) handlers.stopClick?.(target.stop.index, target.part ?? "pin")
    else if (target?.way) handlers.wayClick?.(target.way.id)
})

map.on("contextmenu", (e) => {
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
// The hatch over a platform mapped as an area: 45-degree stripes 8px apart, 1.5px wide, at 34%.
const HATCH_ON = "platform-hatch-on"
const HATCH_OFF = "platform-hatch-off"
const hatchImage = (color: string, density: number): [ImageData, { pixelRatio: number }] => {
    const size = 8
    const [canvas, scale] = imageCanvas(size, density)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const context = canvas.getContext("2d")!
    context.scale(scale, scale)
    context.strokeStyle = color
    context.globalAlpha = 0.34
    context.lineWidth = 1.5
    // the stripes that cross the tile, so that the pattern repeats without a seam
    for (const x of [-size, 0, size]) {
        context.beginPath()
        context.moveTo(x, 0)
        context.lineTo(x + size, size)
        context.stroke()
    }
    return [context.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: scale }]
}

const drawImages = () => {
    const density = window.devicePixelRatio || 1
    const images: MapImage[] = [
        ...arrows().map(([name, color]): MapImage => [name, ...arrowImage(color, density)]),
        [HATCH_ON, ...hatchImage(platformColour(), density)],
        [HATCH_OFF, ...hatchImage(palette().neutral, density)],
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
    }
    applyPalette()
})

// The sources and layers of everything drawn over the background.
const addOverlay = () => {
    map.addSource("ways", { type: "geojson", data: data.ways, promoteId: "id" })
    // by position, the stop's place in the list given to showStops, which the pair's line and
    // circle share with its pin (see setHoveredPair)
    map.addSource("stops", { type: "geojson", data: data.stops, promoteId: "position" })
    map.addSource("platformWays", { type: "geojson", data: data.platformWays, promoteId: "position" })
    map.addSource("platformAreas", { type: "geojson", data: data.platformAreas, promoteId: "position" })
    map.addSource("pairLines", { type: "geojson", data: data.pairLines, promoteId: "position" })
    map.addSource("pairStops", { type: "geojson", data: data.pairStops, promoteId: "position" })
    map.addSource("endpoints", { type: "geojson", data: data.endpoints })
    map.addSource("turns", { type: "geojson", data: data.turns })
    map.addSource("gaps", { type: "geojson", data: data.gaps })

    const line: LineLayerSpecification["layout"] = { "line-cap": "round", "line-join": "round" }
    const icon: SymbolLayerSpecification["layout"] = { "icon-allow-overlap": true, "icon-ignore-placement": true }
    // the ways and the route go under the background's labels (see UNDER_LABELS)
    const underLabels = { metadata: { [UNDER_LABELS]: true } }

    addOverlayLayer({
        id: "ways-other",
        type: "line",
        ...underLabels,
        source: "ways",
        filter: ["!", isMember],
        layout: line,
        paint: {
            "line-color": otherColor(),
            "line-width": ["case", hover, OTHER_WIDTH + HOVER_EXTRA_WIDTH, OTHER_WIDTH],
            "line-opacity": 0.55,
        },
    })
    addOverlayLayer({
        id: "ways-member",
        type: "line",
        ...underLabels,
        source: "ways",
        filter: isMember,
        layout: line,
        paint: {
            "line-color": memberColor(),
            "line-width": ["case", hover, MEMBER_WIDTH + HOVER_EXTRA_WIDTH, MEMBER_WIDTH],
        },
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
    // each end of a way at a gap, as the design marks it: a pale red halo, and in it a white dot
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
    // The stops, off the route under those on it, so that a stop on the route is never covered
    // by one that is not. Each side has, from the bottom: the tether from a platform to the stop
    // position it is paired with, a platform mapped as a way as its line (over the tether, which
    // starts on it, as in the design), the circle on that stop position, the circle of a stop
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
        // a platform mapped as an area, as the design has it: a white halo round the outline, the
        // tint, the diagonal hatch over it, and a solid edge
        addOverlayLayer({
            id: `platform-areas-halo-${side}`,
            type: "line",
            source: "platformAreas",
            filter: onSide,
            ...zoom,
            layout: line,
            paint: { "line-color": "#FFFFFF", "line-width": 5 },
        })
        addOverlayLayer({
            id: `platform-areas-fill-${side}`,
            type: "fill",
            source: "platformAreas",
            filter: onSide,
            ...zoom,
            paint: { "fill-color": platformWayColor(), "fill-opacity": 0.12 },
        })
        addOverlayLayer({
            id: `platform-areas-hatch-${side}`,
            type: "fill",
            source: "platformAreas",
            filter: onSide,
            ...zoom,
            paint: { "fill-pattern": side === "on" ? HATCH_ON : HATCH_OFF },
        })
        addOverlayLayer({
            id: `platform-areas-${side}`,
            type: "line",
            source: "platformAreas",
            filter: onSide,
            ...zoom,
            layout: line,
            paint: { "line-color": platformWayColor(), "line-width": 2.2 },
        })
        // a platform mapped as a way, as the design has it: a tint 14px wide, a white casing 6px
        // wide, and the core 2.5px wide in the platform's colour, on the line of the way
        addOverlayLayer({
            id: `platform-ways-tint-${side}`,
            type: "line",
            source: "platformWays",
            filter: onSide,
            ...zoom,
            layout: line,
            paint: { "line-color": platformWayColor(), "line-width": 14, "line-opacity": 0.24 },
        })
        addOverlayLayer({
            id: `platform-ways-casing-${side}`,
            type: "line",
            source: "platformWays",
            filter: onSide,
            ...zoom,
            layout: line,
            paint: { "line-color": "#FFFFFF", "line-width": 6 },
        })
        addOverlayLayer({
            id: `platform-ways-${side}`,
            type: "line",
            source: "platformWays",
            filter: onSide,
            ...zoom,
            layout: line,
            paint: { "line-color": platformWayColor(), "line-width": 2.5 },
        })
        addOverlayLayer({
            id: `pair-stops-${side}`,
            type: "circle",
            source: "pairStops",
            filter: onSide,
            ...zoom,
            paint: { "circle-radius": side === "on" ? 6.5 : 5, "circle-stroke-width": side === "on" ? 3 : 2, "circle-color": "#fff", "circle-stroke-color": pairColor() },
        })
        addOverlayLayer({
            id: `stop-positions-${side}`,
            type: "circle",
            source: "stops",
            filter: ["all", onSide, ["!", isPlatform]],
            ...zoom,
            paint: {
                "circle-radius": side === "on" ? 6 : 6.5,
                "circle-stroke-width": side === "on" ? 2.5 : 2,
                "circle-color": side === "on" ? "#fff" : palette().stopFill,
                "circle-opacity": side === "on" ? 1 : 0.85,
                "circle-stroke-color": stopPositionColor(),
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
        addOverlayLayer({ id: `stops-${side}`, type: "symbol", source: "stops", filter: ["all", onSide, isPlatform], ...zoom, layout: { ...icon, "icon-image": ["get", "icon"] } })
    }
    addOverlayLayer({ id: "endpoints", type: "symbol", source: "endpoints", layout: { ...icon, "icon-image": ["get", "icon"] } })
    // over all the pins, rings round the stops: dark round one checked off in
    // the summary, amber (further out, when both) round one that a warning
    // names, with dark edges to stand out from the yellow and orange of the
    // roads. A pin on the route is 26 pixels across. Over the pins, so that no
    // pin next to it hides a part of a ring; a click goes to the pin under it
    // (see pick).
    const isChecked: ExpressionSpecification = ["boolean", ["get", "checked"], false]
    const isWarned: ExpressionSpecification = ["boolean", ["get", "warned"], false]
    const ring = (color: string, width: number): CircleLayerSpecification["paint"] => ({ "circle-opacity": 0, "circle-stroke-width": width, "circle-stroke-color": color })
    const warnedRadius: ExpressionSpecification = ["case", isChecked, 18, 15]
    addOverlayLayer({ id: "stops-warned-edge", type: "circle", source: "stops", filter: isWarned, paint: { ...ring("#1b1b1b", 5), "circle-radius": warnedRadius } })
    addOverlayLayer({ id: "stops-warned", type: "circle", source: "stops", filter: isWarned, paint: { ...ring("#ffb000", 3), "circle-radius": warnedRadius } })
    addOverlayLayer({ id: "stops-checked", type: "circle", source: "stops", filter: isChecked, paint: { ...ring(palette().checkedRing, 3), "circle-radius": 14.5 } })
    // round the pin of the pair under the pointer, in the colour of its tether
    addOverlayLayer({
        id: "stops-pair-hover",
        type: "circle",
        source: "stops",
        paint: { ...ring(PAIR_HOVER, 3), "circle-radius": ["case", isPlatform, 14, 10.5], "circle-stroke-opacity": ["case", hover, 1, 0] },
    })
}

// a way the route does not use goes black under the pointer (white over a dark background); one
// it uses goes deeper
const otherColor = (): ExpressionSpecification => ["case", hover, palette().otherHover, palette().other]
const memberColor = (): ExpressionSpecification => ["case", hover, darken(routeColour(), 0.75), routeColour()]
// The tether and circle of a pair: the route's colour when the route calls there, grey when not,
// and amber under the pointer, as the ring round its pin.
const PAIR_HOVER = "#ffc107"
const pairColor = (): ExpressionSpecification => ["case", hover, PAIR_HOVER, isMember, routeColour(), palette().neutral]
// a platform mapped as a way: in the colour of the platform pins when the route stops there
const platformWayColor = (): ExpressionSpecification => ["case", hover, PAIR_HOVER, isMember, platformColour(), palette().neutral]
// the ring of a stop position on its own: the route's colour when the route stops there
const stopPositionColor = (): ExpressionSpecification => ["case", hover, PAIR_HOVER, isMember, routeColour(), palette().neutral]

// Gives the overlay the colours for the background and the route. (While MapLibre builds a
// new style its layers are missing, and "style.load" calls this once they are back.)
const applyPalette = () => {
    if (!ready || !map.getLayer("ways-other")) return
    drawImages()
    map.setPaintProperty("ways-other", "line-color", otherColor())
    map.setPaintProperty("ways-member", "line-color", memberColor())
    map.setPaintProperty("stops-checked", "circle-stroke-color", palette().checkedRing)
    for (const side of ["off", "on"]) {
        map.setPaintProperty(`pair-lines-${side}`, "line-color", pairColor())
        map.setPaintProperty(`platform-ways-${side}`, "line-color", platformWayColor())
        map.setPaintProperty(`platform-ways-tint-${side}`, "line-color", platformWayColor())
        map.setPaintProperty(`platform-areas-fill-${side}`, "fill-color", platformWayColor())
        map.setPaintProperty(`platform-areas-${side}`, "line-color", platformWayColor())
        map.setPaintProperty(`pair-stops-${side}`, "circle-stroke-color", pairColor())
        map.setPaintProperty(`stop-positions-${side}`, "circle-stroke-color", stopPositionColor())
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
