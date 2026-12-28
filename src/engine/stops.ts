// Stops and platforms, and grouping them into "collections": one platform
// and/or one stop position that belong together.
//
// A stop is { id, type, member, latLng, tags, name, groupName, highway, public_transport };
// a collection is { platform, stop }, either of which may be null.
import { linearSumAssignment } from "./assignment.ts"
import { BUS_COLLECTION_SEARCH_AREA } from "./config.ts"
import { elementId, splitElementId } from "./elementId.ts"
import { extract } from "./fuzz.ts"
import type { LatLng } from "./geo.ts"
import { haversineDistance, radians, radiansPair } from "./geo.ts"
import { extractNumbers, normalizeName } from "./names.ts"
import type { OsmMember } from "./osm.ts"
import { HaversineIndex, connectedComponents } from "./spatial.ts"
import type { Tags } from "./tags.ts"

export type Stop = {
    id: string
    type: string
    member: boolean | null
    latLng: LatLng
    tags: Tags
    name: string
    groupName: string
    highway: string | null
    public_transport: string
    // the stop area relation it is a member of, or null
    stopArea: number | null
    // a platform mapped as a way: its points, to draw it as the line it is
    // and to measure to its nearest point (see nearestOnOutline); one mapped
    // as a multipolygon: its outer ring, and the holes in it
    outline?: LatLng[]
    holes?: LatLng[][]
}
// A platform, with the stop position it is paired with or none, or a stop
// position alone.
export type Collection = { platform: Stop; stop: Stop | null } | { platform: null; stop: Stop }

export const PLATFORM = "platform"
export const STOP_POSITION = "stop_position"

// A member of the relation with a stop or platform role that the route cannot
// use as it is: nothing loaded stands for it ("not_found"), or its role
// disagrees with its tags ("wrong_role"). key: its typed id ("node/9"); kind:
// what its role asks for.
export type UnmatchedMember = {
    key: string
    type: string
    id: number
    role: string
    reason: "not_found" | "wrong_role"
    kind: typeof PLATFORM | typeof STOP_POSITION
    latLng: LatLng | null
    name: string
    description: string
}

// What the user can choose for a stop in the editor (see ENTRY_EXIT_CHOICES in calcInput.ts).
export type EntryExitChoice = "entry_and_exit" | "entry_only" | "exit_only"

export const bestOf = (collection: Collection): Stop => collection.platform ?? collection.stop
export const typedId = (stop: { type: string; id: string | number }): string => `${stop.type}/${stop.id}`
// The same for a relation member, which has a ref in place of an id.
export const memberKey = (member: { type: string; ref: string | number }): string => `${member.type}/${member.ref}`

// A member that is a stop position or a platform, by its role.
export const isStopRole = (role: string): boolean => /^(stop|platform)(_|$)/.test(role)

// What a member's role says it is: a platform, a stop position, or neither
// (null), by the same patterns as isStopRole.
export const roleKind = (role: string): typeof PLATFORM | typeof STOP_POSITION | null => {
    if (/^platform(_|$)/.test(role)) return PLATFORM
    if (/^stop(_|$)/.test(role)) return STOP_POSITION
    return null
}

// Whether a member's role names the other kind than the element is: a stop
// position listed as a platform, or a platform listed as a stop.
export const roleDisagrees = (role: string, kind: string): boolean => {
    const wanted = roleKind(role)
    return wanted !== null && wanted !== kind
}

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

// data: an element with lat, lon and tags, as Overpass returns it
export const stopFromData = (data: { id: number; type: string; lat: number; lon: number; tags: Tags; stopArea?: number }): Stop => {
    const tags = data.tags

    let name = (tags["name"] ?? "").trim()
    let localRef = (tags["local_ref"] ?? "").trim()

    // "ref" and "ref:*" tags, as "(123;operator:45)"
    const refTags = Object.entries(tags)
        .filter(([k]) => k === "ref" || k.startsWith("ref:"))
        .map(([k, v]): [string, string] => [k.slice(4), v])
        .sort((a, b) => compareStrings(a[0], b[0]) || compareStrings(a[1], b[1]))
    const refParts = new Set<string>()
    for (const [k, v] of refTags) for (const part of v.split(";")) refParts.add(`${k}${k ? ":" : ""}${part.trim()}`)
    let ref = [...refParts].join(";")

    // ignore local_ref if it's already part of the name
    if (name && localRef && name.endsWith(localRef)) localRef = ""

    if (ref) ref = `(${ref})`

    name = normalizeName(`${name} ${localRef} ${ref}`, { whitespace: true })
    const groupName = normalizeName(name, { lower: true, special: true, number: true })

    if (tags["public_transport"] !== PLATFORM && tags["public_transport"] !== STOP_POSITION)
        throw new Error(`Unknown public transport type: ${tags["public_transport"]}`)

    return {
        id: elementId(data.id),
        type: data.type,
        member: null,
        latLng: [data.lat, data.lon],
        tags: tags,
        name: name,
        groupName: groupName,
        highway: tags["highway"] ?? null,
        public_transport: tags["public_transport"],
        stopArea: data.stopArea ?? null,
    }
}

