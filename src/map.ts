// The map itself (MapLibre GL JS): base layers, controls, the address hash, and
// helpers for moving the view and opening popups. What is drawn on the map is
// in mapView.ts. Elsewhere in the page, positions are [lat, lon], as in the
// data from the engine; MapLibre wants [lon, lat].
import * as maplibregl from "maplibre-gl"
// MapLibre looks for its worker next to its own script, which a bundle moves; this says where it is.
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url"
import { initialMapView, readMapHash } from "./core/mapHash.ts"
import { KEY_PREFIX } from "./core/storageKeys.ts"
import { escapeHtml } from "./core/text.ts"
import { versatilesStyle } from "./versatilesStyle.ts"
import { imageryLabel } from "./core/imagery.ts"
import { IMAGERY_SOURCE, imageryStyle, loadImagery } from "./imagery.ts"
import { showMessage } from "./messageBox.ts"
import { iconSvg } from "./icons.ts"
import { showStartupProblems } from "./preflight.ts"
import { session } from "./session.ts"
import { createElementFromHTML } from "./utils.ts"
import type { Imagery, Screen } from "./core/imagery.ts"
import type { Catalogue } from "./imagery.ts"
import type { AddLayerObject, IControl, Map as MapLibreMap, MapOptions, PopupOptions, PositionAnchor } from "maplibre-gl"
import type { MapView } from "./core/mapHash.ts"
import type { Bbox, LatLng } from "./engine/geo.ts"

// A whole style, as the map takes it.
type StyleSpecification = Exclude<Parameters<MapLibreMap["setStyle"]>[0], string | null>

// A style.json as it is fetched or built here, before it goes into the map (see asBaseStyle).
type StyleJson = {
    center?: unknown
    zoom?: unknown
    bearing?: unknown
    pitch?: unknown
    sources: Record<string, object>
    layers: { id: string; source?: string; [key: string]: unknown }[]
    [key: string]: unknown
}

// A background to choose from (see baseLayers).
type BaseLayer = {
    label: string
    build?: () => StyleJson
    tiles?: string
    style?: string
    attribution?: Record<string, string>
    dark?: boolean
}

type BaseLayerName =
    | "VersaTiles Colorful"
    | "VersaTiles Colorful Dark"
    | "OpenStreetMap"
    | "OpenStreetMap DE"
    | "OpenStreetMap vector"
    | "Americana"

// What openPopup gives: closes the popup, and has its element.
export type PopupCloser = { (): void; element: HTMLElement }

maplibregl.setWorkerUrl(maplibreWorkerUrl)

export const toLngLat = (latLng: LatLng): [number, number] => [latLng[1], latLng[0]]

// Zoom levels in the address and in the rest of the page are those of
// OpenStreetMap's 256 pixel tiles. MapLibre counts in 512 pixel tiles: one less.
const OSM_ZOOM_OFFSET = 1
const MAX_TILE_ZOOM = 19

// --- initial view: an openstreetmap-like address hash, else where it was left ---

// "map=zoom/lat/lon" of where the map was last, so that it opens there again
const VIEW_STORAGE_KEY = `${KEY_PREFIX}mapView`

// the first visit, without a view in the address: Washington State
const DEFAULT_VIEW: MapView = [47.3, -120.5, 7]

const [defaultLat, defaultLng, defaultZoom] = initialMapView(window.location.hash, localStorage.getItem(VIEW_STORAGE_KEY), DEFAULT_VIEW)

// --- base layers ---

const osmAttribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'

