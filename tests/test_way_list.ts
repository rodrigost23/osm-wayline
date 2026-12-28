// The list of the route's ways, as the Ways tab shows it.
import assert from "node:assert/strict"
import { test } from "node:test"
import { errorPieces, wayList } from "../src/core/wayList.ts"
import { wayMarks } from "../src/core/problems.ts"
import { SEVERITY_HIGH, WARNING_WAYS_AFTER_END, WARNING_WAYS_BEFORE_START } from "../src/engine/codes.ts"
import type { WayListRow } from "../src/core/wayList.ts"
import type { WayPiece, Ways } from "../src/core/wayPieces.ts"

// a test piece has only what the list reads
const piece = (id: string, connectedTo: string[], name?: string, member = true): WayPiece =>
    // TODO(ts-migration): cast to WayPiece, not checked
    ({ id, member, connectedTo, ...(name ? { name } : {}) }) as WayPiece

const waysOf = (...pieces: WayPiece[]): Ways => Object.fromEntries(pieces.map((way) => [way.id, way]))

// a row in a few words: "10 forward", "gap 10-30"
const said = (rows: WayListRow[]): string[] => rows.map((row) => (row.kind === "way" ? `${row.id} ${row.direction ?? "-"}` : `gap ${row.from}-${row.to}`))

test("the route's pieces of one way are one row, in the order driven", () => {
    const ways = waysOf(
        piece("10_1_2", ["10_2_2"], "Rua A"),
        piece("10_2_2", ["10_1_2", "20"], "Rua A"),
        piece("20", ["10_2_2"]),
        piece("99", ["20"], "Rua B", false),
    )
    const route = [{ id: "10_1_2", reversed: false }, { id: "10_2_2", reversed: false }, { id: "20", reversed: true }]
    const list = wayList({ ways, route, gaps: [], startWayId: "10_1_2", endWayId: "20" })

    assert.deepEqual(said(list.rows), ["10 forward", "20 backward"])
    assert.partialDeepStrictEqual(list.rows[0], { name: "Rua A", pieces: ["10_1_2", "10_2_2"], start: true, end: false })
    assert.partialDeepStrictEqual(list.rows[1], { name: "", start: false, end: true })
    assert.equal(list.ways, 2)
    assert.equal(list.gaps, 0)
})

test("a way driven there and back has a row for each direction", () => {
    const ways = waysOf(piece("10", ["20"]), piece("20", ["10"]))
    const route = [{ id: "10", reversed: false }, { id: "20", reversed: false }, { id: "20", reversed: true }, { id: "10", reversed: true }]
    const list = wayList({ ways, route, gaps: [], startWayId: "10", endWayId: "10" })

    assert.deepEqual(said(list.rows), ["10 forward", "20 forward", "20 backward", "10 backward"])
    assert.equal(list.ways, 2)
})

test("the ways past a gap come after it, chained from where the gap ends", () => {
    // 10-20 | 30-40-50 | 60, given out of order
    const ways = waysOf(
        piece("50", ["40"]),
        piece("10", ["20"]),
        piece("20", ["10"]),
        piece("40", ["30", "50"]),
        piece("60", []),
        piece("30", ["40"]),
    )
    const route = [{ id: "10", reversed: false }]
    // TODO(ts-migration): cast to [string, string], not checked
    const gaps = [{ pieces: ["20", "30"] as [string, string] }, { pieces: ["50", "60"] as [string, string] }]
    const list = wayList({ ways, route, gaps, startWayId: "10", endWayId: "60" })

    assert.deepEqual(said(list.rows), ["10 forward", "20 -", "gap 20-30", "30 -", "40 -", "50 -", "gap 50-60", "60 -"])
    assert.equal(list.gaps, 2)
})

test("selected ways the route does not use come last", () => {
    const ways = waysOf(piece("10", ["20"]), piece("30_2_2", []), piece("20", ["10"]), piece("30_1_2", []))
    const route = [{ id: "10", reversed: false }, { id: "20", reversed: false }]
    const list = wayList({ ways, route, gaps: [], startWayId: "10", endWayId: "20" })

    assert.deepEqual(said(list.rows), ["10 forward", "20 forward", "30 -"])
})

test("the ways before the Start and past the End are placed there", () => {
    const ways = waysOf(piece("10", ["5", "30"]), piece("30", ["10", "40"]), piece("40", ["30"]), piece("5", ["10"]))
    const route = [{ id: "10", reversed: false }]
    const marks = wayMarks(
        [
            { severity: SEVERITY_HIGH, code: WARNING_WAYS_BEFORE_START, title: "", extra: ["5"] },
            // the first is the farthest, where the route may really end
            { severity: SEVERITY_HIGH, code: WARNING_WAYS_AFTER_END, title: "", extra: ["40", "30"] },
        ],
        "10",
    )
    const list = wayList({ ways, route, gaps: [], startWayId: "10", endWayId: "10", marks })

    assert.deepEqual(said(list.rows), ["5 -", "10 forward", "30 -", "40 -"])
    assert.deepEqual(errorPieces(list.rows), ["5", "30", "40"])
})

test("a way the route leaves out comes after the way closest to it", () => {
    // TODO(ts-migration): cast to WayPiece, not checked
    const at = (id: string, connectedTo: string[], lng: number): WayPiece => ({ ...piece(id, connectedTo), latLngs: [[0, lng], [0, lng]] }) as WayPiece
    // 40 and 50 hang off 20; 60 touches nothing and lies by 10
    const ways = waysOf(at("10_1_2", ["10_2_2"], 0), at("10_2_2", ["10_1_2", "20"], 1), at("20", ["10_2_2", "30", "40"], 2), at("30", ["20"], 3), at("40", ["20", "50"], 2), at("50", ["40"], 2), at("60", [], 0))
    const route = ["10_1_2", "10_2_2", "20", "30"].map((id) => ({ id, reversed: false }))
    const list = wayList({ ways, route, gaps: [], startWayId: "10_1_2", endWayId: "30", unused: ["40", "50", "60"] })

    assert.deepEqual(said(list.rows), ["10 forward", "60 -", "20 forward", "40 -", "50 -", "30 forward"])
    assert.deepEqual(
        list.rows.map((row) => row.kind === "way" && row.unused),
        [false, true, false, true, true, false],
    )
    assert.partialDeepStrictEqual(list.rows[0], { pieces: ["10_1_2", "10_2_2"] })
    assert.deepEqual(errorPieces(list.rows), ["60", "40", "50"])
})

test("without a route the ways are listed with no direction and no gaps", () => {
    const ways = waysOf(piece("20", []), piece("10", []))
    const list = wayList({ ways, route: null, gaps: [{ pieces: ["10", "20"] }], startWayId: "10", endWayId: "20" })

    assert.deepEqual(said(list.rows), ["10 -", "20 -"])
    assert.equal(list.gaps, 0)
})
