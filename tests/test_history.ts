// Undo and redo (src/core/history.ts), and the draft that keeps them
// (src/core/drafts.ts).
import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { HISTORY_LIMIT, createHistory, endpointEntry, entryExitEntry, isEmptyEntry, resolveEntry, stopEntry, turnEntry, waysEntry } from "../src/core/history.ts"
import type { Direction, HistoryEntry, HistoryState } from "../src/core/history.ts"
import type { NewDraft } from "../src/core/drafts.ts"
import type { StopCollection } from "../src/core/stops.ts"
import type { LatLng, WayPiece, Ways } from "../src/core/wayPieces.ts"

// nodes 1..20 in a north-south line, 0.001° (about 111 m) apart
const latLngOf = (node: number): LatLng => [47.6 + node * 0.001, -122.4]
// a test piece has only what these functions read: no connections
// TODO(ts-migration): cast to WayPiece, not checked; a value is asserted not to be null or undefined, not checked
const piece = (id: string, nodes: number[], member = false) => ({ id, nodes, latLngs: nodes.map(latLngOf), midpoint: latLngOf(nodes[0]!), member }) as WayPiece
const loaded = (...pieces: WayPiece[]): Ways => Object.fromEntries(pieces.map((p) => [p.id, p]))
const collection = (id: number, member: boolean, { platform = true } = {}): StopCollection => {
    const element = { type: "node", id, member, latLng: latLngOf(id), name: `Stop ${id}` }
    return platform ? { platform: element, stop: null } : { platform: null, stop: element }
}

// A stand-in for the editor: holds the state and applies what resolveEntry says.
const makeEditor = (ways: Ways, stops: StopCollection[], startId: string, stopId: string) => {
    const state: HistoryState = { ways, stops, startWay: ways[startId], stopWay: ways[stopId] }
    const history = createHistory()
    const apply = (entry: HistoryEntry, direction: Direction) => {
        const changes = resolveEntry(entry, direction, state)
        if (changes.start) state.startWay = changes.start
        if (changes.stop) state.stopWay = changes.stop
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        for (const [id, member] of changes.ways) state.ways[id]!.member = member
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        for (const [i, member] of changes.stops) (state.stops[i]!.platform ?? state.stops[i]!.stop)!.member = member
        return changes
    }
    return {
        state,
        history,
        commit: (entry: HistoryEntry) => {
            if (isEmptyEntry(entry)) return
            history.push(entry)
            apply(entry, "redo")
        },
        undo: () => {
            const entry = history.undo()
            return entry && apply(entry, "undo")
        },
        redo: () => {
            const entry = history.redo()
            return entry && apply(entry, "redo")
        },
        snapshot: () => ({
            ways: Object.fromEntries(Object.values(state.ways).map((w) => [w.id, w.member])),
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            stops: state.stops.map((c) => (c.platform ?? c.stop)!.member),
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            start: state.startWay!.id,
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            stop: state.stopWay!.id,
        }),
    }
}

const simpleEditor = () =>
    makeEditor(
        loaded(piece("1", [1, 2], true), piece("2", [2, 3], true), piece("3", [3, 4], true), piece("4", [4, 5]), piece("5", [5, 6])),
        [collection(101, true), collection(102, false), collection(103, false, { platform: false })],
        "1",
        "3",
    )