const isSubset = (a: Set<string>, b: Set<string>): boolean => {
    for (const item of a) if (!b.has(item)) return false
    return true
}

const wordsOf = (name: string): string[] => name.split(/\s+/).filter(Boolean)

// Whether the words of one name are in another, in the same order, with or
// without other words between them.
const wordsInOrder = (name: string, other: string): boolean => {
    const words = wordsOf(other)
    let at = 0
    for (const word of wordsOf(name)) {
        while (at < words.length && words[at] !== word) at++
        if (at === words.length) return false
        at++
    }
    return true
}

// Whether the words of one name are all in another, in any order, as often.
const hasWords = (name: string, other: string): boolean => {
    const left = wordsOf(other)
    for (const word of wordsOf(name)) {
        const at = left.indexOf(word)
        if (at < 0) return false
        left.splice(at, 1)
    }
    return true
}

// Whether another name has the words of a name in another order.
const reordered = (name: string, other: string): boolean => hasWords(name, other) && !wordsInOrder(name, other)

// What is known of the route and the platforms beyond the stops themselves,
// to pair each platform with the right stop position.
// routeNodeIds: the nodes of the ways the route uses. Empty when they are not
// known, as on a further download, and then distance alone decides.
// outlines: the outline of each platform mapped as a way, by typed id
// ("way/123"). A platform without one is measured to by its centre.
export type PairingHints = { routeNodeIds?: Set<number>; outlines?: Map<string, LatLng[]> }

// What a stop position not on a way the route uses is taken to be further
// away, in the comparison with the others, in metres. It only breaks a tie: a
// stop position that is not much nearer than one the route drives over loses
// to it, as on an island platform with a stop position on each carriageway;
// one that is clearly nearer still wins. The gap between the two on the BRT
// routes of Rio goes up to 4.3 m, and then to 12.1 m, which no tie-break this
// small could settle without costing others.
export const OFF_ROUTE_PENALTY = 6

// What a platform that is not a node is taken to be further away, in the same
// way, in metres. A platform node is the stop's own marker, and a way or an
// area is only its outline, which can pass right beside a stop position that
// belongs to the node: of two platforms about as near as each other, the node
// gets it. A node some way off is no competitor, so the outline beside the
// stop position keeps it.
export const OUTLINE_PLATFORM_PENALTY = 3

// How far a point is from the nearest point of a line, which can be anywhere
// along it and not only one of its corners, in metres. Flat metres around the
// point itself: a platform is metres long, and across it the ground is flat to
// well within what the places are mapped to.
export const distanceToOutline = (point: LatLng, outline: LatLng[]): number => nearestOnOutline(point, outline)?.distance ?? Infinity

// The point of an outline nearest to a point, and how far that is in metres;
// null for an outline without a point. Worked out on a flat map around the
// point, which is near enough at the size of a stop.
export const nearestOnOutline = (point: LatLng, outline: LatLng[]): { at: LatLng; distance: number } | null => {
    const [lat, lon] = point
    const metresPerDegree = 111_111
    const eastScale = metresPerDegree * Math.cos(radians(lat))
    const local = ([cornerLat, cornerLon]: LatLng): [x: number, y: number] => [(cornerLon - lon) * eastScale, (cornerLat - lat) * metresPerDegree]

    // a lone point is its own nearest point
    const [first, ...rest] = outline
    if (!first) return null
    const [x0, y0] = local(first)
    let best = { at: first, distance: Math.hypot(x0, y0) }
    let previous = first
    for (const corner of rest) {
        const [x1, y1] = local(previous)
        const [x2, y2] = local(corner)
        const dx = x2 - x1
        const dy = y2 - y1
        const lengthSquared = dx * dx + dy * dy
        // how far along the segment the point's nearest is, 0 at its start and 1 at its end
        const along = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / lengthSquared))
        const distance = Math.hypot(x1 + along * dx, y1 + along * dy)
        if (distance < best.distance)
            best = { at: [previous[0] + along * (corner[0] - previous[0]), previous[1] + along * (corner[1] - previous[1])], distance }
        previous = corner
    }
    return best
}

