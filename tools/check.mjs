// Checks of the source that the tests cannot make. `npm test` only loads the
// modules that run under Node, so without these a typo in a page module would
// go unnoticed until the page is opened.
//
//   node tools/check.mjs
//
// 1. Every script parses: the page's (config.js and static/js), the tools and
//    the tests, but not the git-ignored tests/out and tests/fixtures.
// 2. Every import of the page's scripts names a file that exists and, for
//    named imports, something that file exports. The imports of the tools and
//    tests are not checked.
// 3. The layers hold: the engine imports nothing outside itself, core imports
//    only core and the engine, and every module of both loads under Node.
// 4. No import cycles.
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const rel = (path) => relative(ROOT, path).replaceAll("\\", "/")

// libraries that are copied in as they are
const VENDORED = (path) => path.includes(".min.") || rel(path).startsWith("static/maplibre/") || rel(path).startsWith("static/rbush/")

// recordings and test output, which are not in the repository (see .gitignore)
const IGNORED = (path) => rel(path).startsWith("tests/out/") || rel(path).startsWith("tests/fixtures/")

const scripts = (dir, extensions) =>
    readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension)))
        .map((entry) => join(entry.parentPath, entry.name))
        .filter((path) => !VENDORED(path) && !IGNORED(path))
        .sort()

const pageModules = [join(ROOT, "config.js"), ...scripts("static/js", [".js"])]
const otherScripts = [...scripts("tools", [".mjs"]), ...scripts("tests", [".mjs"])]

const layerOf = (path) => {
    const name = rel(path)
    if (name.startsWith("static/js/engine/")) return "engine"
    if (name.startsWith("static/js/core/")) return "core"
    return "page"
}

const problems = []
const problem = (path, message) => problems.push(`${rel(path)}: ${message}`)

// --- 1. syntax ---

for (const path of [...pageModules, ...otherScripts]) {
    const result = spawnSync(process.execPath, ["--check", path], { encoding: "utf8" })
    if (result.status !== 0) problem(path, `does not parse\n${result.stderr.trim()}`)
}

// --- 2. imports ---

// comments out; good enough for this code, which has no "//" inside strings
// other than in addresses
const withoutComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1")

const exportsOf = (source) => {
    const names = new Set()
    for (const match of source.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([\w$]+)/gm)) names.add(match[1])
    for (const match of source.matchAll(/^export\s*\{([^}]*)\}/gm))
        for (const part of match[1].split(",")) if (part.trim()) names.add(part.trim().split(/\s+as\s+/).pop())
    return names
}

// -> [{ spec, names: [imported names] | null (everything, or nothing by name) }]
const importsOf = (source) => {
    const found = []
    for (const match of source.matchAll(/^\s*(?:import|export)\s+([^"';]*?)\s+from\s+["']([^"']+)["']/gm)) {
        const braces = match[1].match(/\{([^}]*)\}/)
        found.push({ spec: match[2], names: braces ? braces[1].split(",").map((part) => part.trim().split(/\s+as\s+/)[0]).filter(Boolean) : null })
    }
    for (const match of source.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) found.push({ spec: match[1], names: null })
    // const { a, b } = await import("..."): the const or let keeps a block's { from being read as the names
    for (const match of source.matchAll(/(?:\b(?:const|let)\s*\{([^}]*)\}\s*=\s*await\s+)?import\(\s*["']([^"']+)["']\s*\)/g))
        found.push({ spec: match[2], names: match[1] ? match[1].split(",").map((part) => part.trim().split(/\s*:\s*/)[0]).filter(Boolean) : null })
    // a worker is started from a file as well
    for (const match of source.matchAll(/new\s+URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g)) found.push({ spec: match[1], names: null, worker: true })
    return found
}

const edges = new Map(pageModules.map((path) => [path, []]))

for (const path of pageModules) {
    for (const { spec, names, worker } of importsOf(withoutComments(readFileSync(path, "utf8")))) {
        if (!spec.startsWith(".")) continue // a Node built-in, in code shared with the tests

        const target = resolve(dirname(path), spec)
        if (!existsSync(target)) {
            problem(path, `imports ${spec}, which does not exist`)
            continue
        }

        if (names && !VENDORED(target)) {
            const exported = exportsOf(readFileSync(target, "utf8"))
            for (const name of names) if (!exported.has(name)) problem(path, `imports ${name} from ${spec}, which does not export it`)
        }

        // a worker runs apart from the page: not an edge of the import graph
        if (!worker && edges.has(target)) edges.get(path).push(target)
    }
}

// --- 3. layers ---

const ALLOWED = { engine: ["engine"], core: ["core", "engine"], page: ["page", "core", "engine"] }

for (const [path, targets] of edges)
    for (const target of targets)
        if (!ALLOWED[layerOf(path)].includes(layerOf(target))) problem(path, `is in ${layerOf(path)}/ and imports ${rel(target)}, which is not`)

for (const path of pageModules.filter((path) => layerOf(path) !== "page")) {
    try {
        await import(pathToFileURL(path).href)
    } catch (error) {
        problem(path, `does not load under Node: ${error.message}`)
    }
}

// --- 4. cycles ---

// strongly connected components (Tarjan); those of more than one module are cycles
const cycles = []
{
    let counter = 0
    const index = new Map()
    const low = new Map()
    const stack = []
    const onStack = new Set()

    const visit = (node) => {
        index.set(node, counter)
        low.set(node, counter)
        counter++
        stack.push(node)
        onStack.add(node)

        for (const next of edges.get(node)) {
            if (!index.has(next)) {
                visit(next)
                low.set(node, Math.min(low.get(node), low.get(next)))
            } else if (onStack.has(next)) low.set(node, Math.min(low.get(node), index.get(next)))
        }

        if (low.get(node) === index.get(node)) {
            const component = []
            let member
            do {
                member = stack.pop()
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
console.log(`${pageModules.length + otherScripts.length} scripts checked, ${problems.length} problem(s)`)
process.exit(problems.length === 0 ? 0 : 1)
