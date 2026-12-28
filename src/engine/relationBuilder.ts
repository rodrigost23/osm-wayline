// From a calculated route to the relation's member list, and to the osmChange
// document that updates the relation (and splits ways where the route uses
// only part of one, as cutWays.ts describes).
import { ERROR_RELATION_CONFLICT, ERROR_RELATIONS_NOT_UPDATED, ERROR_WAY_CONFLICT } from "./codes.ts"
import { BUS_COLLECTION_SEARCH_AREA, CHANGESET_ID_PLACEHOLDER, CREATED_BY } from "./config.ts"
import { cutForUpload, cutMemberIds, joinedNodes } from "./cutWays.ts"
import { elementId, splitElementId } from "./elementId.ts"
import { ApiError, AssertionError } from "./errors.ts"
import type { Cut } from "./cutWays.ts"
import { haversineDistance, latLngKey } from "./geo.ts"
import type { LatLng } from "./geo.ts"
import { fetchMemberPlaces } from "./memberStops.ts"
import { insertNewNodes, isOnWay, travelDirection } from "./newNodes.ts"
import type { NewNode, NewStopPosition } from "./newNodes.ts"
import type { OpenStreetMap } from "./openstreetmap.ts"
import type { OsmMember } from "./osm.ts"
import { KIND_ALL_PIECES, relationKind, relationLabel, relationTags, updateMembers } from "./parentRelations.ts"
import type { Kind, Member, Piece, Problem, XmlRelation } from "./parentRelations.ts"
import type { Route } from "./route.ts"
import { bestOf, isStopRole, typedId } from "./stops.ts"
import type { Collection, Stop } from "./stops.ts"
import { applyTagChanges } from "./tags.ts"
import type { TagChanges, Tags } from "./tags.ts"
import { WAY_ROLES } from "./turnPoints.ts"
import { buildXml } from "./xml.ts"

// A member of the relation: its id ("123", or "123_1" for a piece of a way),
// type and role.
export type RelationMember = { id: string | number; type: string; role: string }

// A stop of the route, with the choice made for it in the editor (see
// calcInput.ts, ENTRY_EXIT_CHOICES).
// entryExit: the choice the page gave for the stop, passed on as it came; one
// that is not an EntryExitChoice is no choice (see stopMember)
export type RouteStop = Collection & { entryExit?: string | null }

// A route as finalizeRoute gives it, and what the engine adds to it: the
// member list, the other editor pieces of its ways, the user's tag changes
// and the stops the user added.
export type BuiltRoute = Omit<Route, "busStops"> & {
    busStops: RouteStop[]
    members?: RelationMember[]
    extraWaysToUpdate?: { id: string | number; nodes: number[] }[] | null
    tagChanges?: TagChanges
    newNodes?: NewNode[]
}

// A node the change creates, with the tags it gets and, for a stop position,
// the way it goes into.
export type CreatedNode = { id: string; wayId?: string; wayName?: string; tags: Record<string, string> }

// Elements as XML gives them (see xml.ts): attributes under "@" keys.
type XmlNd = { "@ref": number | string }
export type XmlWay = { "@id": number | string; nd?: XmlNd[]; [key: string]: unknown }
type WayWithNodes = XmlWay & { nd: XmlNd[] }
export type XmlMember = { "@type": string; "@ref": number | string; "@role": string }
export type XmlParent = XmlRelation & { "@id": number; member: XmlMember[]; [key: string]: unknown }

// The relations of split ways and their member ways, as source.queryParents
// gives them: way id -> its relations, and way id -> way.
export type Parents = { relations: Map<number, XmlParent[]>; ways: Map<number | string, XmlWay> }

// A relation of a split way that this editor does not update (see
// parentRelations.ts).
export type SplitProblem = { relation: XmlParent; tags: Tags; problem: string | null; invalid: boolean }

// members: [{ id, type, role }]
export const getRelationMembers = (relation: { members: OsmMember[] }): RelationMember[] => relation.members.map((m) => ({ id: elementId(m.ref), type: m.type, role: m.role }))

export const isRoundtrip = (route: { tags: Tags }): boolean => (route.tags["roundtrip"] ?? "no") === "yes"

// The path ends at the very point where it starts.
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
export const endsWhereItStarts = (route: { latLngs: LatLng[] }): boolean => route.latLngs.length > 0 && latLngKey(route.latLngs[0]!) === latLngKey(route.latLngs.at(-1)!)

// The path's last way is its first way, driven the same way round.
const drivesFirstWayAgain = (route: Pick<BuiltRoute, "ways">): boolean => {
    // there is a first and a last way where they are compared
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const first = route.ways[0]!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const last = route.ways.at(-1)!
    return route.ways.length > 1 && first.way.id === last.way.id && first.reversed_latLngs === last.reversed_latLngs
}

// The typed keys of the stop position and the platform of a route's stop as
// they were given to calc_route (collections): the route leaves out a stop
// position that it does not pass over, but the relation may list it.
const givenStopKeys = (collections: RouteStop[]) => (collection: RouteStop): Set<string> => {
    const best = typedId(bestOf(collection))
    const given = collections.findLast((c) => typedId(bestOf(c)) === best) ?? collection
    // TODO(ts-migration): cast to Stop[], not checked
    return new Set(([collection.stop, collection.platform, given.stop, given.platform].filter(Boolean) as Stop[]).map(typedId))
}

// The relation's stop positions and platforms, by their roles: typed keys.
const listedStops = (relationMembers: RelationMember[]): string[] => relationMembers.filter((m) => isStopRole(m.role)).map(typedId)