// How far a stop position is from a platform: to its nearest point when its
// outline is known, to its middle when it is not (a node, or an area made of
// several ways). Measured to the middle, a long platform is further from the
// stop position at one of its ends than from one at its middle, which can be
// the one on the other carriageway.
export const pairingDistance = (platform: Stop, stop: Stop, hints: PairingHints = {}): number => {
    const outline = hints.outlines?.get(typedId(platform))
    if (outline === undefined || outline.length < 2) return haversineDistance(platform.latLng, stop.latLng)
    return distanceToOutline(stop.latLng, outline)
}

// Whether a stop position is a node of a way the route uses. Its id can carry
// a suffix (see elementId.ts); the OSM id is what the ways' nodes are.
const isOnRoute = (stop: Stop, routeNodeIds: Set<number>): boolean => stop.type === "node" && routeNodeIds.has(splitElementId(stop.id).id)

// What pairing a platform with a stop position costs: the distance between
// them, taken as its logarithm.
//
// The pairs are chosen for the lowest total, and the total of distances is
// dominated by whichever pairs are furthest apart: a platform 114 m from every
// stop position can decide, by a metre, which of the two stop positions beside
// the next platform it is given. A logarithm weighs a metre by how much of the
// distance it is, so the difference between 7.7 m and 7.9 m counts for more
// than the one between 113.9 m and 115 m. Every platform still ranks the stop
// positions by distance.
//
// When the ways the route uses are known, a stop position not on one of them
// counts as a little further away, to settle between stop positions about as
// near as each other. A platform mapped as a way or an area counts as a little
// further away from every stop position, to settle between platforms about as
// near as each other in favour of a node.
export const pairingCost = (platform: Stop, stop: Stop, hints: PairingHints = {}): number => {
    const routeNodeIds = hints.routeNodeIds
    const offRoute = routeNodeIds !== undefined && routeNodeIds.size > 0 && !isOnRoute(stop, routeNodeIds)
    const penalty = (offRoute ? OFF_ROUTE_PENALTY : 0) + (platform.type !== "node" ? OUTLINE_PLATFORM_PENALTY : 0)
    return Math.log1p(pairingDistance(platform, stop, hints) + penalty)
}

// The cost of a primary going with an element: one of the two is a platform
// and the other a stop position, either way round.
const costOf = (primary: Stop, element: Stop, hints: PairingHints): number =>
    primary.public_transport === PLATFORM ? pairingCost(primary, element, hints) : pairingCost(element, primary, hints)

// For each primary element, the element that goes with it (or null).
// Every index read is of an element.
const assign = (primary: Stop[], elements: Stop[], allowElementReuse: boolean, hints: PairingHints): (Stop | null)[] => {
    const none = () => primary.map(() => null)

    if (elements.length >= 2) {
        if (elements.length < primary.length) {
            if (!allowElementReuse) return none()
            // the cheapest element for each primary; of those that cost the
            // same, the first
            return primary.map((p) => {
                let best = 0
                let bestCost = Infinity
                for (const [j, e] of elements.entries()) {
                    const cost = costOf(p, e, hints)
                    if (cost < bestCost) {
                        best = j
                        bestCost = cost
                    }
                }
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                return elements[best]!
            })
        }

        // minimize the total cost of each primary and its element
        const costs = primary.map((p) => elements.map((e) => costOf(p, e, hints)))
        const [, columns] = linearSumAssignment(costs)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        return columns.map((j) => elements[j]!)
    }

    if (elements.length === 1) {
        if (!allowElementReuse && primary.length > 1) return none()
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        return primary.map(() => elements[0]!)
    }

    return none()
}

