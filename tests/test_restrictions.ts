// The other relations of a way the route splits, on the test maps
// testdata-restrictions.osm (relations this editor updates),
// testdata-restrictions-invalid.osm (ones it leaves alone and warns about) and
// testdata-roundabouts.osm (a roundabout, a closed way, split by the route),
// and testdata-roundabouts-lhd.osm (the same where traffic keeps to the left).
// See src/engine/parentRelations.ts for what is supported, and
// support/testMaps.ts for how a case is run.
//
// The maps are JOSM files: open them in JOSM to see each case, and their
// *-after.osm files to see what the engine makes of them. The expectations
// below spell out the _test_expected text of the maps.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { WARNING_RELATION_INVALID, WARNING_RELATION_NOT_UPDATED } from "../src/engine/codes.ts"
import { TEST_MAPS, afterUrl, buildAfterMap, loadMap, runCase, tagsOf } from "./support/testMaps.ts"
import type { LatLng } from "../src/engine/geo.ts"
import type { Tags } from "../src/engine/tags.ts"
import type { TestMap, XmlElement } from "./support/testMaps.ts"

// The ways of a case are named "W (Test 3)" and so on.
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const shortName = (tags: Tags) => tags["name"]!.split(" ")[0]

// Runs a case: its warnings, and the other relations in the change as
// { label: [members] }. A way that is not split is its name ("X"). A piece of
// a split way is its name and where its ends are: for a closed way (the
// roundabout R) the compass points of its first and last node seen from the
// middle ("R:w-s"); for any other the distance of its ends from the west end
// of the way, in steps of the map's grid ("W:2-4" is the piece of W from M to E).
const COMPASS = ["e", "ne", "n", "nw", "w", "sw", "s", "se"]
const relationsAfter = async (map: TestMap, testId: number | string) => {
    const { routeId, warnings, change } = await runCase(map, testId)

    const changedWays = new Map([...(change.modify.way ?? []), ...(change.create?.way ?? [])].map((way) => [Number(way["@id"]), way]))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const coords = (nodeId: number | string) => map.nodes[Number(nodeId)]!
    const pieceLabel = (piece: XmlElement) => {
        const name = tagsOf(piece)["name"]
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const original = Object.values(map.ways).find((way) => way.tags["name"] === name)! // the names are unique
        const nodes: LatLng[] = piece.nd.map((nd: XmlElement) => coords(nd["@ref"]))
        if (original.nodes[0] === original.nodes.at(-1)) {
            const ring = original.nodes.slice(1).map(coords)
            // TODO(ts-migration): cast to [number, number], not checked; a value is asserted not to be null or undefined, not checked
            const [lat0, lon0] = [0, 1].map((k) => ring.reduce((sum, c) => sum + c[k]!, 0) / ring.length) as [number, number]
            const compass = ([lat, lon]: LatLng) => COMPASS[(Math.round(Math.atan2(lat - lat0, lon - lon0) / (Math.PI / 4)) + 8) % 8]
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            return `${shortName(tagsOf(piece))}:${compass(nodes[0]!)}-${compass(nodes.at(-1)!)}`
        }
        const westLon = Math.min(...original.nodes.map((n) => coords(n)[1]))
        const xs = nodes.map(([, lon]) => Math.round((lon - westLon) / 0.0012))
        return `${shortName(tagsOf(piece))}:${Math.min(...xs)}-${Math.max(...xs)}`
    }
    const label = (member: XmlElement) => {
        if (member["@type"] === "node") return "node"
        const id = Number(member["@ref"])
        const way = changedWays.get(id)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (!way) return map.ways[id]!.tags["name"] ? shortName(map.ways[id]!.tags) : "way"
        return pieceLabel(way)
    }

    const relations: Record<string, string[]> = {}
    for (const relation of change.modify.relation) {
        if (relation["@id"] === routeId) continue
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        relations[map.relations[relation["@id"]]!.tags["_test_label"]!] = relation.member.map((m: XmlElement) => `${m["@role"] || "-"}:${label(m)}`)
    }
    return { warnings, relations }
}

// What each case should give: the members of each changed relation, by its
// _test_label. A relation that is not listed must not be in the change.
// A case: what it is, and the warning and the other relations it gives.
type Expected = { title: string; warning?: string; relations?: Record<string, string[]> }