// Which stop of a roundtrip is listed at both ends: "first" (also at the end),
// "last" (also at the start) or null (every stop once). Only when something
// says the route starts and ends at that stop: being close together is not
// enough, as a terminus often has one stop to arrive at and another to leave
// from (https://github.com/watmildon/humPTy-osm/issues/13).
// firstWayStopIds, collections: as buildMembers takes them.
const repeatedStop = (route: BuiltRoute, relationMembers: RelationMember[], firstWayStopIds: Set<string>, collections: RouteStop[]): "first" | "last" | null => {
    const stops = route.busStops
    if (stops.length === 0) return null
    const keysOf = givenStopKeys(collections)

    // The relation already lists one stop at both ends, and the path comes
    // back to where it starts: the relation's first and last stop or platform
    // are of the same stop (a stop position and a platform of one pair count
    // as one stop), something of that stop is listed twice, there is another
    // stop between, and that stop is still at an end of the route. A relation
    // that was given its last stop at the start as well looks the same and
    // keeps it: the member list cannot say which it is.
    // A path that drives its first way again does say: it passes the first
    // stop at both ends, so there only the first stop can be listed twice.
    const again = drivesFirstWayAgain(route)
    const ends: [which: "first" | "last", collection: RouteStop][] = again
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        ? [["first", stops[0]!]]
        : [
              // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
              ["last", stops.at(-1)!],
              // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
              ["first", stops[0]!],
          ]
    const listed = listedStops(relationMembers)
    if (listed.length > 0 && (endsWhereItStarts(route) || again)) {
        for (const [which, collection] of ends) {
            const keys = keysOf(collection)
            const ofThisStop = listed.filter((k) => keys.has(k))
            if (
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                keys.has(listed[0]!) &&
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                keys.has(listed.at(-1)!) &&
                ofThisStop.length < listed.length &&
                new Set(ofThisStop).size < ofThisStop.length
            )
                return which
        }
    }

    // The path drives its first way again at the end, the same way round, so
    // it passes the stops on that way at both ends. Only when that is the
    // first stop alone: with two stops on that way it is not clear at which
    // the route starts and ends.
    if (again) {
        // by type and id: a node and a way can have the same number
        const onFirstWay = stops.filter((collection) => firstWayStopIds.has(typedId(bestOf(collection))))
        if (onFirstWay.length === 1 && onFirstWay[0] === stops[0]) return "first"
    }
    return null
}

// The role suffix of each choice a stop can be given in the editor (see
// calcInput.ts, ENTRY_EXIT_CHOICES).
const CHOICE_SUFFIXES: Record<string, string> = { entry_and_exit: "", entry_only: "_entry_only", exit_only: "_exit_only" }

// The route's members in PTv2 order: stops and platforms, then ways.
//
// A stop's role (https://github.com/watmildon/humPTy-osm/issues/26): the
// choice made for it in the editor (its collection's entryExit), for the stop
// position and the platform alike, whatever else applies. Otherwise the first
// stop is entry only and the last exit only, except on a roundtrip, and an
// existing role that begins with that is kept: so is the entry only or exit
// only of a stop in the middle, which the mapper meant. The entry only of the
// stop that was the relation's first, and the exit only of its last, belong
// to that end: they go when the stop is no longer listed there.
//
// A roundtrip gets no entry only or exit only of its own, but keeps those the
// relation has, at its ends too: nothing says they were not meant. A stop
// listed at both ends is read from the relation listing by listing: the one
// at the front has the role of the relation's first listing of it, the one
// at the end that of the last, so a terminus that is entry only where the
// route starts and exit only where it ends stays so. A choice made in the
// editor is for the stop, and so for both.
//
// Members are looked up by type and id: a node and a way can have the same
// number. The options: firstWayStopIds, the stops reached on the route's
// first way, by type and id ("node/1", as route.ts stopsOnFirstWay gives
// them), which only roundtrips look at;
// collections, the stops as they were given to calc_route.
export const buildMembers = (
    route: BuiltRoute,
    relationMembers: RelationMember[],
    { firstWayStopIds = new Set(), collections = [] }: { firstWayStopIds?: Set<string>; collections?: RouteStop[] } = {},
): RelationMember[] => {
    const existing = new Map(relationMembers.map((m) => [typedId(m), m]))
    const roundtrip = isRoundtrip(route)
    const keysOf = givenStopKeys(collections)

    // The first and the last stop of the relation as it is (one listed at
    // both ends is both): the first stop position or platform, and with it
    // the one after it when the two look like the halves of one stop that the
    // automatic role was written on, though the engine may not pair them now:
    // a stop position and a platform, in either order, both with that role,
    // and no farther apart than the engine looks for a stop's other half. The
    // same for the last. Where either is is not known: not one stop.
    const positions = new Map<string, LatLng>()
    for (const collection of collections)
        for (const element of [collection.stop, collection.platform]) if (element?.latLng) positions.set(typedId(element), element.latLng)
    const kindOf = (member: RelationMember): "stop" | "platform" => (member.role.startsWith("stop") ? "stop" : "platform")
    const listed = relationMembers.filter((m) => isStopRole(m.role))
    const endOf = (outer: RelationMember | undefined, inner: RelationMember | undefined, suffix: string): Set<string> => {
        const keys = new Set(outer ? [typedId(outer)] : [])
        if (!outer || !inner || kindOf(outer) === kindOf(inner)) return keys
        if (outer.role !== kindOf(outer) + suffix || inner.role !== kindOf(inner) + suffix) return keys
        const [a, b] = [positions.get(typedId(outer)), positions.get(typedId(inner))]
        if (a && b && haversineDistance(a, b) <= BUS_COLLECTION_SEARCH_AREA) keys.add(typedId(inner))
        return keys
    }
    const loadedFirst = endOf(listed[0], listed[1], "_entry_only")
    const loadedLast = endOf(listed.at(-1), listed.at(-2), "_exit_only")
    const hasAny = (keys: Set<string>, of: Set<string>): boolean => [...of].some((key) => keys.has(key))

    // the roles of every listing of an element as a stop position, or as a
    // platform, in the relation's order
    const listedRoles = new Map<string, string[]>()
    const listingsKey = (kind: string, element: { type: string; id: string | number }): string => `${kind} ${typedId(element)}`
    for (const member of listed) {
        const key = listingsKey(kindOf(member), member)
        listedRoles.set(key, [...(listedRoles.get(key) ?? []), member.role])
    }

    // atFront, atEnd: this listing of the stop is the first, the last of the
    // list that is being made. The one at the front reads the relation's
    // first listing of the element, any other its last.
    //
    // The entry only of the relation's first stop belongs to the front, and
    // the exit only of its last to the end: in the middle of the list both
    // go. At one end, the one of the other end goes only when it is read
    // from the same listing, which was at that other end: a stop listed at
    // both ends has a listing for each, and each keeps what it says.
    const stopMember = (
        stop: Stop,
        kind: "stop" | "platform",
        suffix: string,
        { choice, wasFirst, wasLast, atFront, atEnd }: { choice: string | null | undefined; wasFirst: boolean; wasLast: boolean; atFront: boolean; atEnd: boolean },
    ): RelationMember => {
        // TODO(ts-migration): cast to PropertyKey, not checked
        if (Object.hasOwn(CHOICE_SUFFIXES, choice as PropertyKey)) return { id: stop.id, type: stop.type, role: kind + CHOICE_SUFFIXES[choice as string] }

        let role = kind + suffix
        const roles = listedRoles.get(listingsKey(kind, stop)) ?? []
        const index = atFront ? 0 : roles.length - 1
        let old = roles[index]
        const offFront = wasFirst && !atFront && (!atEnd || index === 0)
        const offEnd = wasLast && !atEnd && (!atFront || index === roles.length - 1)
        if ((offFront && old === `${kind}_entry_only`) || (offEnd && old === `${kind}_exit_only`)) old = kind
        if (old?.startsWith(role)) role = old
        return { id: stop.id, type: stop.type, role: role }
    }

    // a roundtrip that starts and ends at one stop lists it at both ends
    const repeated = roundtrip ? repeatedStop(route, relationMembers, firstWayStopIds, collections) : null
    const order = [...route.busStops]
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (repeated === "last") order.unshift(route.busStops.at(-1)!)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (repeated === "first") order.push(route.busStops[0]!)

    // each stop's members, in the order stop position, platform
    const members = order.flatMap((collection, i) => {
        const [atFront, atEnd] = [i === 0, i === order.length - 1]
        const suffix = roundtrip ? "" : atFront ? "_entry_only" : atEnd ? "_exit_only" : ""
        const keys = keysOf(collection)
        const context = { choice: collection.entryExit, wasFirst: hasAny(keys, loadedFirst), wasLast: hasAny(keys, loadedLast), atFront, atEnd }
        const group: RelationMember[] = []
        if (collection.stop) group.push(stopMember(collection.stop, "stop", suffix, context))
        if (collection.platform) group.push(stopMember(collection.platform, "platform", suffix, context))
        return group
    })

    // the ways as they are uploaded (see cutWays.ts)
    for (const wayId of cutMemberIds(route.ways)) {
        const member = existing.get(`way/${wayId}`)
        const role = member && !WAY_ROLES.includes(member.role) ? member.role : ""
        members.push({ id: wayId, type: "way", role: role })
    }

    return members
}