// The backgrounds to choose from: raster tiles, a vector style whose
// style.json is fetched when it is first chosen, or one built here (build). The keys are what is saved
// in storage, so they stay as they are; the label is what the layer chooser
// shows. attribution: the credit of a vector style's tiles, where the style
// lacks one that the tile server asks for. dark: a dark background, over
// which the page draws in lighter colours (see mapView.ts).
const baseLayers: Record<BaseLayerName, BaseLayer> = {
    // VersaTiles cartography, rendered from the OSMF's own Shortbread vector tiles.
    "VersaTiles Colorful": {
        label: "VersaTiles Colorful (OSM vector)",
        // TODO(ts-migration): cast to StyleJson, not checked
        build: () => versatilesStyle("colorful") as unknown as StyleJson,
    },
    "VersaTiles Colorful Dark": {
        label: "VersaTiles Colorful Dark (OSM vector)",
        // TODO(ts-migration): cast to StyleJson, not checked
        build: () => versatilesStyle("colorful-dark") as unknown as StyleJson,
        dark: true,
    },
    OpenStreetMap: { label: "OpenStreetMap (standard)", tiles: "https://tile.openstreetmap.org/{z}/{x}/{y}.png" },
    "OpenStreetMap DE": { label: "OpenStreetMap (German style)", tiles: "https://tile.openstreetmap.de/{z}/{x}/{y}.png" },
    // the vector layer of openstreetmap.org ("Shortbread"), and a dark style
    // on the same tiles; both from the OSMF's vector tile server
    "OpenStreetMap vector": {
        label: "OpenStreetMap vector (Shortbread)",
        style: "https://vector.openstreetmap.org/styles/svwd/svwd03style.json",
    },
    // https://tiles.openstreetmap.us/usage-policy/ asks for "Tiles by OSM US"
    Americana: {
        label: "OSM US Americana",
        style: "https://americanamap.org/style.json",
        attribution: {
            openmaptiles:
                'Tiles by <a href="https://tiles.openstreetmap.us/">OSM US</a> <a href="https://openmaptiles.org/">&copy; OpenMapTiles</a> ' +
                osmAttribution,
        },
    },
}
const DEFAULT_BASE_LAYER: BaseLayerName = "VersaTiles Colorful"

// A background is one of baseLayers, or aerial imagery, saved as this and its id.
const IMAGERY_PREFIX = "imagery:"
const isImagery = (name: string): boolean => name.startsWith(IMAGERY_PREFIX)

// Only a background picked by hand is saved. Until there is one, the imagery of
// where the map is gets picked for the user (see followView).
const savedBaseLayer = localStorage.getItem("baseLayer")
let handPicked = savedBaseLayer !== null
let selectedBaseLayer: string = savedBaseLayer !== null && (savedBaseLayer in baseLayers || isImagery(savedBaseLayer)) ? savedBaseLayer : DEFAULT_BASE_LAYER

// The list of imagery, once it has been needed.
let catalogue: Catalogue | null = null
const imageryList = async (): Promise<Catalogue> => (catalogue ??= await loadImagery())
const imageryNamed = (name: string): Imagery | null => catalogue?.get(name.slice(IMAGERY_PREFIX.length)) ?? null

// The sources and layers of the background carry this in front of their ids,
// so that they cannot clash with what the page draws over it, and are told
// apart from it when the background changes.
const BASE_PREFIX = "base:"
const isBase = (id: string): boolean => id.startsWith(BASE_PREFIX)

// What the page draws goes in two parts. Its lines go under the labels of a
// vector background, so that the street names can be read over the route
// (https://github.com/watmildon/humPTy-osm/issues/24); its pins go over
// everything. The labels of a raster background are in its pictures, and stay
// under both. A layer of the page with this in its metadata is one of the lines.
export const UNDER_LABELS = "wayline:under-labels"
// TODO(ts-migration): cast to { metadata?: Record<string, unknown> }, not checked
const isUnderLabels = (layer: object): boolean => Boolean((layer as { metadata?: Record<string, unknown> }).metadata?.[UNDER_LABELS])
// the labels of a background: its symbol layers, which also have its icons
const isLabels = (layer: { type: string }): boolean => layer.type === "symbol"

// Adds a layer of the page, in its part (see UNDER_LABELS): one of the lines
// under the background's labels, a pin on top.
export const addOverlayLayer = (layer: AddLayerObject): void => {
    const firstLabel = isUnderLabels(layer)
        ? map.getLayersOrder().find((id) => {
              if (!isBase(id)) return false
              const layer = map.getLayer(id)
              if (layer === undefined) throw new Error(`the map lists the layer ${id} but does not have it`)
              return isLabels(layer)
          })
        : undefined
    map.addLayer(layer, firstLabel)
}

const rasterStyle = (url: string): StyleJson => ({
    version: 8,
    sources: { tiles: { type: "raster", tiles: [url], tileSize: 256, maxzoom: MAX_TILE_ZOOM, attribution: osmAttribution } },
    layers: [{ id: "tiles", type: "raster", source: "tiles" }],
})

