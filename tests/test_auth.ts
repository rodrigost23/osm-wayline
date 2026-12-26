// The OpenStreetMap login (src/auth.ts, page code): where its popup comes back
// to, and what the page is told of it. What passes between the two is osm-auth's.
import assert from "node:assert/strict"
import { test } from "node:test"

import { KEY_PREFIX } from "../src/core/storageKeys.ts"
import { fakeStorage } from "./support/storage.ts"

const storage = fakeStorage({ [`${KEY_PREFIX}osmAccessToken`]: "old" })
globalThis.localStorage = storage as unknown as Storage

// the popup that login opens, and then sends to OpenStreetMap
const popup = { location: { href: "" } }
globalThis.window = {
    location: { href: "https://example.org/wayline/index.html?relation=5" },
    screen: { width: 1000, height: 800 },
    open: () => popup,
} as unknown as Window & typeof globalThis

const { getAccessToken, login, logout, onAuthChange, redirectUri } = await import("../src/auth.ts")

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
    // the popup is sent on once the PKCE challenge is worked out
    while (!popup.location.href) await new Promise((resolve) => setTimeout(resolve, 5))

    const target = new URL(popup.location.href)
    assert.equal(target.origin + target.pathname, "https://www.openstreetmap.org/oauth2/authorize")
    assert.equal(target.searchParams.get("redirect_uri"), "https://example.org/wayline/oauth-callback.html")

    // what oauth-callback.html does with the address it is sent back to
    const answer = new URLSearchParams({ error: "access_denied", state: target.searchParams.get("state") ?? "" })
    const channel = new BroadcastChannel("osm-api-auth-complete")
    channel.postMessage(`https://example.org/wayline/oauth-callback.html?${answer}`)
    await refused
    channel.close()
})

test("logout tells the listeners", () => {
    let told = 0
    onAuthChange(() => told++)
    logout()
    assert.equal(told, 1)
    assert.equal(getAccessToken(), null)
})
