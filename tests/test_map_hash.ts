// The map view from the page's address, or the one kept from last time
// (src/core/mapHash.ts, page code).
import assert from "node:assert/strict"
import { test } from "node:test"

import { initialMapView, readMapHash } from "../src/core/mapHash.ts"
import type { MapView } from "../src/core/mapHash.ts"

test("an address without a map view asks for none", () => {
    assert.equal(readMapHash(""), null)
    assert.equal(readMapHash("#relation=4748655"), null)
    assert.equal(readMapHash("#map=oops"), null)
})

test("a map view is latitude, longitude and zoom, in that order", () => {
    assert.deepEqual(readMapHash("#map=12/52.232/21.0068"), [52.232, 21.0068, 12])
    assert.deepEqual(readMapHash("#map=0/-33.9/-70.5"), [-33.9, -70.5, 0])
    assert.deepEqual(readMapHash("map=6/52.232/21.0068"), [52.232, 21.0068, 6])
})

test("the edges of the world are in range", () => {
    assert.deepEqual(readMapHash("#map=6/90.0/180.0"), [90, 180, 6])
    assert.deepEqual(readMapHash("#map=6/-90.0/-180.0"), [-90, -180, 6])
})

test("a latitude or longitude MapLibre cannot use is not a view", () => {
    for (const lat of ["90.1", "91.0", "100.0", "-90.1", "-100.0", "999999999.0"])
        assert.equal(readMapHash(`#map=6/${lat}/21.0068`), null, `latitude ${lat}`)

    for (const lng of ["180.1", "200.0", "-180.1", "-200.0"])
        assert.equal(readMapHash(`#map=6/52.232/${lng}`), null, `longitude ${lng}`)
})

const FALLBACK: MapView = [52.232, 21.0068, 6]

test("the map opens at the view in the address first", () => {
    assert.deepEqual(initialMapView("#map=12/47.6/-122.3", "map=10/40.7/-74.0", FALLBACK), [47.6, -122.3, 12])
})

test("without one in the address, the map opens where it was left", () => {
    assert.deepEqual(initialMapView("", "map=10/40.7/-74.0", FALLBACK), [40.7, -74, 10])
    assert.deepEqual(initialMapView("#map=oops", "map=10/40.7/-74.0", FALLBACK), [40.7, -74, 10])
})

test("with neither, or a saved view that is not one, the map opens at the default", () => {
    assert.deepEqual(initialMapView("", null, FALLBACK), FALLBACK)
    assert.deepEqual(initialMapView("", "map=10/999.0/-74.0", FALLBACK), FALLBACK)
    assert.deepEqual(initialMapView("", "garbage", FALLBACK), FALLBACK)
})
