// The aerial imagery the map can show (see core/imagery.ts): loading the list, finding
// the layers for a view, and the map style of one.
import whichPolygon from "which-polygon"
import { coversScreen, newestFirst, preferredImagery } from "./core/imagery.ts"
import { versatilesStyle } from "./versatilesStyle.ts"
import type { Imagery, Outline, Screen } from "./core/imagery.ts"

// below this, as in iD, only the imagery of the whole world is offered
const MIN_LOCAL_ZOOM = 6

// The source of the pictures in the style of imageryStyle.
export const IMAGERY_SOURCE = "imagery"

const catalogueOf = (list: Imagery[]) => {
    const byId = new Map(list.map((imagery) => [imagery.id, imagery]))
    const world = list.filter((imagery) => !imagery.outline).sort((a, b) => a.name.localeCompare(b.name))
    const query = whichPolygon<{ id: string }>({
        type: "FeatureCollection",
        features: list
            .filter((imagery) => imagery.outline)
            .map((imagery) => ({
                type: "Feature",
                properties: { id: imagery.id },
                // the filter in the line above leaves only those with an outline
                // TODO(ts-migration): cast to Outline, not checked
                geometry: { type: "MultiPolygon", coordinates: imagery.outline as Outline },
            })),
    })

    // the layers whose area is at least partly on the screen
    const local = (screen: Screen, zoom: number): Imagery[] =>
        zoom < MIN_LOCAL_ZOOM
            ? []
            : // its types name the corners in another order than it takes them
              // TODO(ts-migration): cast to Imagery, not checked
              query.bbox(screen).map(({ id }) => byId.get(id) as Imagery)

    return {
        get: (id: string): Imagery | null => byId.get(id) ?? null,
        // what is offered for a view: the whole world's, then the local ones, the newest first
        listed: (screen: Screen, zoom: number): Imagery[] => [...world, ...local(screen, zoom).sort(newestFirst)],
        // the local one to show without being asked, if one covers all of the screen
        preferred: (screen: Screen, zoom: number): Imagery | null =>
            // TODO(ts-migration): cast to Outline, not checked
            preferredImagery(local(screen, zoom).filter((imagery) => coversScreen(imagery.outline as Outline, screen))),
    }
}

export type Catalogue = ReturnType<typeof catalogueOf>

let loading: Promise<Catalogue> | null = null

// Fetched when first asked for; one that failed is fetched again next time.
export const loadImagery = (): Promise<Catalogue> => {
    loading ??= import("virtual:imagery").then(
        // TODO(ts-migration): cast to Imagery[], not checked
        (module) => catalogueOf(module.default as Imagery[]),
        (error: unknown) => {
            loading = null
            throw error
        },
    )
    return loading
}

// A map style of the pictures, with the names of the streets over them.
export const imageryStyle = ({ tiles, tms, maxZoom, attribution }: Imagery) => {
    const { glyphs, sprite, sources, layers } = versatilesStyle("colorful")
    const names = layers.filter((layer) => layer.type === "symbol" && layer["source-layer"] === "street_labels")
    const nameSources = new Set(names.map((layer) => ("source" in layer ? layer.source : "")))
    return {
        version: 8,
        glyphs,
        sprite,
        sources: {
            ...Object.fromEntries(Object.entries(sources).filter(([id]) => nameSources.has(id))),
            [IMAGERY_SOURCE]: { type: "raster", tiles, tileSize: 256, maxzoom: maxZoom, attribution, ...(tms && { scheme: "tms" }) },
        },
        layers: [{ id: IMAGERY_SOURCE, type: "raster", source: IMAGERY_SOURCE }, ...names],
    }
}