test("every kind of change is undone and redone", () => {
    const editor = simpleEditor()
    const { ways, stops } = editor.state
    const snapshots = [editor.snapshot()]

    const steps = [
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        () => editor.commit(waysEntry("Add way", [ways["4"]!], true)),
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        () => editor.commit(endpointEntry("Set end", "stop", editor.state.stopWay, ways["4"]!)),
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        () => editor.commit(waysEntry("Remove way", [ways["3"]!], false)),
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        () => editor.commit(stopEntry("Add stop", stops[1]!, true)),
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        () => editor.commit(stopEntry("Add stop", stops[2]!, true)),
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        () => editor.commit(stopEntry("Remove stop", stops[0]!, false)),
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        () => editor.commit(endpointEntry("Set start", "start", editor.state.startWay, ways["2"]!)),
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        () => editor.commit(waysEntry("Deselect 2 unused ways", [ways["1"]!, ways["5"]!], false)),
    ]
    for (const step of steps) {
        step()
        snapshots.push(editor.snapshot())
    }
    assert.deepEqual(snapshots.at(-1), {
        ways: { 1: false, 2: true, 3: false, 4: true, 5: false },
        stops: [false, true, true],
        start: "2",
        stop: "4",
    })

    for (let i = steps.length - 1; i >= 0; i--) {
        assert.ok(editor.undo())
        assert.deepEqual(editor.snapshot(), snapshots[i], `after undoing step ${i + 1}`)
    }
    assert.equal(editor.undo(), null)

    for (let i = 1; i <= steps.length; i++) {
        assert.ok(editor.redo())
        assert.deepEqual(editor.snapshot(), snapshots[i], `after redoing step ${i}`)
    }
    assert.equal(editor.redo(), null)
})