// The style of a background as it goes into the map: ids prefixed, credits
// added, and without a view of its own (the map stays where it is).
const asBaseStyle = ({ center, zoom, bearing, pitch, ...style }: StyleJson, attribution: Record<string, string> = {}) => ({
    ...style,
    sources: Object.fromEntries(
        Object.entries(style.sources).map(([id, source]) => [
            BASE_PREFIX + id,
            id in attribution ? { ...source, attribution: attribution[id] } : source,
        ]),
    ),
    layers: style.layers.map((layer) => ({ ...layer, id: BASE_PREFIX + layer.id, ...(layer.source && { source: BASE_PREFIX + layer.source }) })),
})

// url -> promise of the style.json; one that failed is fetched again next time
const fetchedStyles: Map<string, Promise<StyleJson>> = new Map()
const fetchStyle = (url: string): Promise<StyleJson> => {
    let style = fetchedStyles.get(url)
    if (!style) {
        style = fetch(url).then(
            async (response) => {
                if (!response.ok) throw new Error(`Its map style could not be downloaded (HTTP ${response.status}).`)
                return response.json()
            },
            () => {
                throw new Error("Its map style could not be downloaded: the server cannot be reached.")
            },
        )
        style.catch(() => fetchedStyles.delete(url))
        fetchedStyles.set(url, style)
    }
    return style
}

const baseStyle = async (name: string) => {
    if (isImagery(name)) {
        await imageryList()
        const imagery = imageryNamed(name)
        if (!imagery) throw new Error("It is no longer listed.")
        // TODO(ts-migration): cast to StyleJson, not checked
        return asBaseStyle(imageryStyle(imagery) as unknown as StyleJson)
    }
    // TODO(ts-migration): cast to BaseLayerName, not checked
    const { tiles, style, build, attribution } = baseLayers[name as BaseLayerName]
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    return asBaseStyle(tiles ? rasterStyle(tiles) : build ? build() : await fetchStyle(style!), attribution)
}

const layerLabel = (name: string): string => {
    // TODO(ts-migration): cast to BaseLayerName, not checked
    if (!isImagery(name)) return baseLayers[name as BaseLayerName].label
    const imagery = imageryNamed(name)
    return imagery ? imageryLabel(imagery) : "Aerial imagery"
}

// Whether the background shown is dark, and who to tell when that changes.
let darkBackground = false
const darkBackgroundListeners: ((dark: boolean) => void)[] = []
export const isDarkBackground = (): boolean => darkBackground
export const onDarkBackgroundChange = (listener: (dark: boolean) => void): number => darkBackgroundListeners.push(listener)

// Puts a background under what the page draws on the map. Resolves to false
// when another was asked for while this one was being fetched; rejects when
// its style cannot be fetched.
let baseRequest = 0
const showBaseLayer = async (name: string): Promise<boolean> => {
    const request = ++baseRequest
    const [style] = await Promise.all([baseStyle(name), emptyStyleLoaded])
    if (request !== baseRequest) return false
    // MapLibre changes the style in place where it can, and otherwise builds
    // it again; either way, what the page drew on the old one goes in again,
    // in its two parts (see UNDER_LABELS). The labels of the background all
    // move over the rest of it, which they are mostly over anyway, so that
    // none of its roads cover the route.
    // (mapView.ts also draws it again after a rebuild: see "style.load".)
    // TODO(ts-migration): cast to StyleSpecification, not checked
    map.setStyle(style as StyleSpecification, {
        transformStyle: (previous, next) => {
            const page = (previous?.layers ?? []).filter((layer) => !isBase(layer.id))
            return {
                ...next,
                sources: { ...next.sources, ...Object.fromEntries(Object.entries(previous?.sources ?? {}).filter(([id]) => !isBase(id))) },
                layers: [
                    ...next.layers.filter((layer) => !isLabels(layer)),
                    ...page.filter(isUnderLabels),
                    ...next.layers.filter(isLabels),
                    ...page.filter((layer) => !isUnderLabels(layer)),
                ],
            }
        },
    })
    // what the changes made from now on are made over
    session.imageryShown = imageryNamed(name)?.name ?? null
    tilesArrived = tileFailed = false
    // TODO(ts-migration): cast to BaseLayerName, not checked
    const dark = !isImagery(name) && Boolean(baseLayers[name as BaseLayerName].dark)
    if (dark !== darkBackground) {
        darkBackground = dark
        for (const listener of darkBackgroundListeners) listener(dark)
    }
    return true
}

