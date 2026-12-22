// Problems of a route put together for the edit view (src/core/problems.ts).
import assert from "node:assert/strict"
import { test } from "node:test"

import { gapsTogether, stopMarks, turnsTogether, wayMarks } from "../src/core/problems.ts"
import {
    SEVERITY_HIGH,
    SEVERITY_LOW,
    WARNING_END_NOT_REACHED,
    WARNING_ROUTE_GAP,
    WARNING_STOPS_FAR_AWAY,
    WARNING_STOPS_NOT_REACHED,
    WARNING_TURN_RESTRICTION_AVOIDED,
    WARNING_TURN_RESTRICTION_BROKEN,
    WARNING_WAYS_AFTER_END,
    WARNING_WAYS_NOT_USED,
} from "../src/engine/codes.ts"
import type { Warning } from "../src/engine/warnings.ts"

const warning = (code: string, extra: string[], more: Partial<Warning> = {}): Warning => ({ severity: SEVERITY_HIGH, code, title: "", extra, ...more })

test("two or more gaps are one problem, with all their ends", () => {
    const gaps = [
        warning(WARNING_ROUTE_GAP, ["1", "2"], { at: [1, 1], ends: [[1, 0], [1, 2]] }),
        warning(WARNING_WAYS_NOT_USED, ["9"]),
        warning(WARNING_ROUTE_GAP, ["3", "4"], { at: [5, 5] }),
    ]
    assert.deepEqual(gapsTogether(gaps), {
        title: "The route is broken in 2 places",
        first: ["1", "2"],
        ends: [[1, 0], [1, 2], [5, 5]],
    })
})

test("ways past the End are marked, and the farthest can be made the End", () => {
    const marks = wayMarks([warning(WARNING_WAYS_AFTER_END, ["7", "6"])], "3")
    assert.deepEqual(marks.get("7"), [{ tone: "error", code: WARNING_WAYS_AFTER_END, note: "Goes on past the End", setThere: "end", piece: "7" }])
    assert.deepEqual(marks.get("6"), [{ tone: "error", code: WARNING_WAYS_AFTER_END, note: "Goes on past the End" }])
})

test("an End that is not reached and a forbidden turn mark their ways", () => {
    const marks = wayMarks([warning(WARNING_END_NOT_REACHED, []), warning(WARNING_TURN_RESTRICTION_BROKEN, ["55"], { severity: SEVERITY_LOW, ways: ["3"] })], "3")
    assert.deepEqual(
        marks.get("3")?.map((mark) => [mark.tone, mark.note]),
        [
            ["error", "The route cannot reach this End"],
            ["warning", "Forbidden turn into it (restriction 55)"],
        ],
    )
})

test("stops not served and stops far away are marked", () => {
    const marks = stopMarks([warning(WARNING_STOPS_NOT_REACHED, ["node/1"]), warning(WARNING_STOPS_FAR_AWAY, ["node/2"], { severity: SEVERITY_LOW })])
    assert.equal(marks.get("node/1")?.[0]?.tone, "error")
    assert.equal(marks.get("node/2")?.[0]?.tone, "warning")
})

test("turn restrictions of a kind are one problem, unless their ways have errors already", () => {
    const turn = (way: string): Warning => warning(WARNING_TURN_RESTRICTION_BROKEN, ["1"], { severity: SEVERITY_LOW, title: "The route makes 1 forbidden turn", ways: [way] })
    assert.deepEqual(turnsTogether([turn("3"), turn("4")], WARNING_TURN_RESTRICTION_BROKEN), { title: "The route makes 2 forbidden turns", ways: ["3", "4"] })

    const blocked = warning(WARNING_TURN_RESTRICTION_AVOIDED, ["1"], { severity: SEVERITY_LOW, ways: ["9"] })
    assert.equal(turnsTogether([blocked, warning(WARNING_WAYS_NOT_USED, ["9"])], WARNING_TURN_RESTRICTION_AVOIDED), null)
})

test("one gap keeps its own warning", () => {
    assert.equal(gapsTogether([warning(WARNING_ROUTE_GAP, ["1", "2"])]), null)
    assert.equal(gapsTogether([]), null)
})