// 1. group by area
// 2. group by name in area
// 3. discard unnamed if in area with named
// 4. for each named group, pick best platform and best stop
// memberKeys: typed ids ("node/1") of the relation's own stops and platforms,
// which are never discarded (https://github.com/watmildon/humPTy-osm/issues/19).
// The groups looked up below by name are there: a name comes from the groups.
// hints: what pairs a platform of a named group with its stop position besides
// the distance (see pairingCost).
export const buildStopCollections = (stops: Stop[], memberKeys: Set<string> = new Set(), hints: PairingHints = {}): Collection[] => {
    if (stops.length === 0) return []

    const searchRad = radians(BUS_COLLECTION_SEARCH_AREA / 111_111)
    const coordinates = stops.map((stop) => radiansPair(stop.latLng))
    const tree = new HaversineIndex(coordinates, { cellMeters: BUS_COLLECTION_SEARCH_AREA })

    const collections: Collection[] = []

    for (const component of connectedComponents(
        stops.length,
        coordinates.map((c) => tree.within(c, searchRad)),
    )) {
        // group by name in area
        const nameGroups = new Map<string, Stop[]>()
        for (const index of component) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const stop = stops[index]!
            const group = nameGroups.get(stop.groupName)
            if (group) group.push(stop)
            else nameGroups.set(stop.groupName, [stop])
        }

        // discard unnamed if in area with named; never discard platforms, or
        // the relation's own stops
        const unnamedGroup = nameGroups.get("")
        if (nameGroups.size > 1 && unnamedGroup) {
            const unnamed = unnamedGroup.filter((s) => s.public_transport === PLATFORM || memberKeys.has(typedId(s)))
            if (unnamed.length > 0) nameGroups.set("", unnamed)
            else nameGroups.delete("")
        }

        // expand short-name groups to long-name groups if possible
        if (nameGroups.size > 1) {
            const keys = [...nameGroups.keys()]
            // The match ignores the order of the words, so "Greenpoint Avenue
            // & Franklin Street" matches "Franklin Street & Greenpoint Avenue
            // (901308)", a stop round the corner, as well as its own
            // "Greenpoint Avenue & Franklin Street (308364)"
            // (https://github.com/watmildon/humPTy-osm/issues/29). A name
            // expands into at most five names, the best matches; of those
            // that match equally well, the ones with its words in its order
            // come first. The order in which names expand goes by the five
            // best matches as they are.
            // -> [[key, the names it may expand into, their total score]]
            const expandData = keys.map((key): [key: string, matches: [string, number, number][], total: number] => {
                const matches = extract(key, keys, { scoreCutoff: 89, limit: null })
                const total = matches.slice(0, 5).reduce((sum, t) => sum + t[1], 0)
                // stable: otherwise as extract orders them
                // false sorts before true
                // TODO(ts-migration): cast to unknown as number, not checked
                matches.sort((a, b) => b[1] - a[1] || (reordered(key, a[0]) as unknown as number) - (reordered(key, b[0]) as unknown as number))
                return [key, matches.slice(0, 5), total]
            })
            // highest total score first, then the shortest name
            expandData.sort((a, b) => b[2] - a[2] || Array.from(a[0]).length - Array.from(b[0]).length)

            for (const [expandKey, matches] of expandData) {
                const expandNumbers = extractNumbers(expandKey)
                // a group is only taken out once it has been expanded
                const expandGroup = nameGroups.get(expandKey)
                if (!expandGroup) throw new Error(`The name group ${expandKey} is gone before it was expanded`)
                const expandKinds = new Set(expandGroup.map((s) => s.public_transport))
                let expanded = false

                const canExpandInto = (targetKey: string) => {
                    if (targetKey === expandKey) return false

                    // expand non-numeric to numeric, or numeric to numeric when equal
                    if (!isSubset(expandNumbers, extractNumbers(targetKey))) return false

                    // skip if the target group was expanded itself
                    const targetGroup = nameGroups.get(targetKey)
                    if (!targetGroup || targetGroup.length === 0) return false

                    // expand only if the target doesn't share any public_transport types
                    return !targetGroup.some((s) => expandKinds.has(s.public_transport))
                }
                // Where it can expand into a name with its words in its
                // order, it does not expand into one with its words in
                // another order. Other matches, such as a name spelt a
                // little differently, are not affected.
                const inOrderToo = matches.some(([targetKey]) => canExpandInto(targetKey) && wordsInOrder(expandKey, targetKey))

                for (const [targetKey] of matches) {
                    if (!canExpandInto(targetKey) || (inOrderToo && reordered(expandKey, targetKey))) continue
                    const targetGroup = nameGroups.get(targetKey)
                    if (!targetGroup) throw new Error(`The name group ${targetKey} is gone`)
                    targetGroup.push(...expandGroup)
                    expanded = true
                }

                if (expanded) nameGroups.delete(expandKey)
            }
        }

        // The relation's own unnamed stops are matched with the relation's
        // stops of the other kind beside them, so that an unnamed stop
        // position pairs with its platform, a common way to map a stop.
        // Candidates: members only, of the other kind, no farther apart than
        // a stop's two halves are looked for, measured between the two; a
        // named one only when its name group has nothing of the unnamed one's
        // kind (the groups as they were before any joined). One to one, the
        // nearest first. A match is the pairing: the two become a collection
        // of their own and leave their groups before the pairing below runs
        // on what is left, which would otherwise pair them afresh. Taking a
        // named match out of its group takes no one's partner, as that group
        // has nothing of the other kind. Unmatched, a stop stays where it is.
        const unnamedMembers = (nameGroups.get("") ?? []).filter((s) => memberKeys.has(typedId(s)))
        if (unnamedMembers.length > 0) {
            const groupOf = new Map<Stop, string>()
            for (const [key, group] of nameGroups) for (const s of group) groupOf.set(s, key)
            const kindsOf = new Map([...nameGroups].map(([key, group]) => [key, new Set(group.map((s) => s.public_transport))]))
            const members = [...groupOf.keys()].filter((s) => memberKeys.has(typedId(s)))

            const candidates: [distance: number, x: Stop, y: Stop][] = []
            for (const x of unnamedMembers)
                for (const y of members) {
                    if (y.public_transport === x.public_transport) continue
                    // every one of them is in a name group, which has its kinds
                    const yKey = groupOf.get(y)
                    if (yKey === undefined) throw new Error(`Stop ${typedId(y)} is in no name group`)
                    if (yKey === "") {
                        // two unnamed ones: the pair once
                        if (typedId(y) < typedId(x)) continue
                    } else {
                        const yKinds = kindsOf.get(yKey)
                        if (!yKinds) throw new Error(`The name group ${yKey} has no kinds`)
                        if (yKinds.has(x.public_transport)) continue
                    }
                    const distance = haversineDistance(x.latLng, y.latLng)
                    if (distance <= BUS_COLLECTION_SEARCH_AREA) candidates.push([distance, x, y])
                }
            candidates.sort((a, b) => a[0] - b[0] || compareStrings(typedId(a[1]), typedId(b[1])) || compareStrings(typedId(a[2]), typedId(b[2])))

            const taken = new Set<Stop>()
            for (const [, x, y] of candidates) {
                if (taken.has(x) || taken.has(y)) continue
                taken.add(x)
                taken.add(y)
                collections.push(x.public_transport === PLATFORM ? { platform: x, stop: y } : { platform: y, stop: x })
            }
            for (const [key, group] of nameGroups) {
                const rest = group.filter((s) => !taken.has(s))
                if (rest.length > 0) nameGroups.set(key, rest)
                else nameGroups.delete(key)
            }
        }

        // The unnamed stops that are left have no name to say what belongs
        // together, only their distance. Those that are not the relation's
        // are paired one to one, the nearest first, no farther apart than a
        // stop's two halves are looked for. The relation's own were matched
        // above, and get no half that the relation does not list: that would
        // add it to the relation. What finds no match stands alone, so that
        // every one of them can be chosen
        // (https://github.com/watmildon/humPTy-osm/issues/20).
        const unnamedLeft = nameGroups.get("")
        if (unnamedLeft) {
            const unnamed = unnamedLeft.sort((a, b) => compareStrings(typedId(a), typedId(b)))
            nameGroups.delete("")
            const others = unnamed.filter((s) => !memberKeys.has(typedId(s)))
            const stopPositions = others.filter((s) => s.public_transport === STOP_POSITION)
            const candidates: [distance: number, platform: Stop, stop: Stop][] = []
            for (const platform of others.filter((s) => s.public_transport === PLATFORM))
                for (const stop of stopPositions) {
                    const distance = haversineDistance(platform.latLng, stop.latLng)
                    if (distance <= BUS_COLLECTION_SEARCH_AREA) candidates.push([distance, platform, stop])
                }
            candidates.sort((a, b) => a[0] - b[0]) // stable: equal distances stay in the order of the ids

            const taken = new Set<Stop>()
            for (const [, platform, stop] of candidates) {
                if (taken.has(platform) || taken.has(stop)) continue
                taken.add(platform).add(stop)
                collections.push({ platform, stop })
            }
            for (const s of unnamed) if (!taken.has(s)) collections.push(s.public_transport === PLATFORM ? { platform: s, stop: null } : { platform: null, stop: s })
        }

        // for each named group, pick best platform and best stop
        for (const group of nameGroups.values()) {
            const groupStart = collections.length
            // sorted for deterministic results
            const platforms = group.filter((s) => s.public_transport === PLATFORM).sort((a, b) => compareStrings(a.id, b.id))
            const stopPositions = group.filter((s) => s.public_transport === STOP_POSITION).sort((a, b) => compareStrings(a.id, b.id))

            const platformsExplicit = platforms.filter((e) => e.highway === "bus_stop")
            const platformsImplicit = platforms.filter((e) => e.highway !== "bus_stop")
            const stopsExplicit = stopPositions.filter((e) => e.highway === "bus_stop")
            const stopsImplicit = stopPositions.filter((e) => e.highway !== "bus_stop")

            if (platformsExplicit.length > 0) {
                const assigned = assign(platformsExplicit, stopPositions, true, hints)
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                for (const [i, platform] of platformsExplicit.entries()) collections.push({ platform, stop: assigned[i]! })
            } else if (stopsExplicit.length > 0) {
                const assigned = assign(stopsExplicit, platforms, false, hints)
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                for (const [i, stop] of stopsExplicit.entries()) collections.push({ platform: assigned[i]!, stop })
            } else if (platformsImplicit.length > 0 && stopsImplicit.length > 0) {
                const assigned = assign(platformsImplicit, stopPositions, true, hints)
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                for (const [i, platform] of platformsImplicit.entries()) collections.push({ platform, stop: assigned[i]! })
            } else if (platformsImplicit.length > 0) {
                for (const platform of platformsImplicit) collections.push({ platform, stop: null })
            } else {
                for (const stop of stopsImplicit) collections.push({ platform: null, stop })
            }

            // The relation's own platforms and stop positions that the rules
            // above leave out, such as a platform way with a bus_stop node of
            // the same name on it, are kept: a platform paired like the others,
            // a stop position on its own. Otherwise the relation's member
            // would not be loaded at all.
            const used = new Set(collections.slice(groupStart).flatMap((c) => [c.platform, c.stop]))
            const left = group.filter((s) => !used.has(s) && memberKeys.has(typedId(s)))
            const leftPlatforms = left.filter((s) => s.public_transport === PLATFORM)
            const assigned = assign(leftPlatforms, stopPositions, true, hints)
            for (const [i, platform] of leftPlatforms.entries()) collections.push({ platform, stop: assigned[i] ?? null })
            for (const stop of left.filter((s) => s.public_transport === STOP_POSITION)) collections.push({ platform: null, stop })
        }
    }

    return collections
}