// MapLibre fails here when it cannot draw (see core/capabilities.ts): the page
// then says why, where it would otherwise stay blank.
const createMap = (options: MapOptions): MapLibreMap => {
    try {
        return new maplibregl.Map(options)
    } catch (error) {
        // TODO(ts-migration): the thrown value is assumed to have this shape, not checked
        if ((error as Error | null)?.name === "GPUInitializationError" || /WebGL/.test((error as Error | null)?.message ?? "")) showStartupProblems(["webgl2"])
        throw error
    }
}

export const map = createMap({
    container: "map",
    // empty: the background is put in once it is ready (see showBaseLayer)
    style: { version: 8, sources: {}, layers: [] },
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
            '<a href="https://fonts.google.com/icons" target="_blank" rel="noopener">Material Symbols</a>',
        ],
    },
    // a flat map with north up
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    rollEnabled: false,
    maxPitch: 0,
})

map.touchZoomRotate.disableRotation()
map.keyboard.disableRotation()

// The empty style the map starts with. A new one given before it has loaded
// makes MapLibre build the style twice, and say so.
const emptyStyleLoaded = new Promise((resolve) => map.once("style.load", resolve))

// Americana draws its road shields and some of its icons in code of its own,
// which the page does not have, so they are left out. Their images are named
// by what they show, over several lines; the page's own never are.
// They are given an empty image, without which MapLibre warns of each.
map.setMissingStyleImageResolver((id) => {
    if (id.includes("\n") && !map.hasImage(id)) map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) })
})

// Resolves when layers can be added.
export const mapReady = new Promise((resolve) => map.once("load", resolve))

// --- the view ---

const getOsmZoom = () => Math.round(map.getZoom() + OSM_ZOOM_OFFSET)

function getLocationHash() {
    const center = map.getCenter()
    return `map=${getOsmZoom()}/${center.lat.toFixed(6)}/${center.lng.toFixed(6)}`
}

export const openInOpenStreetMap = (path?: string | null): void => {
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
export const showOnMap = (latLng: LatLng, osmZoom: number): MapLibreMap => map.jumpTo({ center: toLngLat(latLng), zoom: osmZoom - OSM_ZOOM_OFFSET })

// Slides the map to a position, zooming in to an OpenStreetMap zoom level when
// it is further out than that, but never out.
export const slideTo = (latLng: LatLng, osmZoom: number): MapLibreMap =>
    map.easeTo({ center: toLngLat(latLng), zoom: Math.max(map.getZoom(), osmZoom - OSM_ZOOM_OFFSET), duration: 400 })

const boundsOf = (latLngs: LatLng[]) => {
    const bounds = new maplibregl.LngLatBounds()
    for (const latLng of latLngs) bounds.extend(toLngLat(latLng))
    return bounds
}

// Whether any of the positions is in the part of the map that the panel does
// not cover (see followPanel).
export const isAnyInView = (latLngs: LatLng[]): boolean => {
    const { top = 0, bottom = 0, left = 0, right = 0 } = map.getPadding()
    const width = map.getContainer().clientWidth
    const height = map.getContainer().clientHeight
    return latLngs.some((latLng) => {
        const { x, y } = map.project(toLngLat(latLng))
        return x >= left && x <= width - right && y >= top && y <= height - bottom
    })
}

// Moves the map so that all positions are in view, without zooming in. A short
// straight slide: the default is a slow flight that zooms out on the way.
export const moveToShow = (latLngs: LatLng[]): MapLibreMap => map.fitBounds(boundsOf(latLngs), { maxZoom: map.getZoom(), padding: 60, linear: true, duration: 400 })

// Jumps to show all the positions, as close as an OpenStreetMap zoom level at
// most: two ends of a gap, say, both in sight with room round them.
export const showAllOnMap = (latLngs: LatLng[], maxOsmZoom: number): MapLibreMap =>
    map.fitBounds(boundsOf(latLngs), { maxZoom: maxOsmZoom - OSM_ZOOM_OFFSET, padding: 80, animate: false })

// bounds: { minlat, minlon, maxlat, maxlon }. The zoom is a whole number, at
// which the background tiles are sharp.
export const fitToBounds = (bounds: Bbox): void => {
    const camera = map.cameraForBounds(
        [
            [bounds.minlon, bounds.minlat],
            [bounds.maxlon, bounds.maxlat],
        ],
        { padding: 20 },
    )
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (camera) map.jumpTo({ center: camera.center!, zoom: Math.floor(camera.zoom!) })
}

// The map under the panel (#menu) is out of sight, so the map's middle is
// taken to be the middle of the rest of it: every jump, slide and fit above
// centres there, as MapLibre's padding makes them. The panel sits on the left;
// on a screen too narrow to leave much map beside it, it covers the map
// whatever is done, and the window's middle is kept.
const PANEL_GAP = 8 // pixels between the panel and what is shown beside it
const MIN_MAP_BESIDE = 0.4 // of the map's width, left beside the panel for it to count

const followPanel = (panel: HTMLElement): void => {
    const update = () => {
        const container = map.getContainer().getBoundingClientRect()
        const box = panel.getBoundingClientRect()
        const covered = box.width > 0 && box.height > 0 ? box.right - container.left + PANEL_GAP : 0
        const left = covered > 0 && container.width - covered >= MIN_MAP_BESIDE * container.width ? covered : 0
        if (map.getPadding().left !== left) map.setPadding({ top: 0, bottom: 0, left, right: 0 })
    }
    const observer = new ResizeObserver(update)
    observer.observe(panel)
    observer.observe(map.getContainer())
    update()
}

const panel = document.getElementById("menu")
if (panel) followPanel(panel)

// --- popups ---

// A popup with the given HTML at a position. Returns a function that closes it, which has the
// popup's element as `element`, so that its contents can be wired up without a document-wide lookup.
export const openPopup = (
    latLng: LatLng,
    html: string,
    { className = "", closeOnClick = true, offset = 0, anchor }: { className?: string; closeOnClick?: boolean; offset?: number; anchor?: PositionAnchor } = {},
): PopupCloser => {
    // TODO(ts-migration): cast to PopupOptions, not checked
    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick, className, offset, anchor, maxWidth: "none" } as PopupOptions)
        .setLngLat(toLngLat(latLng))
        .setHTML(html)
        .addTo(map)
    const close = () => popup.remove()
    close.element = popup.getElement()
    return close
}