// Puts the relation's hidden members (https://github.com/watmildon/humPTy-osm/issues/19)
// back into a member list that buildMembers made from the others: members
// that this editor did not load, as a stop or as a way to drive on, and so
// cannot show or change. They keep their roles, and their places: each goes
// directly after the nearest member before it in the relation that is still
// in the list, or at the very start when there is none. Several in a row
// stay in their order.
//
// "Still in the list" goes by occurrence: the second time the relation lists
// a member stands for the second time the list has it. In the list, a piece
// of a way stands for its OSM way, and pieces of one way one after the other
// are one occurrence; a hidden member that follows that way goes after the
// last of them. The same piece twice in a row is the route turning round on
// the way, out and back: there a new occurrence starts. That is all this
// depends on of how ways are cut.
// isHidden: (relation member) -> boolean.
export const keepHiddenMembers = (members: RelationMember[], relationMembers: RelationMember[], isHidden: (member: RelationMember) => boolean): RelationMember[] => {
    if (!relationMembers.some(isHidden)) return members

    // where each occurrence of a member ends in the list: "type/id#n" -> index
    const ends = new Map<string, number>()
    const counts = new Map<string, number>()
    let previous: { key: string; isPiece: boolean; occurrence: string } | null = null
    let memberBefore: RelationMember | undefined
    for (const [index, member] of members.entries()) {
        const before = memberBefore
        memberBefore = member
        const isPiece = member.type === "way" && splitElementId(member.id).extraNum !== null
        const key = member.type === "way" ? `way/${splitElementId(member.id).id}` : typedId(member)
        // the same piece again directly after itself: the route turned round
        if (isPiece && previous?.isPiece && previous.key === key && member.id !== before?.id) {
            ends.set(previous.occurrence, index)
            continue
        }
        const n: number = counts.get(key) ?? 0
        counts.set(key, n + 1)
        previous = { key, isPiece, occurrence: `${key}#${n}` }
        ends.set(previous.occurrence, index)
    }

    // the hidden members after each index (-1: at the start)
    const after = new Map<number, RelationMember[]>()
    const seen = new Map<string, number>()
    let index = -1 // where the last of the members before, not hidden, that is in the list ends
    for (const member of relationMembers) {
        const key = typedId(member)
        const n = seen.get(key) ?? 0
        seen.set(key, n + 1)
        if (!isHidden(member)) {
            const end = ends.get(`${key}#${n}`)
            if (end !== undefined) index = end
            continue
        }
        let hidden = after.get(index)
        if (!hidden) after.set(index, (hidden = []))
        hidden.push({ id: member.id, type: member.type, role: member.role })
    }

    const result = [...(after.get(-1) ?? [])]
    for (const [index, member] of members.entries()) result.push(member, ...(after.get(index) ?? []))
    return result
}

const stripMetadata = (element: Record<string, unknown>, includeChangesetId: boolean): void => {
    delete element["@timestamp"]
    delete element["@user"]
    delete element["@uid"]
    if (includeChangesetId) element["@changeset"] = CHANGESET_ID_PLACEHOLDER
    else delete element["@changeset"]
}

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const hasEndNode = (way: WayWithNodes, nodeId: number): boolean => way.nd[0]!["@ref"] === nodeId || way.nd[way.nd.length - 1]!["@ref"] === nodeId

