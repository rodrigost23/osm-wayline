// Recorded network traffic, replayed in place of the real servers: the
// recorded routes (tests/recorded) and the routing benchmark
// (tests/benchmark). A recording is { request key: response text }, stored
// gzipped under tests/fixtures, which is not in the repository (it is
// OpenStreetMap data, and large).
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { gunzipSync, gzipSync } from "node:zlib"
import type { Transport } from "../../src/engine/net.ts"

// request key -> response text
export type Recording = Record<string, string>

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..")
export const FIXTURES = join(ROOT, "tests/fixtures")

// --- request keys ---

const overpassKey = (query: string): string => `overpass:${createHash("sha256").update(query).digest("hex")}`

const osmKey = (method: string, url: string): string => {
    const { pathname, searchParams } = new URL(url)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const parts = [...searchParams].map(([k, v]) => [k, v.split(",").sort().join(",")]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1))
    return `osm:${method} ${pathname.replace(/^\/api/, "")}?${parts.map(([k, v]) => `${k}=${v}`).join("&")}`
}

export const requestKey = (method: string, url: string, body: string | null): string => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (body?.startsWith("data=")) return overpassKey(new URLSearchParams(body).get("data")!)
    return osmKey(method, url)
}

// --- the recorded routes' fixtures, one file a relation ---

export const fixturePath = (relationId: number | string): string => join(FIXTURES, `${relationId}.json.gz`)
export const loadFixture = (relationId: number | string): Recording => JSON.parse(gunzipSync(readFileSync(fixturePath(relationId))).toString("utf8"))

export const saveFixture = (relationId: number | string, data: Recording): void => {
    mkdirSync(FIXTURES, { recursive: true })
    const sorted = Object.fromEntries(Object.entries(data).sort((a, b) => (a[0] < b[0] ? -1 : 1)))
    writeFileSync(fixturePath(relationId), gzipSync(JSON.stringify(sorted), { level: 9 }))
}

// --- transports ---

export const replayTransport =
    (fixture: Recording): Transport =>
    async (method, url, body) => {
    const key = requestKey(method, url, body)
    if (!(key in fixture)) throw new Error(`No recorded response for ${key.slice(0, 80)}`)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    return { status: 200, text: fixture[key]! }
}

export const recordTransport =
    (fixture: Recording, live: Transport): Transport =>
    async (method, url, body, headers, timeout) => {
    const response = await live(method, url, body, headers, timeout)
    if (response.status === 200) fixture[requestKey(method, url, body)] = response.text
    return response
}

// --- recording ---

const PUBLIC_OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"]

const readTrimmed = (path: string): string | null => {
    try {
        return readFileSync(path, "utf8").trim() || null
    } catch {
        return null
    }
}

// The Overpass endpoints to record from: OVERPASS_URL (or OVERPASS_PRIMARY_URL)
// and OVERPASS_SECONDARY_URL, then .overpass-url and .overpass-secondary-url in
// the repository root, then public servers. They may be private: never print them.
export const overpassUrls = (): string[] =>
    [
        process.env["OVERPASS_URL"] || process.env["OVERPASS_PRIMARY_URL"] || readTrimmed(join(ROOT, ".overpass-url")),
        process.env["OVERPASS_SECONDARY_URL"] || readTrimmed(join(ROOT, ".overpass-secondary-url")),
        ...PUBLIC_OVERPASS,
    // TODO(ts-migration): cast to string[], not checked
    ].filter(Boolean) as string[]
