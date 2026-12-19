// What happens to the other relations of a way that the route splits.
//
// The engine updates only the kinds of relation listed here, and only in the
// shapes described. Anything else is left as it is: calc_route warns about it
// (high), uploading refuses, and an exported change leaves it out, for the
// user to handle in another editor. This holds for a relation whose only
// member is the split way too: left alone, it would keep only the first piece.
//
// ALL PIECES: the way is replaced by all its pieces, in order, with its role.
//   type=route (any route=*), type=multipolygon, type=boundary, type=street,
//   type=associatedStreet, type=public_transport + public_transport=stop_area,
//   type=bridge, type=tunnel.
//   Bridges and tunnels, with any role: they are collections of the ways on,
//   under or through them (across, under, on_bridge, through, outline and so
//   on; the wiki defines none of them). A way under a bridge is often a long
//   road, a member whole: all its pieces cover just what it covered.
//
// ONE PIECE (https://github.com/watmildon/humPTy-osm/issues/12): a from or to
// way is replaced by the one piece at the junction; a via way by all its
// pieces, in order from the from way to the to way. Only valid relations:
//
//   type=restriction, or type=restriction:* (an old way of tagging)
//     Roles: from (ways), via (one node, or ways), to (ways), location_hint
//     (one node, ignored). One from way, or more for no_entry; one to way, or
//     more for no_exit. From and to ways start or end at the via node; or the
//     via ways make one line, with the from ways at one end and the to ways
//     at the other. No member way is closed: a roundabout that starts at the
//     junction is valid, but which of its pieces is meant is not clear, so it
//     is not supported. Any restriction value, under any restriction or
//     restriction:* key.
//   type=connectivity
//     The same, with exactly one from way and one to way, and no
//     location_hint. Several from ways (merging lanes) are not supported.
//   type=destination_sign
//     Roles: to (one node or way), from (nodes or ways), intersection (one
//     node), sign (nodes). The intersection node must be there, and from and
//     to ways must start or end at it (the wiki allows ways further away;
//     those are not supported). Via ways are not supported.
//
// A relation that breaks the rules of its kind is invalid: the user should
// fix it on OpenStreetMap. One that is valid but not in a supported shape is
// unsupported: the user handles it in another editor.

import type { Tags } from "./tags.ts"

// An OSM id, or for a new piece the id that its member gets: a number, or
// text as XML gives it.
type Id = number | string
// A member of a relation: [{ type, ref, role }].
export type Member = { type: string; ref: Id; role: string }
// A piece of a split way: the id its member gets, and its nodes.
export type Piece = { id: Id; nodes: number[] }
// A way's node ids, or null when they are not known.
export type NodesOf = (wayId: Id) => number[] | null
// A relation as an XML element (see xml.ts): its attributes under "@" keys.
type XmlTag = { "@k": string; "@v": string }
export type XmlRelation = { "@id": Id; tag?: XmlTag | XmlTag[] }

export type Problem = { problem: string; invalid: boolean }

const ALL_PIECES_TYPES = new Set(["route", "multipolygon", "boundary", "street", "associatedStreet", "bridge", "tunnel"])

export const KIND_ALL_PIECES = "all_pieces"
const KIND_RESTRICTION = "restriction"
const KIND_CONNECTIVITY = "connectivity"
const KIND_DESTINATION_SIGN = "destination_sign"
export type Kind = typeof KIND_ALL_PIECES | typeof KIND_RESTRICTION | typeof KIND_CONNECTIVITY | typeof KIND_DESTINATION_SIGN

export const relationTags = (relation: XmlRelation): Tags => Object.fromEntries([relation.tag ?? []].flat().map((t) => [t["@k"], t["@v"]]))

