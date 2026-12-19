// Editing the relation's tags (https://github.com/watmildon/humPTy-osm/issues/4):
// the changes themselves (engine/tags.ts), undo, the session and drafts, the
// rows of the table, and what comes out in the change file.
import assert from "node:assert/strict"
import { test } from "node:test"

import { createHistory, isEmptyEntry, tagEntry, waysEntry } from "../src/core/history.ts"
import { createSession } from "../src/core/session.ts"
import type { QueryResult, Session } from "../src/core/session.ts"
import { editRows, summaryRows, tagRows } from "../src/core/tagRows.ts"
import { createEngine } from "../src/engine/engine.ts"
import type { CalcModel, CalcRoute, Engine } from "../src/engine/engine.ts"
import { applyTagChanges, effectiveTagChanges, isNeededTag, newKeyProblem, tagChangeProblem, tagValue } from "../src/engine/tags.ts"
import type { TagChanges, Tags } from "../src/engine/tags.ts"
import { parseXml } from "../src/engine/xml.ts"
import { calcInput } from "./support/calcInput.ts"
import { result } from "./support/session_data.ts"
import { PLATFORM, ROAD, ROUTE_TAGS, codes, makeWorld } from "./support/world.ts"
import type { WorldMap } from "./support/world.ts"

const TAGS = { ...ROUTE_TAGS, from: "A", to: "B" }

// --- changes ---

test("changes are made to the tags: in place, new ones last, null takes a tag off", () => {
    const changed = applyTagChanges({ a: "1", b: "2", c: "3" }, { b: "two", a: null, d: "4" })
    assert.deepEqual(Object.entries(changed), [
        ["b", "two"],
        ["c", "3"],
        ["d", "4"],
    ])
    assert.deepEqual(applyTagChanges({ a: "1" }, { z: null }), { a: "1" })
    assert.deepEqual(effectiveTagChanges({ a: "1", b: "2" }, { a: "1", b: null, c: null, d: "4" }), { b: null, d: "4" })
})

test("a key that every object has is not a tag of every relation", () => {
    assert.equal(tagValue({}, "constructor"), null)
    assert.equal(applyTagChanges({}, { constructor: "x" }).constructor, "x")
    assert.equal(tagChangeProblem(TAGS, "toString", "x"), null)
})

test("a tag needs a key and a value, of at most 255 characters as OpenStreetMap counts them", () => {
    assert.equal(tagChangeProblem(TAGS, "to", "Harbour"), null)
    assert.equal(tagChangeProblem(TAGS, "to", null), null)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.match(tagChangeProblem(TAGS, "", "x")!, /needs a key/)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.match(tagChangeProblem(TAGS, "to", "")!, /needs a value/)
    assert.equal(tagChangeProblem(TAGS, "to", "🚌".repeat(255)), null)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.match(tagChangeProblem(TAGS, "to", "x".repeat(256))!, /value is longer than 255/)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.match(tagChangeProblem(TAGS, "k".repeat(256), "x")!, /key is longer than 255/)
})

test("the tags that make it a route this editor can open cannot be broken", () => {
    for (const key of ["type", "route", "public_transport:version"]) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.match(tagChangeProblem(TAGS, key, null)!, new RegExp(key))
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        assert.match(tagChangeProblem(TAGS, key, "something")!, new RegExp(key))
    }
    // the map was loaded for a bus: not a tram, but a trolleybus drives on the same roads
    assert.notEqual(tagChangeProblem(TAGS, "route", "tram"), null)
    assert.equal(tagChangeProblem(TAGS, "route", "trolleybus"), null)
})

test("a new tag needs a key that looks like one, and that the relation does not have", () => {
    for (const key of ["via", "public_transport:version:note", "name:zh-Hant", "駅"]) assert.equal(newKeyProblem(TAGS, key), null, key)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.match(newKeyProblem(TAGS, "to")!, /already has the tag to/)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.match(newKeyProblem(TAGS, "via=Harbour")!, /no =/)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.match(newKeyProblem(TAGS, "opening hours")!, /no spaces/)

    // one that the relation has already can be changed and taken off
    assert.equal(tagChangeProblem({ ...TAGS, "opening hours": "24/7" }, "opening hours", "Mo-Fr"), null)
    assert.equal(tagChangeProblem({ ...TAGS, "opening hours": "24/7" }, "opening hours", null), null)
})