// --- controls ---

const control = (element: HTMLElement): IControl => ({
    onAdd: () => element,
    onRemove: () => element.remove(),
})

// map layers: a button with the layers icon, which opens a panel beside it to
// choose the background. The panel stays open while choosing, so that the
// backgrounds can be compared, and closes from the button, Escape or a click
// elsewhere.
const layerControl = createElementFromHTML(`
    <div class="maplibregl-ctrl maplibregl-ctrl-group layer-control">
        <button type="button" title="Map layers" aria-label="Map layers" aria-expanded="false" aria-controls="layer-panel">
            <span class="icon" aria-hidden="true">${iconSvg("layers")}</span>
        </button>
        <div id="layer-panel" class="layer-panel d-none">
            <fieldset class="layer-backgrounds">
                <legend>Background</legend>
            </fieldset>
            <fieldset class="layer-imagery d-none">
                <legend>Imagery</legend>
            </fieldset>
        </div>
    </div>`) as HTMLElement // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked; a value is asserted not to be null or undefined, not checked
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const layerButton = layerControl.querySelector("button")!
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const layerPanel = layerControl.querySelector(".layer-panel") as HTMLElement
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const backgroundList = layerPanel.querySelector(".layer-backgrounds")!
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const imageryFieldset = layerPanel.querySelector(".layer-imagery") as HTMLElement

const layerChoice = (name: string, label: string): HTMLElement => {
    const choice = createElementFromHTML(`
        <label class="form-check">
            <input class="form-check-input" type="radio" name="base-layer">
            <span class="form-check-label"></span>
        </label>`) as HTMLElement // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked; a value is asserted not to be null or undefined, not checked
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const input = choice.querySelector("input")!
    input.value = name
    input.checked = name === selectedBaseLayer
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    choice.querySelector("span")!.textContent = label
    return choice
}

for (const [name, { label }] of Object.entries(baseLayers)) backgroundList.appendChild(layerChoice(name, label))

const checkBackground = (name: string): void => {
    for (const input of layerPanel.querySelectorAll("input")) input.checked = input.value === name
}

