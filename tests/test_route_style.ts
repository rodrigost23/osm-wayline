// The background made for editing routes (core/routeStyle.ts): a style that
// only asks the tiles and the font server for what they have. MapLibre checks
// the rest when the page loads it.
import assert from "node:assert/strict"
import { test } from "node:test"

import { routeStyle } from "../src/core/routeStyle.ts"

// the layers of the Shortbread schema 1.1 (https://shortbread-tiles.org/schema/1.1/)
const SHORTBREAD_LAYERS = new Set([
    "ocean",
    "water_polygons",
    "water_polygons_labels",
    "water_lines",
    "water_lines_labels",
    "dam_lines",
    "dam_polygons",
    "pier_lines",
    "pier_polygons",
    "boundaries",
    "boundary_labels",
    "place_labels",
    "land",
    "sites",
    "buildings",
    "addresses",
    "streets",
    "street_polygons",
    "street_labels",
    "streets_polygons_labels",
    "street_labels_points",
    "bridges",
    "aerialways",
    "ferries",
    "public_transport",
    "pois",
])

// fonts that the OSMF's font server has (https://vector.openstreetmap.org/styles/shortbread/fonts/)
const FONTS = new Set(["noto_sans_regular", "noto_sans_bold"])

// both versions: light and dark
const STYLES = [routeStyle(), routeStyle({ dark: true })] as const

const fontsOf = (value: unknown) => (Array.isArray(value) ? value.flat(Infinity).filter((item) => typeof item === "string" && item.includes("_")) : [])

test("every layer has an id of its own", () => {
    for (const style of STYLES) {
        const ids = style.layers.map((layer) => layer.id)
        assert.equal(new Set(ids).size, ids.length)
    }
})

test("the layers read only the source and the layers of the tiles", () => {
    for (const style of STYLES)
        for (const layer of style.layers) {
            if (layer.type === "background") continue
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            assert.ok(layer.source! in style.sources, layer.id)
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            assert.ok(SHORTBREAD_LAYERS.has(layer["source-layer"]!), `${layer.id}: ${layer["source-layer"]}`)
        }
})

test("the labels use fonts that the font server has", () => {
    for (const style of STYLES)
        for (const layer of style.layers)
            for (const font of fontsOf(layer.layout?.["text-font"])) assert.ok(FONTS.has(font), `${layer.id}: ${font}`)
})

test("the labels come after everything else", () => {
    const types = routeStyle().layers.map((layer) => layer.type)
    assert.ok(types.lastIndexOf("line") < types.indexOf("symbol"))
    assert.ok(types.lastIndexOf("circle") < types.indexOf("symbol"))
})

test("shops, amenities and house numbers are left out", () => {
    const used = new Set(routeStyle().layers.map((layer) => layer["source-layer"]))
    assert.ok(!used.has("pois"))
    assert.ok(!used.has("addresses"))
})

test("the dark version is the light one in other colours", () => {
    const [light, dark] = STYLES
    assert.deepEqual(
        dark.layers.map((layer) => layer.id),
        light.layers.map((layer) => layer.id),
    )
    // every colour is given in both: a missing one would be undefined, which
    // JSON writes as null inside an expression and leaves out of a paint
    for (const style of STYLES) {
        assert.ok(!JSON.stringify(style.layers).includes("null"))
        for (const layer of style.layers) for (const [key, value] of Object.entries(layer.paint ?? {})) assert.ok(value !== undefined, `${layer.id} ${key}`)
    }
})