// --- undo ---

test("a tag's change is an entry to undo, and setting what is there is none", () => {
    const state = { relationTags: { to: "B" }, tagChanges: {} }
    const change = tagEntry("Change tag to", "to", "C", state)
    assert.deepEqual(change.tags, [{ key: "to", before: null, after: { value: "C" } }])
    assert.deepEqual(tagEntry("x", "to", "B", { ...state, tagChanges: { to: "C" } }).tags, [{ key: "to", before: { value: "C" }, after: null }])
    assert.deepEqual(tagEntry("x", "to", null, state).tags, [{ key: "to", before: null, after: { value: null } }])

    assert.ok(isEmptyEntry(tagEntry("x", "to", "B", state)))
    assert.ok(isEmptyEntry(tagEntry("x", "to", "C", { ...state, tagChanges: { to: "C" } })))
    assert.ok(isEmptyEntry(tagEntry("x", "note", null, state)), "a tag that is not there cannot be taken off")

    const history = createHistory()
    history.load(JSON.parse(JSON.stringify({ undo: [change], redo: [] })))
    assert.equal(history.undoLabel, "Change tag to")
    for (const bad of [{ key: 1, before: null, after: null }, { key: "to", after: null }, { key: "to", before: null, after: { value: 5 } }, { key: "to", before: null, after: "C" }, null]) {
        history.load({ undo: [{ label: "x", tags: [bad] }], redo: [] })
        assert.equal(history.undoLabel, null, JSON.stringify(bad))
    }
})

// --- the session ---

const opened = (data = result({ tags: TAGS })) => {
    const session = createSession()
    session.open(5)
    session.load(data)
    return session
}
// TODO(ts-migration): tagEntry wants relation tags that are not null, which the session type does not promise
const set = (session: Session, key: string, value: string | null) => session.commit(tagEntry(`Set ${key}`, key, value, session as { relationTags: Tags; tagChanges: TagChanges }))

test("the user's changes are in the session's tags and go to the calculation, with undo and redo", () => {
    const session = opened()
    const names: string[] = []
    for (const event of (["route", "edit"] as const)) session.on(event, () => names.push(event))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal("tagChanges" in session.calcInput()!, false, "nothing changed yet")

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(set(session, "to", "C")!.tags, [["to", { value: "C" }]])
    assert.deepEqual(names, ["route", "edit"], "the route there was is dropped: it is uploaded with its tags")
    set(session, "from", null)
    set(session, "via", "X")
    assert.deepEqual(session.tags, { ...ROUTE_TAGS, to: "C", via: "X" })
    assert.deepEqual(session.relationTags, TAGS)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.calcInput()!.tags, session.tags)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(session.calcInput()!.tagChanges, { to: "C", from: null, via: "X" })

    assert.equal(set(session, "to", "C"), null, "no change")

    session.undo()
    session.undo()
    session.undo()
    assert.deepEqual(session.tags, TAGS)
    assert.deepEqual(session.tagChanges, {})
    session.redo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.tags!["to"], "C")

    // a change of another kind does not mention tags
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal("tags" in session.commit(waysEntry("Add way", [session.ways!["4"]!], true))!, false)

    session.clear()
    assert.equal(session.tags, null)
    assert.deepEqual(session.tagChanges, {})
})

