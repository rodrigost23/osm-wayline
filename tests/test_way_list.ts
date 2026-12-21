// The list of the route's ways, as the Ways tab shows it.
import assert from "node:assert/strict"
import { test } from "node:test"
import { wayList } from "../src/core/wayList.ts"
import type { WayListRow } from "../src/core/wayList.ts"
import type { WayPiece, Ways } from "../src/core/wayPieces.ts"

// a test piece has only what the list reads
const piece = (id: string, connectedTo: string[], name?: string, member = true): WayPiece =>
    ({ id, member, connectedTo, ...(name ? { name } : {}) }) as WayPiece

const waysOf = (...pieces: WayPiece[]): Ways => Object.fromEntries(pieces.map((way) => [way.id, way]))

// a row in a few words: "10 forward", "gap 10-30", "unused"
const said = (rows: WayListRow[]): string[] =>
    rows.map((row) => (row.kind === "way" ? `${row.id} ${row.direction ?? "-"}` : row.kind === "gap" ? `gap ${row.from}-${row.to}` : "unused"))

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
    const gaps = [{ pieces: ["20", "30"] as [string, string] }, { pieces: ["50", "60"] as [string, string] }]
    const list = wayList({ ways, route, gaps, startWayId: "10", endWayId: "60" })

    assert.deepEqual(said(list.rows), ["10 forward", "20 -", "gap 20-30", "30 -", "40 -", "50 -", "gap 50-60", "60 -"])
    assert.equal(list.gaps, 2)
})

test("selected ways the route does not use are under their own heading", () => {
    const ways = waysOf(piece("10", ["20"]), piece("30_2_2", []), piece("20", ["10"]), piece("30_1_2", []))
    const route = [{ id: "10", reversed: false }, { id: "20", reversed: false }]
    const list = wayList({ ways, route, gaps: [], startWayId: "10", endWayId: "20" })

    assert.deepEqual(said(list.rows), ["10 forward", "20 forward", "unused", "30 -"])
})

test("without a route the ways are listed with no direction and no gaps", () => {
    const ways = waysOf(piece("20", []), piece("10", []))
    const list = wayList({ ways, route: null, gaps: [{ pieces: ["10", "20"] }], startWayId: "10", endWayId: "20" })

    assert.deepEqual(said(list.rows), ["10 -", "20 -"])
    assert.equal(list.gaps, 0)
})
