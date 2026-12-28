// The recorded routes: a handful of real routes, run through the engine
// with recorded network traffic (tests/fixtures, see run.ts), and how their
// results are compared.
import { existsSync } from "node:fs"
import type { Engine, MethodName, MethodResult } from "../../src/engine/engine.ts"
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

// Runs every step for one relation. -> { results: { step: result } }
export const runRelation = async (engine: Pick<Engine, "dispatch">, relationId: number) => {
    // each step's result, or its error
    // TODO(ts-migration): typed as any, not checked
    const results: Record<string, any> = {}
    // TODO(ts-migration): typed as any, not checked
    const call = async (name: string, method: MethodName, model: any) => {
        const envelope = await engine.dispatch(method, model)
        results[name] = envelope.ok ? envelope.result : { error: `${envelope.error.status}: ${envelope.error.detail}` }
        return results[name]
    }
    // TODO(ts-migration): typed as any, not checked
    const failed = (result: any): boolean => typeof result === "object" && "error" in result

    const q = await call("query", "query", { relationId })
    if (failed(q)) return { results }

    const calc = await call("calc", "calc_route", calcInput(relationId, q))
    if (!failed(calc)) await call("osc", "download_osm_change", { relationId, route: calc, tags: q.tags })

    const truncation = failed(calc) ? null : pickTruncation(calc)
    if (truncation) {
        const [stopWay, deselect] = truncation
        const split = await call("calc_split", "calc_route", calcInput(relationId, q, { deselect, stopWay }))
        if (!failed(split)) await call("osc_split", "download_osm_change", { relationId, route: split, tags: q.tags })
    }

    const targets = pickMergeTargets(q)
    if (targets) await call("merge", "query", { relationId, downloadHistory: q.downloadHistory, downloadTargets: targets })

    return { results }
}

// --- comparing results ---

const sortConnected = (way: { connectedTo: string[] }) => ({ ...way, connectedTo: [...way.connectedTo].sort() })
const byXY = (a: { x: number; y: number }, b: { x: number; y: number }): number => a.x - b.x || a.y - b.y
const stopKey = (c: { platform?: { type: string; id: string } | null; stop?: { type: string; id: string } | null }): string => [c.platform?.type ?? "", c.platform?.id ?? "", c.stop?.type ?? "", c.stop?.id ?? ""].join("\n")

// Removes the differences that are expected from one run to the next: random
// ids, and the order of things that have none.
// value: a step's result, as JSON
// TODO(ts-migration): typed as any, not checked
export const normalize = (name: string, value: any): any => {
    if (value === null || value === undefined) return value
    if (typeof value === "object" && "error" in value && Object.keys(value).length === 1) return value
    if (name.startsWith("query") || name.startsWith("merge")) {
        return {
            ...value,
            downloadHistory: { history: value.downloadHistory.history.map((cells: { x: number; y: number }[]) => [...cells].sort(byXY)) },
            // TODO(ts-migration): typed as any, not checked
            busStops: [...value.busStops].sort((a: any, b: any) => (stopKey(a) < stopKey(b) ? -1 : stopKey(a) > stopKey(b) ? 1 : 0)),
            // TODO(ts-migration): typed as any, not checked
            ways: Object.fromEntries(Object.entries(value.ways).map(([k, w]: [string, any]) => [k, sortConnected(w)])),
            startWay: sortConnected(value.startWay),
            stopWay: sortConnected(value.stopWay),
            // TODO(ts-migration): typed as any, not checked
            downloadTriggers: Object.fromEntries(Object.entries(value.downloadTriggers).map(([k, v]: [string, any]) => [k, [...v].sort(byXY)])),
        }
    }
    if (name.startsWith("calc")) {
        return {
            ...value,
            // TODO(ts-migration): typed as any, not checked
            ways: value.ways.map((w: any) => ({ ...w, way: sortConnected(w.way) })),
            extraWaysToUpdate: value.extraWaysToUpdate.map(sortConnected),
            // TODO(ts-migration): typed as any, not checked
            warnings: value.warnings.map((w: any) => ({ ...w, extra: [...w.extra].sort() })),
        }
    }
    if (name.startsWith("osc")) return value.replace(/generator="[^"]*"/, 'generator="X"')
    return value
}

// Describes the first difference between two JSON values, or returns null.
// floatTolerance is relative.
// a, b: JSON values
// TODO(ts-migration): typed as any, not checked
export const firstDifference = (a: any, b: any, path = "", floatTolerance = 0): string | null => {
    if (typeof a === "number" && typeof b === "number") {
        if (a === b || Math.abs(a - b) <= floatTolerance * Math.max(Math.abs(a), Math.abs(b), 1)) return null
        return `${path}: ${a} != ${b}`
    }
    const kind = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v)
    if (kind(a) !== kind(b)) return `${path}: ${kind(a)} != ${kind(b)}`
    if (kind(a) === "array") {
        if (a.length !== b.length) return `${path}: length ${a.length} != ${b.length}`
        for (let i = 0; i < a.length; i++) {
            const diff = firstDifference(a[i], b[i], `${path}[${i}]`, floatTolerance)
            if (diff) return diff
        }
        return null
    }
    if (kind(a) === "object") {
        for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
            if (!(key in a) || !(key in b)) return `${path}.${key}: only in ${key in a ? "the first" : "the second"}`
            const diff = firstDifference(a[key], b[key], `${path}.${key}`, floatTolerance)
            if (diff) return diff
        }
        return null
    }
    return a === b ? null : `${path}: ${JSON.stringify(a)?.slice(0, 120)} != ${JSON.stringify(b)?.slice(0, 120)}`
}


