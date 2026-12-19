// Everything that is drawn on the map, and the clicks on it. The modules that
// hold the data (waysLayer.js, busStopsLayer.js, waysEndpoint.js) say what to
// show; nothing here decides anything about the route.
import { STOP_KINDS } from "./core/stops.js"
import { addOverlayLayer, isDarkBackground, map, mapReady, onDarkBackgroundChange, openPopup, toLngLat, UNDER_LABELS } from "./map.js"
import { darken, platformColour, readableOnColour, routeColour, setRouteColourTag } from "./mapStyle.js"

// The colours that depend on the background: over a dark one, what is drawn
// dark on a light one would be lost, and is drawn light instead. The route's own colour (its
// colour tag, see mapStyle.js) is the same on both: it is what a member way, a stop's ring and
// the arrowheads on the route are drawn in.
const PALETTES = {
    light: { other: "#444", otherHover: "#000", otherArrow: "#000", checkedRing: "#1b1b1b" },
    dark: { other: "#c8c8c8", otherHover: "#fff", otherArrow: "#fff", checkedRing: "#f2f2f2" },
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

const collection = (features = []) => ({ type: "FeatureCollection", features })

// What the sources hold; set before the map has loaded, it is drawn once it has.
const data = { ways: collection(), stops: collection(), endpoints: collection(), turns: collection(), route: collection() }
let ready = false

// (A source is missing for a moment while a new background is put in; it is
// added again with this data then.)
const push = (name) => {
    if (ready) map.getSource(name)?.setData(data[name])
}

// --- what to show ---

let shownWays = new Map() // id -> way
let shownStops = [] // as given to showStops

// ways: [{ id, latLngs, member, oneway }], oneway: 1 along the way, -1 against it, 0 both ways
export const showWays = (ways) => {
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

// A pin for each vehicle (STOP_KINDS). Only a stop on the route shows its
// vehicle: one that is not is a plain dot, the same for every vehicle, which
// tells it apart by its shape and size as well as by its colour.
const stopImage = (kind, member) => (member ? `stop-${kind}-on` : "stop-off")

// stops: [{ index, latLng, member, name, checked, warned }]; name is HTML,
// shown on hover; checked: checked off in the summary, warned: named by a
// warning, each drawn as a ring round the pin.
// kind: the vehicle on the pins, one of STOP_KINDS (see stopKindOf).
export const showStops = (stops, kind) => {
    shownStops = stops
    hideTooltip()
    data.stops = collection(
        stops.map((stop, position) => ({
            type: "Feature",
            properties: { position, member: stop.member, icon: stopImage(kind, stop.member), checked: Boolean(stop.checked), warned: Boolean(stop.warned) },
            geometry: { type: "Point", coordinates: toLngLat(stop.latLng) },
        })),
    )
    push("stops")
}

// The first and the last way of the route: positions, or null.
export const showEndpoints = (start, stop) => {
    data.endpoints = collection(
        [
            [start, "start"],
            [stop, "finish"],
        ]
            .filter(([latLng]) => latLng)
            .map(([latLng, icon]) => ({ type: "Feature", properties: { icon }, geometry: { type: "Point", coordinates: toLngLat(latLng) } })),
    )
    push("endpoints")
}

// The turn-round points of the route: positions.
export const showTurnPoints = (latLngs) => {
    data.turns = collection(latLngs.map((latLng) => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: toLngLat(latLng) } })))
    push("turns")
}

// The calculated route, drawn as a line of dashes moving along it; null for none.
export const showRoute = (latLngs) => {
    routePoints = latLngs?.length > 1 ? latLngs.map(toLngLat) : null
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
    ready,
    pinImages: PINS.filter(([name]) => map.hasImage(name)).length,
    pinImagesExpected: PINS.length,
})

// --- clicks ---

// { wayClick(id), wayContextMenu(id, latLng), stopClick(index), stopContextMenu(index, latLng) }
const handlers = {}
export const setMapHandlers = (more) => Object.assign(handlers, more)