test("a refresh keeps the user's changes, and takes every other tag as it is on OpenStreetMap now", () => {
    const session = opened()
    set(session, "to", "C")
    set(session, "from", "Mine")

    // someone else changed two tags, one of them the user's too, and added one
    const theirs = { ...TAGS, name: "Bus 1: new", from: "Theirs", operator: "Op" }
    session.load(result({ tags: theirs, fetchMerge: true, relationVersion: 8 }), null, { rebase: true })
    assert.deepEqual(session.tags, { ...theirs, to: "C", from: "Mine" })

    // undone, the tag is as it is there now, not as it was: that would undo their change
    session.undo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.tags!["from"], "Theirs")
    assert.deepEqual(session.tagChanges, { to: "C" })

    // made there as well: no change any more
    session.load(result({ tags: { ...theirs, to: "C" }, fetchMerge: true }), null, { rebase: true })
    assert.deepEqual(session.tagChanges, {})

    // loaded as on OpenStreetMap: the changes are gone
    set(session, "to", "D")
    session.load(result({ tags: TAGS }))
    assert.deepEqual(session.tags, TAGS)
})

test("a draft keeps the changed tags, and restores them on the tags there are then", () => {
    const restore = (draft: unknown, tags: Tags = TAGS) => {
        const restored = createSession()
        restored.open(5)
        restored.load(result({ tags, fetchMerge: true }), JSON.parse(JSON.stringify(draft)))
        return restored
    }
    const session = opened()
    set(session, "to", "C")
    set(session, "from", null)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { draft, history } = session.toDraft()!
    assert.deepEqual(draft.tagChanges, { to: "C", from: null })

    const restored = restore({ ...draft, history }, { ...TAGS, operator: "Op" })
    assert.deepEqual(restored.tags, { ...ROUTE_TAGS, to: "C", operator: "Op" })
    restored.undo()
    // TODO(ts-migration): cast to Tags, not checked
    assert.equal((restored.tags as Tags)["from"], "A")

    // without changes, a draft is as it was before they were kept
    session.undo()
    session.undo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal("tagChanges" in session.toDraft()!.draft, false)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(restore(session.toDraft()!.draft).tags, TAGS)

    // what cannot be read is not taken
    for (const bad of ["nope", null, ["x"], 5]) assert.deepEqual(restore({ ...draft, tagChanges: bad }).tags, TAGS)
    assert.deepEqual(restore({ ...draft, tagChanges: { to: 5, from: "Z" } }).tags, { ...TAGS, from: "Z" })
})

test("the relation goes by its changed name, also in the list of drafts", () => {
    const session = opened()
    assert.equal(session.nameOrRef, "Line 5")
    set(session, "name", "Bus 1: A => C")
    assert.equal(session.nameOrRef, "Bus 1: A => C")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(session.toDraft()!.draft.nameOrRef, "Bus 1: A => C")
    set(session, "name", null)
    assert.equal(session.nameOrRef, "1", "the number, without a name")
})

// --- the table ---

test("the table has every tag while editing, and otherwise the interesting and the changed ones", () => {
    const rows = tagRows({ type: "route", to: "B", from: "A", colour: "red", note: "n" }, { type: "route", to: "C", from: "A", note: "n", via: "X", wheelchair: "yes" })
    assert.deepEqual(rows, [
        { key: "type", value: "route", original: "route" },
        { key: "to", value: "C", original: "B" },
        { key: "from", value: "A", original: "A" },
        { key: "colour", value: null, original: "red" },
        { key: "note", value: "n", original: "n" },
        { key: "via", value: "X", original: null },
        { key: "wheelchair", value: "yes", original: null },
    ])
    assert.deepEqual(
        summaryRows(rows).map((row) => row.key),
        ["note", "from", "via", "to", "colour", "wheelchair"],
    )
})

test("while editing, the standard tags come first, those that cannot be taken off last, and the others keep their order", () => {
    const tags = { name: "Bus 1", "public_transport:version": "2", from: "A", route: "bus", type: "route" }
    const rows = tagRows({ ...tags, colour: "red" }, tags)
    assert.deepEqual(
        editRows(rows, tags).map((row) => row.key),
        ["name", "ref", "operator", "network", "from", "to", "via", "colour", "public_transport:version", "route", "type"],
    )
    assert.equal(isNeededTag(tags, "name"), false)
    assert.equal(isNeededTag(tags, "disused:route"), false, "a tag that is not there")

    // the tag that says the vehicle is another one on a route out of use
    const disused = { "disused:route": "tram", type: "disused:route", route: "bus", "public_transport:version": "2" }
    assert.deepEqual(Object.keys(disused).filter((key) => isNeededTag(disused, key)), ["disused:route", "type", "public_transport:version"])
})

