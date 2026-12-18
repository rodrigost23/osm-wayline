// The map itself (MapLibre GL JS): base layers, controls, the address hash, and
// helpers for moving the view and opening popups. What is drawn on the map is
// in mapView.js. Elsewhere in the page, positions are [lat, lon], as in the
// data from the engine; MapLibre wants [lon, lat].
import * as maplibregl from "../maplibre/maplibre-gl.mjs"
import { initialMapView, readMapHash } from "./core/mapHash.js"
import { KEY_PREFIX } from "./core/storageKeys.js"
import { showStartupProblems } from "./preflight.js"
import { createElementFromHTML } from "./utils.js"

export const toLngLat = (latLng) => [latLng[1], latLng[0]]

// Zoom levels in the address and in the rest of the page are those of
// OpenStreetMap's 256 pixel tiles. MapLibre counts in 512 pixel tiles: one less.
const OSM_ZOOM_OFFSET = 1
const MAX_TILE_ZOOM = 19

// --- initial view: an openstreetmap-like address hash, else where it was left ---

// "map=zoom/lat/lon" of where the map was last, so that it opens there again
const VIEW_STORAGE_KEY = `${KEY_PREFIX}mapView`

const readSavedView = () => {
    try {
        return localStorage.getItem(VIEW_STORAGE_KEY)
    } catch {
        return null
    }
}

// the first visit, without a view in the address: Washington State
const DEFAULT_VIEW = [47.3, -120.5, 7]

const [defaultLat, defaultLng, defaultZoom] = initialMapView(window.location.hash, readSavedView(), DEFAULT_VIEW)

// --- base layers ---

const attribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
const baseLayers = {
    OpenStreetMap: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    "OpenStreetMap DE": "https://tile.openstreetmap.de/{z}/{x}/{y}.png",
}
const baseLayerId = (name) => `base ${name}`

const savedBaseLayer = (() => {
    try {
        return localStorage.getItem("baseLayer")
    } catch {
        return null
    }
})()
let selectedBaseLayer = savedBaseLayer in baseLayers ? savedBaseLayer : "OpenStreetMap"

// MapLibre fails here when it cannot draw (see core/capabilities.js): the page
// then says why, where it would otherwise stay blank.
const createMap = (options) => {
    try {
        return new maplibregl.Map(options)
    } catch (error) {
        if (error?.name === "GPUInitializationError" || /WebGL/.test(error?.message ?? "")) showStartupProblems(["webgl2"])
        throw error
    }
}

export const map = createMap({
    container: "map",
    style: {
        version: 8,
        sources: Object.fromEntries(
            Object.entries(baseLayers).map(([name, url]) => [
                baseLayerId(name),
                { type: "raster", tiles: [url], tileSize: 256, maxzoom: MAX_TILE_ZOOM, attribution },
            ]),
        ),
        layers: Object.keys(baseLayers).map((name) => ({
            id: baseLayerId(name),
            type: "raster",
            source: baseLayerId(name),
            layout: { visibility: name === selectedBaseLayer ? "visible" : "none" },
        })),
    },
    center: [defaultLng, defaultLat],
    zoom: defaultZoom - OSM_ZOOM_OFFSET,
    maxZoom: MAX_TILE_ZOOM + 2 - OSM_ZOOM_OFFSET,
    // The credits at the bottom right: the map library (the control's own
    // default, which giving a list replaces) and the icons, next to the map
    // data credit of the sources above. The control shows them shortest HTML
    // first, whatever the order here.
    attributionControl: {
        compact: true,
        customAttribution: [
            '<a href="https://maplibre.org/" target="_blank" rel="noopener">MapLibre</a>',
            '<a href="https://pinhead.ink/" target="_blank" rel="noopener">Pinhead</a>',
        ],
    },
    // a flat map with north up, as before
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    rollEnabled: false,
    maxPitch: 0,
})

map.touchZoomRotate.disableRotation()
map.keyboard.disableRotation()

// Resolves when layers can be added.
export const mapReady = new Promise((resolve) => map.once("load", resolve))

// --- the view ---

const getOsmZoom = () => Math.round(map.getZoom() + OSM_ZOOM_OFFSET)

export function getLocationHash() {
    const center = map.getCenter()
    return `map=${getOsmZoom()}/${center.lat.toFixed(6)}/${center.lng.toFixed(6)}`
}

export const openInOpenStreetMap = (path) => {
    if (!path) path = ""

    window.open(`https://www.openstreetmap.org/${path}#${getLocationHash()}`, "_blank")
}

// The address follows the map, so that it can be copied or reloaded, but in
// place: setting location.hash would add a history entry for every move, and
// Back would step through them.
map.on("moveend", () => {
    const view = getLocationHash()
    if (window.location.hash !== `#${view}`) window.history.replaceState(window.history.state, "", `#${view}`)

    try {
        localStorage.setItem(VIEW_STORAGE_KEY, view)
    } catch {
        // storage is full or turned off: the map opens at the default next time
    }
})

