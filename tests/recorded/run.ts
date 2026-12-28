// Runs the recorded routes (scenarios.ts) through the engine.
//
//   node tests/recorded/run.ts record              query live servers and store fixtures
//   node tests/recorded/run.ts replay [out.json]   replay the fixtures, write the results
//   node tests/recorded/run.ts compare a.json b.json
//   node tests/recorded/run.ts topup [--known results.json]
//                                                 add missing OpenStreetMap reads to the fixtures
//
// "topup" replays the fixtures, and fetches only what they lack of these
// read-only OpenStreetMap API calls, from api.openstreetmap.org: elements by
// id (nodes.json, ways.json, relations.json) and relation/{id}/full.json. It
// adds them, and changes no response that is there. Anything else missing (an
// Overpass query, any other call) stops it, and then nothing is saved, unless
// it is in a step that failed in the same way in the --known results already
// (a recording that was never complete): that is reported, and still nothing
// is added for it; what such a step alone read is not added either. What it adds is OpenStreetMap as it is on the day it runs,
// not as it was when the rest was recorded.
//
// When recording, the Overpass endpoints are those that overpassUrls in
// support/recordings.ts gives. They may be private and are never printed.
import { readFileSync, writeFileSync } from "node:fs"
import { createEngine } from "../../src/engine/engine.ts"
import type { Engine } from "../../src/engine/engine.ts"
import { fetchTransport } from "../../src/engine/net.ts"
import type { Transport } from "../../src/engine/net.ts"
import type { Recording } from "../support/recordings.ts"
import { loadFixture, overpassUrls, recordTransport, replayTransport, requestKey, saveFixture } from "../support/recordings.ts"
import { RELATIONS, errorOf, firstDifference, isObject, normalize, runRelation } from "./scenarios.ts"

// The results of a run: relation id -> step -> its result, as JSON.
type Results = Record<string, Record<string, unknown>>
// What topup added, and the steps that used it, and what it refused.
type Added = { key: string; steps: Set<number | null> }
type Refused = { key: string; step: number | null }

const runAll = async (mode: string): Promise<Results> => {
    const results: Results = {}
    for (const [relationId, description] of RELATIONS) {
        const fixture: Recording = mode === "record" ? {} : loadFixture(relationId)
        const engine = createEngine({ transport: mode === "record" ? recordTransport(fixture, fetchTransport) : replayTransport(fixture) })
        if (mode === "record") await engine.call("configure", { overpassUrls: overpassUrls() })

        results[relationId] = (await runRelation(engine, relationId)).results

        if (mode === "record") {
            saveFixture(relationId, fixture)
            console.error(`recorded ${relationId} (${description}): ${Object.keys(fixture).length} responses`)
        }
    }
    return results
}

// The calls that "topup" may add, by path, on the OpenStreetMap API only.
const TOPUP_ORIGIN = "https://api.openstreetmap.org"
const TOPUP_PATHS = [/^\/api\/0\.6\/(nodes|ways|relations)\.json$/, /^\/api\/0\.6\/relation\/\d+\/full\.json$/]

// Replays the fixture; a missing call of the kinds above is fetched with
// live and added to it, any other is refused. added: { key, steps }, steps
// being the numbers of the steps (step()) that used it; refused: { key, step }.
const topupTransport =
    (fixture: Recording, added: Added[], refused: Refused[], live: Transport, step: () => number | null = () => null): Transport =>
    async (method, url, body, headers, timeout) => {
    const key = requestKey(method, url, body)
    if (key in fixture) {
        added.find((entry) => entry.key === key)?.steps.add(step())
        const recorded = fixture[key]
        if (recorded === undefined) throw new Error(`The recording has no answer for ${key.slice(0, 80)}`)
        return { status: 200, text: recorded }
    }

    const { origin, pathname } = new URL(url)
    const allowed = method === "GET" && !body && origin === TOPUP_ORIGIN && TOPUP_PATHS.some((path) => path.test(pathname)) && !headers?.["Authorization"]
    if (!allowed) {
        refused.push({ key, step: step() })
        throw new Error(`Not added: ${key.slice(0, 80)}`)
    }
    const response = await live(method, url, body, headers, timeout)
    if (response.status !== 200) {
        // the replay only knows answers of 200
        refused.push({ key: `${key} (status ${response.status})`, step: step() })
        throw new Error(`Not added: status ${response.status}`)
    }
    fixture[key] = response.text
    added.push({ key, steps: new Set([step()]) })
    return response
}