test("while editing, a standard tag the relation does not have is a field to fill in", () => {
    const rowOf = (relationTags: Tags, tags: Tags, key: string) => editRows(tagRows(relationTags, tags), tags).filter((row) => row.key === key)
    assert.deepEqual(rowOf(ROUTE_TAGS, ROUTE_TAGS, "via"), [{ key: "via", value: null, original: null }])
    // filled in, it is a new tag; taken off, a tag of the relation keeps its value to put back
    assert.deepEqual(rowOf(ROUTE_TAGS, { ...ROUTE_TAGS, via: "X" }, "via"), [{ key: "via", value: "X", original: null }])
    assert.deepEqual(rowOf({ ...ROUTE_TAGS, via: "X" }, ROUTE_TAGS, "via"), [{ key: "via", value: null, original: "X" }])
    // and without editing there are no empty fields
    assert.deepEqual(summaryRows(tagRows(ROUTE_TAGS, ROUTE_TAGS)).filter((row) => row.value === null), [])
})

test("the route's number is shown without editing the tags, as the title has the name", () => {
    assert.deepEqual(
        summaryRows(tagRows(TAGS, TAGS)).map((row) => row.key),
        ["ref", "from", "to"],
    )
})

// --- the change file ---

const load = async () => {
    const definition: WorldMap = {
        nodes: { 1: [47.605, -122.335], 2: [47.605, -122.334], 3: [47.605, -122.333], 101: [47.6049, -122.3349], 102: [47.6049, -122.3331] },
        nodeTags: { 101: PLATFORM("First"), 102: PLATFORM("Second") },
        ways: { 10: { nodes: [1, 2], tags: ROAD }, 11: { nodes: [2, 3], tags: ROAD } },
        relations: {
            1: {
                tags: { ...TAGS, note: 'Fish & "chips"' },
                members: [
                    ["node", 101, "platform_entry_only"],
                    ["node", 102, "platform_exit_only"],
                    ["way", 10, ""],
                    ["way", 11, ""],
                ],
            },
        },
    }
    const engine = createEngine({ transport: makeWorld(definition).transport })
    const session = createSession()
    session.open(1)
    // TODO(ts-migration): the engine's query result does not match QueryResult in core, so it is cast
    session.load(await engine.call("query", { relationId: 1 }) as unknown as QueryResult)
    return { relations: definition.relations, engine, session }
}
const uploadedRelation = async (engine: Engine, route: CalcRoute) => {
    const osc = parseXml(await engine.call("download_osm_change", { relationId: 1, route, relationVersion: 3 }), { forceList: ["tag", "member"] })
    const { relation } = osc.osmChange.modify
    return { tags: relation.tag.map((t: Record<string, string>) => [t["@k"], t["@v"]]), members: relation.member.map((m: Record<string, string>) => `${m["@type"]}/${m["@ref"]}:${m["@role"]}`) }
}

test("a change of tags alone is a change to upload, with the members as they were", async () => {
    const { engine, session } = await load()
    // TODO(ts-migration): cast to CalcModel, not checked
    const before = await engine.call("calc_route", session.calcInput() as unknown as CalcModel)
    assert.deepEqual(codes(before), ["unchanged"])
    assert.equal("tagChanges" in before, false)

    set(session, "to", 'C & "D"')
    set(session, "from", null)
    set(session, "via", "X")
    // TODO(ts-migration): cast to CalcModel, not checked
    const route = await engine.call("calc_route", session.calcInput() as unknown as CalcModel)
    assert.deepEqual(codes(route), ["tags_removed"], "from is a tag that a route should have")

    const { tags, members } = await uploadedRelation(engine, route)
    assert.deepEqual(tags, [...Object.entries(ROUTE_TAGS), ["to", 'C & "D"'], ["note", 'Fish & "chips"'], ["via", "X"]])
    assert.deepEqual(members, ["node/101:platform_entry_only", "node/102:platform_exit_only", "way/10:", "way/11:"])

    // undone: nothing to upload again
    for (let i = 0; i < 3; i++) session.undo()
    // TODO(ts-migration): cast to CalcModel, not checked
    assert.deepEqual(codes(await engine.call("calc_route", session.calcInput() as unknown as CalcModel)), ["unchanged"])
})

