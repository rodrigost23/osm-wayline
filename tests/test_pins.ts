// The pins of the map (core/pins.ts), made with a symbol of the form the
// @material-symbols files have.
import assert from "node:assert/strict"
import { test } from "node:test"
import { endPinSvg, nudged, offRoutePinSvg, routePinSvg, turnPinSvg, withPantograph } from "../src/core/pins.ts"

const symbol = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 -960 960 960"><path d="M1 2"/></svg>'

test("the symbol is placed in the pin, in the pin's colour for it", () => {
    const pin = routePinSvg(symbol, "#ffd400", "#1b1b1b")
    assert.ok(pin.includes('<circle cx="13" cy="13" r="11.5" fill="#ffd400"'))
    assert.ok(pin.includes('<svg x="5.5" y="5.5" width="15" height="15" viewBox="0 -960 960 960" fill="#1b1b1b"><path d="M1 2"/></svg>'))
})

test("a pin off the route swaps its colours over a dark map", () => {
    assert.ok(offRoutePinSvg(symbol, false).includes('fill="#6B7280"><path'))
    assert.ok(offRoutePinSvg(symbol, true).includes('fill="#fff"><path'))
    assert.ok(endPinSvg(symbol, "#17693f").includes('fill="#17693f"'))
})

test("a turn-round point has the grey of a pin off the route, with a whole edge", () => {
    assert.ok(offRoutePinSvg(symbol, false).includes("stroke-dasharray"))
    assert.ok(!turnPinSvg(symbol, false).includes("stroke-dasharray"))
    assert.ok(turnPinSvg(symbol, true).includes('fill="#fff"><path'))
})

test("the trolleybus is the bus with a pantograph, in a view box that holds both", () => {
    const trolleybus = withPantograph(symbol)
    assert.ok(trolleybus.includes('viewBox="0 -1000 960 960"'))
    assert.equal(trolleybus.match(/<path /g)?.length, 2)
    assert.ok(routePinSvg(trolleybus, "#000", "#fff").includes('viewBox="0 -1000 960 960" fill="#fff"'))
})

test("a symbol is moved within its pin by moving its view box the other way", () => {
    assert.ok(nudged(symbol, 34, 20).includes('viewBox="-34 -980 960 960"'))
})