const EAST = ["from:W:2-4", "via:node", "to:X"]
const SUPPORTED: Record<string, Expected> = {
    1: { title: "from way split, from piece is new", relations: { A: EAST } },
    2: { title: "from way split, from piece keeps the id", relations: {} },
    3: { title: "to way split", relations: { A: ["from:X", "via:node", "to:W:2-4"] } },
    4: { title: "no_u_turn from and to the split way", relations: { A: ["from:W:2-4", "via:node", "to:W:2-4"] } },
    5: { title: "restrictions at both ends of the split way", relations: { B: EAST } },
    6: { title: "from way with a junction beyond the split: one piece beyond it", relations: { A: ["from:W:1-4", "via:node", "to:X"] } },
    7: { title: "via way split", relations: { A: ["from:V", "via:W:0-2", "via:W:2-4", "to:X"] } },
    8: { title: "from way split, via is a way", relations: { A: ["from:W:2-4", "via:Z", "to:T"] } },
    9: { title: "restriction tag variants", relations: { A: EAST, B: EAST, C: ["from:W:2-4", "via:node", "to:Z"], D: EAST } },
    10: { title: "destination_sign", relations: { A: ["from:W:2-4", "intersection:node", "to:X", "sign:node"] } },
    11: { title: "connectivity", relations: { A: ["from:W:2-4", "via:node", "to:Z"] } },
    12: {
        title: "other relations still get every piece",
        relations: {
            A: ["forward:V", "forward:W:0-2", "forward:W:2-4", "forward:Z", "forward:F"],
            B: ["street:V", "street:W:0-2", "street:W:2-4"],
            C: EAST,
        },
    },
    13: { title: "restriction at the split node, without the split way", relations: {} },
    14: { title: "no_entry with two from ways", relations: { A: ["from:W:2-4", "from:X", "via:node", "to:Z"] } },
    15: { title: "no_exit with two to ways", relations: { A: ["from:W:2-4", "via:node", "to:X", "to:Z"] } },
    16: {
        title: "areas and stop areas get every piece",
        relations: {
            A: ["outer:W:0-2", "outer:W:2-4", "outer:X", "outer:R"],
            B: ["outer:W:0-2", "outer:W:2-4", "outer:X", "outer:R"],
            C: ["platform:node", "-:W:0-2", "-:W:2-4"],
        },
    },
    17: { title: "relations whose only member is the split way", relations: { A: ["street:W:0-2", "street:W:2-4"], B: ["-:W:0-2", "-:W:2-4"] } },
    18: { title: "road under a bridge", relations: { A: ["across:B", "outline:way", "under:W:0-2", "under:W:2-4"] } },
    19: { title: "split way on a viaduct with a ramp", relations: { A: ["across:W:0-2", "across:W:2-4", "across:Y"] } },
    20: { title: "tunnel with a junction inside", relations: { A: ["through:W:0-2", "through:W:2-4", "through:Y", "portal:node", "portal:node"] } },
}

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const supportedMap = loadMap(TEST_MAPS[0]!).map
for (const [testId, expected] of Object.entries(SUPPORTED)) {
    test(`supported ${testId}: ${expected.title}`, async () => {
        const { warnings, relations } = await relationsAfter(supportedMap, testId)
        assert.deepEqual(warnings, {})
        assert.deepEqual(relations, expected.relations)
    })
}

// Here the relation labelled A is broken or not supported: a warning, and it
// is left out of the change.
const INVALID = WARNING_RELATION_INVALID
const NOT_UPDATED = WARNING_RELATION_NOT_UPDATED
const UNSUPPORTED: Record<string, Expected> = {
    1: { title: "from way does not reach the via node", warning: INVALID, relations: { B: EAST } },
    2: { title: "to way does not reach the via node", warning: INVALID },
    3: { title: "no via member", warning: INVALID },
    4: { title: "no from member", warning: INVALID },
    5: { title: "two from ways, not no_entry", warning: INVALID },
    6: { title: "via mixes a node and a way", warning: INVALID },
    7: { title: "via ways do not make a line", warning: INVALID },
    8: { title: "from way does not meet the via way", warning: INVALID },
    9: { title: "unknown role", warning: INVALID },
    10: { title: "connectivity with two from ways", warning: NOT_UPDATED },
    11: { title: "destination_sign without an intersection node", warning: NOT_UPDATED },
    12: { title: "destination_sign from way away from the intersection", warning: NOT_UPDATED },
    13: { title: "destination_sign with a via way", warning: NOT_UPDATED },
    14: { title: "destination_sign with an empty role", warning: INVALID },
    15: { title: "relation type that is not updated", warning: NOT_UPDATED },
    16: { title: "relation without a type", warning: NOT_UPDATED },
    17: { title: "relation of one member, of a type that is not updated", warning: NOT_UPDATED },
    18: { title: "restriction of one member", warning: INVALID },
}

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const invalidMap = loadMap(TEST_MAPS[1]!).map
for (const [testId, expected] of Object.entries(UNSUPPORTED)) {
    test(`not updated ${testId}: ${expected.title}`, async () => {
        const { warnings, relations } = await relationsAfter(invalidMap, testId)
        assert.deepEqual(warnings, { A: expected.warning })
        assert.deepEqual(relations, expected.relations ?? {})
    })
}