test("a new change discards what could be redone", () => {
    const editor = simpleEditor()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(waysEntry("Add way", [editor.state.ways["4"]!], true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(waysEntry("Add way", [editor.state.ways["5"]!], true))
    editor.undo()
    assert.equal(editor.history.redoLabel, "Add way")

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(stopEntry("Add stop Stop 102", editor.state.stops[1]!, true))
    assert.equal(editor.history.redoLabel, null)
    assert.equal(editor.history.undoLabel, "Add stop Stop 102")
    assert.equal(editor.redo(), null)
})

test("changes that change nothing are not kept", () => {
    const editor = simpleEditor()
    const { ways, stops } = editor.state
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(waysEntry("Add way", [ways["1"]!], true)) // already a member
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(stopEntry("Add stop", stops[0]!, true)) // already a member
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(endpointEntry("Set start", "start", ways["1"]!, ways["1"]!))
    assert.equal(editor.history.undoLabel, null)

    // of several ways, only those that change are recorded
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const entry = waysEntry("Deselect", [ways["2"]!, ways["4"]!], false)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(entry.ways!.map((w) => w.id), ["2"])
})

test("the oldest changes are forgotten beyond the limit", () => {
    const history = createHistory({ limit: 3 })
    for (const label of ["a", "b", "c", "d", "e"]) history.push({ label, stops: [{ key: "node,1", before: false, after: true }] })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual([history.undo(), history.undo(), history.undo()].map((e) => e!.label), ["e", "d", "c"])
    assert.equal(history.undo(), null)
    assert.equal(HISTORY_LIMIT, 100)
})

test("the buttons are told about every change of the stacks", () => {
    let calls = 0
    const history = createHistory({ onChange: () => calls++ })
    history.push({ label: "a", ways: [] })
    history.undo()
    history.redo()
    history.redo() // nothing to redo
    history.clear()
    assert.equal(calls, 4)
})

test("undo after the way was cut into more pieces", () => {
    // piece 2 of 3 is added, then a download cuts the way into 5 pieces
    const before = loaded(piece("100_1_3", [1, 2, 3], true), piece("100_2_3", [3, 4, 5, 6]), piece("100_3_3", [6, 7]), piece("200", [10, 11], true))
    const editor = makeEditor(before, [], "100_1_3", "200")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(waysEntry("Add way", [before["100_2_3"]!], true))

    editor.state.ways = loaded(
        piece("100_1_5", [1, 2], true),
        piece("100_2_5", [2, 3], true),
        piece("100_3_5", [3, 4], true),
        piece("100_4_5", [4, 5, 6], true),
        piece("100_5_5", [6, 7]),
        piece("200", [10, 11], true),
    )
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.state.startWay = editor.state.ways["100_1_5"]!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.state.stopWay = editor.state.ways["200"]!

    const changes = editor.undo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(changes!.ways.map(([id]) => id).sort(), ["100_3_5", "100_4_5"])
    assert.deepEqual(editor.snapshot().ways, { "100_1_5": true, "100_2_5": true, "100_3_5": false, "100_4_5": false, "100_5_5": false, 200: true })

    editor.redo()
    assert.deepEqual(editor.snapshot().ways, { "100_1_5": true, "100_2_5": true, "100_3_5": true, "100_4_5": true, "100_5_5": false, 200: true })
})

test("undoing a moved start or end after the way was cut differently", () => {
    const before = loaded(piece("100_1_2", [1, 2, 3], true), piece("100_2_2", [3, 4, 5], true), piece("200", [10, 11], true))
    const editor = makeEditor(before, [], "100_1_2", "200")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(endpointEntry("Set start", "start", before["100_1_2"]!, before["100_2_2"]!))

    editor.state.ways = loaded(piece("100_1_3", [1, 2], true), piece("100_2_3", [2, 3], true), piece("100_3_3", [3, 4, 5], true), piece("200", [10, 11], true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.state.startWay = editor.state.ways["100_3_3"]!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.state.stopWay = editor.state.ways["200"]!

    // back to the piece covering most of the old first piece (equal halves: either)
    editor.undo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(["100_1_3", "100_2_3"].includes(editor.state.startWay!.id))
    editor.redo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(editor.state.startWay!.id, "100_3_3")
})

test("the first and the last way of the route are never deselected", () => {
    // the way was added, and then became the end of the route by other means
    // (as when the loaded data changed underneath)
    const ways = loaded(piece("1", [1, 2], true), piece("2", [2, 3], true), piece("3", [3, 4]))
    const editor = makeEditor(ways, [], "1", "2")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(waysEntry("Add way", [ways["3"]!], true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.state.stopWay = ways["3"]!

    const changes = editor.undo()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(changes!.ways, [])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(ways["3"]!.member, true)
})

test("ways and stops that are no longer loaded are skipped", () => {
    const editor = simpleEditor()
    const { ways, stops } = editor.state
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(waysEntry("Add way", [ways["4"]!], true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(stopEntry("Add stop", stops[1]!, true))

    delete editor.state.ways["4"]
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.state.stops = [stops[0]!]

    assert.deepEqual(editor.undo(), { ways: [], stops: [], points: [] })
    assert.deepEqual(editor.undo(), { ways: [], stops: [], points: [] })
})

test("a change reports where it is, to show it on the map", () => {
    const editor = simpleEditor()
    const { ways, stops } = editor.state
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(waysEntry("Add way", [ways["4"]!], true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(stopEntry("Add stop", stops[1]!, true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(endpointEntry("Set end", "stop", ways["3"]!, ways["4"]!))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(editor.undo()!.points, [latLngOf(3)])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(editor.undo()!.points, [latLngOf(102)])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(editor.undo()!.points, [latLngOf(4), latLngOf(5)])
})

test("history is saved and loaded with the draft", () => {
    const editor = simpleEditor()
    const { ways, stops } = editor.state
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(waysEntry("Add way", [ways["4"]!], true))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(endpointEntry("Set end", "stop", ways["3"]!, ways["4"]!))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editor.commit(stopEntry("Add stop", stops[1]!, true))
    editor.undo()
    const after = editor.snapshot()

    const restored = simpleEditor()
    // as when a draft is restored: the membership first, then the history
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    restored.state.ways["4"]!.member = true
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    restored.state.stopWay = restored.state.ways["4"]!
    restored.history.load(JSON.parse(JSON.stringify(editor.history.save())))
    assert.deepEqual(restored.snapshot(), after)
    assert.equal(restored.history.undoLabel, "Set end")
    assert.equal(restored.history.redoLabel, "Add stop")

    restored.undo()
    restored.undo()
    assert.deepEqual(restored.snapshot(), simpleEditor().snapshot())
})

test("saved history that cannot be read is dropped as a whole", () => {
    const good = { label: "Add way", ways: [{ id: "1", nodes: [1, 2], before: false, after: true }] }
    for (const saved of [
        undefined,
        null,
        "x",
        { undo: [good] },
        { undo: [good, { label: 5 }], redo: [] },
        { undo: [{ label: "x", ways: [{ id: 1, before: false, after: true }] }], redo: [] },
        { undo: [{ label: "x", stops: [{ key: "node,1", before: 0, after: 1 }] }], redo: [] },
        { undo: [{ label: "x", start: { before: { id: 5 }, after: null } }], redo: [] },
        { undo: [{ label: "x", ways: "nope" }], redo: [] },
    ]) {
        const history = createHistory()
        history.load(saved)
        assert.equal(history.undoLabel, null, JSON.stringify(saved))
    }

    const history = createHistory()
    history.load({ undo: [good], redo: [{ label: "Set start", start: { before: { id: "1" }, after: { id: "2", nodes: [2, 3] } } }] })
    assert.equal(history.undoLabel, "Add way")
    assert.equal(history.redoLabel, "Set start")
})

test("a stop's entry and exit choice is undone and redone, and kept in saved history", () => {
    const stops = [collection(101, true), collection(102, true)]
    const state: HistoryState = { ways: loaded(piece("1", [1, 2], true)), stops, startWay: null, stopWay: null }
    const apply = (entry: HistoryEntry, direction: Direction) => {
        const changes = resolveEntry(entry, direction, state)
        for (const [i, choice] of changes.entryExit ?? []) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if (choice === null) delete stops[i]!.entryExit
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            else stops[i]!.entryExit = choice
        }
        return changes
    }

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const first = entryExitEntry("Set stop to entry only", stops[1]!, "entry_only")
    assert.deepEqual(first.entryExit, [{ key: "node,102", before: null, after: "entry_only" }])
    assert.deepEqual(apply(first, "redo"), { ways: [], stops: [], entryExit: [[1, "entry_only"]], points: [latLngOf(102)] })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(stops[1]!.entryExit, "entry_only")

    // the same choice again is no change
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.ok(isEmptyEntry(entryExitEntry("Set stop to entry only", stops[1]!, "entry_only")))

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const second = entryExitEntry("Set stop to exit only", stops[1]!, "exit_only")
    apply(second, "redo")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(stops[1]!.entryExit, "exit_only")
    apply(second, "undo")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(stops[1]!.entryExit, "entry_only")
    apply(first, "undo")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal("entryExit" in stops[1]!, false, "back to no choice")
    // undoing what is undone already changes nothing
    assert.deepEqual(apply(first, "undo").entryExit, [])

    const history = createHistory()
    history.load(JSON.parse(JSON.stringify({ undo: [first, second], redo: [] })))
    assert.equal(history.undoLabel, "Set stop to exit only")
    for (const bad of [{ key: "node,1", before: null, after: "sometimes" }, { key: 1, before: null, after: "entry_only" }, { key: "node,1", after: "entry_only" }]) {
        history.load({ undo: [{ label: "x", entryExit: [bad] }], redo: [] })
        assert.equal(history.undoLabel, null, JSON.stringify(bad))
    }
})

test("a turn-round point is undone and redone, and kept in saved history", () => {
    const state: HistoryState & { turnNodes: number[] } = { ways: loaded(piece("1", [1, 2], true), piece("2", [2, 3, 4], true)), stops: [], startWay: null, stopWay: null, turnNodes: [] }
    const apply = (entry: HistoryEntry, direction: Direction) => {
        const changes = resolveEntry(entry, direction, state)
        for (const [node, turn] of changes.turnNodes ?? []) state.turnNodes = turn ? [...state.turnNodes, node] : state.turnNodes.filter((n) => n !== node)
        return changes
    }

    const add = turnEntry("Add U-turn", 4, true, false)
    assert.deepEqual(add.turnNodes, [{ node: 4, before: false, after: true }])
    // where the node is, to show the change on the map
    assert.deepEqual(apply(add, "redo"), { ways: [], stops: [], turnNodes: [[4, true]], points: [latLngOf(4)] })
    assert.deepEqual(state.turnNodes, [4])

    // marking what is marked, or taking away what is not there, is no change
    assert.ok(isEmptyEntry(turnEntry("Add U-turn", 4, true, true)))
    assert.ok(isEmptyEntry(turnEntry("Remove U-turn", 2, false, false)))
    // and doing again what is done changes nothing
    assert.deepEqual(apply(add, "redo").turnNodes, [])

    const remove = turnEntry("Remove U-turn", 4, false, true)
    apply(remove, "redo")
    assert.deepEqual(state.turnNodes, [])
    apply(remove, "undo")
    assert.deepEqual(state.turnNodes, [4])
    apply(add, "undo")
    assert.deepEqual(state.turnNodes, [])

    // a node that is on no loaded way changes all the same, with nowhere to show
    assert.deepEqual(apply(turnEntry("Add U-turn", 99, true, false), "redo"), { ways: [], stops: [], turnNodes: [[99, true]], points: [] })
    // a state from before there were any has none
    assert.deepEqual(resolveEntry(add, "undo", { ways: state.ways, stops: [], startWay: null, stopWay: null }).turnNodes, [])
    // an entry of another kind does not mention them
    assert.equal("turnNodes" in resolveEntry(waysEntry("Add way", [], true), "redo", state), false)

    const history = createHistory()
    history.load(JSON.parse(JSON.stringify({ undo: [add, remove], redo: [] })))
    assert.equal(history.undoLabel, "Remove U-turn")
    for (const bad of [{ node: "4", before: false, after: true }, { node: 4, before: 0, after: 1 }, { before: false, after: true }, null]) {
        history.load({ undo: [{ label: "x", turnNodes: [bad] }], redo: [] })
        assert.equal(history.undoLabel, null, JSON.stringify(bad))
    }
})

// --- the draft ---

// a stand-in with what drafts.ts uses
const storage = new Map<string, string>()
globalThis.localStorage = {
    get length() {
        return storage.size
    },
    key: (i: number) => [...storage.keys()][i] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, String(value)),
    removeItem: (key: string) => storage.delete(key),
// TODO(ts-migration): cast to unknown as Storage, not checked
} as unknown as Storage
const { listDrafts, loadDraft, relationIdOfDraftKey, removeDraft, saveDraft } = await import("../src/core/drafts.ts")

beforeEach(() => storage.clear())

const draftOf = (relationId: number, extra: Partial<NewDraft> = {}): NewDraft => ({ relationId, nameOrRef: `Line ${relationId}`, ways: { 1: true }, stops: [], ...extra })

test("a draft keeps the history", () => {
    const history = { undo: [{ label: "Add way", ways: [{ id: "1", nodes: [1, 2], before: false, after: true }] }], redo: [] }
    assert.equal(saveDraft(draftOf(7, { history })), true)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.deepEqual(loadDraft(7)!.history, history)
    assert.equal(loadDraft(8), null)
})

test("each relation has its own draft: saving one leaves the others", () => {
    saveDraft(draftOf(7))
    saveDraft(draftOf(7))
    assert.deepEqual(listDrafts().map((d) => d.relationId), [7])

    saveDraft(draftOf(8))
    assert.deepEqual(listDrafts().map((d) => d.relationId).sort(), [7, 8])
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(loadDraft(7)!.relationId, 7)
    removeDraft(7)
    removeDraft(8)

    // other things in the storage are left alone
    storage.set("relatify.settings", "{}")
    saveDraft(draftOf(9))
    assert.equal(storage.get("relatify.settings"), "{}")

    removeDraft(9)
    assert.deepEqual(listDrafts(), [])
})

test("the relation of a draft's storage key, as a storage event names it", () => {
    saveDraft(draftOf(7))
    const [key] = storage.keys()
    assert.equal(relationIdOfDraftKey(key), 7)
    for (const other of [null, "humpty.settings", "humpty.draft.", "humpty.draft.x", "humpty.draft.07", "relatify.draft.7"])
        // TODO(ts-migration): cast to string, not checked
        assert.equal(relationIdOfDraftKey(other), null, other as string)
})

test("a draft that does not fit is reported", () => {
    const setItem = localStorage.setItem
    localStorage.setItem = () => {
        throw new Error("QuotaExceededError")
    }
    const error = console.error
    console.error = () => {}
    try {
        assert.equal(saveDraft(draftOf(7)), false)
    } finally {
        localStorage.setItem = setItem
        console.error = error
    }
})