// Marks the collections whose platform or stop is a member of the relation
// (member: true). Returns new collections.
export const assignMembers = (collections: Collection[], relation: { members: OsmMember[] }): Collection[] => {
    const platformUse = new Map<string, number>()
    const stopUse = new Map<string, number>()
    const result = [...collections]

    const count = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)
    for (const collection of result) {
        if (collection.platform) count(platformUse, typedId(collection.platform))
        if (collection.stop) count(stopUse, typedId(collection.stop))
    }

    const memberKeys = new Set(relation.members.map(memberKey))

    // 1 pass: assign platform as a member for any platform. A listing that
    // calls it a stop is not taken for it: findUnmatchedMembers reports it.
    for (const member of relation.members) {
        if (roleDisagrees(member.role, PLATFORM)) continue
        const key = memberKey(member)
        const uses = platformUse.get(key) ?? 0
        if (uses === 0) continue

        let i: number
        if (uses === 1) i = result.findIndex((c) => c.platform && typedId(c.platform) === key)
        else {
            // The platform is in several collections, one for each stop
            // position it is paired with (a platform between two tracks). The
            // relation says which one it means when it has that stop position
            // as a member too. When it does not, there is no telling.
            const meant = result.flatMap((c, j) => (c.platform && typedId(c.platform) === key && c.stop && memberKeys.has(typedId(c.stop)) ? [j] : []))
            if (meant.length !== 1) continue
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            i = meant[0]!
        }

        if (i !== -1) {
            // a collection with this platform
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const collection = result[i]!
            result[i] = {
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                platform: { ...collection.platform!, member: true },
                stop: collection.stop ? { ...collection.stop, member: true } : null,
            }
        }
    }

    // 2 pass: assign stop as a member for stop w/o platform
    // reason: platform and stop may be miss-matched and belong to different collections
    for (const member of relation.members) {
        if (roleDisagrees(member.role, STOP_POSITION)) continue
        const key = memberKey(member)

        // collections may share the same stop; it's safe to use the stop as a
        // member indicator only if it's used by a single collection
        if (stopUse.get(key) !== 1) continue

        const i = result.findIndex((c) => !c.platform && c.stop && typedId(c.stop) === key)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (i !== -1) result[i] = { platform: null, stop: { ...result[i]!.stop!, member: true } }
    }

    return result
}

