// Stops and platforms, and grouping them into "collections": one platform
// and/or one stop position that belong together.
//
// A stop is { id, type, member, latLng, tags, name, groupName, highway, public_transport };
// a collection is { platform, stop }, either of which may be null.
import { linearSumAssignment } from "./assignment.ts"
import { BUS_COLLECTION_SEARCH_AREA } from "./config.ts"
import { elementId } from "./elementId.ts"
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
}
export type Collection = { platform: Stop | null; stop: Stop | null }

export const PLATFORM = "platform"
export const STOP_POSITION = "stop_position"

export const bestOf = (collection: Collection): Stop | null => collection.platform ?? collection.stop
export const typedId = (stop: { type: string; id: string | number }): string => `${stop.type}/${stop.id}`
// The same for a relation member, which has a ref in place of an id.
export const memberKey = (member: { type: string; ref: string | number }): string => `${member.type}/${member.ref}`

// A member that is a stop position or a platform, by its role.
export const isStopRole = (role: string): boolean => /^(stop|platform)(_|$)/.test(role)

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

// data: an element with lat, lon and tags, as Overpass returns it
export const stopFromData = (data: { id: number; type: string; lat: number; lon: number; tags: Tags }): Stop => {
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

// For each primary element, the element that goes with it (or null).
// Every index read is of an element.
const assign = (primary: Stop[], elements: Stop[], allowElementReuse: boolean): (Stop | null)[] => {
    const none = () => primary.map(() => null)

    if (elements.length >= 2) {
        if (elements.length < primary.length) {
            if (!allowElementReuse) return none()
            // the closest element to each primary
            const tree = new HaversineIndex(elements.map((e) => radiansPair(e.latLng)))
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            return primary.map((p) => elements[tree.nearest(radiansPair(p.latLng))[1]]!)
        }

        // minimize the total distance between each primary and its element
        const distances = primary.map((p) => elements.map((e) => haversineDistance(p.latLng, e.latLng)))
        const [, columns] = linearSumAssignment(distances)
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
export const buildStopCollections = (stops: Stop[], memberKeys: Set<string> = new Set()): Collection[] => {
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
        if (nameGroups.size > 1 && nameGroups.has("")) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const unnamed = nameGroups.get("")!.filter((s) => s.public_transport === PLATFORM || memberKeys.has(typedId(s)))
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
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                const expandGroup = nameGroups.get(expandKey)!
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
                    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                    nameGroups.get(targetKey)!.push(...expandGroup)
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
                    const yKey = groupOf.get(y)
                    // two unnamed ones: the pair once
                    // TODO(ts-migration): cast to string, not checked; a value is asserted not to be null or undefined, not checked
                    if (yKey === "" ? typedId(y) < typedId(x) : kindsOf.get(yKey as string)!.has(x.public_transport)) continue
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
        if (nameGroups.has("")) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const unnamed = nameGroups.get("")!.sort((a, b) => compareStrings(typedId(a), typedId(b)))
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
            // sorted for deterministic results
            const platforms = group.filter((s) => s.public_transport === PLATFORM).sort((a, b) => compareStrings(a.id, b.id))
            const stopPositions = group.filter((s) => s.public_transport === STOP_POSITION).sort((a, b) => compareStrings(a.id, b.id))

            const platformsExplicit = platforms.filter((e) => e.highway === "bus_stop")
            const platformsImplicit = platforms.filter((e) => e.highway !== "bus_stop")
            const stopsExplicit = stopPositions.filter((e) => e.highway === "bus_stop")
            const stopsImplicit = stopPositions.filter((e) => e.highway !== "bus_stop")

            if (platformsExplicit.length > 0) {
                const assigned = assign(platformsExplicit, stopPositions, true)
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                for (const [i, platform] of platformsExplicit.entries()) collections.push({ platform, stop: assigned[i]! })
            } else if (stopsExplicit.length > 0) {
                const assigned = assign(stopsExplicit, platforms, false)
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                for (const [i, stop] of stopsExplicit.entries()) collections.push({ platform: assigned[i]!, stop })
            } else if (platformsImplicit.length > 0 && stopsImplicit.length > 0) {
                const assigned = assign(platformsImplicit, stopPositions, true)
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                for (const [i, platform] of platformsImplicit.entries()) collections.push({ platform, stop: assigned[i]! })
            } else if (platformsImplicit.length > 0) {
                for (const platform of platformsImplicit) collections.push({ platform, stop: null })
            } else {
                for (const stop of stopsImplicit) collections.push({ platform: null, stop })
            }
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

    // 1 pass: assign platform as a member for any platform
    for (const member of relation.members) {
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
    const memberKeys = new Set(relation.members.map(memberKey))
    // TODO(ts-migration): cast to Stop[], not checked
    const elementsOf = (collection: Collection) => [collection.platform, collection.stop].filter(Boolean) as Stop[]

    const placed = new Set<string>()
    for (const collection of collections)
        if (collection.platform?.member || collection.stop?.member) for (const element of elementsOf(collection)) placed.add(typedId(element))

    const result = [...collections]
    for (const collection of collections)
        for (const element of elementsOf(collection)) {
            const key = typedId(element)
            if (!memberKeys.has(key) || placed.has(key)) continue
            placed.add(key)
            const own = { ...element, member: true }
            result.push(element.public_transport === PLATFORM ? { platform: own, stop: null } : { platform: null, stop: own })
        }
    return result
}