test("a change that is on OpenStreetMap already is nothing to upload", async () => {
    const { engine, session } = await load()
    // TODO(ts-migration): cast to CalcModel, not checked
    const route = await engine.call("calc_route", { ...session.calcInput(), tagChanges: { to: "B", via: null } } as unknown as CalcModel)
    assert.deepEqual(codes(route), ["unchanged"])
})

test("making the route a roundtrip counts in the same calculation", async () => {
    const { engine, session } = await load()
    set(session, "roundtrip", "yes")
    // TODO(ts-migration): cast to CalcModel, not checked
    assert.ok(codes(await engine.call("calc_route", session.calcInput() as unknown as CalcModel)).includes("not_roundtrip"))
})

test("a roundtrip that is neither yes nor no gets a warning, also one that the relation has already", async () => {
    const { relations, engine, session } = await load()
    // TODO(ts-migration): cast to [string, boolean][], not checked
    for (const [value, warned] of [["yes", false], ["no", false], ["Yes", true], ["maybe", true]] as [string, boolean][]) {
        set(session, "roundtrip", value)
        // TODO(ts-migration): cast to CalcModel, not checked
        const { warnings } = await engine.call("calc_route", session.calcInput() as unknown as CalcModel)
        const found = warnings.find((w) => w.code === "roundtrip_value")
        assert.equal(Boolean(found), warned, value)
        if (found) {
            assert.equal(found.severity, 0)
            assert.ok(found.message.includes(`"${value}"`), found.message)
        }
    }

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    relations[1]!.tags["roundtrip"] = "true"
    engine.clearCaches()
    session.open(1)
    // TODO(ts-migration): the engine's query result does not match QueryResult in core, so it is cast
    session.load(await engine.call("query", { relationId: 1 }) as unknown as QueryResult)
    // TODO(ts-migration): cast to CalcModel, not checked
    assert.deepEqual(codes(await engine.call("calc_route", session.calcInput() as unknown as CalcModel)), ["unchanged", "roundtrip_value"])
})

test("taking off the name, number or an end of the route gets a warning; never having had it does not", async () => {
    const { relations, engine, session } = await load()
    // TODO(ts-migration): cast to CalcModel, not checked
    const removed = async () => (await engine.call("calc_route", session.calcInput() as unknown as CalcModel)).warnings.find((w) => w.code === "tags_removed")

    set(session, "note", null)
    assert.equal(await removed(), undefined, "any other tag")
    set(session, "to", null)
    set(session, "name", null)
    assert.deepEqual(await removed(), {
        severity: 0,
        code: "tags_removed",
        message: "You removed tags that a route should have: name, to",
        extra: ["name", "to"],
    })
    session.undo()
    session.undo()
    assert.equal(await removed(), undefined)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    delete relations[1]!.tags["ref"]
    engine.clearCaches()
    // TODO(ts-migration): the engine's query result does not match QueryResult in core, so it is cast
    session.load(await engine.call("query", { relationId: 1 }) as unknown as QueryResult)
    set(session, "via", "X")
    assert.equal(await removed(), undefined)
})

test("changed tags do not get past a relation that someone else changed", async () => {
    const { relations, engine, session } = await load()
    set(session, "to", "C")
    // TODO(ts-migration): cast to CalcModel, not checked
    const route = await engine.call("calc_route", session.calcInput() as unknown as CalcModel)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    relations[1]!.version = 4
    engine.clearCaches()
    const { error } = await engine.dispatch("download_osm_change", { relationId: 1, route, relationVersion: session.baseVersion })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(error!.code, "relation_conflict")
})

test("a calculation without tag changes, as by a script, uploads the tags as they are", async () => {
    const { engine } = await load()
    const query = await engine.call("query", { relationId: 1 })
    const route = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual((await uploadedRelation(engine, route)).tags, Object.entries(query.tags))
})
