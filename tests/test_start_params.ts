// What the page's address asks for at start-up (src/core/startParams.ts,
// page code).
import assert from "node:assert/strict"
import { test } from "node:test"

import { readStartParams } from "../src/core/startParams.ts"

test("an address without parameters asks for nothing", () => {
    assert.deepEqual(readStartParams(""), { relationId: null, load: false })
    assert.deepEqual(readStartParams("?map=12"), { relationId: null, load: false })
})

test("a relation is named, and loaded only when asked", () => {
    assert.deepEqual(readStartParams("?relation=4748655"), { relationId: 4748655, load: false })
    assert.deepEqual(readStartParams("?relation=4748655&load=1"), { relationId: 4748655, load: true })
    assert.equal(readStartParams("?relation=4748655&load=yes").load, false)
    assert.equal(readStartParams("?load=1&relation=12").relationId, 12, "in any order")
})

test("the relation is the first run of digits in the parameter", () => {
    assert.equal(readStartParams("?relation=r4748655").relationId, 4748655)
    assert.equal(readStartParams("?relation=12abc34").relationId, 12)
    assert.equal(readStartParams("?relation=%3Cscript%3E").relationId, null)
    assert.equal(readStartParams("?relation=").relationId, null)
    assert.equal(readStartParams("?relation=007").relationId, 7)
})

test("without a relation there is nothing to load", () => {
    assert.deepEqual(readStartParams("?load=1"), { relationId: null, load: false })
    assert.deepEqual(readStartParams("?relation=abc&load=1"), { relationId: null, load: false })
})
