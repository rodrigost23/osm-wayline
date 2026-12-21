// The list of routes found on the map, as the load view shows it.
import assert from "node:assert/strict"
import { test } from "node:test"
import { lineColour, textOn } from "../src/core/lineColour.ts"
import { compareRefs, describeFoundNote, describeLine, describeListed, describeSection, filterGroups, filterModes, groupRoutes, ROUTE_MODES, routeTitle, sectionGroups, showsSections } from "../src/core/routeList.ts"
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
    const [named, , , withEnds] = FOUND.routes
    assert.ok(named && withEnds, "the routes found are listed")
    assert.equal(routeTitle(named), "Bus 10: Northgate")
    assert.equal(routeTitle(withEnds), "Depot → Harbour")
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
    assert.partialDeepStrictEqual(groups[1], { name: "Bus 10", network: "Metro", vehicle: "bus" })
    assert.partialDeepStrictEqual(groups[3], { vehicle: "tram" })
})

test("a master without a number or a network takes those of its first route", () => {
    const [group] = groupRoutes({ routes: [route(1, { ref: "7", network: "Metro", masterId: 50 })], masters: [{ id: 50, ref: "", name: "", network: "", routeIds: [1] }] })
    assert.partialDeepStrictEqual(group, { ref: "7", network: "Metro" })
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
    assert.partialDeepStrictEqual(line, { masterId: 50, name: "Bus 10" })
})

test("the line under the heading counts the routes listed of all that were found, and the lines", () => {
    const groups = groupRoutes(FOUND)

    assert.equal(describeListed(groups, groups), "6 routes · 5 lines")
    assert.equal(describeListed(groups, filterGroups(groups, "metro")), "Showing 2 of 6 routes · 5 lines")
    assert.equal(describeListed(groups, filterGroups(groups, "nothing like it")), "Showing 0 of 6 routes · 5 lines")
    assert.equal(describeListed([], []), "No routes in view")

    const one = groupRoutes({ routes: [route(1)], masters: [] })
    assert.equal(describeListed(one, one), "1 route · 1 line")
})

test("under the search, a note says only that nothing was found or that there are more", () => {
    const groups = groupRoutes(FOUND)

    assert.equal(describeFoundNote(groups, false), "")
    assert.equal(describeFoundNote(groups, true), "There are more routes here than are listed: zoom in to see them all.")
    assert.equal(describeFoundNote([], false), "No bus, trolleybus, tram, subway or train routes (PTv2) here.")
    assert.equal(describeFoundNote([], true), "No bus, trolleybus, tram, subway or train routes (PTv2) here.")
})

test("a line with variants says its network and how many routes it has", () => {
    const [line] = groupRoutes(FOUND).filter((group) => group.masterId === 50)
    assert.ok(line, "the line of the master is there")
    assert.equal(describeLine(line, [line.network]), "Metro · 2 routes")
    assert.equal(describeLine(line, []), "2 routes")
    assert.equal(describeLine({ ...line, routes: line.routes.slice(0, 1) }, ["Metro"]), "Metro · 1 route")
})

// Lines of every kind of vehicle, and one of a kind the list does not know.
const MIXED = {
    routes: [
        route(1, { ref: "1", vehicle: "subway", name: "Line 1" }),
        route(2, { ref: "2", vehicle: "subway", name: "Line 2" }),
        route(3, { ref: "10", vehicle: "bus", masterId: 50 }),
        route(4, { ref: "10", vehicle: "bus", masterId: 50 }),
        route(5, { ref: "T1", vehicle: "tram" }),
        route(6, { ref: "40", vehicle: "trolleybus" }),
        route(7, { ref: "M", vehicle: "monorail" }),
        route(8, { ref: "3", vehicle: "bus" }),
    ],
    masters: [{ id: 50, ref: "10", name: "Bus 10", network: "", routeIds: [3, 4] }],
}
const ALL_MODES = new Set(ROUTE_MODES.map((mode) => mode.key))
const refsOf = (groups: { ref: string }[]) => groups.map((g) => g.ref)

