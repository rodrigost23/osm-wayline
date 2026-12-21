// The list of routes found on the map (the engine's routes_in_view), as the
// load view shows it: the variants of a line together, lines in the order of
// their numbers, and narrowed down by what is typed. No DOM.

// A route found on the map, and a route master of some of them, as the engine gives them.
export type FoundRoute = {
    id: number
    ref: string
    name: string
    from: string
    to: string
    colour: string
    vehicle: string
    network: string
    operator: string
    masterId: number | null
}
export type FoundMaster = { id: number; ref: string; name: string; colour?: string; network: string; routeIds: number[] }
export type Found = { routes: FoundRoute[]; masters: FoundMaster[] }

// A line of the list: a route master with its routes, or a route on its own.
export type RouteGroup = {
    masterId: number | null
    ref: string
    name: string
    colour: string
    network: string
    vehicle: string
    routes: FoundRoute[]
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" })

// Route numbers in the order people expect: 2, 10, 10A, C, and none last.
export const compareRefs = (a: string, b: string): number => {
    if ((a === "") !== (b === "")) return a === "" ? 1 : -1
    return collator.compare(a, b)
}

// What to call a route in the list.
export const routeTitle = (route: Pick<FoundRoute, "id" | "name" | "from" | "to">): string => {
    if (route.name) return route.name
    if (route.from && route.to) return `${route.from} → ${route.to}`
    return `Relation ${route.id}`
}

// The lines: [{ masterId, ref, name, colour, network, vehicle, routes }]. A route
// master with its routes that were found is one line, in the master's order;
// a route without a master is a line of its own, and masterId is null.
// found: { routes, masters } as from the engine.
export const groupRoutes = ({ routes, masters }: Found): RouteGroup[] => {
    const routeById = new Map(routes.map((route) => [route.id, route]))

    const groups: RouteGroup[] = masters.map((master) => {
        const members = master.routeIds.map((id) => routeById.get(id)).filter((route): route is FoundRoute => Boolean(route))
        // the engine lists a master only with a route it found (see summarizeRoutes in routesInBox.ts)
        // TODO(ts-migration): cast to FoundRoute, not checked
        const first = members[0] as FoundRoute
        return {
            masterId: master.id,
            ref: master.ref || first.ref,
            name: master.name,
            // the master's colour is the line's; a route's own, when it has none
            colour: master.colour || members.find((member) => member.colour)?.colour || "",
            network: master.network || first.network,
            vehicle: first.vehicle,
            routes: members,
        }
    })
    for (const route of routes)
        if (route.masterId === null)
            groups.push({ masterId: null, ref: route.ref, name: route.name, colour: route.colour, network: route.network, vehicle: route.vehicle, routes: [route] })

    return groups
        .filter((group) => group.routes.length > 0)
        // TODO(ts-migration): cast to FoundRoute, not checked
        .sort((a, b) => compareRefs(a.ref, b.ref) || collator.compare(a.name, b.name) || (a.routes[0] as FoundRoute).id - (b.routes[0] as FoundRoute).id)
}

// A kind of vehicle the list knows: the value of the route tag, and how the list shows it. The
// label heads its section; chipLabel is the shorter word on its switch, where the switches share
// one row with the filter button.
export type RouteMode = { key: string; label: string; chipLabel: string; icon: string }

// The kinds of vehicle that routes_in_view finds, in the order the list shows them. The icon is
// the name of an icon (see src/icons.ts).
export const ROUTE_MODES: readonly RouteMode[] = [
    { key: "bus", label: "Bus", chipLabel: "Bus", icon: "directions_bus" },
    { key: "trolleybus", label: "Trolleybus", chipLabel: "Trolley", icon: "trolleybus" },
    { key: "tram", label: "Tram", chipLabel: "Tram", icon: "tram" },
    { key: "subway", label: "Subway", chipLabel: "Subway", icon: "directions_subway" },
    { key: "train", label: "Train", chipLabel: "Train", icon: "directions_railway" },
]

// Where a line whose vehicle is none of ROUTE_MODES goes, after all of them.
export const OTHER_MODE: RouteMode = { key: "other", label: "Other", chipLabel: "Other", icon: "commute" }

const knownModes = new Set(ROUTE_MODES.map((mode) => mode.key))

// The lines of the kinds of vehicle that are switched on. A line of a kind the list does not know
// has no switch, so it is always kept. When nothing is left out, the same list comes back, so
// that it still reads as the whole of what was found.
export const filterModes = (groups: RouteGroup[], enabled: ReadonlySet<string>): RouteGroup[] => {
    const kept = groups.filter((group) => enabled.has(group.vehicle) || !knownModes.has(group.vehicle))
    return kept.length === groups.length ? groups : kept
}

// The lines of one kind of vehicle, under a heading of their own.
export type RouteSection = { mode: string; label: string; icon: string; groups: RouteGroup[] }

// The lines by kind of vehicle: a section for each of ROUTE_MODES in that order, then one for the
// rest, and none for a kind without lines. Within a section the lines keep their order.
export const sectionGroups = (groups: RouteGroup[]): RouteSection[] => {
    const byMode = new Map<string, RouteGroup[]>()
    for (const group of groups) {
        const key = knownModes.has(group.vehicle) ? group.vehicle : OTHER_MODE.key
        const list = byMode.get(key)
        if (list) list.push(group)
        else byMode.set(key, [group])
    }

    const sections: RouteSection[] = []
    for (const mode of [...ROUTE_MODES, OTHER_MODE]) {
        const list = byMode.get(mode.key)
        if (list) sections.push({ mode: mode.key, label: mode.label, icon: mode.icon, groups: list })
    }
    return sections
}

// Whether the list is split into sections: only while more than one kind of vehicle is switched
// on. With one, every line is of that kind, and a heading would only repeat the pressed switch.
export const showsSections = (enabled: ReadonlySet<string>): boolean => enabled.size > 1

const words = (text: string): string[] => text.toLowerCase().split(/\s+/).filter(Boolean)

// The lines with the routes that have every typed word somewhere in their
// number, names, ends, network or operator, or in those of their line. A word
// that is the route's whole relation id finds it too.
export const filterGroups = (groups: RouteGroup[], typed: string): RouteGroup[] => {
    const wanted = words(typed)
    if (wanted.length === 0) return groups

    const result: RouteGroup[] = []
    for (const group of groups) {
        const ofGroup = [group.ref, group.name, group.network, group.vehicle]
        const routes = group.routes.filter((route) => {
            const text = [...ofGroup, route.ref, route.name, route.from, route.to, route.network, route.operator].join("\n").toLowerCase()
            return wanted.every((word) => text.includes(word) || word === `${route.id}`)
        })
        if (routes.length > 0) result.push({ ...group, routes })
    }
    return result
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

const routesIn = (list: RouteGroup[]): number => list.reduce((sum, group) => sum + group.routes.length, 0)

// The line under the heading of the load view once a search has run: how many routes are listed of
// all that were found, and on how many lines they all are.
// groups: all of them; shown: after the kinds of vehicle and the typed words have narrowed them down.
export const describeListed = (groups: RouteGroup[], shown: RouteGroup[]): string => {
    const total = routesIn(groups)
    if (total === 0) return "No routes in view"

    const lines = count(groups.length, "line", "lines")
    // shown is part of groups, so as many routes is all of them
    const shownRoutes = routesIn(shown)
    if (shownRoutes === total) return `${count(total, "route", "routes")} · ${lines}`
    return `Showing ${shownRoutes} of ${count(total, "route", "routes")} · ${lines}`
}

// What the list cannot say by itself, under the button that searches: that nothing was found, or
// that there are more routes than the engine gave. Empty when there is nothing to add.
// groups: all of them; truncated: as from the engine.
export const describeFoundNote = (groups: RouteGroup[], truncated: boolean): string => {
    if (routesIn(groups) === 0) return "No bus, trolleybus, tram, subway or train routes (PTv2) here."
    return truncated ? "There are more routes here than are listed: zoom in to see them all." : ""
}

// What a line of the list that has variants says under its title: its network (and what else
// about holds) and how many routes it has.
export const describeLine = (group: RouteGroup, about: string[]): string =>
    [...about, count(group.routes.length, "route", "routes")].join(" · ")

// The heading of a section: its kind of vehicle and how many lines it has.
export const describeSection = (section: RouteSection): string => `${section.label} · ${count(section.groups.length, "line", "lines")}`
