// The OpenStreetMap login (static/js/auth.js, page code).
import assert from "node:assert/strict"
import { test } from "node:test"

import { KEY_PREFIX } from "../static/js/core/storageKeys.js"
import { fakeStorage } from "./support/storage.mjs"

const storage = fakeStorage()
globalThis.sessionStorage = storage
globalThis.localStorage = fakeStorage()

let assigned = []
let replacedUrl = null

// Opens the page at href; location.assign pushes its target to assigned.
const openAt = (href) => {
    const url = new URL(href)
    globalThis.window = {
        location: {
            origin: url.origin,
            pathname: url.pathname,
            search: url.search,
            hash: url.hash,
            assign: (target) => assigned.push(target),
        },
        history: {
            replaceState: (state, title, url) => {
                replacedUrl = url
            },
        },
    }
}

openAt("https://watmildon.github.io/humPTy-osm/index.html")
const { login, completeLogin } = await import("../static/js/auth.js")

test("login sends the directory address as the redirect URI when the page is opened as .../index.html", async () => {
    await login()
    const target = new URL(assigned.at(-1))
    assert.equal(target.searchParams.get("redirect_uri"), "https://watmildon.github.io/humPTy-osm/")
})

test("login sends the directory address as the redirect URI when the page is opened as .../", async () => {
    openAt("https://watmildon.github.io/humPTy-osm/")
    await login()
    const target = new URL(assigned.at(-1))
    assert.equal(target.searchParams.get("redirect_uri"), "https://watmildon.github.io/humPTy-osm/")
})

test("the token exchange uses the same redirect URI", async () => {
    storage.setItem(`${KEY_PREFIX}oauthPending`, JSON.stringify({ state: "xyz", verifier: "verifier", search: "?relation=5", hash: "" }))
    openAt("https://watmildon.github.io/humPTy-osm/?code=abc&state=xyz")
    let tokenRequest = null
    globalThis.fetch = async (url, options) => {
        tokenRequest = { url, options }
        return { ok: true, status: 200, json: async () => ({ access_token: "token" }) }
    }
    const error = await completeLogin()
    assert.equal(error, null)
    assert.equal(tokenRequest.url, "https://www.openstreetmap.org/oauth2/token")
    assert.equal(tokenRequest.options.body.get("redirect_uri"), "https://watmildon.github.io/humPTy-osm/")
    assert.equal(tokenRequest.options.body.get("code"), "abc")
    assert.equal(tokenRequest.options.body.get("code_verifier"), "verifier")
    assert.equal(replacedUrl, "/humPTy-osm/?relation=5")
})