// A view typed into the address bar (or a link to one on this page) moves the
// map there. replaceState above does not fire this.
window.addEventListener("hashchange", () => {
    const view = readMapHash(window.location.hash)
    if (view) showOnMap([view[0], view[1]], view[2])
})

// prevent the browser's right-click menu from appearing over the map
// this is not to hide anything, it's just for convenience
map.getContainer().addEventListener("contextmenu", (e) => e.preventDefault())

// Centers the map on a position, at an OpenStreetMap zoom level.
export const showOnMap = (latLng, osmZoom) => map.jumpTo({ center: toLngLat(latLng), zoom: osmZoom - OSM_ZOOM_OFFSET })

// Slides the map to a position, zooming in to an OpenStreetMap zoom level when
// it is further out than that, but never out.
export const slideTo = (latLng, osmZoom) =>
    map.easeTo({ center: toLngLat(latLng), zoom: Math.max(map.getZoom(), osmZoom - OSM_ZOOM_OFFSET), duration: 400 })

const boundsOf = (latLngs) => {
    const bounds = new maplibregl.LngLatBounds()
    for (const latLng of latLngs) bounds.extend(toLngLat(latLng))
    return bounds
}

export const isAnyInView = (latLngs) => {
    const view = map.getBounds()
    return latLngs.some((latLng) => view.contains(toLngLat(latLng)))
}

// Moves the map so that all positions are in view, without zooming in. A short
// straight slide: the default is a slow flight that zooms out on the way.
export const moveToShow = (latLngs) => map.fitBounds(boundsOf(latLngs), { maxZoom: map.getZoom(), padding: 60, linear: true, duration: 400 })

// bounds: { minlat, minlon, maxlat, maxlon }. The zoom is a whole number, at
// which the background tiles are sharp.
export const fitToBounds = (bounds) => {
    const camera = map.cameraForBounds(
        [
            [bounds.minlon, bounds.minlat],
            [bounds.maxlon, bounds.maxlat],
        ],
        { padding: 20 },
    )
    if (camera) map.jumpTo({ center: camera.center, zoom: Math.floor(camera.zoom) })
}

// --- popups ---

// A popup with the given HTML at a position. Returns a function that closes it.
export const openPopup = (latLng, html, { className = "", closeOnClick = true, offset = 0, anchor } = {}) => {
    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick, className, offset, anchor, maxWidth: "none" })
        .setLngLat(toLngLat(latLng))
        .setHTML(html)
        .addTo(map)
    return () => popup.remove()
}

// --- controls ---

const control = (element) => ({
    onAdd: () => element,
    onRemove: () => element.remove(),
})

// base layer
const layerSelect = createElementFromHTML(`
    <div class="maplibregl-ctrl maplibregl-ctrl-group">
        <select class="form-select form-select-sm border-0" title="Background map" aria-label="Background map"></select>
    </div>`)
for (const name of Object.keys(baseLayers)) {
    const option = document.createElement("option")
    option.value = name
    option.innerText = name
    option.selected = name === selectedBaseLayer
    layerSelect.firstElementChild.appendChild(option)
}
layerSelect.firstElementChild.onchange = (e) => {
    selectedBaseLayer = e.target.value
    try {
        localStorage.setItem("baseLayer", selectedBaseLayer)
    } catch {
        // storage is full or turned off: the default layer is shown next time
    }
    for (const name of Object.keys(baseLayers))
        map.setLayoutProperty(baseLayerId(name), "visibility", name === selectedBaseLayer ? "visible" : "none")
}
map.addControl(control(layerSelect), "top-right")

map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right")

// zoom to where the user is, once a click (no following them around). The
// browser asks for permission first; without geolocation the button is
// disabled.
map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: false }, trackUserLocation: false }), "top-right")
map.addControl(new maplibregl.ScaleControl(), "bottom-left")

// open in openstreetmap
const osmButton = createElementFromHTML(`
    <div class="maplibregl-ctrl maplibregl-ctrl-group">
        <button type="button" title="Open in OpenStreetMap" aria-label="Open in OpenStreetMap">
            <img src="static/img/brands/openstreetmap.svg" height="20" alt="">
        </button>
    </div>`)
osmButton.firstElementChild.onclick = () => openInOpenStreetMap()
map.addControl(control(osmButton), "top-right")

// data download progress
const downloadBar = createElementFromHTML(`
    <div id="download-bar" class="maplibregl-ctrl maplibregl-ctrl-group download-bar d-none">
        <p class="mb-0">Downloading map data...</p>
        <div class="progress" style="height:8px">
            <div class="progress-bar progress-bar-striped progress-bar-animated" style="width:100%"></div>
        </div>
    </div>`)
map.addControl(control(downloadBar), "bottom-right")

export const showDownloadBar = () => downloadBar.classList.remove("d-none")

export const hideDownloadBar = () => downloadBar.classList.add("d-none")