test("the warnings stop the route from being finished, and uploading refuses", async () => {
    const { engine, routeId, calculated, query } = await runCase(invalidMap, 1, { change: false })
    const warning = calculated.warnings.find((w) => w.code === WARNING_RELATION_INVALID)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(warning!.severity, 1) // high
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.match(warning!.message, /restriction \d+, which is broken: the from way \d+ does not start or end at the via node/)

    await assert.rejects(
        engine.call("upload_osm", { relationId: Number(routeId), route: calculated, tags: query.tags, accessToken: "token" }),
        (error: { code: string; element: { type: string } }) => error.code === "relations_not_updated" && error.element.type === "relation",
    )
})

// A roundabout split by the route: closed ways. Here the relation labelled A
// (and B) is updated, or left out with a warning.
const ROUND = (...pieces: string[]) => pieces.map((piece) => `-:R:${piece}`)
const ROUNDABOUTS: Record<string, Expected> = {
    1: { title: "another route through the roundabout", relations: { A: ["-:V", ...ROUND("w-e", "e-w"), "-:Z"] } },
    2: { title: "roundabout drawn from another arm", relations: { A: ["-:V", ...ROUND("w-e", "e-n", "n-w"), "-:Z"] } },
    3: { title: "roundabout drawn from a node between arms", relations: { A: ["-:V", ...ROUND("w-e", "e-nw", "nw-w"), "-:Z"] } },
    4: { title: "another route enters from another arm", relations: { A: ["-:N", ...ROUND("w-e", "e-w"), "-:V"] } },
    5: { title: "another route starts on the roundabout", relations: { A: [...ROUND("e-n", "n-w", "w-e"), "-:Z"] } },
    6: { title: "another route turns around on the roundabout", relations: { A: ["-:V", ...ROUND("w-e", "e-w"), "-:V"] } },
    7: {
        title: "relations whose only member is the roundabout",
        relations: {
            A: ["outer:R:w-e", "outer:R:e-w"],
            B: ["street:R:w-e", "street:R:e-w"],
        },
    },
    8: { title: "restriction into the roundabout, which starts at the via node", warning: NOT_UPDATED },
    9: { title: "restriction into the roundabout, away from its ends", warning: INVALID },
    10: { title: "restriction via the roundabout", warning: NOT_UPDATED },
    11: { title: "destination_sign into the roundabout", warning: NOT_UPDATED },
}

// The left-hand traffic map is the same, mirrored north to south: its
// roundabouts are drawn clockwise, the routes go round them clockwise, and the
// arm N is the south arm Y.
const MIRROR: Record<string, string> = { n: "s", s: "n", ne: "se", se: "ne", nw: "sw", sw: "nw", N: "Y", Y: "N" }
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const mirrored = (label: string) => label.replace(/(?<=[-:])(ne|se|nw|sw|n|s|N|Y)(?=-|$)/g, (point) => MIRROR[point]!)

for (const [index, lhd] of [false, true].entries()) {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const map = loadMap(TEST_MAPS[2 + index]!).map
    for (const [testId, expected] of Object.entries(ROUNDABOUTS)) {
        const relations = Object.fromEntries(Object.entries(expected.relations ?? {}).map(([label, members]) => [label, lhd ? members.map(mirrored) : members]))
        test(`roundabout${lhd ? ", left-hand traffic," : ""} ${testId}: ${expected.title}`, async () => {
            const result = await relationsAfter(map, testId)
            assert.deepEqual(result.warnings, expected.warning ? { A: expected.warning } : {})
            assert.deepEqual(result.relations, relations)
        })
    }
}

for (const url of TEST_MAPS) {
    const name = url.pathname.split("/").at(-1)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    test(`${name!.replace(/\.osm$/, "-after.osm")} is what the engine makes of ${name}`, async () => {
        const stored = readFileSync(afterUrl(url), "utf8").replace(/\r\n/g, "\n")
        assert.equal(stored, await buildAfterMap(url), "out of date: run node tools/build-after-maps.mjs and review the difference")
    })
}
