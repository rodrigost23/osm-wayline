// Aerial imagery from the Editor Layer Index (src/core/imagery.ts).
import assert from "node:assert/strict"
import { test } from "node:test"
import { coversScreen, imageryFrom, imageryLabel, preferredImagery } from "../src/core/imagery.ts"
import type { Imagery, ImageryIndex, Outline, Screen } from "../src/core/imagery.ts"

type Feature = ImageryIndex["features"][number]

const feature = (properties: Partial<Feature["properties"]> = {}, geometry: Feature["geometry"] = null): Feature => ({
    properties: { id: "a", name: "A", type: "tms", category: "photo", url: "https://tiles.test/{zoom}/{x}/{y}.png", ...properties },
    geometry,
})
const from = (...features: Feature[]) => imageryFrom({ features })
const only = (properties: Partial<Feature["properties"]>): Imagery => {
    const [imagery] = from(feature(properties))
    assert.ok(imagery, "the layer is kept")
    return imagery
}

test("only current photos the map can fetch without a key are kept", () => {
    const dropped: Partial<Feature["properties"]>[] = [
        { category: "historicphoto" },
        { category: "map" },
        { type: "bing" },
        { url: "http://tiles.test/{zoom}/{x}/{y}.png" },
        { url: "https://tiles.test/{zoom}/{x}/{y}.png?key={apikey}" },
        { id: "EOXAT2025CLOUDLESS" },
        { id: "OpenAerialMapMosaic" },
        { type: "wms", url: "https://wms.test/?CRS={proj}&BBOX={bbox}", available_projections: ["EPSG:4326"] },
    ]
    for (const properties of dropped) assert.deepEqual(from(feature(properties)), [], JSON.stringify(properties))
})

test("tile URLs are turned into MapLibre's", () => {
    assert.deepEqual(only({ url: "https://{switch:a,b}.test/{zoom}/{x}/{y}.png" }).tiles, ["https://a.test/{z}/{x}/{y}.png", "https://b.test/{z}/{x}/{y}.png"])
    const south = only({ url: "https://tiles.test/{zoom}/{x}/{-y}.png" })
    assert.deepEqual([south.tiles, south.tms], [["https://tiles.test/{z}/{x}/{y}.png"], true])
    const wms = only({ type: "wms", url: "https://wms.test/?CRS={proj}&WIDTH={width}&HEIGHT={height}&BBOX={bbox}", available_projections: ["EPSG:3857"] })
    assert.deepEqual(wms.tiles, ["https://wms.test/?CRS=EPSG:3857&WIDTH=512&HEIGHT=512&BBOX={bbox-epsg-3857}"])
})

test("Rio's 2024 mosaic is kept though the index does not list Web Mercator for it", () => {
    assert.equal(only({ id: "rio2024", type: "wms", url: "https://wms.test/?CRS={proj}&BBOX={bbox}", available_projections: ["EPSG:4326"] }).id, "rio2024")
})

test("the name is shown with the year where it does not have it, and the credit with the name", () => {
    assert.equal(imageryLabel(only({ name: "Rio Mosaico 2024", end_date: "2024" })), "Rio Mosaico 2024")
    assert.equal(imageryLabel(only({ name: "Dourados", start_date: "2018-11", end_date: "2018-12" })), "Dourados (2018)")
    assert.equal(imageryLabel(only({ name: "Somewhere" })), "Somewhere")
    assert.equal(only({ attribution: { text: "The <City>", url: "https://city.test/" } }).attribution, 'A: <a href="https://city.test/" target="_blank" rel="noopener">The &lt;City&gt;</a>')
})

const square = (west: number, south: number, east: number, north: number) => [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
]
// a square from 0 to 10, with a hole from 4 to 6
const outline: Outline = [[square(0, 0, 10, 10), square(4, 4, 6, 6)]]

test("an area covers the screen only when all of the screen is in it", () => {
    const covers = (screen: Screen) => coversScreen(outline, screen)
    assert.equal(covers([1, 1, 3, 3]), true)
    assert.equal(covers([8, 8, 11, 9]), false, "partly outside")
    assert.equal(covers([12, 12, 13, 13]), false, "outside")
    assert.equal(covers([-1, -1, 11, 11]), false, "the area is inside the screen")
    assert.equal(covers([3, 3, 7, 7]), false, "a hole is inside the screen")
    assert.equal(covers([4.5, 4.5, 5.5, 5.5]), false, "the screen is in a hole")
})

test("of the layers covering the screen, a best one is picked, else the newest", () => {
    const layer = (id: string, date: string, best: boolean) => ({ ...only({}), id, date, best })
    const older = layer("2019", "2019", true)
    const newer = layer("2024", "2024", false)
    assert.equal(preferredImagery([newer, older])?.id, "2019")
    assert.equal(preferredImagery([{ ...older, best: false }, newer])?.id, "2024")
    assert.equal(preferredImagery([]), null)
})
