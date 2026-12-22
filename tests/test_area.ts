// The shapes of a platform mapped as an area (see src/core/area.ts): the halo grows the outline outward by
// the distance given, and the hatch is slanted to the outline.
import assert from "node:assert/strict"
import { test } from "node:test"
import { hatchNormal, offsetRing } from "../src/core/area.ts"
import type { LatLng } from "../src/engine/geo.ts"

const metresLat = 110574
const metresLon = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180)

// a square of side `side` metres, counter-clockwise, its first corner at lat0, lon0; closed
const square = (lat0: number, lon0: number, side: number): LatLng[] => {
  const dLat = side / metresLat
  const dLon = side / metresLon(lat0)
  return [
    [lat0, lon0],
    [lat0, lon0 + dLon],
    [lat0 + dLat, lon0 + dLon],
    [lat0 + dLat, lon0],
    [lat0, lon0],
  ]
}

test("an outline grown by d is the same shape, d wider on every side", () => {
  const outline = square(38.7, -9.1, 20)
  const grown = offsetRing(outline, 1)
  const lats = grown.map(([lat]) => (lat - 38.7) * metresLat)
  const lons = grown.map(([, lon]) => (lon + 9.1) * metresLon(38.7))
  assert.ok(Math.abs(Math.min(...lats) - -1) < 0.01, `bottom at ${Math.min(...lats)}`)
  assert.ok(Math.abs(Math.max(...lats) - 21) < 0.01, `top at ${Math.max(...lats)}`)
  assert.ok(Math.abs(Math.min(...lons) - -1) < 0.01, `left at ${Math.min(...lons)}`)
  assert.ok(Math.abs(Math.max(...lons) - 21) < 0.01, `right at ${Math.max(...lons)}`)
})

test("the same grows a clockwise outline outward too", () => {
  const outline = square(38.7, -9.1, 20).reverse()
  const grown = offsetRing(outline, 1)
  const lons = grown.map(([, lon]) => (lon + 9.1) * metresLon(38.7))
  assert.ok(Math.abs(Math.max(...lons) - 21) < 0.01, `right at ${Math.max(...lons)}`)
})

test("the hatch runs at 45 degrees to the longest edge", () => {
  // the angle on the screen of the stripes (y down), from 0 to 180 degrees
  const stripeAngle = (bearing: number): number => {
    const lat0 = 38.7
    const end = (length: number, degrees: number): LatLng => [lat0 + (length * Math.sin((degrees * Math.PI) / 180)) / metresLat, -9.1 + (length * Math.cos((degrees * Math.PI) / 180)) / metresLon(lat0)]
    // a 40m by 10m rectangle, its long edges at `bearing` degrees from east
    const along = end(40, bearing)
    const across = end(10, bearing + 90)
    const [x, y] = hatchNormal([[lat0, -9.1], along, [along[0] + across[0] - lat0, along[1] + across[1] + 9.1], across, [lat0, -9.1]])
    return (((Math.atan2(y, x) * 180) / Math.PI + 90) % 180 + 180) % 180
  }
  // up and to the right on the screen is 135 degrees with y down
  assert.ok(Math.abs(stripeAngle(0) - 135) < 0.5, `${stripeAngle(0)}`)
  assert.ok(Math.abs(stripeAngle(90) - 45) < 0.5, `${stripeAngle(90)}`)
  assert.ok(Math.abs(stripeAngle(30) - 105) < 0.5, `${stripeAngle(30)}`)
})
