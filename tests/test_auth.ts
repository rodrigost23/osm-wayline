// The OpenStreetMap login (src/auth.ts, page code).
import assert from "node:assert/strict"
import { test } from "node:test"

import { KEY_PREFIX } from "../src/core/storageKeys.ts"
import { fakeStorage } from "./support/storage.ts"

const storage = fakeStorage()
// TODO(ts-migration): cast to unknown as Storage, not checked
globalThis.sessionStorage = storage as unknown as Storage
// TODO(ts-migration): cast to unknown as Storage, not checked
globalThis.localStorage = fakeStorage() as unknown as Storage

let assigned: string[] = []
// TODO(ts-migration): cast to string | URL | null | undefined, not checked
let replacedUrl = null as string | URL | null | undefined

// Opens the page at href; location.assign pushes its target to assigned.
const openAt = (href: string): void => {
    const url = new URL(href)
    globalThis.window = {
        location: {
            origin: url.origin,
            pathname: url.pathname,
            search: url.search,
            hash: url.hash,
            assign: (target: string) => assigned.push(target),
        },
        history: {
            replaceState: (_state: unknown, _title: string, url?: string | URL | null) => {
                replacedUrl = url
            },
        },
    // TODO(ts-migration): cast to unknown as Window & typeof globalThis, not checked
    } as unknown as Window & typeof globalThis
}

openAt("https://watmildon.github.io/humPTy-osm/index.html")
const { login, completeLogin } = await import("../src/auth.ts")

test("login sends the directory address as the redirect URI when the page is opened as .../index.html", async () => {
    await login()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const target = new URL(assigned.at(-1)!)
    assert.equal(target.searchParams.get("redirect_uri"), "https://watmildon.github.io/humPTy-osm/")
})

test("login sends the directory address as the redirect URI when the page is opened as .../", async () => {
    openAt("https://watmildon.github.io/humPTy-osm/")
    await login()
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const target = new URL(assigned.at(-1)!)
    assert.equal(target.searchParams.get("redirect_uri"), "https://watmildon.github.io/humPTy-osm/")
})

test("the token exchange uses the same redirect URI", async () => {
    storage.setItem(`${KEY_PREFIX}oauthPending`, JSON.stringify({ state: "xyz", verifier: "verifier", search: "?relation=5", hash: "" }))
    openAt("https://watmildon.github.io/humPTy-osm/?code=abc&state=xyz")
    // TODO(ts-migration): cast to { url: string | URL | Request; options: any } | null, not checked
    let tokenRequest = null as { url: string | URL | Request; options: any } | null
    globalThis.fetch = async (url: string | URL | Request, options?: any): Promise<any> => {
        tokenRequest = { url, options }
        return { ok: true, status: 200, json: async () => ({ access_token: "token" }) }
    }
    const error = await completeLogin()
    assert.equal(error, null)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(tokenRequest!.url, "https://www.openstreetmap.org/oauth2/token")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(tokenRequest!.options.body.get("redirect_uri"), "https://watmildon.github.io/humPTy-osm/")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(tokenRequest!.options.body.get("code"), "abc")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    assert.equal(tokenRequest!.options.body.get("code_verifier"), "verifier")
    assert.equal(replacedUrl, "/humPTy-osm/?relation=5")
})