// Updates the other relations of the split ways, as parentRelations.ts
// describes: changes the relations of `parents`. -> { relations: the changed
// ones, problems: [{ relation, tags, problem, invalid }] for those left as
// they are, which this editor does not update }
const updateRelationsAfterSplit = (
    ignoreRelationId: number | string,
    splitWays: number[],
    parents: Parents,
    piecesByWay: Cut["piecesByWay"],
    wayById: Cut["pieces"],
    uniqueIds: Map<string | number, number>,
    nativeIds: Map<number | string, number>,
): { relations: XmlParent[]; problems: SplitProblem[] } => {
    const result = new Map<number, XmlParent>()
    const problems: SplitProblem[] = []
    const kinds = new Map<number, Kind | null>() // relation id -> its kind, once it has been looked at

    // the pieces of each split way, in order, with the ids they get
    const orderedPieces = (wayId: number): string[] => {
        const numbered = piecesByWay.get(wayId)
        if (!numbered) throw new Error(`Split way ${wayId} has no pieces`)
        return [...numbered].sort((a, b) => a[0] - b[0]).map(([, id]) => id)
    }
    // the nodes of a piece of a split way
    const pieceNodes = (pieceId: string): number[] => {
        const piece = wayById.get(pieceId)
        if (!piece) throw new Error(`Piece ${pieceId} of a split way is not one of the pieces`)
        return piece.nodes
    }
    const pieceLists = new Map<number | string, Piece[]>(splitWays.map((wayId) => [wayId, orderedPieces(wayId).map((id) => ({ id: uniqueIds.get(id) ?? id, nodes: pieceNodes(id) }))]))
    const nodesOf = (wayId: number | string): number[] | null => {
        const pieceList = pieceLists.get(wayId)
        if (pieceList) return joinedNodes(pieceList)
        const way = parents.ways.get(wayId)
        return way?.nd?.length ? way.nd.map((nd) => Number(nd["@ref"])) : null
    }

    // a relation of a kind that takes one piece: all its split ways at once
    const updateOnePiece = (relation: XmlParent, kind: Kind, tags: Tags): void => {
        const members: Member[] = relation.member.map((m) => ({ type: m["@type"], ref: m["@ref"], role: m["@role"] }))
        // a problem, or the members
        const updated: Partial<Problem> & { members?: Member[] } = updateMembers(kind, tags, members, nodesOf, pieceLists)
        if (updated.problem) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            problems.push({ relation, tags, problem: updated.problem, invalid: updated.invalid! })
            return
        }
        if (updated.members === members) return
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        relation.member = updated.members!.map((m) => ({ "@type": m.type, "@ref": m.ref, "@role": m.role }))
        result.set(relation["@id"], relation)
    }

    for (const wayId of splitWays) {
        const pieces = orderedPieces(wayId)

        for (const relation of parents.relations.get(wayId) ?? []) {
            if (relation["@id"] === ignoreRelationId) continue

            if (!kinds.has(relation["@id"])) {
                const tags = relationTags(relation)
                const kind = relationKind(tags)
                kinds.set(relation["@id"], kind)
                if (kind === null) problems.push({ relation, tags, problem: null, invalid: false })
                else if (kind !== KIND_ALL_PIECES) updateOnePiece(relation, kind, tags)
            }
            if (kinds.get(relation["@id"]) !== KIND_ALL_PIECES) continue

            result.set(relation["@id"], relation)
            const members = relation.member

            // a neighbouring member, if it is a way with known nodes
            const neighbourWay = (index: number): WayWithNodes | null => {
                const entry = members[index]
                if (!entry || entry["@type"] !== "way") return null
                const way = parents.ways.get(nativeIds.get(entry["@ref"]) ?? entry["@ref"])
                // TODO(ts-migration): cast to WayWithNodes, not checked
                return way?.nd?.length ? (way as WayWithNodes) : null
            }

            for (let memberIndex = 0; memberIndex < members.length; ) {
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                const member = members[memberIndex]!
                if (!(member["@ref"] === wayId && member["@type"] === "way")) {
                    memberIndex += 1
                    continue
                }

                const role = member["@role"]
                const ordered = [...pieces]
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                let firstNode = pieceNodes(ordered[0]!)[0]!
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                let lastNode = pieceNodes(ordered[ordered.length - 1]!).at(-1)!

                const beforeWay = neighbourWay(memberIndex - 1)
                const afterWay = neighbourWay(memberIndex + 1)

                // reverse is only valid for non-circular ways, e.g. not for roundabouts
                if (firstNode !== lastNode) {
                    if (beforeWay ? hasEndNode(beforeWay, lastNode) : afterWay && hasEndNode(afterWay, firstNode)) {
                        ordered.reverse()
                        ;[firstNode, lastNode] = [lastNode, firstNode]
                    }
                }

                // replace the original way in the member list with the pieces
                members.splice(memberIndex, 1)
                const insert = (pieceId: string): void => {
                    members.splice(memberIndex, 0, { "@type": "way", "@ref": uniqueIds.get(pieceId) ?? pieceId, "@role": role })
                    memberIndex += 1
                }

                // Every piece goes in, so that the relation covers what it
                // covered before. A circular way goes round once, from where
                // ringStart says; any other way in order (reversed above to
                // fit the members around it).
                const start = firstNode === lastNode ? ringStart(ordered.map((pieceId) => pieceNodes(pieceId)), beforeWay, afterWay) : 0
                for (const pieceId of [...ordered.slice(start), ...ordered.slice(0, start)]) insert(pieceId)
            }
        }
    }

    return { relations: [...result.values()], problems }
}

// Where an all-pieces relation starts going round a closed way that it has
// between the member ways before and after it (XML ways, or null). The first
// of these that applies: start with the piece that starts where the member
// before meets the way; end with the piece that ends where the member after
// meets it; start with the piece that has the junction with the member before
// inside it; end with the piece that has the junction with the member after
// inside it; else the first piece first.
// pieceNodes: the node ids of the way's pieces, in order. -> an index into them
export const ringStart = (pieceNodes: number[][], beforeWay: WayWithNodes | null, afterWay: WayWithNodes | null): number => {
    const inside = (way: WayWithNodes) => (nodes: number[]) => nodes.slice(1, -1).some((nodeId) => hasEndNode(way, nodeId))
    // a rule's test is used only when its way is there
    const rules: [way: WayWithNodes | null, test: ((nodes: number[]) => boolean) | null, after: number][] = [
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        [beforeWay, (nodes) => hasEndNode(beforeWay!, nodes[0]!), 0],
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        [afterWay, (nodes) => hasEndNode(afterWay!, nodes.at(-1)!), 1],
        [beforeWay, beforeWay && inside(beforeWay), 0],
        [afterWay, afterWay && inside(afterWay), 1],
    ]
    for (const [way, test, after] of rules) {
        if (!way) continue
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const found = pieceNodes.findIndex(test!)
        if (found >= 0) return (found + after) % pieceNodes.length
    }
    return 0
}