// The relation's stops and platforms that assignMembers could not put on the
// route: a platform in several collections (between two tracks) when the
// relation lists none of its stop positions, a stop position in several
// collections when it lists no platform, or a stop position listed without
// the platform it was paired with. Each gets a collection of its own, on the
// route, so that the relation keeps what it has and gains nothing: no
// pairing is picked for it. The collections it is in otherwise stay as they
// are, off the route. Returns new collections.
export const addUnplacedMembers = (collections: Collection[], relation: { members: OsmMember[] }): Collection[] => {
    // the elements the relation lists as what they are, by their kind; one
    // listed as the other kind is left to findUnmatchedMembers
    const listedAs = (element: Stop): boolean => relation.members.some((m) => memberKey(m) === typedId(element) && !roleDisagrees(m.role, element.public_transport))
    // TODO(ts-migration): cast to Stop[], not checked
    const elementsOf = (collection: Collection) => [collection.platform, collection.stop].filter(Boolean) as Stop[]

    const placed = new Set<string>()
    for (const collection of collections)
        if (collection.platform?.member || collection.stop?.member) for (const element of elementsOf(collection)) placed.add(typedId(element))

    const result = [...collections]
    for (const collection of collections)
        for (const element of elementsOf(collection)) {
            const key = typedId(element)
            if (placed.has(key) || !listedAs(element)) continue
            placed.add(key)
            const own = { ...element, member: true }
            result.push(element.public_transport === PLATFORM ? { platform: own, stop: null } : { platform: null, stop: own })
        }
    return result
}

