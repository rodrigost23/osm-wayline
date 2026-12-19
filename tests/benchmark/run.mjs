// The routing benchmark: how the route search does on real routes.
//
//   node tests/benchmark/run.mjs record               query live servers for the relations not recorded yet
//   node tests/benchmark/run.mjs run [out.json]       measure, print the summary, write the results
//   node tests/benchmark/run.mjs compare a.json b.json   what changed from one run to another
//
// "run" takes --limit N and --extra-limit N, the most steps a search may take,
// and one with extra ways selected (defaults: see measure.mjs), and
// --only id,id to measure some of the relations.
//
// The relations are listed in relations.mjs. What is measured, and what the
// words of the summary mean, is in measure.mjs. To judge a change to the
// search: "run" before and after it, then "compare" the two.
//
// When recording, the Overpass endpoints are those that overpassUrls in
// support/recordings.mjs gives. They may be private and are never printed.
import { readFileSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { createEngine } from "../../static/js/engine/engine.js"
import { fetchTransport } from "../../static/js/engine/net.js"
import { overpassUrls, recordTransport } from "../support/recordings.mjs"
import { EXTRA_STEP_LIMIT, STEP_LIMIT } from "./measure.mjs"
import { haveRecording, saveRecording } from "./recordings.mjs"
import { RELATIONS } from "./relations.mjs"

// Runs zero-argument async functions, at most `limit` at a time.
const gather = async (calls, limit) => {
    let next = 0
    const worker = async () => {
        while (next < calls.length) await calls[next++]()
    }
    await Promise.all(Array.from({ length: Math.min(limit, calls.length) }, worker))
}

// Records the relations that have no recording yet. -> how many failed
export const record = async () => {
    const missing = RELATIONS.filter(([relationId]) => !haveRecording(relationId))
    let failed = 0
    const one = (relationId, group) => async () => {
        const recording = {}
        const engine = createEngine({ transport: recordTransport(recording, fetchTransport) })
        await engine.call("configure", { overpassUrls: overpassUrls() })
        const answer = await engine.dispatch("query", { relationId })
        if (answer.ok) {
            saveRecording(relationId, recording)
            console.error(`recorded ${relationId} (${group}): ${Object.keys(recording).length} responses`)
        } else {
            failed++
            console.error(`not recorded ${relationId} (${group}): ${answer.error.status} ${answer.error.detail.slice(0, 100)}`)
        }
    }
    // a few at a time: each is one large download and many small ones
    await gather(
        missing.map(([relationId, group]) => one(relationId, group)),
        3,
    )
    console.error(`\n${missing.length - failed} recorded, ${failed} failed, ${RELATIONS.length - missing.length} were there`)
    return failed
}

// Measures the recorded relations, each on one of a few threads.
// -> { limit, extraLimit, results: { relation id: result (see measure.mjs), or { error } } }
export const run = async ({ limit = STEP_LIMIT, extraLimit = EXTRA_STEP_LIMIT, only = null } = {}) => {
    const queue = RELATIONS.map(([relationId]) => relationId).filter((relationId) => haveRecording(relationId) && (!only || only.includes(relationId)))
    const results = {}
    let done = 0
    const thread = () =>
        new Promise((resolve, reject) => {
            const worker = new Worker(new URL("./worker.mjs", import.meta.url))
            const next = () => {
                if (queue.length === 0) return worker.terminate().then(resolve)
                worker.postMessage({ relationId: queue.shift(), limits: { limit, extraLimit } })
            }
            worker.on("message", ({ relationId, result, error }) => {
                results[relationId] = result ?? { id: relationId, error }
                process.stderr.write(`\r${++done} measured`)
                next()
            })
            worker.on("error", reject)
            next()
        })
    await Promise.all(Array.from({ length: Math.max(1, Math.min(availableParallelism() - 1, 8, queue.length)) }, thread))
    process.stderr.write("\n")
    return { limit, extraLimit, results }
}

const number = (value) => value.toLocaleString("en-US")
const tally = (values) => {
    const counts = new Map()
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
    return [...counts].sort((a, b) => b[1] - a[1])
}
const lines = (counts) => counts.map(([name, count]) => `    ${String(count).padStart(4)}  ${name}`).join("\n")
const ids = (list) => list.map((result) => result.id).join(", ")

// The outcomes of measure.outcomeOf, in the words of the summary.
const OUTCOMES = {
    unchanged: "unchanged: the extra is left unused",
    alternative: "another one, which takes an extra way and drives nothing again",
    loop: "one that drives a way again to take an extra way in",
    "end not reached": "one that does not reach the end",
    other: "another one over the ways of the route",
    limit: "not found before the search is given up",
}
const worded = (outcome) => OUTCOMES[outcome] ?? outcome

// The summary of a run, as text.
export const summarize = ({ limit, extraLimit, results }) => {
    const all = Object.values(results)
    const failed = all.filter((result) => result.error)
    const measured = all.filter((result) => !result.error)
    const walks = measured.filter((result) => result.mapped === "ok")
    const same = walks.filter((result) => result.path === "same")
    const withExtra = same.filter((result) => result.extra.ways > 0)
    const notRecorded = RELATIONS.filter(([relationId]) => !haveRecording(relationId)).length

    const out = []
    out.push(`${measured.length} relations measured${notRecorded ? `, ${notRecorded} not recorded` : ""}. A search is given up after ${number(limit)} steps, one with extra ways after ${number(extraLimit)}.`)
    for (const result of failed) out.push(`    failed: ${result.id}: ${result.error}`)

    out.push(`\nThe way members are a path that can be driven: ${walks.length}. In the others, the list`)
    out.push(lines(tally(measured.filter((result) => result.mapped !== "ok").map((result) => result.mapped))))

    out.push(`\nThe search between the ends of the mapped path (${walks.length}) finds`)
    out.push(
        lines(
            [
                ["the same path", same],
                ["another path", walks.filter((result) => result.path === "different")],
                ["no path before it is given up", walks.filter((result) => result.path === "limit")],
            ].map(([name, list]) => [list === same || list.length === 0 ? name : `${name}: ${ids(list)}`, list.length]),
        ),
    )
    out.push(`  The stop members, where the path is the same: ${tally(same.map((result) => result.stopList)).map(([name, count]) => `${count} ${name}`).join(", ")}`)
    const otherEnds = walks.filter((result) => !result.defaultEnds)
    if (otherEnds.length > 0) out.push(`  The editor picks other ends than the mapped ones: ${ids(otherEnds)}`)

    const bySteps = [...measured].sort((a, b) => a.steps - b.steps)
    if (bySteps.length > 0) {
        const at = (share) => bySteps[Math.min(bySteps.length - 1, Math.floor(share * bySteps.length))]
        out.push(`\nSteps of those searches: half under ${number(at(0.5).steps)}, nine in ten under ${number(at(0.9).steps)}, the most ${number(bySteps.at(-1).steps)} (${bySteps.at(-1).id})`)
        const many = bySteps.filter((result) => result.steps > 100_000).reverse()
        if (many.length > 0) out.push(`  Over 100,000: ${many.map((result) => `${result.id} (${number(result.steps)}, ${(result.ms / 1000).toFixed(1)} s)`).join(", ")}`)
    }

    const breaking = measured.filter((result) => result.warnings?.turn_restriction_broken)
    const keptOut = measured.filter((result) => result.warnings?.turn_restriction_avoided)
    if (breaking.length > 0) out.push(`\nThe route breaks a turn restriction in ${breaking.length} relation(s): ${ids(breaking)}`)
    if (keptOut.length > 0) out.push(`${breaking.length > 0 ? "" : "\n"}A turn restriction is in the way of an unused way in ${keptOut.length} relation(s): ${ids(keptOut)}`)
    const doubling = measured.filter((result) => result.warnings?.doubled_back)
    if (doubling.length > 0) out.push(`\nThe route drives ways out and back for no stop in ${doubling.length} relation(s): ${ids(doubling)}`)

    const one = new Map()
    for (const result of withExtra) for (const [outcome, count] of Object.entries(result.extra.one)) one.set(outcome, (one.get(outcome) ?? 0) + count)
    const searches = [...one.values()].reduce((sum, count) => sum + count, 0)
    out.push(`\nWith one extra way selected (${searches} searches on ${withExtra.length} relations), the path is`)
    out.push(lines([...one].sort((a, b) => b[1] - a[1]).map(([outcome, count]) => [worded(outcome), count])))
    out.push(`\nWith all extra ways selected (${withExtra.length} relations), the path is`)
    out.push(lines(tally(withExtra.map((result) => worded(result.extra.all.outcome)))))

    return out.join("\n")
}

// What differs between two runs, relation by relation, as text. Times are
// not compared, and steps only where they differ by more than half.
export const compare = (first, second) => {
    const state = (result) => (!result ? "not measured" : result.error ? `failed: ${result.error}` : "measured")
    const extraOne = (result) =>
        Object.entries(result.extra?.one ?? {})
            .sort()
            .map(([outcome, count]) => `${count} ${outcome}`)
            .join(", ")
    const stepsDiffer = (a, b) => a !== undefined && b !== undefined && Math.max(a, b) > 1000 && Math.max(a, b) > 1.5 * Math.min(a, b)

    const out = []
    let changed = 0
    for (const relationId of [...new Set([...Object.keys(first.results), ...Object.keys(second.results)])].sort((a, b) => a - b)) {
        const a = first.results[relationId]
        const b = second.results[relationId]
        const differences = []
        const differ = (name, before, after) => {
            if (before !== after) differences.push(`${name}: ${before || "-"} -> ${after || "-"}`)
        }

        if (state(a) !== "measured" || state(b) !== "measured") {
            if (state(a) !== state(b)) differences.push(`${state(a)} -> ${state(b)}`)
        } else {
            differ("way members", a.mapped, b.mapped)
            differ("path", a.path, b.path)
            differ("turn restrictions broken", a.warnings?.turn_restriction_broken, b.warnings?.turn_restriction_broken)
            differ("ways driven out and back for no stop", a.warnings?.doubled_back, b.warnings?.doubled_back)
            // what is only measured where the path is the same as mapped
            if (a.path === "same" && b.path === "same") {
                differ("stop members", a.stopList, b.stopList)
                differ("one extra way", extraOne(a), extraOne(b))
                differ("all extra ways", a.extra.all?.outcome, b.extra.all?.outcome)
                if (stepsDiffer(a.extra.all?.steps, b.extra.all?.steps))
                    differences.push(`steps with all extra ways: ${number(a.extra.all.steps)} -> ${number(b.extra.all.steps)}`)
            }
            if (stepsDiffer(a.steps, b.steps)) differences.push(`steps: ${number(a.steps)} -> ${number(b.steps)}`)
        }

        if (differences.length === 0) continue
        changed++
        const name = b?.name || a?.name
        out.push(`${relationId}${name ? ` (${name})` : ""}`)
        for (const difference of differences) out.push(`    ${difference}`)
    }
    out.push(`${out.length > 0 ? "\n" : ""}${changed} relation(s) differ`)
    return out.join("\n")
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [mode, ...rest] = process.argv.slice(2)
    const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))
    const option = (name) => {
        const at = rest.indexOf(name)
        return at === -1 ? null : rest.splice(at, 2)[1]
    }

    if (mode === "record") process.exit((await record()) ? 1 : 0)
    else if (mode === "run") {
        const limit = option("--limit")
        const extraLimit = option("--extra-limit")
        const only = option("--only")
        const result = await run({
            limit: limit ? Number(limit) : STEP_LIMIT,
            extraLimit: extraLimit ? Number(extraLimit) : EXTRA_STEP_LIMIT,
            only: only ? only.split(",").map(Number) : null,
        })
        console.log(summarize(result))
        if (rest[0]) writeFileSync(rest[0], JSON.stringify(result))
    } else if (mode === "compare" && rest.length === 2) console.log(compare(readJson(rest[0]), readJson(rest[1])))
    else {
        console.error("usage: run.mjs record | run [out.json] [--limit steps] [--extra-limit steps] [--only id,id] | compare a.json b.json")
        process.exit(2)
    }
}
