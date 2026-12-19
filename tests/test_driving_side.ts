// Which side of the road traffic keeps to (src/engine/drivingSide.ts).
import assert from "node:assert/strict"
import { test } from "node:test"

import { isLeftHandTraffic } from "../src/engine/drivingSide.ts"

const LEFT: Record<string, [lat: number, lon: number]> = {
    London: [51.5, -0.12],
    Belfast: [54.6, -5.93],
    Dublin: [53.35, -6.26],
    Tokyo: [35.68, 139.76],
    Sydney: [-33.87, 151.2],
    Auckland: [-36.85, 174.76],
    "Hong Kong": [22.3, 114.17],
    Macau: [22.19, 113.54],
    Mumbai: [19.07, 72.88],
    Bangkok: [13.75, 100.5],
    Singapore: [1.35, 103.82],
    Johannesburg: [-26.2, 28.05],
    Nairobi: [-1.29, 36.82],
    "Charlotte Amalie, US Virgin Islands": [18.34, -64.93],
}

const RIGHT: Record<string, [lat: number, lon: number]> = {
    Seattle: [47.6, -122.3],
    Paris: [48.85, 2.35],
    Kraków: [50.06, 19.94],
    Shenzhen: [22.54, 114.06],
    Zhuhai: [22.27, 113.57],
    Vientiane: [17.97, 102.6],
    Kinshasa: [-4.3, 15.3],
    Gibraltar: [36.14, -5.35],
    "San Juan, Puerto Rico": [18.47, -66.1],
    "the middle of the Atlantic": [30, -40],
}

test("places that drive on the left", () => {
    for (const [name, latLng] of Object.entries(LEFT)) assert.equal(isLeftHandTraffic(latLng), true, name)
})

test("places that drive on the right, and the sea", () => {
    for (const [name, latLng] of Object.entries(RIGHT)) assert.equal(isLeftHandTraffic(latLng), false, name)
})
