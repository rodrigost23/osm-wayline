// The test maps tests/testdata-*.osm (see docs/TESTING.md): loading one into a
// made-up world, running a case through the engine, and writing the map as it
// is after the engine has run every case (the *-after.osm files).
//
// Each case is a bus route (tagged _test_id), edited as its _test_edit says.
// In the restriction maps it is V + W, and running it shortens the route to
// end at the node of W tagged _test_split, which splits W there. Where there
// is no such node (the roundabout map), running it deselects the pieces the
// route does not use, which splits the ways it uses only part of.
import { readFileSync } from "node:fs"
import { WARNING_RELATION_INVALID, WARNING_RELATION_NOT_UPDATED } from "../../src/engine/codes.ts"
import { createEngine } from "../../src/engine/engine.ts"
import type { Engine, MethodModel, MethodResult } from "../../src/engine/engine.ts"
import type { Tags } from "../../src/engine/tags.ts"
import { parseXml } from "../../src/engine/xml.ts"
import { calcInput } from "./calcInput.ts"
import { makeWorld } from "./world.ts"
import type { WorldMap } from "./world.ts"

// A test map's world, with every part there.
export type TestMap = Required<WorldMap>
type Relation = WorldMap["relations"][string]
// An element of the .osm file, as parseXml gives it.
export type XmlElement = any
type XmlTag = { "@k": string; "@v": string }
// A map as writeOsm writes it.
type OsmOut = {
    node: { id: string; lat: string; lon: string; tags: [string, string][] }[]
    way: { id: string; nodes: string[]; tags: [string, string][] }[]
    relation: { id: string; members: [string, string, string][]; tags: [string, string][] }[]
}

// JOSM's new objects have negative ids, and so do the ways a change creates:
// in the world, the map's objects get positive ones.
const OFFSET = 1000000
const positive = (id: number | string): number => OFFSET - Number(id)
const fromPositive = (id: number | string): string => String(OFFSET - Number(id))

const FORCE_LIST = ["node", "way", "relation", "member", "tag", "nd"]
const tagList = (element: XmlElement): XmlTag[] => [element.tag ?? []].flat()
export const tagsOf = (element: XmlElement): Tags => Object.fromEntries(tagList(element).map((t) => [t["@k"], t["@v"]]))

// url: of the .osm file. -> { osm: the file as parsed, map: the world's definition }
export const loadMap = (url: URL): { osm: XmlElement; map: TestMap } => {
    const osm = parseXml(readFileSync(url, "utf8"), { forceList: FORCE_LIST }).osm
    const map: TestMap = { nodes: {}, nodeTags: {}, ways: {}, relations: {} }
    for (const node of osm.node ?? []) {
        const id = positive(node["@id"])
        map.nodes[id] = [Number(node["@lat"]), Number(node["@lon"])]
        const tags = tagsOf(node)
        if (Object.keys(tags).length > 0) map.nodeTags[id] = tags
    }
    for (const way of osm.way ?? []) map.ways[positive(way["@id"])] = { nodes: way.nd.map((nd: XmlElement) => positive(nd["@ref"])), tags: tagsOf(way) }
    for (const relation of osm.relation ?? [])
        map.relations[positive(relation["@id"])] = {
            tags: tagsOf(relation),
            members: (relation.member ?? []).map((m: XmlElement): [string, number, string] => [m["@type"], positive(m["@ref"]), m["@role"]]),
        }
    return { osm, map }
}

// The route of a case: the other relations of a case (other routes too) have
// a _test_label.
const isCaseRoute = (relation: Relation) => relation.tags["type"] === "route" && relation.tags["_test_id"] && !relation.tags["_test_label"]

// The test ids of the cases of a map, in order.
export const caseIds = (map: WorldMap): number[] =>
    Object.values(map.relations)
        .filter(isCaseRoute)
        .map((r) => Number(r.tags["_test_id"]))
        .sort((a, b) => a - b)

