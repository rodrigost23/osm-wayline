// Browser storage keys after the rename: values kept under the old
// "relatify." names are moved to "humpty." names (page code).
import assert from "node:assert/strict"
import { test } from "node:test"
import { fakeStorage } from "./support/storage.ts"

// Loading the module moves what is in the global storages.
const local = fakeStorage({ "relatify.osmAccessToken": "token", baseLayer: "OpenStreetMap" })
const session = fakeStorage({ "relatify.oauthPending": "{}" })
// the fake has what the module uses of a Storage, not all of it
// TODO(ts-migration): cast to unknown as Storage, not checked
globalThis.localStorage = local as unknown as Storage
// TODO(ts-migration): cast to unknown as Storage, not checked
globalThis.sessionStorage = session as unknown as Storage
const { KEY_PREFIX, moveOldKeys } = await import("../src/core/storageKeys.ts")

test("loading the module moves the old keys of both storages", () => {
    assert.equal(KEY_PREFIX, "humpty.")
    assert.deepEqual(Object.fromEntries(local.map), { "humpty.osmAccessToken": "token", baseLayer: "OpenStreetMap" })
    assert.deepEqual(Object.fromEntries(session.map), { "humpty.oauthPending": "{}" })
})

test("every old key moves, whatever comes after the prefix", () => {
    const storage = fakeStorage({
        "relatify.osmAccessToken": "token",
        "relatify.draft.123": '{"relationId":123}',
        "relatify.overpassUrls": "https://example.org/a\nhttps://example.org/b",
        "relatify.downloadSource": "postpass",
        "relatify.postpassUrl": "https://example.org/p",
    })
    moveOldKeys(storage)
    assert.deepEqual(Object.fromEntries(storage.map), {
        "humpty.osmAccessToken": "token",
        "humpty.draft.123": '{"relationId":123}',
        "humpty.overpassUrls": "https://example.org/a\nhttps://example.org/b",
        "humpty.downloadSource": "postpass",
        "humpty.postpassUrl": "https://example.org/p",
    })
})

test("a value already under the new key wins, and the old one is removed", () => {
    const storage = fakeStorage({ "relatify.downloadSource": "postpass", "humpty.downloadSource": "overpass" })
    moveOldKeys(storage)
    assert.deepEqual(Object.fromEntries(storage.map), { "humpty.downloadSource": "overpass" })
})

test("other keys are left alone, and a second run changes nothing", () => {
    const storage = fakeStorage({ baseLayer: "OpenStreetMap DE", "relatifyish": "1", "relatify.postpassUrl": "u" })
    moveOldKeys(storage)
    moveOldKeys(storage)
    assert.deepEqual(Object.fromEntries(storage.map), { baseLayer: "OpenStreetMap DE", relatifyish: "1", "humpty.postpassUrl": "u" })
})

test("when the storage is full the value stays under the old key", () => {
    const storage = fakeStorage({ "relatify.draft.5": "big" })
    storage.setItem = () => {
        throw new Error("QuotaExceededError")
    }
    moveOldKeys(storage)
    assert.deepEqual(Object.fromEntries(storage.map), { "relatify.draft.5": "big" })
})
