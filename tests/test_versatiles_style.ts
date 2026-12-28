import assert from "node:assert/strict"
import { test } from "node:test"

import { versatilesStyle } from "../src/versatilesStyle.ts"

const THEMES = ["colorful", "colorful-dark"] as const

for (const theme of THEMES) {
    test(`${theme} uses the OSMF Shortbread tiles and station sprite sheets`, () => {
        const style = versatilesStyle(theme)
        // TODO(ts-migration): cast to | { tiles?: string[]; maxzoom?: number; attribution?: string, not checked
        const source = style.sources["versatiles-shortbread"] as
            | { tiles?: string[]; maxzoom?: number; attribution?: string }
            | undefined

        assert.ok(source)
        assert.deepEqual(source.tiles, ["https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt"])
        assert.equal(source.maxzoom, 14)
        assert.match(String(source.attribution), /openstreetmap\.org\/copyright/)
        assert.match(style.glyphs ?? "", /^https:\/\/vector\.openstreetmap\.org\/styles\/shortbread\/fonts\//)
        assert.deepEqual(style.sprite, [
            { id: "base", url: "https://vector.openstreetmap.org/styles/shortbread/sprites/base" },
            { id: "icons", url: "https://vector.openstreetmap.org/styles/shortbread/sprites/icons" },
        ])
    })

    test(`${theme} shows railway, bus and ferry stations without bus or tram stops`, () => {
        const style = versatilesStyle(theme)
        const publicTransportLayers = style.layers.filter(
            // TODO(ts-migration): cast to { "source-layer"?: string }, not checked
            (layer) => (layer as { "source-layer"?: string })["source-layer"] === "public_transport",
        )
        const railwayLayers = style.layers.filter(
            (layer) =>
                // TODO(ts-migration): cast to { "source-layer"?: string }, not checked
                (layer as { "source-layer"?: string })["source-layer"] === "streets" &&
                String(layer.id).includes("transport-rail"),
        )

        assert.deepEqual(publicTransportLayers.map((layer) => layer.id), [
            "symbol-transit-station",
            "symbol-transit-bus-station",
            "symbol-transit-ferry-terminal",
        ])
        assert.ok(railwayLayers.length > 0)

        const layerById = new Map(publicTransportLayers.map((layer) => [String(layer.id), layer]))
        // TODO(ts-migration): cast to { layout?: Record<string, unknown> }, not checked
        const stationLayer = layerById.get("symbol-transit-station") as {
            layout?: Record<string, unknown>
        }
        assert.equal(typeof stationLayer.layout?.["text-field"], "object")
        assert.equal(stationLayer.layout?.["icon-image"], "base:icon-rail")

        // TODO(ts-migration): cast to { filter?: unknown layout?: Record<string, unknown> }, not checked
        const busStationLayer = layerById.get("symbol-transit-bus-station") as {
            filter?: unknown
            layout?: Record<string, unknown>
        }
        assert.deepEqual(busStationLayer.filter, ["==", ["get", "kind"], "bus_station"])
        assert.equal(busStationLayer.layout?.["icon-image"], "base:icon-bus")

        // TODO(ts-migration): cast to { filter?: unknown layout?: Record<string, unknown> }, not checked
        const ferryTerminalLayer = layerById.get("symbol-transit-ferry-terminal") as {
            filter?: unknown
            layout?: Record<string, unknown>
        }
        assert.deepEqual(ferryTerminalLayer.filter, ["==", ["get", "kind"], "ferry_terminal"])
        assert.equal(ferryTerminalLayer.layout?.["icon-image"], "icons:ferry")

        assert.ok(!layerById.has("symbol-transit-bus"))
        assert.ok(!layerById.has("symbol-transit-tram"))
    })
}
