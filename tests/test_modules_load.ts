// The engine and core/ run without a page: in a worker, and under Node in the
// tests. Every one of their modules loads under Node, even those that no test
// imports yet. Which modules may import which, and that none import each
// other in a circle, is checked by `npm run check` (dependency-cruiser).
import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"

const SRC = join(import.meta.dirname, "../src")

for (const folder of ["engine", "core"]) {
    const modules = readdirSync(join(SRC, folder), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
        .map((entry) => join(entry.parentPath, entry.name))
        .sort()
    for (const path of modules) {
        test(`src/${folder}/${path.slice(join(SRC, folder).length + 1)} loads under Node`, async () => {
            await assert.doesNotReject(import(pathToFileURL(path).href))
        })
    }
}
