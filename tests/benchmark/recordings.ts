// The recordings of the routing benchmark: for each relation, what the engine
// downloads to load it, as { request key: response text } (see
// support/recordings.ts). They are in tests/fixtures/benchmark, which is not in
// the repository: they are OpenStreetMap data, and large.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { FIXTURES } from "../support/recordings.ts"
import type { Recording } from "../support/recordings.ts"

export const RECORDINGS = join(FIXTURES, "benchmark")

const recordingPath = (relationId: number): string => join(RECORDINGS, `${relationId}.json.gz`)
export const haveRecording = (relationId: number): boolean => existsSync(recordingPath(relationId))
export const loadRecording = (relationId: number): Recording => JSON.parse(gunzipSync(readFileSync(recordingPath(relationId))).toString("utf8"))

export const saveRecording = (relationId: number, data: Recording): void => {
    mkdirSync(RECORDINGS, { recursive: true })
    const sorted = Object.fromEntries(Object.entries(data).sort((a, b) => (a[0] < b[0] ? -1 : 1)))
    writeFileSync(recordingPath(relationId), gzipSync(JSON.stringify(sorted), { level: 9 }))
}
