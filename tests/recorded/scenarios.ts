// The recorded routes: a handful of real routes, run through the engine
// with recorded network traffic (tests/fixtures, see run.ts), and how their
// results are compared.
import { existsSync } from "node:fs"
import type { Engine, MethodModel, MethodResult } from "../../src/engine/engine.ts"
import { calcInput } from "../support/calcInput.ts"
import { fixturePath } from "../support/recordings.ts"

// PTv2 routes used as test data: [relation id, description]
export const RELATIONS: [relationId: number, description: string][] = [
    [6752443, "bus, Seattle"],
    [6833791, "bus, Seattle, short"],
    [5145486, "bus, Seattle, long"],
    [1621889, "bus, Krakow"],
    [4748655, "tram, Seattle"],
    [4566679, "tram, Portland, roundtrip"],
]

export const haveFixtures = () => RELATIONS.every(([relationId]) => existsSync(fixturePath(relationId)))

// --- scenario steps ---

// Shortens the route so that it ends part-way along an OSM way. Returns
// [new stop way id, way ids to deselect]. The generated change then has to
// split that way and update the other relations it belongs to.
const pickTruncation = (calcResult: MethodResult<"calc_route">): [string, Set<string>] | null => {
    const path = calcResult.ways.map((w) => w.way.id)
    // the way at which the route may end, from two thirds along, with the way after it
    const firstEnd = Math.floor((path.length * 2) / 3)
    let previous: string | undefined
    for (const [nextIndex, following] of path.entries()) {
        const current = previous
        previous = following
        if (nextIndex <= firstEnd || current === undefined) continue
        if (!current.includes("_") || current.split("_")[0] !== following.split("_")[0]) continue
        const kept = new Set(path.slice(0, nextIndex))
        const dropped = new Set(path.slice(nextIndex).filter((id) => !kept.has(id)))
        if (dropped.has(following)) return [current, dropped]
    }
    return null
}

const pickMergeTargets = (queryResult: MethodResult<"query">) => {
    const ids = Object.keys(queryResult.downloadTriggers).sort()
    const [first] = ids
    return first !== undefined ? queryResult.downloadTriggers[first] : null
}

// A step that failed, with the error that dispatch described.
type StepError = { error: string }
// The engine methods that the steps call.
type StepMethod = "query" | "calc_route" | "download_osm_change"
// What a step gives: the engine method's result, or its error.
type StepResult = MethodResult<StepMethod> | StepError
// Each step's result, or its error, by step name. The query always runs.
type Results = { query: MethodResult<"query"> | StepError } & Record<string, StepResult>

const failed = (result: StepResult): result is StepError => typeof result === "object" && "error" in result

// Runs every step for one relation. -> { results: { step: result } }
export const runRelation = async (engine: Pick<Engine, "dispatch">, relationId: number): Promise<{ results: Results }> => {
    const run = async <M extends StepMethod>(method: M, model: MethodModel<M>): Promise<MethodResult<M> | StepError> => {
        const envelope = await engine.dispatch(method, model)
        return envelope.ok ? envelope.result : { error: `${envelope.error.status}: ${envelope.error.detail}` }
    }
    const q = await run("query", { relationId })
    const results: Results = { query: q }
    const call = async <M extends StepMethod>(name: string, method: M, model: MethodModel<M>) => {
        const result = await run(method, model)
        results[name] = result
        return result
    }

    if (failed(q)) return { results }

    const calc = await call("calc", "calc_route", calcInput(relationId, q))
    if (!failed(calc)) await call("osc", "download_osm_change", { relationId, route: calc })

    const truncation = failed(calc) ? null : pickTruncation(calc)
    if (truncation) {
        const [stopWay, deselect] = truncation
        const split = await call("calc_split", "calc_route", calcInput(relationId, q, { deselect, stopWay }))
        if (!failed(split)) await call("osc_split", "download_osm_change", { relationId, route: split })
    }

    const targets = pickMergeTargets(q)
    if (targets) await call("merge", "query", { relationId, downloadHistory: q.downloadHistory, downloadTargets: targets })

    return { results }
}

// --- comparing results ---

// A JSON object, as JSON.parse gives it.
type JsonObject = { [key: string]: unknown }
type Cell = { x: number; y: number }

export const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value)

// The value, which the result should hold as an object; what: what it is.
const objectOf = (value: unknown, what: string): JsonObject => {
    if (isObject(value)) return value
    throw new Error(`${what} is not an object`)
}
// The value, which the result should hold as a list; what: what it is.
const listOf = (value: unknown, what: string): unknown[] => {
    if (Array.isArray(value)) return value
    throw new Error(`${what} is not a list`)
}
// The cells in the value, which the result should hold as a list of cells; what: what it is.
const cellsOf = (value: unknown, what: string): Cell[] =>
    listOf(value, what).map((cell) => {
        if (isObject(cell) && typeof cell["x"] === "number" && typeof cell["y"] === "number") return { ...cell, x: cell["x"], y: cell["y"] }
        throw new Error(`${what} holds something that is not a map cell`)
    })

