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

// One line of text about what was found and what of it is shown.
// groups: all of them; shown: after filtering; truncated: as from the engine.
export const describeFound = (groups: RouteGroup[], shown: RouteGroup[], truncated: boolean): string => {
    const routesIn = (list: RouteGroup[]) => list.reduce((sum, group) => sum + group.routes.length, 0)
    const total = routesIn(groups)
    if (total === 0) return "No bus, trolleybus or tram routes (PTv2) here."

    const all = `${count(total, "route", "routes")} on ${count(groups.length, "line", "lines")}`
    const more = truncated ? " There are more: zoom in to see them all." : ""
    return (shown === groups ? `${all}.` : `${routesIn(shown)} of ${all}.`) + more
}
