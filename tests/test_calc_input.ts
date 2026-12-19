// The input of calc_route (src/engine/calcInput.ts), as the page, the
// other tests and scripts build it.
import assert from "node:assert/strict"
import { test } from "node:test"

import { buildCalcInput } from "../src/engine/calcInput.ts"
import type { InputCollection, InputWay } from "../src/engine/calcInput.ts"

const way = (id: string, member: boolean): InputWay => ({ id, member })
const waysOf = (...list: InputWay[]) => Object.fromEntries(list.map((w) => [w.id, w]))
const stop = (id: number, member: boolean): InputCollection => ({ platform: { type: "node", id, member }, stop: null })

const build = (ways: Record<string, InputWay>, { busStops = [], startWay = "1", stopWay = "1" }: { busStops?: InputCollection[]; startWay?: string; stopWay?: string } = {}) =>
    buildCalcInput({ relationId: 7, ways, busStops, startWay, stopWay, tags: { type: "route", route: "bus" } })

test("the ways on the route are passed, the others are not", () => {
    const ways = waysOf(way("1", true), way("2", false), way("3", true))
    const input = build(ways, { stopWay: "3" })

    assert.deepEqual(Object.keys(input.ways), ["1", "3"])
    assert.equal(input.ways["1"], ways["1"], "the way objects themselves, not copies")
    assert.equal(input.relationId, 7)
    assert.equal(input.startWay, "1")
    assert.equal(input.stopWay, "3")
    assert.deepEqual(input.tags, { type: "route", route: "bus" })
})

test("a way on the route in part brings all of its pieces", () => {
    // way 20 is cut in three; the route uses the first piece only
    const ways = waysOf(way("1", true), way("20_1_3", true), way("20_2_3", false), way("20_3_3", false), way("30_1_2", false), way("30_2_2", false))
    const input = build(ways, { stopWay: "20_1_3" })

    assert.deepEqual(Object.keys(input.ways).sort(), ["1", "20_1_3", "20_2_3", "20_3_3"])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(input.ways["20_2_3"]!.member, false, "the other pieces stay off the route")
})

test("pieces are matched on the whole base id", () => {
    // 2_1_2 is on the route; 20_1_2 and 12_1_2 only share digits with it
    const ways = waysOf(way("2_1_2", true), way("2_2_2", false), way("20_1_2", false), way("12_1_2", false))
    const input = build(ways, { startWay: "2_1_2", stopWay: "2_1_2" })

    assert.deepEqual(Object.keys(input.ways).sort(), ["2_1_2", "2_2_2"])
})

test("the first and the last way are passed even when they are not on the route", () => {
    const ways = waysOf(way("1", false), way("2", true), way("3", false))
    const input = build(ways, { startWay: "1", stopWay: "3" })

    assert.deepEqual(Object.keys(input.ways).sort(), ["1", "2", "3"])
    assert.equal(input.ways["1"], ways["1"])
})

test("the stops on the route are passed: by platform, by stop position, or both", () => {
    const busStops: InputCollection[] = [
        stop(101, true),
        stop(102, false),
        { platform: null, stop: { type: "node", id: 103, member: true } },
        { platform: { type: "way", id: 104, member: true }, stop: { type: "node", id: 105, member: true } },
        { platform: null, stop: { type: "node", id: 106, member: false } },
    ]
    const input = build(waysOf(way("1", true)), { busStops })

    assert.deepEqual(input.busStops, [busStops[0], busStops[2], busStops[3]])
})

test("nothing given is changed", () => {
    const ways = waysOf(way("20_1_2", true), way("20_2_2", false))
    const busStops = [stop(101, true), stop(102, false)]
    const before = JSON.stringify({ ways, busStops })

    build(ways, { busStops, startWay: "20_1_2", stopWay: "20_1_2" })

    assert.equal(JSON.stringify({ ways, busStops }), before)
})

test("what was loaded is passed too, on the route or not: the ways by OSM id, the stops' elements by type and id", () => {
    const ways = waysOf(way("1", true), way("20_1_2", true), way("20_2_2", false), way("30", false))
    const busStops: InputCollection[] = [
        stop(101, true),
        stop(102, false),
        { platform: { type: "way", id: 104, member: false }, stop: { type: "node", id: 105, member: false } },
        { platform: null, stop: { type: "node", id: 105, member: true } },
    ]
    const input = build(ways, { busStops, stopWay: "20_1_2" })

    assert.deepEqual(input.loaded.ways.sort(), ["1", "20", "30"])
    assert.deepEqual(input.loaded.stops, ["node/101", "node/102", "way/104", "node/105"])
})

test("the turn-round points are passed as they are, and there are none without them", () => {
    const ways = waysOf(way("1", true))
    assert.deepEqual(build(ways).turnNodes, [])

    const turnNodes = [5, 6]
    const input = buildCalcInput({ relationId: 7, ways, busStops: [], startWay: "1", stopWay: "1", tags: {}, turnNodes })
    assert.deepEqual(input.turnNodes, [5, 6])
    assert.notEqual(input.turnNodes, turnNodes, "a list of its own")
})
