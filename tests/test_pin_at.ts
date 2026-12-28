// Where a stop's pin is drawn (see src/pinAt.ts): a platform mapped as an area has it inside the area.
import assert from "node:assert/strict"
import { test } from "node:test"
import { inRing } from "../src/engine/geo.ts"
import type { LatLng } from "../src/engine/geo.ts"
import { pinAt } from "../src/pinAt.ts"

// points given in ten-thousandths of a degree north and east of one place
const ring = (...points: [number, number][]): LatLng[] => points.map(([north, east]) => [38.7 + north / 10000, -9.1 + east / 10000])
const within = ([lat, lon]: LatLng, area: LatLng[]): boolean => inRing([lat, lon], area)

test("the pin of a long platform is in its middle, though one end is wider", () => {
    const outline = ring([0, 0], [0, 40], [3, 40], [2, 0], [0, 0])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [, lon] = pinAt({ latLng: ring([1, 20])[0]!, outline })
    const east = (lon + 9.1) * 10000
    assert.ok(Math.abs(east - 20) < 3, `${east}`)
})

test("the pin of a U-shaped platform is on it, not in the middle of the U", () => {
    const outline = ring([0, 0], [0, 6], [6, 6], [6, 5], [1, 5], [1, 1], [6, 1], [6, 0], [0, 0])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(within(pinAt({ latLng: ring([3, 3])[0]!, outline }), outline))
})

test("the pin of an area with a hole in its middle is beside the hole", () => {
    const outline = ring([0, 0], [0, 6], [4, 6], [4, 0], [0, 0])
    const hole = ring([1, 1], [1, 5], [3, 5], [3, 1], [1, 1])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const pin = pinAt({ latLng: ring([2, 3])[0]!, outline, holes: [hole] })
    assert.ok(within(pin, outline) && !within(pin, hole))
})
