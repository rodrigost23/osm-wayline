// Checks of the source that TypeScript cannot make. `npm run typecheck` covers
// the syntax, the imports and what they export. `npm test` only loads the
// modules that run under Node, so the rest is checked here.
//
//   node tools/check.ts
//
// 1. The layers hold: the engine imports nothing outside itself, core imports
//    only core and the engine, and every module of both loads under Node.
// 2. No import cycles.
//
// TODO: replace these with a dependency tool (dependency-cruiser, or
// eslint-plugin-boundaries) once the code is TypeScript, then delete this file.
// The layers are defined by folder names here, so a move of the code means a
// change in this file too.
import { readFileSync, readdirSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const rel = (path: string) => relative(ROOT, path).replaceAll("\\", "/")

// recordings and test output, which are not in the repository (see .gitignore)
const IGNORED = (path: string) => rel(path).startsWith("tests/out/") || rel(path).startsWith("tests/fixtures/")

const scripts = (dir: string, extensions: string[]) =>
    readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension)))
        .map((entry) => join(entry.parentPath, entry.name))
        .filter((path) => !IGNORED(path))
        .sort()

// the page's modules, in JavaScript and in TypeScript; main.ts is the entry point, which nothing imports
const pageModules = scripts("src", [".js", ".ts"])

// The part of the code a module belongs to.
type Layer = "engine" | "core" | "page"

const layerOf = (path: string): Layer => {
    const name = rel(path)
    if (name.startsWith("src/engine/")) return "engine"
    if (name.startsWith("src/core/")) return "core"
    return "page"
}

const problems: string[] = []
const problem = (path: string, message: string) => problems.push(`${rel(path)}: ${message}`)

// comments out; good enough for this code, which has no "//" inside strings
// other than in addresses
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1")

// the relative specifiers a module imports, statically, dynamically or as a worker
const importsOf = (source: string) => {
    const specs: { spec: string; worker: boolean }[] = []
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    for (const match of source.matchAll(/^\s*(?:import|export)\s+[^"';]*?\s+from\s+["']([^"']+)["']/gm)) specs.push({ spec: match[1]!, worker: false })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    for (const match of source.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) specs.push({ spec: match[1]!, worker: false })
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    for (const match of source.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) specs.push({ spec: match[1]!, worker: false })
    // a worker is started from a file as well, which runs apart from the page
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    for (const match of source.matchAll(/new\s+URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g)) specs.push({ spec: match[1]!, worker: true })
    return specs
}

const edges = new Map(pageModules.map((path): [string, string[]] => [path, []]))

for (const path of pageModules) {
    for (const { spec, worker } of importsOf(withoutComments(readFileSync(path, "utf8")))) {
        if (!spec.startsWith(".")) continue // a Node built-in, in code shared with the tests

        const target = resolve(dirname(path), spec)
        // a missing file is reported by the TypeScript check, so it is only skipped here
        // a worker runs apart from the page: not an edge of the import graph
        if (!worker && edges.has(target)) edges.get(path)?.push(target)
    }
}

// --- 1. layers ---

const ALLOWED = { engine: ["engine"], core: ["core", "engine"], page: ["page", "core", "engine"] }

for (const [path, targets] of edges)
    for (const target of targets)
        if (!ALLOWED[layerOf(path)].includes(layerOf(target))) problem(path, `is in ${layerOf(path)}/ and imports ${rel(target)}, which is not`)

// TODO: the dependency tool that replaces this check can run without loading the modules
for (const path of pageModules.filter((path) => layerOf(path) !== "page")) {
    try {
        await import(pathToFileURL(path).href)
    } catch (error) {
        problem(path, `does not load under Node: ${error instanceof Error ? error.message : String(error)}`)
    }
}

// --- 2. cycles ---

// strongly connected components (Tarjan); those of more than one module are cycles
const cycles: string[][] = []
{
    let counter = 0
    const index = new Map<string, number>()
    const low = new Map<string, number>()
    const stack: string[] = []
    const onStack = new Set()

    const visit = (node: string) => {
        index.set(node, counter)
        low.set(node, counter)
        counter++
        stack.push(node)
        onStack.add(node)

        for (const next of edges.get(node) ?? []) {
            if (!index.has(next)) {
                visit(next)
                low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0))
            } else if (onStack.has(next)) low.set(node, Math.min(low.get(node) ?? 0, index.get(next) ?? 0))
        }

        if (low.get(node) === index.get(node)) {
            const component: string[] = []
            let member
            do {
                member = stack.pop()
                if (member === undefined) break
                onStack.delete(member)
                component.push(member)
            } while (member !== node)
            if (component.length > 1) cycles.push(component.sort())
        }
    }

    for (const node of edges.keys()) if (!index.has(node)) visit(node)
}

for (const cycle of cycles) problems.push(`import cycle: ${cycle.map(rel).join(", ")}`)

// --- result ---

for (const message of problems) console.error(`problem: ${message}`)
console.log(`${pageModules.length} page modules checked, ${problems.length} problem(s)`)
process.exit(problems.length === 0 ? 0 : 1)