// What running a case changes: { deselect, stopWay } for calcInput.
const editOf = async (
    engine: Engine,
    map: TestMap,
    routeId: string,
    route: Relation,
    query: MethodResult<"query">,
): Promise<{ deselect: Set<string>; stopWay?: string }> => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const wId = route.members.find(([type, ref]) => type === "way" && map.ways[ref]!.tags["name"]?.startsWith("W "))?.[1]
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const splitNode = wId && map.ways[wId]!.nodes.find((n) => map.nodeTags[n]?.["_test_split"])
    if (!splitNode) {
        // the pieces the route does not use
        const found = await engine.call("calc_route", calcInput(Number(routeId), query))
        const used = new Set(found.ways.map((routeWay) => routeWay.way.id))
        return { deselect: new Set(Object.values(query.ways).filter((way) => way.member && !used.has(way.id)).map((way) => way.id)) }
    }
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const splitLon = map.nodes[splitNode]![1]
    const pieces = Object.values(query.ways).filter((way) => way.id.split("_")[0] === String(wId))
    const kept = pieces.filter((piece) => piece.latLngs.every(([, lon]) => lon <= splitLon + 1e-9))
    const stopWay = kept.find((piece) => piece.latLngs.some(([, lon]) => Math.abs(lon - splitLon) < 1e-9))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    return { deselect: new Set(pieces.filter((piece) => !kept.includes(piece)).map((piece) => piece.id)), stopWay: stopWay!.id }
}

// Runs a case. -> { routeId, engine, query, calculated, warnings: { label: code }, change }
// change is null with { change: false }, which stops before building it.
export const runCase = async (map: TestMap, testId: number | string, { change: buildChange = true }: { change?: boolean } = {}) => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [routeId, route] = Object.entries(map.relations).find(([, r]) => isCaseRoute(r) && r.tags["_test_id"] === String(testId))!
    const world = makeWorld(map)
    const engine = createEngine({ transport: world.transport })
    const query = await engine.call("query", { relationId: Number(routeId) })

    const calculated = await engine.call("calc_route", calcInput(Number(routeId), query, await editOf(engine, map, routeId, route, query)))
    const checked = await engine.call("check_split_relations", { relationId: Number(routeId), route: calculated })
    calculated.warnings.push(...checked.warnings)
    const warnings: Record<string, string> = {}
    for (const warning of calculated.warnings) {
        if (warning.code !== WARNING_RELATION_INVALID && warning.code !== WARNING_RELATION_NOT_UPDATED) continue
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        warnings[map.relations[warning.extra[0]!]!.tags["_test_label"]!] = warning.code
    }

    // the osmChange as parsed
    let change: XmlElement | null = null
    if (buildChange) {
        // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
        const osc = await engine.call("download_osm_change", { relationId: Number(routeId), route: calculated, tags: query.tags } as MethodModel<"download_osm_change">)
        change = parseXml(osc, { forceList: ["way", "relation", "member", "nd", "tag"] }).osmChange
    }
    return { routeId, engine, query, calculated, warnings, change }
}

const esc = (s: unknown): string => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&apos;").replace(/"/g, "&quot;")

// Writes a map in the format of JOSM, as the test maps are written.
const writeOsm = (osm: OsmOut, generator: string): string => {
    const tagXml = (tags: [string, string][]): string => tags.map(([k, v]) => `    <tag k='${esc(k)}' v='${esc(v)}' />\n`).join("")
    let xml = `<?xml version='1.0' encoding='UTF-8'?>\n<osm version='0.6' upload='never' generator='${esc(generator)}'>\n`
    for (const node of osm.node) {
        const attrs = `id='${node.id}' lat='${node.lat}' lon='${node.lon}'`
        xml += node.tags.length > 0 ? `  <node ${attrs}>\n${tagXml(node.tags)}  </node>\n` : `  <node ${attrs} />\n`
    }
    for (const way of osm.way) xml += `  <way id='${way.id}'>\n${way.nodes.map((n) => `    <nd ref='${n}' />\n`).join("")}${tagXml(way.tags)}  </way>\n`
    for (const relation of osm.relation)
        xml += `  <relation id='${relation.id}'>\n${relation.members.map(([t, r, role]) => `    <member type='${t}' ref='${r}' role='${esc(role)}' />\n`).join("")}${tagXml(relation.tags)}  </relation>\n`
    return `${xml}</osm>\n`
}