const distanceToSegment = (p, a, b) => {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lengthSquared = dx * dx + dy * dy
    const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared))
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

const distanceToWay = (point, way) => {
    const pixels = way.latLngs.map((latLng) => map.project(toLngLat(latLng)))
    let best = Number.POSITIVE_INFINITY
    for (let i = 0; i + 1 < pixels.length; i++) best = Math.min(best, distanceToSegment(point, pixels[i], pixels[i + 1]))
    return best
}

// What is under a point of the map: { stop } (as given to showStops), { way } or null.
const pick = (point) => {
    if (!ready) return null

    const stops = map.queryRenderedFeatures(point, { layers: ["stops-on", "stops-off"] })
    if (stops.length > 0) return { stop: shownStops[stops[0].properties.position] }

    const reach = MEMBER_WIDTH / 2 + FAR
    const nearby = map.queryRenderedFeatures(
        [
            [point.x - reach, point.y - reach],
            [point.x + reach, point.y + reach],
        ],
        { layers: ["ways-member", "ways-other"] },
    )

    let best = null
    for (const id of new Set(nearby.map((feature) => feature.properties.id))) {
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

let hoveredWayId = null
const setHoveredWay = (id) => {
    if (id === hoveredWayId) return
    if (ready && hoveredWayId !== null) map.removeFeatureState({ source: "ways", id: hoveredWayId })
    hoveredWayId = id
    if (ready && id !== null) map.setFeatureState({ source: "ways", id }, { hover: true })
}

let tooltip = null
let tooltipStop = null
const hideTooltip = () => {
    tooltip?.()
    tooltip = null
    tooltipStop = null
}
const showTooltip = (stop) => {
    if (stop === tooltipStop) return
    hideTooltip()
    tooltipStop = stop
    tooltip = openPopup(stop.latLng, stop.name, { className: "map-tooltip", closeOnClick: false, offset: 14, anchor: "bottom" })
}

const latLngOf = (e) => [e.lngLat.lat, e.lngLat.lng]

map.on("mousemove", (e) => {
    const target = pick(e.point)
    setHoveredWay(target?.way ? target.way.id : null)
    if (target?.stop) showTooltip(target.stop)
    else hideTooltip()
    map.getCanvas().style.cursor = target ? "pointer" : ""
})

map.on("mouseout", () => {
    setHoveredWay(null)
    hideTooltip()
})

map.on("click", (e) => {
    const target = pick(e.point)
    if (target?.stop) handlers.stopClick?.(target.stop.index)
    else if (target?.way) handlers.wayClick?.(target.way.id)
})

map.on("contextmenu", (e) => {
    const target = pick(e.point)
    if (target?.stop) handlers.stopContextMenu?.(target.stop.index, latLngOf(e))
    else if (target?.way) handlers.wayContextMenu?.(target.way.id, latLngOf(e))
})

// Rank arrays compare element by element.
// (JavaScript compares arrays as strings, so this is done by hand.)
const lessThan = (a, b) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]
    return false
}

// --- the moving dashes of the route ---

// White dashes flow along the route, over its line, the way an ant trail does. MapLibre cannot
// offset a dash pattern, so each frame the dashes are worked out again on the screen: along the
// route in pixels, so they keep their size whatever the zoom, and drawn as a line of their own.
// They move a fixed distance per cycle, the cycle taking 1 + 3500 / (3 * zoom) seconds, where the
// distance is the map's normalised diagonal: the same speed across the map at any zoom.
const FLOW_DELAY = 3500
const DASH_PERIOD_PX = 32
const DASH_ON_PX = 12
const FLOW_WIDTH = 2.5
const FLOW_OPACITY = 0.72

let routePoints = null // [lng, lat] along the route, or null for none
let dashPhase = 0
let dashLast = null
let dashFrame = null

// pixels the dashes move per second, at the map's current zoom (Leaflet's zoom is MapLibre's plus one)
const flowSpeed = () => {
    const { clientWidth, clientHeight } = map.getContainer()
    const diagonal = Math.hypot(clientWidth, clientHeight) / Math.SQRT2
    const zoom = Math.max(map.getZoom() + 1, 1)
    return diagonal / (1 + FLOW_DELAY / (3 * zoom))
}

