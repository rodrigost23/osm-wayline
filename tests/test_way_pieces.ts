// Unit tests for src/core/wayPieces.ts: carrying the user's way selection over
// when the pieces of a way are cut differently (after more map is downloaded,
// or when a draft is restored on newer data).
//
//   node tests/test_way_pieces.ts

import assert from "node:assert/strict"
import { test } from "node:test"
import { carryOverMembership, endpointPositions, findPiece, nearerEnd, nodeLatLng, piecesForDraft, piecesFromDraft } from "../src/core/wayPieces.ts"
import { joinedLines } from "../src/engine/geo.ts"
import type { LatLng, WayPiece, Ways } from "../src/core/wayPieces.ts"

// nodes 1..20 in a north-south line, 0.001° (about 111 m) apart
const latLngOf = (node: number): LatLng => [47.6 + node * 0.001, -122.4]

// a test piece has only what these functions read: no connections or midpoint
// TODO(ts-migration): cast to WayPiece, not checked
const piece = (id: string, nodes: number[], member = false) => ({ id, nodes, latLngs: nodes.map(latLngOf), member }) as WayPiece

const loaded = (...pieces: WayPiece[]): Ways => Object.fromEntries(pieces.map((p) => [p.id, p]))

const membership = (ways: Ways) => Object.fromEntries(Object.values(ways).map((w) => [w.id, w.member]))

test("pieces selected before a download keep their selection when the way is cut into more pieces", () => {
    // the bug: 3 pieces with the middle one selected, then re-cut into 5
    const before = [piece("100_1_3", [1, 2, 3]), piece("100_2_3", [3, 4, 5, 6], true), piece("100_3_3", [6, 7])]
    const after = loaded(
        piece("100_1_5", [1, 2]),
        piece("100_2_5", [2, 3]),
        piece("100_3_5", [3, 4]),
        piece("100_4_5", [4, 5, 6]),
        piece("100_5_5", [6, 7]),
    )

    carryOverMembership(before, after)

    assert.deepEqual(membership(after), {
        "100_1_5": false,
        "100_2_5": false,
        "100_3_5": true,
        "100_4_5": true,
        "100_5_5": false,
    })
})

test("the last piece of a way no longer decides for all of its pieces", () => {
    // the old fallback took the membership of whichever piece came last
    const before = [piece("100_1_2", [1, 2, 3], true), piece("100_2_2", [3, 4])]
    const after = loaded(piece("100_1_3", [1, 2]), piece("100_2_3", [2, 3]), piece("100_3_3", [3, 4]))

    carryOverMembership(before, after)

    assert.deepEqual(membership(after), { "100_1_3": true, "100_2_3": true, "100_3_3": false })
})

test("a way that was not cut before keeps its selection on all of its new pieces", () => {
    const before = [piece("100", [1, 2, 3, 4], true)]
    const after = loaded(piece("100_1_2", [1, 2, 3]), piece("100_2_2", [3, 4]))

    carryOverMembership(before, after)

    assert.deepEqual(membership(after), { "100_1_2": true, "100_2_2": true })
})

test("a piece covering selected and unselected pieces follows the larger part", () => {
    // fewer cuts, as when a draft is restored after a joining road was deleted
    const before = [piece("100_1_2", [1, 2, 3, 4], true), piece("100_2_2", [4, 5])]
    const mostlySelected = loaded(piece("100", [1, 2, 3, 4, 5]))
    carryOverMembership(before, mostlySelected)
    assert.partialDeepStrictEqual(mostlySelected["100"], { member: true })

    const before2 = [piece("100_1_2", [1, 2], true), piece("100_2_2", [2, 3, 4, 5])]
    const mostlyNot = loaded(piece("100", [1, 2, 3, 4, 5]))
    carryOverMembership(before2, mostlyNot)
    assert.partialDeepStrictEqual(mostlyNot["100"], { member: false })
})

test("newly downloaded ways are not selected", () => {
    const before = [piece("100", [1, 2], true)]
    const after = loaded(piece("100", [1, 2]), piece("200", [2, 9]))

    carryOverMembership(before, after)

    assert.deepEqual(membership(after), { 100: true, 200: false })
})

test("different OSM ways over the same nodes are kept apart", () => {
    const before = [piece("300", [1, 2], true), piece("400", [1, 2])]
    const after = loaded(piece("300", [1, 2]), piece("400", [2, 1]))

    carryOverMembership(before, after)

    assert.deepEqual(membership(after), { 300: true, 400: false })
})

test("without nodes (drafts saved before they were kept), membership is matched by ID", () => {
    const before = [
        { id: "100_1_2", member: true },
        { id: "100_2_2", member: false },
    ]
    const after = loaded(piece("100_1_2", [1, 2]), piece("100_2_2", [2, 3]), piece("100_1_3", [5, 6]))

    carryOverMembership(before, after)

    assert.deepEqual(membership(after), { "100_1_2": true, "100_2_2": false, "100_1_3": false })
})