// Does the route split any OSM way? Its member list says: it names the pieces.
export const splitsWays = (route: Pick<BuiltRoute, "members">): boolean => (route.members ?? []).some((member) => member.type === "way" && splitElementId(member.id).extraNum !== null)

// The other relations of the ways a route splits that would be left as they
// are, because this editor does not update them (see parentRelations.ts).
// parents: what source.queryParents gave for the sorted split way ids.
// -> [{ relation, tags, problem, invalid }]
export const splitRelationProblems = (relationId: number | string, route: BuiltRoute, parents: Parents): SplitProblem[] => {
    const { splitWays, piecesByWay, pieces } = cutForUpload(route)
    if (splitWays.size === 0) return []
    const splitWayIds = [...splitWays].sort((a, b) => a - b)
    return updateRelationsAfterSplit(relationId, splitWayIds, structuredClone(parents), piecesByWay, pieces, new Map(), new Map()).problems
}

// Builds the osmChange document for a route with members (see
// download_osm_change and upload_osm in engine.ts). forUpload: for uploading,
// with the changeset placeholder in it; otherwise for exporting, laid out to
// be read. source: Overpass or Postpass, for the relations of ways that are split.
// baseVersion: the version of the relation that the route was made from, or
// null to take the relation as it is now.
//
// The change is built on what was downloaded, and replaces what is on
// OpenStreetMap now. Where the two differ, someone else's work would be lost,
// so the change is refused: for the relation, and for each way that is split.
//
// The other relations of split ways that this editor does not update (see
// parentRelations.ts) are left out of the change; for uploading
// the change is refused instead.
//
// The ways are cut as cutWays.ts says, worked out again from the route's path:
// the member list must list the ways of the path exactly as the cut gives
// them, in order, or nothing is built.
export const buildOsmChange = async (
    relationId: number | string,
    route: BuiltRoute & { members: RelationMember[] },
    forUpload: boolean,
    source: { queryParents: (wayIds: number[]) => Promise<Parents> },
    osm: OpenStreetMap,
    baseVersion: number | string | null = null,
): Promise<string> => (await buildOsmChangeWithSummary(relationId, route, forUpload, source, osm, baseVersion)).xml

// What a change does to the relation and to the ways, in words the review can show: the relation's
// tags and members as they are on OpenStreetMap now against as the change has them.
export type ChangeSummary = {
    tags: { key: string; before: string | null; after: string | null }[]
    members: {
        added: { type: string; ref: string; role: string }[]
        removed: { type: string; ref: string; role: string }[]
        roleChanged: { type: string; ref: string; before: string; after: string }[]
        // the same changes, in the order the relation has them (see diffMembers)
        changes: MemberChange[]
        // the members both have are in another order
        reordered: boolean
    }
    // the ways cut
    splits: SplitWay[]
    // other relations that hold a way that is cut, and are changed to hold its pieces
    relations: UpdatedRelation[]
    // the stops created: a stop position in its way, a platform in none
    newNodes: CreatedNode[]
    // the stop positions that lose highway=bus_stop to the new platform beside them
    untaggedStops: { id: string; name: string }[]
}

// A way that is cut. The first piece keeps the way's id, the others are new ways (negative ids).
export type SplitWay = {
    wayId: string
    name: string
    // how many nodes the way had
    nodes: number
    // held: the ids of the editor's pieces that the piece joins, in order along the way
    pieces: { id: string; nodes: number; onRoute: boolean; held: string[] }[]
}

// Another relation changed for the split ways. changes: for each of its ways that was cut, the
// pieces it has in its place, and the role the way had. allPieces: it got every piece of each.
export type UpdatedRelation = {
    id: string
    kind: string
    name: string
    allPieces: boolean
    changes: { wayId: string; pieces: string[]; role: string }[]
}

const relationKindName = (tags: Tags): string => {
    const type = tags["type"] ?? ""
    if (type === "restriction" || type.startsWith("restriction:")) return "turn restriction"
    if (type === "public_transport") return "stop area"
    return type.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ").toLowerCase() || "relation"
}

const summarizeRelation = (before: XmlParent, after: XmlParent, pieceIds: Map<number, string[]>): UpdatedRelation => {
    const tags = relationTags(after)
    let allPieces = true
    const changes: UpdatedRelation["changes"] = []
    for (const [wayId, ids] of pieceIds) {
        const had = before.member.find((member) => member["@type"] === "way" && Number(member["@ref"]) === wayId)
        if (!had) continue
        const held = new Set(after.member.filter((member) => member["@type"] === "way").map((member) => String(member["@ref"])))
        const pieces = ids.filter((id) => held.has(id))
        // it keeps the piece with the way's id alone: this way is not changed in it
        if (pieces.length === 1 && pieces[0] === String(wayId)) continue
        if (pieces.length < ids.length) allPieces = false
        changes.push({ wayId: String(wayId), pieces, role: had["@role"] })
    }
    const name = tags["name"] || tags["ref"] || (tags["restriction"] ?? "").replaceAll("_", " ")
    return { id: String(after["@id"]), kind: relationKindName(tags), name, allPieces, changes }
}

const memberKey = (member: { type: string; ref: string }): string => `${member.type}/${member.ref}`

// One change to a member: one taken off (del), put in (add), or with its role changed (role).
export type MemberChange = {
    op: "add" | "del" | "role"
    type: string
    ref: string
    role: string
    before?: string
    after?: string
    // what the member is called, and what kind of element it is (see memberKind), as OpenStreetMap has it
    name?: string
    kind?: string
}