// the index of the first distance in `cumulative` that is above `distance`
const firstIndexAbove = (cumulative, distance) => {
    let low = 0
    let high = cumulative.length
    while (low < high) {
        const mid = (low + high) >> 1
        if (cumulative[mid] <= distance) low = mid + 1
        else high = mid
    }
    return low
}

// the point at a distance along the line, between the vertices either side of it
const pointAt = (points, cumulative, distance) => {
    const index = Math.min(Math.max(firstIndexAbove(cumulative, distance) - 1, 0), points.length - 2)
    const span = cumulative[index + 1] - cumulative[index]
    const t = span > 0 ? (distance - cumulative[index]) / span : 0
    return {
        x: points[index].x + (points[index + 1].x - points[index].x) * t,
        y: points[index].y + (points[index + 1].y - points[index].y) * t,
    }
}

const flowDashes = () => {
    const points = routePoints.map((lngLat) => map.project(lngLat))
    const cumulative = [0]
    for (let i = 1; i < points.length; i++) cumulative.push(cumulative[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y))
    const total = cumulative.at(-1)

    const dashes = []
    for (let start = dashPhase - DASH_PERIOD_PX; start < total; start += DASH_PERIOD_PX) {
        const from = Math.max(0, start)
        const to = Math.min(total, start + DASH_ON_PX)
        if (to - from < 0.5) continue

        const inside = points.slice(firstIndexAbove(cumulative, from), firstIndexAbove(cumulative, to))
        const line = [pointAt(points, cumulative, from), ...inside, pointAt(points, cumulative, to)]
        dashes.push(
            line.map((point) => {
                const at = map.unproject([point.x, point.y])
                return [at.lng, at.lat]
            }),
        )
    }
    return dashes
}

const drawFlow = () => {
    data.route = collection(
        routePoints?.length > 1 ? [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: flowDashes() } }] : [],
    )
    push("route")
}

const flowFrame = (now) => {
    dashFrame = requestAnimationFrame(flowFrame)
    if (dashLast !== null) dashPhase = (dashPhase + ((now - dashLast) / 1000) * flowSpeed()) % DASH_PERIOD_PX
    dashLast = now
    drawFlow()
}

// The dashes stand still for those who ask for less motion, and nothing runs
// while there is no route or the page cannot be seen. Still, they are drawn
// again as the map moves, since they are worked out on the screen.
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
    drawFlow()
}
reduceMotion.addEventListener("change", animateRoute)
document.addEventListener("visibilitychange", animateRoute)
map.on("move", () => {
    if (dashFrame === null && routePoints !== null) drawFlow()
})

// --- images and layers ---

// The images on the map are drawn at the pixel density of the screen, and
// again when it changes (browser zoom, or the window moved to another
// screen). Drawn denser and shrunk by the map, small symbols come out jagged;
// drawn less dense and enlarged, they come out blurred.

// A square canvas for an image size pixels wide, and its pixels per pixel.
const imageCanvas = (size, density) => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = Math.max(1, Math.round(size * density))
    return [canvas, canvas.width / size]
}