// -> one of the KIND_ names, or null for a relation that is not updated
export const relationKind = (tags: Tags): Kind | null => {
    const type = tags["type"] ?? ""
    if (ALL_PIECES_TYPES.has(type)) return KIND_ALL_PIECES
    if (type === "public_transport" && tags["public_transport"] === "stop_area") return KIND_ALL_PIECES
    if (type === "restriction" || type.startsWith("restriction:")) return KIND_RESTRICTION
    if (type === "connectivity") return KIND_CONNECTIVITY
    if (type === "destination_sign") return KIND_DESTINATION_SIGN
    return null
}

// The kinds whose every member way is needed to check them.
export const needsAllMemberWays = (tags: Tags): boolean => {
    const kind = relationKind(tags)
    return kind !== null && kind !== KIND_ALL_PIECES
}

// The restriction values of a restriction relation, under restriction and
// restriction:* keys, conditional ones included.
const restrictionValues = (tags: Tags): Set<string> => {
    const values = new Set<string>()
    for (const [key, value] of Object.entries(tags)) {
        if (key !== "restriction" && !key.startsWith("restriction:")) continue
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (key.endsWith(":conditional")) for (const m of value.matchAll(/(?:^|;)\s*([a-z_]+)\s*@/g)) values.add(m[1]!)
        else for (const part of value.split(";")) values.add(part.trim())
    }
    return values
}

const invalid = (problem: string): Problem => ({ problem, invalid: true })
const unsupported = (problem: string): Problem => ({ problem, invalid: false })

// a way has nodes
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const ends = (nodes: number[]): [number, number] => [nodes[0]!, nodes.at(-1)!]
const hasEnd = (nodes: number[], nodeId: Id | null | undefined): boolean => nodes[0] === nodeId || nodes.at(-1) === nodeId
const isClosed = (nodes: number[]): boolean => nodes.length > 1 && nodes[0] === nodes.at(-1)

const describe = (member: Member): string => `${member.type} ${member.ref}`

// One way of a line: the way, and the nodes where the line enters and leaves it.
type LineEntry = { ref: Id; entry: number; exit: number }

// Puts via ways in a line. -> { line: [{ ref, entry, exit }], first, last } or
// null. The nodes of every way are known.
const lineOfWays = (refs: Id[], nodesOf: NodesOf): { line: LineEntry[]; first: number; last: number } | null => {
    const count = new Map<number, number>()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    for (const ref of refs) for (const node of ends(nodesOf(ref)!)) count.set(node, (count.get(node) ?? 0) + 1)
    if ([...count.values()].some((c) => c > 2)) return null
    const loose = [...count].filter(([, c]) => c === 1).map(([node]) => node)
    if (loose.length !== 2) return null

    const remaining = new Set(refs.map((_, i) => i))
    const line: LineEntry[] = []
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    let at = loose[0]!
    while (remaining.size > 0) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const i = [...remaining].find((k) => hasEnd(nodesOf(refs[k]!)!, at))
        if (i === undefined) return null
        remaining.delete(i)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const nodes = nodesOf(refs[i]!)!
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const exit = nodes[0] === at ? nodes.at(-1)! : nodes[0]!
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        line.push({ ref: refs[i]!, entry: at, exit })
        at = exit
    }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    return { line, first: loose[0]!, last: at }
}

// Checks a relation of a ONE PIECE kind.
// members: [{ type, ref, role }]; nodesOf(wayId): its node ids, or null when unknown.
// -> { problem, invalid } or { junction }, where junction says where each
// from and to way meets the rest: { node } for a via or intersection node, or
// { fromEnd, toEnd, line } for via ways. Once the first check below has
// passed, the nodes of every member way are known.
type Junction = { node?: Id; fromEnd?: number | null | undefined; toEnd?: number | null | undefined; line?: LineEntry[] }