// What a member is, in words, from its tags: "station", "stop position", "platform", "bus stop"...
// "" when its tags do not say.
export const memberKind = (tags: Record<string, string>): string => {
    if (tags["public_transport"] === "station" || tags["railway"] === "station") return "station"
    if (tags["public_transport"] === "stop_position") return "stop position"
    if (tags["public_transport"] === "platform" || tags["railway"] === "platform" || tags["highway"] === "platform") return "platform"
    if (tags["highway"] === "bus_stop") return "bus stop"
    if (tags["railway"] === "tram_stop") return "tram stop"
    return ""
}

// The changes with the name and the kind of each member, as OpenStreetMap has it now: a member taken
// off the route may not be loaded, so its tags are read from the API.
const nameMembers = async (osm: OpenStreetMap, members: ChangeSummary["members"], created: CreatedNode[]): Promise<ChangeSummary["members"]> => {
    // a way made by the cut, or a node the user added, is not on OpenStreetMap yet
    const keys = members.changes.filter((change) => !change.ref.startsWith("-")).map(memberKey)
    if (keys.length === 0 && created.length === 0) return members
    const places = new Map<string, { tags: Record<string, string> }>(keys.length > 0 ? await fetchMemberPlaces(osm, [...new Set(keys)]) : [])
    for (const node of created) places.set(`node/${node.id}`, node)
    const changes = members.changes.map((change): MemberChange => {
        const place = places.get(memberKey(change))
        if (!place) return change
        const name = place.tags["name"] || place.tags["local_ref"] || place.tags["ref"] || ""
        return { ...change, name, kind: memberKind(place.tags) }
    })
    return { ...members, changes }
}

type ReadMember = { type: string; ref: string; role: string }

// The changes from the members before to the members after, in the order the relation has them, as a
// diff does: the members both keep are the anchors, and what is taken off and put in between two
// anchors comes out in its place, the taken off first. A member that keeps its place with another role
// is a role change at that place.
export const diffMembers = (was: ReadMember[], now: ReadMember[]): MemberChange[] => {
    const n = was.length
    const m = now.length
    // common[i][j]: the length of the longest common run of was[i..] and now[j..]
    const common: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
    for (let i = n - 1; i >= 0; i--)
        for (let j = m - 1; j >= 0; j--)
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            common[i]![j] = memberKey(was[i]!) === memberKey(now[j]!) ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!)

    const result: MemberChange[] = []
    let taken: MemberChange[] = []
    let put: MemberChange[] = []
    const flush = () => {
        result.push(...taken, ...put)
        taken = []
        put = []
    }
    let i = 0
    let j = 0
    while (i < n || j < m) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (i < n && j < m && memberKey(was[i]!) === memberKey(now[j]!)) {
            flush()
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const old = was[i]!
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const member = now[j]!
            if (old.role !== member.role)
                result.push({ op: "role", type: member.type, ref: member.ref, role: member.role, before: old.role, after: member.role })
            i++
            j++
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        } else if (j < m && (i >= n || common[i]![j + 1]! >= common[i + 1]![j]!)) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const member = now[j]!
            put.push({ op: "add", type: member.type, ref: member.ref, role: member.role })
            j++
        } else {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const member = was[i]!
            taken.push({ op: "del", type: member.type, ref: member.ref, role: member.role })
            i++
        }
    }
    flush()
    return result
}

const summarizeMembers = (before: XmlMember[], after: XmlMember[]): ChangeSummary["members"] => {
    const read = (member: XmlMember): ReadMember => ({ type: String(member["@type"]), ref: String(member["@ref"]), role: String(member["@role"] ?? "") })
    const was = before.map(read)
    const now = after.map(read)
    const changes = diffMembers(was, now)
    // by element, a member that is listed twice counts twice
    const take = (list: ReturnType<typeof read>[]): Map<string, ReturnType<typeof read>[]> => {
        const byKey = new Map<string, ReturnType<typeof read>[]>()
        for (const member of list) byKey.set(memberKey(member), [...(byKey.get(memberKey(member)) ?? []), member])
        return byKey
    }
    const wasBy = take(was)
    const nowBy = take(now)
    const added: ChangeSummary["members"]["added"] = []
    const removed: ChangeSummary["members"]["removed"] = []
    const roleChanged: ChangeSummary["members"]["roleChanged"] = []
    for (const [key, listed] of nowBy) {
        const had = wasBy.get(key) ?? []
        listed.slice(had.length).forEach((member) => added.push(member))
        listed.slice(0, had.length).forEach((member, i) => {
            const old = had[i]
            if (old && old.role !== member.role) roleChanged.push({ type: member.type, ref: member.ref, before: old.role, after: member.role })
        })
    }
    for (const [key, had] of wasBy) had.slice((nowBy.get(key) ?? []).length).forEach((member) => removed.push(member))
    // the order of what is in both
    const common = (list: ReturnType<typeof read>[], other: Map<string, ReturnType<typeof read>[]>) => list.filter((member) => other.has(memberKey(member))).map(memberKey)
    const wasOrder = common(was, nowBy)
    const nowOrder = common(now, wasBy)
    const reordered = wasOrder.length !== nowOrder.length || wasOrder.some((key, i) => key !== nowOrder[i])
    return { added, removed, roleChanged, changes, reordered }
}