// Tops up every fixture, and saves them only when nothing was refused and
// every step succeeds, but for steps that failed in the same way in known
// (results as replay writes them). -> true when saved
const topupAll = async (known: Results = {}): Promise<boolean> => {
    const fixtures: Record<string, Recording> = {}
    let ok = true
    for (const [relationId, description] of RELATIONS) {
        const fixture = loadFixture(relationId)
        const added: Added[] = []
        const refused: Refused[] = []
        let calls = 0
        const engine = createEngine({ transport: topupTransport(fixture, added, refused, fetchTransport, () => calls - 1) })
        // counts the steps, which are dispatched one at a time
        const counted: Pick<Engine, "dispatch"> = { dispatch: (...args) => (calls++, engine.dispatch(...args)) }
        const { results } = await runRelation(counted, relationId)
        const names = Object.keys(results)
        // the name of a step by its number, if it is one
        const nameOf = (step: number | null): string | undefined => (step === null ? undefined : names[step])
        const failedBefore = (name: string | undefined): boolean => {
            const error = name === undefined ? undefined : errorOf(results[name])
            return name !== undefined && Boolean(error) && errorOf(known[relationId]?.[name]) === error
        }
        // the steps that failed, with their errors
        const failed = names.flatMap((name) => {
            const error = errorOf(results[name])
            return error ? [{ name, error }] : []
        })
        // nothing is added for a step that failed: what only such steps used goes again
        const kept = added.filter(({ steps }) =>
            [...steps].some((step) => {
                const name = nameOf(step)
                return name === undefined || !failed.some((failure) => failure.name === name)
            }),
        )
        const dropped = added.filter((entry) => !kept.includes(entry))
        for (const { key } of dropped) delete fixture[key]
        console.error(`${relationId} (${description}): ${kept.length} added, ${refused.length} refused, ${failed.length} step(s) failed`)
        for (const { key } of kept) console.error(`    added   ${key.slice(0, 120)}`)
        for (const { key } of dropped) console.error(`    dropped ${key.slice(0, 120)} (used only in steps that failed)`)
        for (const { key, step } of refused) console.error(`    refused ${key.slice(0, 120)} (in ${nameOf(step) ?? "?"}${failedBefore(nameOf(step)) ? ", which failed so before" : ""})`)
        for (const { name, error } of failed) console.error(`    ${name}: ${error.slice(0, 120)}${failedBefore(name) ? " (failed so before)" : ""}`)
        if (refused.some(({ step }) => !failedBefore(nameOf(step))) || failed.some(({ name }) => !failedBefore(name))) ok = false
        fixtures[relationId] = fixture
    }
    if (!ok) {
        console.error("\nNothing saved.")
        return false
    }
    for (const [relationId, fixture] of Object.entries(fixtures)) saveFixture(relationId, fixture)
    console.error("\nSaved.")
    return true
}

const compare = (first: Results, second: Results, floatTolerance = 1e-9): number => {
    let failures = 0
    for (const [relationId, description] of RELATIONS) {
        const a = first[relationId] ?? {}
        const b = second[relationId] ?? {}
        for (const name of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
            const diff = firstDifference(normalize(name, a[name]), normalize(name, b[name]), name, floatTolerance)
            const error = errorOf(a[name])
            const note = !diff && error ? `  (both fail: ${error.slice(0, 70)})` : ""
            console.log(`${diff ? "DIFF" : "ok  "} ${relationId} ${description.padEnd(28)} ${name.padEnd(11)}${note}`)
            if (diff) {
                failures += 1
                console.log(`       ${diff}`)
            }
        }
    }
    console.log(`\n${failures} difference(s)`)
    return failures
}

// the file name of the script that node was started with
const started = process.argv[1]?.replaceAll("\\", "/").split("/").pop()
if (process.argv[1] && started !== undefined && import.meta.url.endsWith(started)) {
    const [mode, ...rest] = process.argv.slice(2)
    // the results in a file that replay wrote
    const readResults = (path: string): Results => {
        const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
        if (!isObject(parsed)) throw new Error(`${path} does not hold results`)
        return Object.fromEntries(
            Object.entries(parsed).map(([relationId, steps]) => {
                if (isObject(steps)) return [relationId, steps]
                throw new Error(`${path} does not hold the results of ${relationId}`)
            }),
        )
    }

    if (mode === "compare") {
        const [before, after] = rest
        if (before === undefined || after === undefined) throw new Error("compare takes two files")
        process.exit(compare(readResults(before), readResults(after)) ? 1 : 0)
    } else if (mode === "topup") {
        const knownAt = rest.indexOf("--known")
        const knownPath = knownAt === -1 ? null : rest[knownAt + 1]
        if (knownPath === undefined) throw new Error("--known takes a file")
        process.exit((await topupAll(knownPath === null ? {} : readResults(knownPath))) ? 0 : 1)
    }
    else if (mode === "record" || mode === "replay") {
        const results = await runAll(mode)
        if (rest[0]) writeFileSync(rest[0], JSON.stringify(results))
    } else {
        console.error("usage: run.ts record | replay [out.json] | compare a.json b.json | topup [--known results.json]")
        process.exit(2)
    }
}