// The error of a step's result, when the step failed.
export const errorOf = (result: unknown): string | undefined =>
    typeof result === "object" && result !== null && "error" in result && typeof result.error === "string" ? result.error : undefined

const sortConnected = (value: unknown) => {
    const way = objectOf(value, "a way")
    return { ...way, connectedTo: [...listOf(way["connectedTo"], "a way's connectedTo")].sort() }
}
const byXY = (a: Cell, b: Cell): number => a.x - b.x || a.y - b.y
const stopKey = (value: unknown): string => {
    const { platform, stop } = objectOf(value, "a stop")
    const [platformType, platformId] = isObject(platform) ? [platform["type"], platform["id"]] : []
    const [stopType, stopId] = isObject(stop) ? [stop["type"], stop["id"]] : []
    return [platformType ?? "", platformId ?? "", stopType ?? "", stopId ?? ""].join("\n")
}

// Removes the differences that are expected from one run to the next: random
// ids, and the order of things that have none.
// value: a step's result, as JSON
export const normalize = (name: string, value: unknown): unknown => {
    if (value === null || value === undefined) return value
    if (typeof value === "object" && "error" in value && Object.keys(value).length === 1) return value
    if (name.startsWith("query") || name.startsWith("merge")) {
        const result = objectOf(value, name)
        return {
            ...result,
            downloadHistory: { history: listOf(objectOf(result["downloadHistory"], "downloadHistory")["history"], "downloadHistory.history").map((cells) => cellsOf(cells, "a download").sort(byXY)) },
            busStops: [...listOf(result["busStops"], "busStops")].sort((a, b) => (stopKey(a) < stopKey(b) ? -1 : stopKey(a) > stopKey(b) ? 1 : 0)),
            ways: Object.fromEntries(Object.entries(objectOf(result["ways"], "ways")).map(([k, w]) => [k, sortConnected(w)])),
            startWay: sortConnected(result["startWay"]),
            stopWay: sortConnected(result["stopWay"]),
            downloadTriggers: Object.fromEntries(Object.entries(objectOf(result["downloadTriggers"], "downloadTriggers")).map(([k, v]) => [k, cellsOf(v, "a download trigger").sort(byXY)])),
        }
    }
    if (name.startsWith("calc")) {
        const result = objectOf(value, name)
        return {
            ...result,
            ways: listOf(result["ways"], "ways").map((value) => {
                const w = objectOf(value, "a route way")
                return { ...w, way: sortConnected(w["way"]) }
            }),
            extraWaysToUpdate: listOf(result["extraWaysToUpdate"], "extraWaysToUpdate").map((way) => sortConnected(way)),
            warnings: listOf(result["warnings"], "warnings").map((value) => {
                const w = objectOf(value, "a warning")
                return { ...w, extra: [...listOf(w["extra"], "a warning's extra")].sort() }
            }),
        }
    }
    if (name.startsWith("osc")) {
        if (typeof value !== "string") throw new Error(`${name} is not text`)
        return value.replace(/generator="[^"]*"/, 'generator="X"')
    }
    return value
}

// Describes the first difference between two JSON values, or returns null.
// floatTolerance is relative.
// a, b: JSON values
export const firstDifference = (a: unknown, b: unknown, path = "", floatTolerance = 0): string | null => {
    if (typeof a === "number" && typeof b === "number") {
        if (a === b || Math.abs(a - b) <= floatTolerance * Math.max(Math.abs(a), Math.abs(b), 1)) return null
        return `${path}: ${a} != ${b}`
    }
    const kind = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v)
    if (kind(a) !== kind(b)) return `${path}: ${kind(a)} != ${kind(b)}`
    if (Array.isArray(a) && Array.isArray(b)) {
        const first: unknown[] = a
        const second: unknown[] = b
        if (first.length !== second.length) return `${path}: length ${first.length} != ${second.length}`
        for (const [i, item] of first.entries()) {
            const diff = firstDifference(item, second[i], `${path}[${i}]`, floatTolerance)
            if (diff) return diff
        }
        return null
    }
    if (isObject(a) && isObject(b)) {
        for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
            if (!(key in a) || !(key in b)) return `${path}.${key}: only in ${key in a ? "the first" : "the second"}`
            const diff = firstDifference(a[key], b[key], `${path}.${key}`, floatTolerance)
            if (diff) return diff
        }
        return null
    }
    return a === b ? null : `${path}: ${JSON.stringify(a)?.slice(0, 120)} != ${JSON.stringify(b)?.slice(0, 120)}`
}