export const buildOsmChangeWithSummary = async (
    relationId: number | string,
    route: BuiltRoute & { members: RelationMember[] },
    forUpload: boolean,
    source: { queryParents: (wayIds: number[]) => Promise<Parents> },
    osm: OpenStreetMap,
    baseVersion: number | string | null = null,
): Promise<{ xml: string; summary: ChangeSummary }> => {
    const { splitWays, piecesByWay, pieces, pieceOf } = cutForUpload(route)
    // The way members of the ways on the path, and any piece, must be what the
    // cut gives for the path, in that order; the relation's other ways (those
    // the editor did not load) are not compared.
    const pathWays = new Set(route.ways.map((routeWay) => splitElementId(routeWay.way.id).id))
    const named = route.members
        .filter((member) => member.type === "way" && (pathWays.has(splitElementId(member.id).id) || splitElementId(member.id).extraNum !== null))
        .map((member) => String(member.id))
    const expected = cutMemberIds(route.ways)
    if (named.length !== expected.length || named.some((id, i) => id !== expected[i]))
        throw new AssertionError(`The member list does not fit the route: its ways are ${named.join(", ")}, where the route gives ${expected.join(", ")}`)

    const uniqueIds = new Map<string | number, number>() // piece id -> the OSM id it gets: the way's own for piece 1, a new (negative) one otherwise
    const nativeIds = new Map<number | string, number>() // new (negative) id -> OSM way id
    let nextUniqueId = -1
    const give = (pieceId: string): void => {
        if (uniqueIds.has(pieceId)) return
        const parts = splitElementId(pieceId)
        if (parts.extraNum === 1) uniqueIds.set(pieceId, parts.id)
        else {
            uniqueIds.set(pieceId, nextUniqueId)
            nativeIds.set(nextUniqueId, parts.id)
            nextUniqueId -= 1
        }
    }
    // the pieces the members name first, then the others in the order of the
    // editor pieces they hold, then any left: where nothing is joined, that
    // is the numbering of the editor pieces
    for (const member of route.members) if (member.type === "way" && pieces.has(String(member.id))) give(String(member.id))
    for (const way of route.extraWaysToUpdate ?? []) {
        const pieceId = pieceOf.get(String(way.id))
        if (pieceId !== undefined) give(pieceId)
    }
    for (const pieceId of pieces.keys()) give(pieceId)

    // TODO(ts-migration): cast to number, not checked
    const relationPromise = osm.getRelationXml(relationId as number)
    relationPromise.catch(() => {}) // awaited at the end

    const change: {
        osmChange: {
            "@version": string
            "@generator": string
            create: { node: Record<string, unknown>[]; way: XmlWay[] }
            modify: { node: Record<string, unknown>[]; way: XmlWay[]; relation: Record<string, unknown>[] }
        }
    } = {
        osmChange: {
            "@version": "0.6",
            "@generator": CREATED_BY,
            // the nodes first: the ways below refer to them
            create: { node: [], way: [] },
            modify: { node: [], way: [], relation: [] },
        },
    }

    // The stops the user added that are members of the relation.
    const memberNodes = new Set(route.members.filter((member) => member.type === "node").map((member) => Number(member.id)))
    const newNodes = (route.newNodes ?? []).filter((node) => memberNodes.has(node.id))
    const newStopPositions = newNodes.filter(isOnWay)
    const newPlatforms = newNodes.filter((node) => !isOnWay(node))
    const created: CreatedNode[] = []
    const createNode = (node: NewNode, tags: Record<string, string>): void => {
        change.osmChange.create.node.push({
            "@id": node.id,
            ...(forUpload ? { "@changeset": CHANGESET_ID_PLACEHOLDER } : {}),
            // the precision OpenStreetMap stores
            "@lat": node.latLng[0].toFixed(7),
            "@lon": node.latLng[1].toFixed(7),
            tag: Object.entries(tags).map(([k, v]) => ({ "@k": k, "@v": v })),
        })
    }
    for (const node of newPlatforms) {
        created.push({ id: String(node.id), tags: node.tags })
        createNode(node, node.tags)
    }
    // Puts the new nodes of a way into its node list as it is on OpenStreetMap
    // now. place: a node list of the way or of a piece of it.
    const placeNodes = (wayData: XmlWay, nodeLists: number[][]): number[][] => {
        const wayId = Number(wayData["@id"])
        const own = newStopPositions.filter((node) => node.wayId === wayId)
        const placed = new Set<NewStopPosition>()
        const result = nodeLists.map((refs) => {
            const inserted = insertNewNodes(refs, own)
            for (const node of inserted.placed) placed.add(node)
            return inserted.refs
        })
        if (placed.size !== own.length)
            throw new ApiError(409, `Conflict: Way ${wayId} was modified on OpenStreetMap after it was downloaded.`, ERROR_WAY_CONFLICT, { type: "way", id: wayId })

        for (const node of own) {
            const direction = travelDirection(node, route.ways)
            const tags = { ...node.tags, ...(direction ? { direction } : {}) }
            // TODO(ts-migration): cast to XmlRelation, not checked
            created.push({ id: String(node.id), wayId: String(wayId), wayName: relationTags(wayData as unknown as XmlRelation)["name"] ?? "", tags })
            createNode(node, tags)
        }
        return result
    }

    const splits: SplitWay[] = []
    const relations: UpdatedRelation[] = []
    if (splitWays.size > 0) {
        // sorted: it decides the order of the result
        const splitWayIds = [...splitWays].sort((a, b) => a - b)
        const parentsPromise = source.queryParents(splitWayIds)
        parentsPromise.catch(() => {})
        const ways = await osm.getWaysXml(splitWayIds)

        // the split ways as they are on OpenStreetMap now
        for (const wayData of ways) {
            const wayId = Number(wayData["@id"])
            stripMetadata(wayData, forUpload)

            // The pieces are of the way as it was downloaded. They replace
            // its nodes, so it must still have those nodes, in that order.
            const numbered = piecesByWay.get(wayId)
            if (!numbered) throw new Error(`OpenStreetMap sent way ${wayId}, which is not split`)
            const pieceOfWay = (pieceId: string): { id: string; nodes: number[] } => {
                const piece = pieces.get(pieceId)
                if (!piece) throw new Error(`Piece ${pieceId} of way ${wayId} is not one of the pieces`)
                return piece
            }
            const downloaded = joinedNodes([...numbered].sort((a, b) => a[0] - b[0]).map(([, pieceId]) => pieceOfWay(pieceId)))
            const current = [wayData.nd ?? []].flat().map((nd: XmlNd) => Number(nd["@ref"]))
            if (current.length !== downloaded.length || current.some((nodeId, i) => nodeId !== downloaded[i]))
                throw new ApiError(409, `Conflict: Way ${wayId} was modified on OpenStreetMap after it was downloaded.`, ERROR_WAY_CONFLICT, { type: "way", id: wayId })

            const onRoute = new Set(route.members.filter((member) => member.type === "way").map((member) => String(member.id)))
            splits.push({
                wayId: String(wayId),
                // TODO(ts-migration): cast to XmlRelation, not checked
                name: relationTags(wayData as unknown as XmlRelation)["name"] ?? "",
                nodes: current.length,
                pieces: [...numbered]
                    .sort((a, b) => a[0] - b[0])
                    .map(([, pieceId]) => ({
                        id: String(uniqueIds.get(pieceId)),
                        nodes: pieceOfWay(pieceId).nodes.length,
                        onRoute: onRoute.has(pieceId),
                        held: [...pieceOf].filter(([, holder]) => holder === pieceId).map(([editorId]) => editorId),
                    })),
            })

            const entries = [...numbered]
            const nodeLists = placeNodes(wayData, entries.map(([, pieceId]) => pieceOfWay(pieceId).nodes))
            for (const [i, [extraNum, pieceId]] of entries.entries()) {
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                const newData = { ...wayData, nd: nodeLists[i]!.map((nodeId) => ({ "@ref": nodeId })) }

                if (extraNum === 1) {
                    // the first piece keeps the way's id
                    change.osmChange.modify.way.push(newData)
                } else {
                    newData["@id"] = uniqueIds.get(pieceId)
                    delete newData["@version"]
                    change.osmChange.create.way.push(newData)
                }
            }
        }

        // the other relations these ways are members of
        const parentsNow = await parentsPromise
        const parents = structuredClone(parentsNow)
        const updated = updateRelationsAfterSplit(relationId, splitWayIds, parents, piecesByWay, pieces, uniqueIds, nativeIds)
        const [firstProblem] = updated.problems
        if (forUpload && firstProblem) {
            const labels = updated.problems.map(({ relation, tags }) => relationLabel(relation, tags))
            throw new ApiError(
                409,
                `Not uploaded: the route splits ways of relations that this editor does not update (${labels.join(", ")}). Export the change and edit them in another editor.`,
                ERROR_RELATIONS_NOT_UPDATED,
                { type: "relation", id: firstProblem.relation["@id"] },
            )
        }
        const relationsNow = new Map([...parentsNow.relations.values()].flat().map((relation) => [relation["@id"], relation]))
        const pieceIds = new Map(splits.map((split) => [Number(split.wayId), split.pieces.map((piece) => piece.id)]))
        for (const parent of updated.relations) {
            const before = relationsNow.get(parent["@id"])
            if (before) relations.push(summarizeRelation(before, parent, pieceIds))
            stripMetadata(parent, forUpload)
            change.osmChange.modify.relation.push(parent)
        }
    }

    // the other ways that get a new node
    const unsplit = [...new Set(newStopPositions.map((node) => node.wayId))].filter((wayId) => !splitWays.has(wayId)).sort((a, b) => a - b)
    if (unsplit.length > 0)
        for (const wayData of await osm.getWaysXml(unsplit)) {
            stripMetadata(wayData, forUpload)
            const [refs] = placeNodes(wayData, [[wayData.nd ?? []].flat().map((nd: XmlNd) => Number(nd["@ref"]))])
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            change.osmChange.modify.way.push({ ...wayData, nd: refs!.map((nodeId) => ({ "@ref": nodeId })) })
        }

    // A stop position tagged as the bus stop hands the tag to the new platform
    // beside it, so that the stop is not mapped twice. Only a platform that this
    // change creates does that: without it the stop position stays as it is.
    const platformIds = new Set(newPlatforms.map((node) => String(node.id)))
    const tagged = route.busStops.flatMap(({ platform, stop }) =>
        platform && stop && platformIds.has(String(platform.id)) && stop.highway === "bus_stop" ? [Number(stop.id)] : [],
    )
    const untaggedStops: ChangeSummary["untaggedStops"] = []
    for (const node of tagged.length > 0 ? await osm.getNodesXml([...new Set(tagged)].sort((a, b) => a - b)) : []) {
        const tags: { "@k": string; "@v": string }[] = [node.tag ?? []].flat()
        const kept = tags.filter((tag) => !(tag["@k"] === "highway" && tag["@v"] === "bus_stop"))
        // it may have lost the tag since it was downloaded
        if (kept.length === tags.length) continue
        stripMetadata(node, forUpload)
        change.osmChange.modify.node.push({ ...node, tag: kept })
        untaggedStops.push({ id: String(node["@id"]), name: relationTags(node)["name"] ?? "" })
    }

    const relationData = await relationPromise
    const currentVersion = Number(relationData["@version"])
    if (baseVersion != null && currentVersion !== Number(baseVersion))
        throw new ApiError(
            409,
            `Conflict: Relation ${relationId} was modified on OpenStreetMap after it was loaded (version ${baseVersion}, now ${currentVersion}).`,
            ERROR_RELATION_CONFLICT,
            { type: "relation", id: Number(relationId) },
        )
    stripMetadata(relationData, forUpload)
    const membersBefore: XmlMember[] = [relationData.member ?? []].flat()
    const tagsBefore = relationTags(relationData)
    relationData.member = route.members.map((member) => ({
        "@type": member.type,
        // a piece of a way gets the id given to it above; other members keep theirs
        "@ref": member.type === "way" ? (uniqueIds.get(member.id) ?? member.id) : member.id,
        "@role": member.role,
    }))
    // the tags it has, with the user's changes; members before tags, as
    // OpenStreetMap writes them
    const tags = applyTagChanges(relationTags(relationData), route.tagChanges ?? {})
    delete relationData.tag
    relationData.tag = Object.entries(tags).map(([k, v]) => ({ "@k": k, "@v": v }))
    change.osmChange.modify.relation.push(relationData)

    const summary: ChangeSummary = {
        tags: [...new Set([...Object.keys(tagsBefore), ...Object.keys(tags)])]
            .filter((key) => tagsBefore[key] !== tags[key])
            .map((key) => ({ key, before: tagsBefore[key] ?? null, after: tags[key] ?? null })),
        members: await nameMembers(osm, summarizeMembers(membersBefore, relationData.member), created),
        splits,
        relations,
        newNodes: created,
        untaggedStops,
    }
    return { xml: buildXml(change, { pretty: !forUpload }), summary }
}
