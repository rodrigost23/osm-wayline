// The list of routes found on the map, as the load view shows it.
import assert from "node:assert/strict"
import { test } from "node:test"
import { lineColour, textOn } from "../src/core/lineColour.ts"
import { compareRefs, describeFound, filterGroups, groupRoutes, routeTitle } from "../src/core/routeList.ts"
import type { FoundRoute } from "../src/core/routeList.ts"

const route = (id: number, fields: Partial<FoundRoute> = {}): FoundRoute => ({ id, ref: "", name: "", from: "", to: "", colour: "", vehicle: "bus", network: "", operator: "", masterId: null, ...fields })

const FOUND = {
    routes: [
        route(1, { ref: "10", name: "Bus 10: Northgate", from: "Downtown", to: "Northgate", masterId: 50, network: "Metro" }),
        route(2, { ref: "10", name: "Bus 10: Downtown", from: "Stadium", to: "Downtown", masterId: 50, network: "Metro" }),
        route(3, { ref: "2", name: "Bus 2", operator: "City Lines" }),
        route(4, { ref: "C", vehicle: "tram", from: "Depot", to: "Harbour" }),
        route(5),
        route(6, { ref: "10A", name: "Bus 10A" }),
    ],
    masters: [{ id: 50, ref: "10", name: "Bus 10", network: "Metro", routeIds: [2, 1] }],
}

test("a line has the colour of its master, else the first of its routes that has one, else none", () => {
    const found = {
        routes: [
            route(1, { ref: "1", masterId: 50, colour: "#112233" }),
            route(2, { ref: "1", masterId: 50 }),
            route(3, { ref: "2", masterId: 60 }),
            route(4, { ref: "2", masterId: 60, colour: "#aabbcc" }),
            route(5, { ref: "3", colour: "#00814F" }),
            route(6, { ref: "4" }),
        ],
        masters: [
            { id: 50, ref: "1", name: "", colour: "#ff0000", network: "", routeIds: [1, 2] },
            { id: 60, ref: "2", name: "", colour: "", network: "", routeIds: [3, 4] },
        ],
    }
    assert.deepEqual(
        groupRoutes(found).map((g) => [g.ref, g.colour]),
        [
            ["1", "#ff0000"],
            ["2", "#aabbcc"],
            ["3", "#00814F"],
            ["4", ""],
        ],
    )
})

test("a colour tag is used when CSS reads it as a colour, with dark or white text on it", () => {
    assert.equal(lineColour("#8C4799"), "#8C4799")
    assert.equal(lineColour(" #fc0 "), "#fc0")
    for (const value of ["", "red", "#12", "#12345", "#gggggg", "rgb(0,0,0)", undefined, null]) assert.equal(lineColour(value), null, String(value))

    assert.equal(textOn("#8C4799"), "#ffffff")
    assert.equal(textOn("#FFCD00"), "#0f172a")
    assert.equal(textOn("#fff"), "#0f172a")
    assert.equal(textOn("#000"), "#ffffff")
})

test("route numbers sort as numbers, then letters, and routes without one come last", () => {
    assert.deepEqual(["10", "C", "", "2", "10A", "1"].sort(compareRefs), ["1", "2", "10", "10A", "C", ""])
})

test("a route is called by its name, or else by its ends, or else by its id", () => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(routeTitle(FOUND.routes[0]!), "Bus 10: Northgate")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(routeTitle(FOUND.routes[3]!), "Depot → Harbour")
    assert.equal(routeTitle(route(9, { from: "Only one end" })), "Relation 9")
})

test("variants are grouped under their master, and lines are in the order of their numbers", () => {
    const groups = groupRoutes(FOUND)

    assert.deepEqual(
        groups.map((g) => [g.masterId, g.ref, g.routes.map((r) => r.id)]),
        [
            [null, "2", [3]],
            // the master's own order
            [50, "10", [2, 1]],
            [null, "10A", [6]],
            [null, "C", [4]],
            [null, "", [5]],
        ],
    )
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([groups[1]!.name, groups[1]!.network, groups[1]!.vehicle], ["Bus 10", "Metro", "bus"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(groups[3]!.vehicle, "tram")
})

test("a master without a number or a network takes those of its first route", () => {
    const [group] = groupRoutes({ routes: [route(1, { ref: "7", network: "Metro", masterId: 50 })], masters: [{ id: 50, ref: "", name: "", network: "", routeIds: [1] }] })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([group!.ref, group!.network], ["7", "Metro"])
})

test("typing narrows the list to routes with every word, in the route or in its line", () => {
    const groups = groupRoutes(FOUND)
    const ids = (typed: string) => filterGroups(groups, typed).flatMap((g) => g.routes.map((r) => r.id))

    assert.equal(filterGroups(groups, "  "), groups)
    assert.deepEqual(ids("10"), [2, 1, 6])
    assert.deepEqual(ids("METRO"), [2, 1])
    // one variant of a line: the line stays, with that variant only
    assert.deepEqual(ids("10 stadium"), [2])
    assert.deepEqual(ids("city"), [3])
    assert.deepEqual(ids("tram harbour"), [4])
    // a relation id finds its route, but only whole: 1 is not 10 or 12
    assert.deepEqual(ids("5"), [5])
    assert.deepEqual(ids("1"), [2, 1, 6])
    assert.deepEqual(ids("4"), [4])
    assert.deepEqual(ids("nothing like it"), [])

    const [line] = filterGroups(groups, "10 stadium")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([line!.masterId, line!.name], [50, "Bus 10"])
})

test("what was found is said in a line", () => {
    const groups = groupRoutes(FOUND)

    assert.equal(describeFound(groups, groups, false), "6 routes on 5 lines.")
    assert.equal(describeFound(groups, filterGroups(groups, "metro"), false), "2 of 6 routes on 5 lines.")
    assert.equal(describeFound(groups, groups, true), "6 routes on 5 lines. There are more: zoom in to see them all.")
    assert.equal(describeFound([], [], false), "No bus, trolleybus or tram routes (PTv2) here.")

    const one = groupRoutes({ routes: [route(1)], masters: [] })
    assert.equal(describeFound(one, one, false), "1 route on 1 line.")
})