const checkRelation = (kind: Kind, tags: Tags, members: Member[], nodesOf: NodesOf): Problem | { junction: Junction; problem?: undefined } => {
    const byRole = new Map<string, Member[]>()
    for (const member of members) {
        if (!byRole.has(member.role)) byRole.set(member.role, [])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        byRole.get(member.role)!.push(member)
    }
    const role = (name: string) => byRole.get(name) ?? []

    for (const member of members) {
        if (member.type === "way" && nodesOf(member.ref) === null) return unsupported(`the nodes of way ${member.ref} are not known`)
    }

    if (kind === KIND_DESTINATION_SIGN) {
        const allowed: Record<string, string[]> = { to: ["node", "way"], from: ["node", "way"], intersection: ["node"], sign: ["node"] }
        for (const member of members) {
            if (member.role === "via") return unsupported("via ways in a destination sign are not supported")
            if (!(member.role in allowed)) return invalid(`${describe(member)} has the role "${member.role}"`)
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if (!allowed[member.role]!.includes(member.type)) return invalid(`${describe(member)} cannot have the role "${member.role}"`)
        }
        if (role("to").length !== 1) return invalid(`it has ${role("to").length} "to" members, not one`)
        if (role("intersection").length > 1) return invalid("it has more than one intersection node")
        if (role("intersection").length === 0) {
            if (role("from").length === 0) return invalid("it has neither an intersection node nor a from member")
            return unsupported("it has no intersection node")
        }
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const node = role("intersection")[0]!.ref
        for (const member of [...role("from"), ...role("to")]) {
            if (member.type !== "way") continue
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const nodes = nodesOf(member.ref)!
            if (isClosed(nodes)) return unsupported(`the ${member.role} way ${member.ref} is closed`)
            if (!hasEnd(nodes, node)) return unsupported(`the ${member.role} way ${member.ref} does not start or end at the intersection node`)
        }
        return { junction: { node } }
    }

    // restriction and connectivity
    const restriction = kind === KIND_RESTRICTION
    const values = restriction ? restrictionValues(tags) : new Set<string>()
    const allowed: Record<string, string[]> = { from: ["way"], via: ["node", "way"], to: ["way"], ...(restriction ? { location_hint: ["node"] } : {}) }
    for (const member of members) {
        if (!(member.role in allowed)) return invalid(`${describe(member)} has the role "${member.role}"`)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (!allowed[member.role]!.includes(member.type)) return invalid(`${describe(member)} cannot have the role "${member.role}"`)
    }

    const from = role("from")
    const to = role("to")
    const via = role("via")
    if (from.length === 0) return invalid('it has no "from" way')
    if (to.length === 0) return invalid('it has no "to" way')
    if (from.length > 1) {
        if (!restriction) return unsupported('more than one "from" way is not supported')
        if (!values.has("no_entry")) return invalid('it has more than one "from" way, and is not no_entry')
    }
    if (to.length > 1) {
        if (!restriction) return unsupported('more than one "to" way is not supported')
        if (!values.has("no_exit")) return invalid('it has more than one "to" way, and is not no_exit')
    }
    if (restriction && role("location_hint").length > 1) return invalid("it has more than one location_hint")
    if (via.length === 0) return invalid('it has no "via" member')
    const viaNodes = via.filter((m) => m.type === "node")
    if (viaNodes.length > 0 && viaNodes.length < via.length) return invalid('it mixes nodes and ways as "via"')
    if (viaNodes.length > 1) return invalid('it has more than one "via" node')

    // A closed way (a roundabout) that starts at the junction is valid, but
    // which of its pieces is meant is not clear: not supported.
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const closedMember = (members: Member[]) => members.find((member) => isClosed(nodesOf(member.ref)!))
    const closedProblem = (member: Member) => unsupported(`the ${member.role} way ${member.ref} is closed (a roundabout?): it should be split at the junction`)

    if (viaNodes.length === 1) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const node = viaNodes[0]!.ref
        for (const member of [...from, ...to]) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if (!hasEnd(nodesOf(member.ref)!, node)) return invalid(`the ${member.role} way ${member.ref} does not start or end at the via node`)
        }
        const closed = closedMember([...from, ...to])
        if (closed) return closedProblem(closed)
        return { junction: { node } }
    }

    const closedVia = closedMember(via)
    if (closedVia) return closedProblem(closedVia)
    const found = lineOfWays(
        via.map((m) => m.ref),
        nodesOf,
    )
    if (found === null) return invalid("the via ways do not make one line")

    // which end of the line do the from ways meet, and which the to ways?
    const endOf = (member: Member): number | null => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const nodes = nodesOf(member.ref)!
        const atFirst = hasEnd(nodes, found.first)
        const atLast = hasEnd(nodes, found.last)
        return atFirst === atLast ? null : atFirst ? found.first : found.last
    }
    const fromEnds = new Set(from.map(endOf))
    const toEnds = new Set(to.map(endOf))
    if (fromEnds.has(null) || fromEnds.size !== 1) return invalid('the "from" way does not meet one end of the via ways')
    if (toEnds.has(null) || toEnds.size !== 1) return invalid('the "to" way does not meet one end of the via ways')
    const fromEnd = [...fromEnds][0]
    const toEnd = [...toEnds][0]
    if (fromEnd === toEnd) return invalid('the "from" and "to" ways meet the same end of the via ways')
    const closed = closedMember([...from, ...to])
    if (closed) return closedProblem(closed)

    // the line, going from the from ways to the to ways
    const line =
        fromEnd === found.first ? found.line : found.line.toReversed().map(({ ref, entry, exit }) => ({ ref, entry: exit, exit: entry }))
    return { junction: { fromEnd, toEnd, line } }
}