test("an endpoint moves to the new piece covering most of it", () => {
    const start = piece("100_3_3", [6, 7, 8, 9])
    const ways = loaded(piece("100_3_4", [6, 7]), piece("100_4_4", [7, 8, 9]), piece("200", [6, 7]))

    assert.partialDeepStrictEqual(findPiece(start, ways), { id: "100_4_4" })
})

test("an endpoint without nodes is found by ID, or not at all", () => {
    const ways = loaded(piece("100_1_2", [1, 2]))

    assert.partialDeepStrictEqual(findPiece({ id: "100_1_2" }, ways), { id: "100_1_2" })
    assert.equal(findPiece({ id: "100_2_2" }, ways), null)
    assert.equal(findPiece(piece("500", [15, 16]), ways), null)
})

test("a draft keeps nodes only for the ways in use, and restores onto re-cut pieces", () => {
    const ways = loaded(
        piece("100_1_2", [1, 2, 3], true),
        piece("100_2_2", [3, 4]),
        piece("200", [4, 10]),
        piece("300_1_2", [11, 12]),
        piece("300_2_2", [12, 13]),
    )

    const saved = piecesForDraft(ways, ["300_2_2", null])

    assert.deepEqual(saved.ways, { "100_1_2": true, "100_2_2": false, 200: false, "300_1_2": false, "300_2_2": false })
    assert.deepEqual(Object.keys(saved.nodes).sort(), ["100_1_2", "100_2_2", "300_1_2", "300_2_2"])

    // the draft, after a round trip through JSON, onto data cut differently
    const draft = JSON.parse(JSON.stringify(saved))
    const restored = loaded(
        piece("100_1_3", [1, 2]),
        piece("100_2_3", [2, 3]),
        piece("100_3_3", [3, 4]),
        piece("200", [4, 10]),
    )
    carryOverMembership(piecesFromDraft(draft), restored)

    assert.deepEqual(membership(restored), { "100_1_3": true, "100_2_3": true, "100_3_3": false, 200: false })
})

test("a node is found on the loaded pieces, and a piece's nearer end from a position", () => {
    const ways = loaded(piece("100_1_2", [1, 2, 3]), piece("100_2_2", [3, 4, 9]))
    assert.deepEqual(nodeLatLng(ways, 2), latLngOf(2))
    assert.deepEqual(nodeLatLng(ways, 9), latLngOf(9))
    assert.equal(nodeLatLng(ways, 5), null)
    assert.equal(nodeLatLng(null, 1), null)

    // nodes 3, 4 and 9: a position at node 5 is nearer to its start
    const way = ways["100_2_2"]
    assert.ok(way, "way 100 has a second piece")
    assert.deepEqual(nearerEnd(way, latLngOf(5)), { node: 3, latLng: latLngOf(3) })
    assert.deepEqual(nearerEnd(way, latLngOf(7)), { node: 9, latLng: latLngOf(9) })
    assert.deepEqual(nearerEnd(way, latLngOf(3)), { node: 3, latLng: latLngOf(3) })
})

test("the start and end pins are where the route begins and ends, else at the edge of their ways", () => {
    // a long last way, as on a tram route (https://github.com/watmildon/humPTy-osm/issues/79)
    const startWay: WayPiece = { ...piece("100", [1, 2]), midpoint: [1, 1] }
    const stopWay: WayPiece = { ...piece("200_2_2", [2, 3, 4, 5, 6, 7, 8, 9]), midpoint: [5, 5] }
    const route = { ways: [{ way: startWay }, { way: stopWay }], latLngs: [2, 1, 3, 4, 5, 6, 7, 8, 9].map(latLngOf) }

    assert.deepEqual(endpointPositions(startWay, stopWay, route), { start: latLngOf(2), stop: latLngOf(9) })

    // no route yet, or none could be calculated
    assert.deepEqual(endpointPositions(startWay, stopWay, null), { start: latLngOf(1), stop: latLngOf(9) })

    // the route shown was calculated before the end was moved
    const movedStop: WayPiece = { ...piece("300", [9, 10]), midpoint: [9, 9] }
    assert.deepEqual(endpointPositions(startWay, movedStop, route), { start: latLngOf(2), stop: latLngOf(10) })

    // no relation open
    assert.deepEqual(endpointPositions(null, null, null), { start: null, stop: null })
})

test("lines that meet at their ends are joined into one, whichever way each runs", () => {
    const line = (...nodes: number[]): LatLng[] => nodes.map(latLngOf)
    // the second runs against the first, and the fourth joins the third to them
    assert.deepEqual(joinedLines([line(1, 2), line(3, 2), line(4, 5), line(3, 4), line(8, 9)]), [line(1, 2, 3, 4, 5), line(8, 9)])
    // where three meet, one stays on its own
    assert.deepEqual(joinedLines([line(1, 2), line(2, 3), line(2, 4)]), [line(1, 2, 3), line(2, 4)])
})
