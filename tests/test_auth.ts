// The OpenStreetMap login (src/auth.ts, page code): where its popup comes back
// to, and what the page is told of it. What passes between the two is osm-auth's.
import assert from "node:assert/strict"
import { test } from "node:test"

import { KEY_PREFIX } from "../src/core/storageKeys.ts"
import { fakeStorage } from "./support/storage.ts"

// where osm-auth keeps the token
const TOKEN_KEY = "https://www.openstreetmap.orgoauth2_access_token"

const storage = fakeStorage({ [`${KEY_PREFIX}osmAccessToken`]: "old" })
// TODO(ts-migration): cast to unknown as Storage, not checked
globalThis.localStorage = storage as unknown as Storage

// the popup that login opens, and then sends to OpenStreetMap
const popup = { location: { href: "" } }
// what the browser calls when another tab changes the storage
let storageChanged = (): void => {}
// TODO(ts-migration): cast to unknown as Window, not checked
globalThis.window = {
    location: { href: "https://example.org/wayline/index.html?relation=5" },
    screen: { width: 1000, height: 800 },
    open: () => popup,
    addEventListener: (type: string, listener: () => void) => {
        if (type === "storage") storageChanged = listener
    },
// TODO(ts-migration): cast to Window & typeof globalThis, not checked
} as unknown as Window & typeof globalThis

const { getAccessToken, login, logout, onAuthChange, redirectUri } = await import("../src/auth.ts")

let told = 0
onAuthChange(() => told++)

// Waits for the popup to be sent on, which is once the PKCE challenge is worked
// out, and answers as a user who refuses does. Returns where it was sent.
const refuseInPopup = async (): Promise<URL> => {
    while (!popup.location.href) await new Promise((resolve) => setTimeout(resolve, 5))
    const target = new URL(popup.location.href)
    popup.location.href = ""

    // what oauth-callback.html does with the address it is sent back to
    const answer = new URLSearchParams({ error: "access_denied", state: target.searchParams.get("state") ?? "" })
    const channel = new BroadcastChannel("osm-api-auth-complete")
    channel.postMessage(`https://example.org/wayline/oauth-callback.html?${answer}`)
    channel.close()
    return target
}

test("the popup comes back to the callback page beside the page", () => {
    const callback = "https://example.org/wayline/oauth-callback.html"
    assert.equal(redirectUri("https://example.org/wayline/"), callback)
    assert.equal(redirectUri("https://example.org/wayline/index.html?relation=5#there"), callback)
})

test("the token kept before osm-auth is removed", () => {
    assert.equal(storage.getItem(`${KEY_PREFIX}osmAccessToken`), null)
})

test("login sends a popup to OpenStreetMap, and rejects when the user refuses", async () => {
    const refused = assert.rejects(login(), { code: "access_denied" })
    const target = await refuseInPopup()
    assert.equal(target.origin + target.pathname, "https://www.openstreetmap.org/oauth2/authorize")
    assert.equal(target.searchParams.get("redirect_uri"), "https://example.org/wayline/oauth-callback.html")
    await refused
})

test("a sign-in in another tab is told once", () => {
    const before = told
    storage.setItem(TOKEN_KEY, "theirs")
    storageChanged()
    // a change of something else in the storage
    storageChanged()
    assert.equal(told, before + 1)
    assert.equal(getAccessToken(), "theirs")
})

test("login with a token kept drops it and opens the popup", async () => {
    storage.setItem(TOKEN_KEY, "kept")
    storageChanged()
    const before = told

    const refused = assert.rejects(login(), { code: "access_denied" })
    assert.equal(getAccessToken(), null)
    assert.equal(told, before + 1)
    await refuseInPopup()
    await refused
})

test("logout tells the listeners", () => {
    storage.setItem(TOKEN_KEY, "kept")
    storageChanged()
    const before = told
    logout()
    assert.equal(told, before + 1)
    assert.equal(getAccessToken(), null)
})