// What an element is, as its tags say, in words: "stop position", "bus stop".
export const describeElement = (tags: Tags): string => (tags["public_transport"] ?? tags["highway"] ?? tags["amenity"] ?? tags["railway"] ?? "").replaceAll("_", " ")

// The members with a stop or platform role that the route cannot use as they
// are (see UnmatchedMember), each once, at its first listing, in member order:
// "not_found" when no collection holds it, "wrong_role" when one does but as
// the other kind, and no listing names its kind. Members with any other role are not looked at here.
// collections: as assignMembers and addUnplacedMembers left them. A member
// that is not found has no place or name here (see locateUnmatched).
export const findUnmatchedMembers = (collections: Collection[], relation: { members: OsmMember[] }): UnmatchedMember[] => {
    const loaded = new Map<string, Stop>()
    for (const collection of collections) for (const element of [collection.platform, collection.stop]) if (element) loaded.set(typedId(element), element)

    const result: UnmatchedMember[] = []
    const seen = new Set<string>()
    for (const member of relation.members) {
        const kind = roleKind(member.role)
        const key = memberKey(member)
        if (kind === null || seen.has(key)) continue
        seen.add(key)

        const base = { key, type: member.type, id: Number(member.ref), role: member.role, kind }
        const element = loaded.get(key)
        if (!element) result.push({ ...base, reason: "not_found", latLng: null, name: "", description: "" })
        else if (element.public_transport !== kind && !relation.members.some((m) => memberKey(m) === key && roleKind(m.role) === element.public_transport))
            result.push({ ...base, reason: "wrong_role", latLng: element.latLng, name: element.name, description: describeElement(element.tags) })
    }
    return result
}
