// Everything that is drawn on the map, and the clicks on it. The modules that
// hold the data (waysLayer.js, busStopsLayer.js, waysEndpoint.js) say what to
// show; nothing here decides anything about the route.
import { addOverlayLayer, isDarkBackground, map, mapReady, onDarkBackgroundChange, openPopup, toLngLat, UNDER_LABELS } from "./map.js"

// The colours that depend on the background: over a dark one, what is drawn
// dark on a light one would be lost, and is drawn light instead.
const PALETTES = {
    light: { other: "#444", otherHover: "#000", otherArrow: "#000", memberHover: "darkred", checkedRing: "#1b1b1b" },
    dark: { other: "#c8c8c8", otherHover: "#fff", otherArrow: "#fff", memberHover: "#ffa07a", checkedRing: "#f2f2f2" },
}
const palette = () => (isDarkBackground() ? PALETTES.dark : PALETTES.light)

const MEMBER_WIDTH = 7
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

// The vehicles there are stop pins for. Only a stop on the route shows its
// vehicle: one that is not is a plain dot, the same for every vehicle, which
// tells it apart by its shape and size as well as by its colour.
const STOP_KINDS = ["bus", "trolleybus", "tram"]
const stopImage = (kind, member) => (member ? `stop-${kind}-on` : "stop-off")

// stops: [{ index, latLng, member, name, checked, warned }]; name is HTML,
// shown on hover; checked: checked off in the summary, warned: named by a
// warning, each drawn as a ring round the pin.
// kind: the vehicle on the pins, one of STOP_KINDS (anything else: a bus).
export const showStops = (stops, kind = "bus") => {
    if (!STOP_KINDS.includes(kind)) kind = "bus"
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
    data.route = collection(
        latLngs?.length > 1 ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: latLngs.map(toLngLat) } }] : [],
    )
    push("route")
    routeShown = data.route.features.length > 0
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
    else if (target?.way?.member) handlers.wayContextMenu?.(target.way.id, latLngOf(e))
})

// Rank arrays compare element by element.
// (JavaScript compares arrays as strings, so this is done by hand.)
const lessThan = (a, b) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]
    return false
}

// --- the moving dashes of the route ---

const ROUTE_WIDTH = 4
const ROUTE_OPACITY = 0.75
const DASH = 22 / ROUTE_WIDTH // in line widths
const GAP = 20 / ROUTE_WIDTH
// A period of the dashes is DASH_STEPS steps of DASH_INTERVAL. Every step
// draws the map twice (MapLibre follows each style change with one more
// frame), so fewer steps per second cost less; 28 steps of 50 ms are smoother
// at about twice the cost.
const DASH_STEPS = 14
const DASH_INTERVAL = 100 // ms

// The dashes, moved forward by a part (0..1) of their period.
const dashArray = (part) => {
    const offset = part * (DASH + GAP)
    return offset <= GAP ? [0, offset, DASH, GAP - offset] : [offset - GAP, GAP, DASH - (offset - GAP)]
}

// The route is drawn by one layer per step, each with its dashes a little
// further on, and only one of them is visible. Changing the dashes of a layer
// makes MapLibre rebuild the whole source; changing its opacity is cheap, and
// a layer that cannot be seen is not drawn at all.
const routeLayer = (step) => `route-${step}`

let dashStep = 0
const showDashStep = (step) => {
    // After the graphics context is lost the layers are gone for a while, and
    // they come back as they were, so the step must not move on without them.
    if (!map.getLayer(routeLayer(dashStep))) return
    map.setPaintProperty(routeLayer(dashStep), "line-opacity", 0)
    dashStep = step
    map.setPaintProperty(routeLayer(dashStep), "line-opacity", ROUTE_OPACITY)
}

// The dashes stand still for those who ask for less motion, and nothing runs
// while there is no route or the page cannot be seen.
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)")
let routeShown = false
let dashTimer = null
const animateRoute = () => {
    const on = ready && routeShown && !reduceMotion.matches && !document.hidden
    if (!on) {
        clearInterval(dashTimer)
        dashTimer = null
    } else if (dashTimer === null) dashTimer = setInterval(() => showDashStep((dashStep + 1) % DASH_STEPS), DASH_INTERVAL)
}
reduceMotion.addEventListener("change", animateRoute)
document.addEventListener("visibilitychange", animateRoute)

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
const loadSvg = async (url) => {
    // The file is fetched and handed over as a data: URL that says it is SVG,
    // so that it also works on a server that does not send the SVG content
    // type. (Not a blob: URL, which the page's content security policy blocks.)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`)
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(await response.text())}`

    // not image.decode(): Firefox refuses to decode SVG that way
    const image = new Image()
    await new Promise((resolve, reject) => {
        image.onload = resolve
        image.onerror = () => reject(new Error(`Could not read ${url}`))
        image.src = dataUrl
    })
    return image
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
    ...STOP_KINDS.map((kind) => [stopImage(kind, true), `static/img/pins/stop_${kind}_on.svg`, 26]),
    [stopImage(null, false), "static/img/pins/stop_off.svg", 22, "static/img/pins/stop_off_dark.svg"],
    ["start", "static/img/pins/start.svg", 26],
    ["finish", "static/img/pins/finish.svg", 26],
    ["turn", "static/img/pins/turn.svg", 22],
]

// [image name, colour]
const arrows = () => [
    ["arrow-member", "darkred"],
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
            Promise.all([loadSvg(url), darkUrl && loadSvg(darkUrl)]).then(
                ([image, dark]) => [name, image, size, dark],
                (error) => console.error(error),
            ),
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
    // all on one source with the same layout, so they share one set of tiles
    for (let step = 0; step < DASH_STEPS; step++)
        addOverlayLayer({
            id: routeLayer(step),
            type: "line",
            ...underLabels,
            source: "route",
            paint: {
                "line-color": "#fff",
                "line-width": ROUTE_WIDTH,
                "line-opacity": step === dashStep ? ROUTE_OPACITY : 0,
                // no fade, which would keep the map drawing in between
                "line-opacity-transition": { duration: 0, delay: 0 },
                "line-dasharray": dashArray(step / DASH_STEPS),
            },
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

const otherColor = () => ["case", hover, palette().otherHover, palette().other]
const memberColor = () => ["case", hover, palette().memberHover, "orangered"]

// Gives the overlay the colours for the background. (While MapLibre builds a
// new style its layers are missing, and "style.load" calls this once they are back.)
const applyPalette = () => {
    if (!ready || !map.getLayer("ways-other")) return
    drawImages()
    map.setPaintProperty("ways-other", "line-color", otherColor())
    map.setPaintProperty("ways-member", "line-color", memberColor())
    map.setPaintProperty("stops-checked", "circle-stroke-color", palette().checkedRing)
}
onDarkBackgroundChange(applyPalette)
