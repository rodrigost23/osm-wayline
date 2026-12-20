// The shapes of a platform mapped as an area (see src/core/area.ts): the halo grows the outline outward by
// the distance given, and the hatch stays inside the outline.
import assert from "node:assert/strict"
import { test } from "node:test"
import { hatchLines, offsetRing } from "../src/core/area.ts"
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

test("the hatch stays inside the outline, at 45 degrees to its longest edge", () => {
  // a long rectangle, 40m by 10m: its longest edge runs east, so the stripes run at 45 degrees to east
  const lat0 = 38.7
  const rectangle: LatLng[] = [
    [lat0, -9.1],
    [lat0, -9.1 + 40 / metresLon(lat0)],
    [lat0 + 10 / metresLat, -9.1 + 40 / metresLon(lat0)],
    [lat0 + 10 / metresLat, -9.1],
    [lat0, -9.1],
  ]
  const stripes = hatchLines(rectangle, 2)
  assert.ok(stripes.length > 0)
  for (const run of stripes) {
    for (let i = 0; i + 1 < run.length; i++) {
      const a = run[i]!
      const b = run[i + 1]!
      const dx = (b[1] - a[1]) * metresLon(lat0)
      const dy = (b[0] - a[0]) * metresLat
      const angle = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI
      assert.ok(Math.abs(angle - 45) < 1, `stripe at ${angle} degrees`)
    }
    for (const [lat, lon] of run) {
      assert.ok(lat >= lat0 - 1e-9 && lat <= lat0 + 10 / metresLat + 1e-9, `stripe point at lat ${lat} is outside`)
      assert.ok(lon >= -9.1 - 1e-9 && lon <= -9.1 + 40 / metresLon(lat0) + 1e-9, `stripe point at lon ${lon} is outside`)
    }
  }
})
