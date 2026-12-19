// The tutorial's rules (static/js/core/tutorial.js, page code): keeping that
// the visitor has been shown it, with storage that works, that throws and that
// is missing; when the tutorial opens by itself as the page loads; and keeping
// a step's index within the steps there are.
import assert from "node:assert/strict"
import { test } from "node:test"

import { readStartParams } from "../static/js/core/startParams.js"
import { clampStep, markSeen, opensOnLoad, readSeen, TUTORIAL_SEEN_KEY } from "../static/js/core/tutorial.js"
import { fakeStorage } from "./support/storage.mjs"

// a Storage whose every method throws, as when the browser turns storage off
const brokenStorage = () => {
    const refuse = () => {
        throw new Error("SecurityError")
    }
    return { length: 0, key: refuse, getItem: refuse, setItem: refuse, removeItem: refuse }
}

test("what is kept is under the site's prefix", () => {
    assert.equal(TUTORIAL_SEEN_KEY, "humpty.tutorialSeen")
})

test("once shown, the tutorial counts as seen", () => {
    const storage = fakeStorage({ other: "x" })
    assert.equal(readSeen(storage), false)

    assert.equal(markSeen(storage), true)
    assert.deepEqual(Object.fromEntries(storage.map), { other: "x", "humpty.tutorialSeen": "1" })
    assert.equal(readSeen(storage), true)

    // shown again, from the help button
    assert.equal(markSeen(storage), true)
    assert.equal(readSeen(storage), true)
})

test("only the value the page writes counts as seen", () => {
    assert.equal(readSeen(fakeStorage({ "humpty.tutorialSeen": "0" })), false)
    assert.equal(readSeen(fakeStorage({ "humpty.tutorialSeen": "" })), false)
    assert.equal(readSeen(fakeStorage({ tutorialSeen: "1" })), false)
})

test("storage that throws: not seen, and marking reports that it failed", () => {
    const storage = brokenStorage()
    assert.equal(readSeen(storage), false)
    assert.equal(markSeen(storage), false)
})

test("a full storage: marking reports that it failed", () => {
    const storage = fakeStorage()
    storage.setItem = () => {
        throw new Error("QuotaExceededError")
    }
    assert.equal(markSeen(storage), false)
    assert.equal(readSeen(storage), false)
})

test("no storage at all: not seen, and nothing can be kept", () => {
    for (const storage of [null, undefined]) {
        assert.equal(readSeen(storage), false)
        assert.equal(markSeen(storage), false)
    }
})

test("a first visit opens the tutorial", () => {
    assert.equal(opensOnLoad({ seen: false, start: readStartParams(""), loginReturn: false }), true)
    // naming a relation without loading it, or a map view, is still a first visit
    assert.equal(opensOnLoad({ seen: false, start: readStartParams("?relation=5"), loginReturn: false }), true)
    assert.equal(opensOnLoad({ seen: false, start: readStartParams("?map=12"), loginReturn: false }), true)
})

test("it does not open for a visitor who has been shown it", () => {
    assert.equal(opensOnLoad({ seen: true, start: readStartParams(""), loginReturn: false }), false)
})

test("it does not open when the address asks to load a relation", () => {
    // a link to a relation
    assert.equal(opensOnLoad({ seen: false, start: readStartParams("?relation=4748655&load=1"), loginReturn: false }), false)
    // back from signing in to upload
    assert.equal(opensOnLoad({ seen: false, start: readStartParams("?relation=5&load=1&upload=1"), loginReturn: false }), false)
})

test("it does not open when the page comes back from signing in", () => {
    assert.equal(opensOnLoad({ seen: false, start: readStartParams(""), loginReturn: true }), false)
})

test("a step's index stays within the steps", () => {
    assert.equal(clampStep(0, 5), 0)
    assert.equal(clampStep(3, 5), 3)
    assert.equal(clampStep(4, 5), 4)
    // past either end
    assert.equal(clampStep(-1, 5), 0)
    assert.equal(clampStep(5, 5), 4)
    assert.equal(clampStep(99, 5), 4)
    // not a number, or no steps
    assert.equal(clampStep(Number.NaN, 5), 0)
    assert.equal(clampStep(2, 0), 0)
})
