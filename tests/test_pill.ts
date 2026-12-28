// The pill of a platform mapped as a line (see src/core/pill.ts): every point of its ring is the same
// distance from the line, and the ends are rounded.
import assert from "node:assert/strict"
import { test } from "node:test"
import { pillRing } from "../src/core/pill.ts"
import type { LatLng } from "../src/engine/geo.ts"

// the distance in metres from a point to a polyline, both in lat/lon, about the line's first point
const distanceToLine = (point: LatLng, line: LatLng[]): number => {
  // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
  const [lat0, lon0] = line[0]!
  const mLat = 110574
  const mLon = 111320 * Math.cos((lat0 * Math.PI) / 180)
  const xy = ([lat, lon]: LatLng): [number, number] => [(lon - lon0) * mLon, (lat - lat0) * mLat]
  const p = xy(point)
  let best = Infinity
  for (let i = 0; i < line.length - 1; i++) {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const a = xy(line[i]!)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const b = xy(line[i + 1]!)
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)))
    best = Math.min(best, Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]))
  }
  return best
}

test("a straight platform's ring is its line grown by the radius, ends rounded", () => {
  const line: LatLng[] = [
    [38.7, -9.1],
    [38.7, -9.099],
  ]
  const radius = 20
  for (const point of pillRing(line, radius)) {
    assert.ok(Math.abs(distanceToLine(point, line) - radius) < 0.5, `point ${point} is ${distanceToLine(point, line)} m from the line`)
  }
})

test("a curved platform's ring keeps the same distance from the line", () => {
  const line: LatLng[] = [
    [38.7, -9.1],
    [38.7002, -9.0998],
    [38.7004, -9.0998],
    [38.7006, -9.1003],
  ]
  const radius = 12
  for (const point of pillRing(line, radius)) {
    const d = distanceToLine(point, line)
    assert.ok(Math.abs(d - radius) < 0.5, `point ${point} is ${d} m from the line`)
  }
})

test("the ring reaches the radius beyond each end", () => {
  const line: LatLng[] = [
    [38.7, -9.1],
    [38.7, -9.099],
  ]
  const radius = 20
  const ring = pillRing(line, radius)
  // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
  const furthest = Math.max(...ring.map(([, lon]) => lon)) - line[1]![1]
  const metresLon = 111320 * Math.cos((38.7 * Math.PI) / 180)
  assert.ok(Math.abs(furthest * metresLon - radius) < 0.5, `the end reaches ${furthest * metresLon} m beyond the line's end`)
})

