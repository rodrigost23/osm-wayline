// Finding routes on the map, to open one without knowing its id: the box that
// is searched, and what is said about each route that was found. The search
// itself is the data source's (queryRoutesInBox in overpass.js and postpass.js).
import { ERROR_AREA_TOO_LARGE } from "./codes.ts"
import { ROUTES_IN_BOX_MAX_SIDE } from "./config.ts"
import { ApiError, assert } from "./errors.ts"

// A little more than the limit is let through: the box comes from a map view,
// in floating point.
const TOLERANCE = 1e-9

// The box as numbers: { minlat, minlon, maxlat, maxlon }. Fails for a box that
// is not one, and for one that is larger than is searched.
export const checkedBox = (bounds) => {
    const bb = {
        minlat: Number(bounds?.minlat),
        minlon: Number(bounds?.minlon),
        maxlat: Number(bounds?.maxlat),
        maxlon: Number(bounds?.maxlon),
    }
    assert(Object.values(bb).every(Number.isFinite), "The area to search must have minlat, minlon, maxlat and maxlon")
    assert(bb.minlat < bb.maxlat && bb.minlon < bb.maxlon, "The area to search is empty")
    assert(bb.minlat >= -90 && bb.maxlat <= 90 && bb.minlon >= -180 && bb.maxlon <= 180, "The area to search is not on the map")

    if (Math.max(bb.maxlat - bb.minlat, bb.maxlon - bb.minlon) > ROUTES_IN_BOX_MAX_SIDE + TOLERANCE)
        throw new ApiError(400, "The area is too large to search for routes.", ERROR_AREA_TOO_LARGE)
    return bb
}

const text = (value) => (typeof value === "string" ? value.trim() : "")

// What the page lists, from the tags. Both lists are in order of id.
//   routes: [{ id, ref, name, from, to, colour, vehicle, network, operator, masterId }]
//       vehicle: "bus", "trolleybus" or "tram"; masterId: the route master the
//       route is in, or null; colour: the colour tag as written
//   masters: [{ id, ref, name, colour, network, routeIds }], those with a route in
//       `routes`; routeIds: which of them, in the master's order
// Tags that are missing are empty strings.
//
// routes: [{ id, tags }], only those that can be edited (see getRouteType)
// masters: [{ id, tags, routeIds }], routeIds: all the master's member relations
export const summarizeRoutes = (routes, masters) => {
    const found = new Set(routes.map((route) => route.id))
    const byId = (a, b) => a.id - b.id

    const masterOf = new Map()
    const listedMasters = []
    for (const master of [...masters].sort(byId)) {
        // A route in two masters is a mapping mistake; it is listed under the first.
        const routeIds = [...new Set(master.routeIds)].filter((id) => found.has(id) && !masterOf.has(id))
        if (routeIds.length === 0) continue
        for (const id of routeIds) masterOf.set(id, master.id)
        const tags = master.tags ?? {}
        listedMasters.push({ id: master.id, ref: text(tags.ref), name: text(tags.name), colour: text(tags.colour), network: text(tags.network), routeIds })
    }

    return {
        routes: [...routes].sort(byId).map(({ id, tags }) => ({
            id,
            ref: text(tags.ref),
            name: text(tags.name),
            from: text(tags.from),
            to: text(tags.to),
            colour: text(tags.colour),
            vehicle: text(tags[tags.type]),
            network: text(tags.network),
            operator: text(tags.operator),
            masterId: masterOf.get(id) ?? null,
        })),
        masters: listedMasters,
    }
}
