// What is offered under the changeset's comment and source: the user's own earlier texts, each
// once, narrowed by what they type.
import assert from "node:assert/strict"
import { test } from "node:test"
import { SUGGESTION_LIMIT, distinctTexts, suggestionsFor } from "../src/engine/changeset.ts"

test("each text is offered once, in the order given, and blank ones are left out", () => {
    assert.deepEqual(distinctTexts(["b", " a ", "b", undefined, null, "  ", "c", "a"]), ["b", "a", "c"])
    assert.deepEqual(distinctTexts([]), [])
})

test("no more than the limit are offered", () => {
    const many = Array.from({ length: SUGGESTION_LIMIT + 10 }, (_, i) => `text ${i}`)
    const texts = distinctTexts(many)
    assert.equal(texts.length, SUGGESTION_LIMIT)
    assert.equal(texts[0], "text 0")
})

test("everything is offered for an empty box, and what holds the typed text otherwise", () => {
    const list = ["Fix the stops", "Update colour", "survey"]
    assert.deepEqual(suggestionsFor(list, ""), list)
    assert.deepEqual(suggestionsFor(list, "   "), list)
    assert.deepEqual(suggestionsFor(list, "STOP"), ["Fix the stops"])
    assert.deepEqual(suggestionsFor(list, "zzz"), [])
    // what is already in the box is not offered again
    assert.deepEqual(suggestionsFor(list, "survey"), [])
})
