// What the page needs of the browser (core/capabilities.js), checked with
// fake windows.
import assert from "node:assert/strict"
import { test } from "node:test"
import { hasStorage, hasWebGl2, missingCapabilities, PROBLEMS } from "../static/js/core/capabilities.js"

const storage = { getItem: () => null }
const blocked = () => {
    throw new DOMException("The operation is insecure.", "SecurityError")
}

// a window: context is what getContext("webgl2") gives, or a function that throws
const fakeWindow = ({ context = {}, local = storage, session = storage } = {}) => ({
    document: {
        createElement: (name) => {
            assert.equal(name, "canvas")
            return { getContext: (kind) => (kind !== "webgl2" ? null : typeof context === "function" ? context() : context) }
        },
    },
    get localStorage() {
        return typeof local === "function" ? local() : local
    },
    get sessionStorage() {
        return typeof session === "function" ? session() : session
    },
})

test("a browser with all it needs", () => {
    assert.deepEqual(missingCapabilities(fakeWindow()), [])
})

test("WebGL 2 missing, turned off, or failing", () => {
    assert.equal(hasWebGl2(fakeWindow({ context: null })), false)
    assert.equal(hasWebGl2(fakeWindow({ context: blocked })), false)
    assert.deepEqual(missingCapabilities(fakeWindow({ context: null })), ["webgl2"])
})

test("storage blocked: some browsers throw on naming it, others on reading it", () => {
    assert.equal(hasStorage(fakeWindow({ local: blocked })), false)
    assert.equal(hasStorage(fakeWindow({ session: blocked })), false)
    assert.equal(hasStorage(fakeWindow({ local: { getItem: blocked } })), false)
    assert.equal(hasStorage(fakeWindow({ local: null })), false)
    assert.deepEqual(missingCapabilities(fakeWindow({ context: null, local: blocked })), ["webgl2", "storage"])
})

test("storage that cannot be written to is not a missing capability", () => {
    const full = { getItem: () => null, setItem: blocked }
    assert.equal(hasStorage(fakeWindow({ local: full })), true)
})

test("every problem has a message", () => {
    for (const key of ["webgl2", "storage"]) {
        assert.ok(PROBLEMS[key].title.length > 0)
        assert.ok(PROBLEMS[key].body.length > 0)
    }
})