const screen = (): Screen => {
    const bounds = map.getBounds()
    return [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()]
}

// The imagery group, for where the map is now. The one shown stays in it when the map has moved away.
let listedImagery = ""
const listImagery = (): void => {
    if (!catalogue) return
    const items = catalogue.listed(screen(), getOsmZoom())
    const shown = imageryNamed(selectedBaseLayer)
    if (shown && !items.includes(shown)) items.push(shown)
    // made again only when it differs, so that the focus stays in it
    const ids = items.map((imagery) => imagery.id).join()
    if (ids !== listedImagery) {
        listedImagery = ids
        for (const choice of imageryFieldset.querySelectorAll(".form-check")) choice.remove()
        for (const imagery of items) imageryFieldset.appendChild(layerChoice(IMAGERY_PREFIX + imagery.id, imageryLabel(imagery)))
    }
    imageryFieldset.classList.toggle("d-none", items.length === 0)
    checkBackground(selectedBaseLayer)
}

const saveBackground = (name: string): void => {
    try {
        localStorage.setItem("baseLayer", name)
    } catch {
        // storage is full or turned off: the default layer is shown next time
    }
}

const backgroundFailed = (name: string, error: unknown) =>
    showMessage(
        "warning",
        "The background map could not be loaded",
        // TODO(ts-migration): the thrown value is assumed to have this shape, not checked
        `<p>${escapeHtml(layerLabel(name))}: ${escapeHtml(String((error as Error | null)?.message ?? error))}</p>` +
            `<p class="mb-0">${escapeHtml(layerLabel(selectedBaseLayer))} is shown instead.</p>`,
    )

// The background changes once its style has arrived. One that cannot be
// fetched leaves the one before.
layerPanel.onchange = async (e) => {
    // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
    const name = (e.target as HTMLInputElement).value
    // before the wait, so that no move of the map picks another one meanwhile
    const pickedBefore = handPicked
    handPicked = true
    try {
        if (!(await showBaseLayer(name))) return
    } catch (error) {
        handPicked = pickedBefore
        checkBackground(selectedBaseLayer)
        backgroundFailed(name, error)
        return
    }
    selectedBaseLayer = name
    saveBackground(name)
}

// The default, when the background asked for cannot be had.
const showDefaultInstead = (failed: string, error: unknown): void => {
    selectedBaseLayer = DEFAULT_BASE_LAYER
    checkBackground(selectedBaseLayer)
    showBaseLayer(selectedBaseLayer)
    backgroundFailed(failed, error)
}

// The background chosen last time. Imagery that is no longer listed is let go of without a word.
const showFirstBackground = async (): Promise<void> => {
    if (isImagery(selectedBaseLayer)) {
        await imageryList()
        if (!imageryNamed(selectedBaseLayer)) selectedBaseLayer = DEFAULT_BASE_LAYER
    }
    await showBaseLayer(selectedBaseLayer)
}
showFirstBackground().catch((error) => showDefaultInstead(selectedBaseLayer, error))

// Without a background picked by hand, the imagery that covers all of the screen is shown,
// and the default again where none does.
const followView = (): void => {
    if (!handPicked && catalogue) {
        const local = catalogue.preferred(screen(), getOsmZoom())
        const name = local ? IMAGERY_PREFIX + local.id : DEFAULT_BASE_LAYER
        if (name !== selectedBaseLayer) {
            selectedBaseLayer = name
            checkBackground(name)
            showBaseLayer(name).catch((error) => showDefaultInstead(name, error))
        }
    }
    if (isLayerPanelOpen()) listImagery()
}

const imageryUnavailable = (): void => showMessage("warning", "Aerial imagery could not be loaded", '<p class="mb-0">Its list could not be downloaded.</p>')

// Imagery none of whose tiles arrive leaves an empty map: say why, once for each.
let tilesArrived = false
let tileFailed = false
const warnedOf = new Set<string>()
const IMAGERY_TILES = BASE_PREFIX + IMAGERY_SOURCE
// listening for errors stops MapLibre logging them itself
map.on("error", (e) => {
    console.error(e.error)
    // TODO(ts-migration): cast to { sourceId?: string }, not checked
    if ((e as { sourceId?: string }).sourceId === IMAGERY_TILES) tileFailed = true
})
map.on("data", (e) => {
    // TODO(ts-migration): cast to { sourceId?: string; tile?: { state?: string } }, not checked
    const { sourceId, tile } = e as { sourceId?: string; tile?: { state?: string } }
    if (sourceId === IMAGERY_TILES && tile?.state === "loaded") tilesArrived = true
})
map.on("idle", () => {
    if (!tileFailed || tilesArrived || !isImagery(selectedBaseLayer) || warnedOf.has(selectedBaseLayer)) return
    warnedOf.add(selectedBaseLayer)
    showMessage("warning", "The imagery could not be loaded", `<p class="mb-0">${escapeHtml(layerLabel(selectedBaseLayer))}: its server did not send the pictures.</p>`)
})