// The map after every case has been run, each on the map as it was, and its
// change applied: the .osm text. Ways the change creates get new negative ids
// after the map's own, and go after the way they were split from. Changed
// objects are tagged _test_change=modified or created, and each route with
// warnings about other relations _test_warnings (e.g. "A relation_invalid").
export const buildAfterMap = async (url: URL): Promise<string> => {
    const { osm, map } = loadMap(url)
    const tags = (element: XmlElement) => tagList(element).map((t): [string, string] => [t["@k"], t["@v"]])
    const after: OsmOut = {
        node: osm.node.map((n: XmlElement) => ({ id: n["@id"], lat: n["@lat"], lon: n["@lon"], tags: tags(n) })),
        way: osm.way.map((w: XmlElement) => ({ id: w["@id"], nodes: w.nd.map((nd: XmlElement) => nd["@ref"]), tags: tags(w) })),
        relation: osm.relation.map((r: XmlElement) => ({ id: r["@id"], members: (r.member ?? []).map((m: XmlElement) => [m["@type"], m["@ref"], m["@role"]]), tags: tags(r) })),
    }
    const wayById = new Map(after.way.map((w) => [w.id, w]))
    const relationById = new Map(after.relation.map((r) => [r.id, r]))
    let nextId = Math.min(...[...after.node, ...after.way, ...after.relation].map((e) => Number(e.id))) - 1
    const mark = (element: { tags: [string, string][] }, value: string): void => {
        element.tags = element.tags.filter(([k]) => k !== "_test_change")
        element.tags.push(["_test_change", value])
    }

    for (const testId of caseIds(map)) {
        const { routeId, warnings, change } = await runCase(map, testId)

        // the ids of the ways the change creates, in the file
        const createdIds = new Map()
        for (const way of change.create?.way ?? []) createdIds.set(way["@id"], String(nextId--))
        const fileId = (id: number | string) => createdIds.get(String(id)) ?? fromPositive(id)

        for (const way of change.modify.way ?? []) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const target = wayById.get(fromPositive(way["@id"]))!
            target.nodes = way.nd.map((nd: XmlElement) => fromPositive(nd["@ref"]))
            mark(target, "modified")
        }
        for (const way of change.create?.way ?? []) {
            const nodes = way.nd.map((nd: XmlElement) => fromPositive(nd["@ref"]))
            // after the modified way it was split from: the one with its tags and a shared end
            const created = { id: createdIds.get(way["@id"]), nodes, tags: tags(way) }
            mark(created, "created")
            // after the way it was split from (the names are unique in a case), and its other pieces
            const name = tagsOf(way)["name"]
            let at = after.way.findIndex((w) => w.tags.some(([k, v]) => k === "name" && v === name)) + 1
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            while (at < after.way.length && after.way[at]!.tags.some(([k, v]) => k === "_test_change" && v === "created")) at += 1
            after.way.splice(at, 0, created)
            wayById.set(created.id, created)
        }
        for (const relation of change.modify.relation ?? []) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const target = relationById.get(fromPositive(relation["@id"]))!
            target.members = relation.member.map((m: XmlElement) => [m["@type"], fileId(m["@ref"]), m["@role"]])
            mark(target, "modified")
        }
        const labels = Object.entries(warnings).map(([label, code]) => `${label} ${code}`)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (labels.length > 0) relationById.get(fromPositive(routeId))!.tags.push(["_test_warnings", labels.join("; ")])
    }

    return writeOsm(after, `${osm["@generator"]}, after the engine`)
}

// The *-after.osm file of a test map.
export const afterUrl = (url: URL): URL => new URL(url.href.replace(/\.osm$/, "-after.osm"))

export const TEST_MAPS = ["testdata-restrictions.osm", "testdata-restrictions-invalid.osm", "testdata-roundabouts.osm", "testdata-roundabouts-lhd.osm"].map((name) => new URL(`../${name}`, import.meta.url))
