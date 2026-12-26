// The colours the map draws a route in (mapStyle.ts).
import assert from "node:assert/strict"
import { test } from "node:test"
import { ownColour, routeColour, setRouteColourTag, stopColour } from "../src/mapStyle.ts"

test("a route with a colour of its own has its line and its stops in it", () => {
    for (const colour of ["#ffd400", "#000", "#fff", "#475569"]) {
        setRouteColourTag(colour)
        assert.equal(routeColour(false), colour)
        assert.equal(stopColour(true), colour)
    }
})

test("a route without one has a blue line and slate stops, lighter on a dark background", () => {
    setRouteColourTag(null)
    assert.deepEqual([routeColour(false), stopColour(false)], ["#1D4ED8", "#475569"])
    assert.deepEqual([routeColour(true), stopColour(true)], ["#2563EB", "#D4D4D8"])
})

test("a grey like that of the ways off the route counts as no colour", () => {
    for (const grey of ["#808080", "#6B7280", "#C0C0C0", "#d3d3d3", "#999"]) {
        setRouteColourTag(grey)
        assert.equal(ownColour(), null, grey)
    }
})