const setLayerPanelOpen = (open: boolean): void => {
    layerPanel.classList.toggle("d-none", !open)
    layerButton.setAttribute("aria-expanded", String(open))
    layerButton.classList.toggle("active", open)
}
const isLayerPanelOpen = () => !layerPanel.classList.contains("d-none")

// Down here, as followView needs all of the above, and the map already moves
// while this module is loading (see followPanel).
map.on("moveend", followView)
// The list of imagery is only needed before the panel is opened when the map is to pick one.
mapReady.then(() => {
    if (handPicked) return
    imageryList().then(followView, (error: unknown) => console.error(error))
})

layerButton.onclick = () => {
    setLayerPanelOpen(!isLayerPanelOpen())
    if (!isLayerPanelOpen()) return
    listImagery()
    layerPanel.querySelector<HTMLInputElement>("input:checked")?.focus()
    if (!catalogue) imageryList().then(listImagery, imageryUnavailable)
}
document.addEventListener("pointerdown", (e) => {
    // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
    if (isLayerPanelOpen() && !layerControl.contains(e.target as Node)) setLayerPanelOpen(false)
})
layerControl.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !isLayerPanelOpen()) return
    e.stopPropagation()
    setLayerPanelOpen(false)
    layerButton.focus()
})
// open in openstreetmap
const osmButton = createElementFromHTML(`
    <div class="maplibregl-ctrl maplibregl-ctrl-group osm-control">
        <button type="button" title="Open in OpenStreetMap" aria-label="Open in OpenStreetMap">
            <span class="icon" aria-hidden="true">${iconSvg("openstreetmap")}</span>
        </button>
    </div>`) as HTMLElement & { firstElementChild: HTMLElement } // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
osmButton.firstElementChild.onclick = () => openInOpenStreetMap()

// data download progress
const downloadBar = createElementFromHTML(`
    <div class="maplibregl-ctrl maplibregl-ctrl-group download-bar d-none">
        <p class="mb-0">Downloading map data...</p>
        <div class="progress" style="height:8px">
            <div class="progress-bar progress-bar-striped progress-bar-animated" style="width:100%"></div>
        </div>
    </div>`) as HTMLElement // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked

// The bottom-right corner, from the credits upwards: MapLibre stacks a control added to a
// bottom corner above the ones before it. The scale is at the bottom left.
map.addControl(control(downloadBar), "bottom-right")
map.addControl(control(osmButton), "bottom-right")
// zoom to where the user is, once a click (no following them around). The
// browser asks for permission first; without geolocation the button is
// disabled.
map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: false }, trackUserLocation: false }), "bottom-right")
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right")
map.addControl(control(layerControl), "bottom-right")
map.addControl(new maplibregl.ScaleControl(), "bottom-left")

// MapLibre's own zoom and locate buttons get the page's icons: the locate button has its location mark,
// and the disabled one for when there is no location (see style.css)
const setControlIcon = (selector: string, html: string): void => {
    const element = document.querySelector<HTMLElement>(selector)
    if (element) element.innerHTML = html
}
setControlIcon(".maplibregl-ctrl-zoom-in .maplibregl-ctrl-icon", iconSvg("add"))
setControlIcon(".maplibregl-ctrl-zoom-out .maplibregl-ctrl-icon", iconSvg("remove"))
setControlIcon(
    ".maplibregl-ctrl-geolocate .maplibregl-ctrl-icon",
    `<span class="locate-on">${iconSvg("my_location")}</span><span class="locate-off">${iconSvg("location_disabled")}</span>`,
)

export const showDownloadBar = (): void => downloadBar.classList.remove("d-none")

export const hideDownloadBar = (): void => downloadBar.classList.add("d-none")