test("the kinds of vehicle are bus, trolleybus, tram, subway and train, in that order", () => {
    assert.deepEqual(
        ROUTE_MODES.map((mode) => [mode.key, mode.label, mode.icon]),
        [
            ["bus", "Bus", "directions_bus"],
            ["trolleybus", "Trolleybus", "trolleybus"],
            ["tram", "Tram", "tram"],
            ["subway", "Subway", "directions_subway"],
            ["train", "Train", "directions_railway"],
        ],
    )
})

test("the switch of a kind of vehicle has a short word, which shortens only trolleybus", () => {
    assert.deepEqual(
        ROUTE_MODES.map((mode) => mode.chipLabel),
        ["Bus", "Trolley", "Tram", "Subway", "Train"],
    )
})

test("switching a kind of vehicle off hides its lines, and a kind without a switch stays", () => {
    const groups = groupRoutes(MIXED)

    // nothing left out: the same list, so it reads as all of what was found
    assert.equal(filterModes(groups, ALL_MODES), groups)
    assert.deepEqual(refsOf(filterModes(groups, new Set(["subway"]))), ["1", "2", "M"])
    assert.deepEqual(refsOf(filterModes(groups, new Set(["bus", "trolleybus"]))), ["3", "10", "40", "M"])
    assert.deepEqual(refsOf(filterModes(groups, new Set())), ["M"])
})

test("the kinds of vehicle and the typed words narrow the list down together", () => {
    const groups = groupRoutes(MIXED)
    const shown = filterGroups(filterModes(groups, new Set(["subway", "bus"])), "line")
    assert.deepEqual(refsOf(shown), ["1", "2"])
    // the kind of vehicle can be typed too
    assert.deepEqual(refsOf(filterGroups(groups, "subway")), ["1", "2"])
})

test("the lines are in a section for each kind of vehicle, bus first and subway last", () => {
    const sections = sectionGroups(groupRoutes(MIXED))

    assert.deepEqual(
        sections.map((section) => [section.mode, section.label, section.icon, refsOf(section.groups)]),
        [
            ["bus", "Bus", "directions_bus", ["3", "10"]],
            ["trolleybus", "Trolleybus", "trolleybus", ["40"]],
            ["tram", "Tram", "tram", ["T1"]],
            ["subway", "Subway", "directions_subway", ["1", "2"]],
            ["other", "Other", "commute", ["M"]],
        ],
    )
    const [bus, trolleybus] = sections
    assert.ok(bus && trolleybus, "there are sections")
    assert.equal(describeSection(bus), "Bus · 2 lines")
    assert.equal(describeSection(trolleybus), "Trolleybus · 1 line")
})

test("a kind of vehicle without lines has no section, and the rest is only there when there are some", () => {
    const groups = filterModes(groupRoutes(MIXED), new Set(["tram"]))
    assert.deepEqual(
        sectionGroups(groups).map((section) => section.mode),
        ["tram", "other"],
    )
    assert.deepEqual(
        sectionGroups(groupRoutes(FOUND)).map((section) => section.mode),
        ["bus", "tram"],
    )
    assert.deepEqual(sectionGroups([]), [])
})

test("what is said of what was found counts what the kinds of vehicle and the typed words leave", () => {
    const groups = groupRoutes(MIXED)

    assert.equal(describeListed(groups, filterModes(groups, ALL_MODES)), "8 routes · 7 lines")
    assert.equal(describeListed(groups, filterModes(groups, new Set(["subway"]))), "Showing 3 of 8 routes · 7 lines")
    assert.equal(describeListed(groups, filterGroups(filterModes(groups, new Set(["bus"])), "10")), "Showing 2 of 8 routes · 7 lines")
    assert.equal(describeListed(groups, filterModes(groups, new Set())), "Showing 1 of 8 routes · 7 lines")
})

test("the list has sections only while more than one kind of vehicle is switched on", () => {
    assert.equal(showsSections(new Set(["bus", "trolleybus", "tram", "subway"])), true)
    assert.equal(showsSections(new Set(["bus", "subway"])), true)
    assert.equal(showsSections(new Set(["bus"])), false)
    assert.equal(showsSections(new Set()), false)
})