// An arrowhead pointing right (along the line), size pixels long.
const arrowImage = (color, density, size = 12) => {
    const [canvas, scale] = imageCanvas(size, density)
    const context = canvas.getContext("2d")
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
const fetchSvgText = async (url) => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`)
    return response.text()
}

// The text of an SVG file, ready to be drawn. It is handed over as a data: URL that says it is
// SVG, so that it also works on a server that does not send the SVG content type. (Not a blob:
// URL, which the page's content security policy blocks.)
const imageOfSvg = async (text, name) => {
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

const loadSvg = async (url) => imageOfSvg(await fetchSvgText(url), url)

// The pins of the stops on the route are filed in green; they are drawn in the platform colour
// (the route's colour tag, or blue), with a glyph that reads on it.
const FILED_PIN_FILL = "#0a9a1c"
const isRoutePin = (name) => STOP_KINDS.some((kind) => name === stopImage(kind, true))
const colouredPin = (text) => {
    const fill = platformColour()
    const glyph = readableOnColour(fill)
    const coloured = text.replaceAll(`fill="${FILED_PIN_FILL}"`, `fill="${fill}"`)
    return glyph === "#fff" ? coloured : coloured.replaceAll('<path fill="#fff"', `<path fill="${glyph}"`)
}
const pinTexts = new Map() // name -> the file's text, of the pins that are coloured

// Draws the pins of the route's stops again in the current colour.
const recolourPins = async () => {
    loadedPins = await Promise.all(
        loadedPins.map(async (pin) => (pinTexts.has(pin[0]) ? [pin[0], await imageOfSvg(colouredPin(pinTexts.get(pin[0])), pin[0]), ...pin.slice(2)] : pin)),
    ).catch((error) => {
        console.error(error)
        return loadedPins
    })
    drawImages()
}

// A loaded SVG file as a square image, size pixels wide.
const svgImage = (image, size, density) => {
    const [canvas, scale] = imageCanvas(size, density)
    const context = canvas.getContext("2d")
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return [context.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: scale }]
}

// [image name, file, width in pixels, file over a dark background (if not the
// same)]: a stop that is not part of the route is drawn smaller
const PINS = [
    ...STOP_KINDS.map((kind) => [stopImage(kind, true), `${import.meta.env.BASE_URL}img/pins/stop_${kind}_on.svg`, 26]),
    ["stop-off", `${import.meta.env.BASE_URL}img/pins/stop_off.svg`, 22, `${import.meta.env.BASE_URL}img/pins/stop_off_dark.svg`],
    ["start", `${import.meta.env.BASE_URL}img/pins/start.svg`, 24],
    ["finish", `${import.meta.env.BASE_URL}img/pins/finish.svg`, 24],
    ["turn", `${import.meta.env.BASE_URL}img/pins/turn.svg`, 22],
]

// [image name, colour]
const arrows = () => [
    ["arrow-member", darken(routeColour())],
    ["arrow-other", palette().otherArrow],
]

// [image name, loaded SVG, width in pixels, loaded SVG over a dark background
// (if not the same)], of the pins that could be loaded
let loadedPins = []

// Where a pin can be shown from on the page, such as "start": the data: URL it
// was loaded from, which shows at once; or its file, before it has loaded.
export const pinSource = (name) =>
    loadedPins.find(([pin]) => pin === name)?.[1].src ?? PINS.find(([pin]) => pin === name)[1]

// Draws every image for the screen's pixel density now, replacing what there was.
const drawImages = () => {
    const density = window.devicePixelRatio || 1
    const images = [
        ...arrows().map(([name, color]) => [name, ...arrowImage(color, density)]),
        ...loadedPins.map(([name, image, size, dark]) => [name, ...svgImage((isDarkBackground() && dark) || image, size, density)]),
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

const hover = ["boolean", ["feature-state", "hover"], false]
const isMember = ["boolean", ["get", "member"], false]

mapReady.then(async () => {
    // a pin that cannot be loaded is missing from the map; the rest still works
    const pins = await Promise.all(
        PINS.map(([name, url, size, darkUrl]) =>
            Promise.all([fetchSvgText(url), darkUrl && loadSvg(darkUrl)])
                .then(async ([text, dark]) => {
                    if (isRoutePin(name)) pinTexts.set(name, text)
                    return [name, await imageOfSvg(isRoutePin(name) ? colouredPin(text) : text, name), size, dark]
                })
                .catch((error) => console.error(error)),
        ),
    )
    loadedPins = pins.filter(Boolean)
    drawImages()
    redrawOnDensityChange()
    addOverlay()

    ready = true
    animateRoute()
})

// A new background (see showBaseLayer in map.js) mostly keeps what is drawn
// over it. When MapLibre builds the whole style again instead, the images are
// lost, and so may be the sources and layers: they are put back, with what
// they showed.
map.on("style.load", () => {
    if (!ready) return
    drawImages()
    if (!map.getSource("ways")) addOverlay()
    else for (const name of Object.keys(data)) push(name)
    applyPalette()
})

// The sources and layers of everything drawn over the background.
const addOverlay = () => {
    map.addSource("ways", { type: "geojson", data: data.ways, promoteId: "id" })
    map.addSource("route", { type: "geojson", data: data.route })
    map.addSource("stops", { type: "geojson", data: data.stops })
    map.addSource("endpoints", { type: "geojson", data: data.endpoints })
    map.addSource("turns", { type: "geojson", data: data.turns })

    const line = { "line-cap": "round", "line-join": "round" }
    const icon = { "icon-allow-overlap": true, "icon-ignore-placement": true }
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
    addOverlayLayer({
        id: "route-flow",
        type: "line",
        ...underLabels,
        source: "route",
        layout: line,
        paint: { "line-color": "#fff", "line-opacity": FLOW_OPACITY, "line-width": FLOW_WIDTH },
    })
    // under the stops: a stop at the same place stays in sight, and is what a click there is for
    addOverlayLayer({ id: "turns", type: "symbol", source: "turns", layout: { ...icon, "icon-image": "turn" } })
    addOverlayLayer({
        id: "stops-off",
        type: "symbol",
        source: "stops",
        filter: ["!", isMember],
        layout: { ...icon, "icon-image": ["get", "icon"] },
    })
    addOverlayLayer({ id: "stops-on", type: "symbol", source: "stops", filter: isMember, layout: { ...icon, "icon-image": ["get", "icon"] } })
    addOverlayLayer({ id: "endpoints", type: "symbol", source: "endpoints", layout: { ...icon, "icon-image": ["get", "icon"] } })
    // over all the pins, rings round the stops: dark round one checked off in
    // the summary, amber (further out, when both) round one that a warning
    // names, with dark edges to stand out from the yellow and orange of the
    // roads. A pin on the route is 26 pixels across. Over the pins, so that no
    // pin next to it hides a part of a ring; a click goes to the pin under it
    // (see pick).
    const isChecked = ["boolean", ["get", "checked"], false]
    const isWarned = ["boolean", ["get", "warned"], false]
    const ring = (color, width) => ({ "circle-opacity": 0, "circle-stroke-width": width, "circle-stroke-color": color })
    const warnedRadius = ["case", isChecked, 18, 15]
    addOverlayLayer({ id: "stops-warned-edge", type: "circle", source: "stops", filter: isWarned, paint: { ...ring("#1b1b1b", 5), "circle-radius": warnedRadius } })
    addOverlayLayer({ id: "stops-warned", type: "circle", source: "stops", filter: isWarned, paint: { ...ring("#ffb000", 3), "circle-radius": warnedRadius } })
    addOverlayLayer({ id: "stops-checked", type: "circle", source: "stops", filter: isChecked, paint: { ...ring(palette().checkedRing, 3), "circle-radius": 14.5 } })
}

// a way the route does not use goes black under the pointer (white over a dark background); one
// it uses goes deeper
const otherColor = () => ["case", hover, palette().otherHover, palette().other]
const memberColor = () => ["case", hover, darken(routeColour(), 0.75), routeColour()]

// Gives the overlay the colours for the background and the route. (While MapLibre builds a
// new style its layers are missing, and "style.load" calls this once they are back.)
const applyPalette = () => {
    if (!ready || !map.getLayer("ways-other")) return
    drawImages()
    map.setPaintProperty("ways-other", "line-color", otherColor())
    map.setPaintProperty("ways-member", "line-color", memberColor())
    map.setPaintProperty("stops-checked", "circle-stroke-color", palette().checkedRing)
}
onDarkBackgroundChange(applyPalette)

// The route's colour changed (its colour tag was set, changed or taken off): everything in it is
// drawn again in the new one.
export const setRouteColour = (value) => {
    if (!setRouteColourTag(value) || !ready) return
    recolourPins().then(applyPalette)
}