// The new member list of a ONE PIECE relation whose ways are split.
// pieces: Map of OSM way id -> its pieces in order, [{ id, nodes }], where id is
// what the member gets.
// -> { members } (the same array when nothing changes) or { problem, invalid }
// Every way in pieces is a member way.
export const updateMembers = (kind: Kind, tags: Tags, members: Member[], nodesOf: NodesOf, pieces: Map<Id, Piece[]>): Problem | { members: Member[] } => {
    const checked = checkRelation(kind, tags, members, nodesOf)
    if (checked.problem) return checked
    // a problem is never empty text
    // TODO(ts-migration): cast to { junction: Junction }, not checked
    const { junction } = checked as { junction: Junction }

    // the one piece of a way that starts or ends at the node
    const pieceAt = (wayId: Id, node: Id | null | undefined): Piece | null => {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const found = pieces.get(wayId)!.filter((piece) => hasEnd(piece.nodes, node))
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        return found.length === 1 ? found[0]! : null
    }

    const result: Member[] = []
    let changed = false
    for (const member of members) {
        if (member.type !== "way" || !pieces.has(member.ref)) {
            result.push(member)
            continue
        }
        changed = true
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const wayPieces = pieces.get(member.ref)!

        if (member.role === "via") {
            // all pieces, in the direction of travel: a via way is on the line
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const step = junction.line!.find((entry) => entry.ref === member.ref)!
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const ordered = wayPieces[0]!.nodes[0] === step.entry ? wayPieces : wayPieces.toReversed()
            for (const piece of ordered) result.push({ ...member, ref: piece.id })
            continue
        }

        const node = junction.node ?? (member.role === "from" ? junction.fromEnd : junction.toEnd)
        const piece = pieceAt(member.ref, node)
        if (piece === null) return unsupported(`no single piece of way ${member.ref} meets the junction`)
        result.push({ ...member, ref: piece.id })
    }

    if (!changed) return { members }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const same = result.length === members.length && result.every((m, i) => m.ref === members[i]!.ref && m.role === members[i]!.role && m.type === members[i]!.type)
    return { members: same ? members : result }
}

// A short name of a relation for messages: "restriction 123".
export const relationLabel = (relation: XmlRelation, tags: Tags = relationTags(relation)): string => `${tags["type"] || "relation"} ${relation["@id"]}`
