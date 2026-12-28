// Fails when the code has a non-null assertion, a type cast, an `any` type or a
// TypeScript suppression comment that is not marked TODO(ts-migration), and when
// the number of marked lines differs from the one in tools/ts-migration-count.json.
// The number may only go down: lower it in that file when marked lines are removed.
// See DEVELOPING.md, "TypeScript".
// usage: node tools/check-types.ts
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { parseSync } from "rolldown/experimental"

const MARK = "TODO(ts-migration)"
const ROOTS = ["src", "tests", "tools"]
const FILES = ["vite.config.ts"]
const COUNT_FILE = "tools/ts-migration-count.json"

type Finding = { file: string; line: number; what: string }

const sourceFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(path)
        return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : []
    })

type Node = { type: string; start: number; end: number; [key: string]: unknown }

const isNode = (value: unknown): value is Node =>
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string" &&
    "start" in value &&
    typeof value.start === "number" &&
    "end" in value &&
    typeof value.end === "number"

// Calls visit for every node under value, depth first.
const walk = (value: unknown, visit: (node: Node) => void): void => {
    if (Array.isArray(value)) {
        for (const item of value) walk(item, visit)
        return
    }
    if (typeof value !== "object" || value === null) return
    if (isNode(value)) visit(value)
    for (const child of Object.values(value)) if (typeof child === "object" && child !== null) walk(child, visit)
}

const lineStartsOf = (source: string): number[] => {
    const starts = [0]
    for (let i = source.indexOf("\n"); i !== -1; i = source.indexOf("\n", i + 1)) starts.push(i + 1)
    return starts
}

// The index of the line that holds the character at pos.
const lineAt = (starts: number[], pos: number): number => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
        const mid = (low + high + 1) >> 1
        if ((starts[mid] ?? 0) <= pos) low = mid
        else high = mid - 1
    }
    return low
}

// Whether the line, or the comment lines right above it, carry the mark.
const isMarked = (lines: string[], line: number): boolean => {
    if (lines[line]?.includes(MARK)) return true
    for (let above = line - 1; above >= 0; above--) {
        const text = lines[above] ?? ""
        if (!/^\s*(\/\/|\/\*|\*)/.test(text)) return false
        if (text.includes(MARK)) return true
    }
    return false
}

const checkFile = (file: string): { unmarked: Finding[]; marked: number } => {
    const source = readFileSync(file, "utf8")
    const parsed = parseSync(file, source, { lang: file.endsWith(".tsx") ? "tsx" : "ts" })
    if (parsed.errors.length > 0) return { unmarked: [{ file, line: 1, what: "the file does not parse" }], marked: 0 }
    const starts = lineStartsOf(source)
    const lines = source.split("\n")
    const found = new Map<number, string>()
    const add = (pos: number, what: string) => {
        const line = lineAt(starts, pos)
        if (!found.has(line)) found.set(line, what)
    }
    walk(parsed.program, (node) => {
        if (node.type === "TSNonNullExpression") add(node.end - 1, "a non-null assertion")
        else if (node.type === "TSAnyKeyword") add(node.start, "an any type")
        else if (node.type === "TSTypeAssertion") add(node.start, "a type cast")
        else if (node.type === "TSAsExpression") {
            const target = node["typeAnnotation"]
            if (isNode(target) && source.slice(target.start, target.end) === "const") return
            const expression = node["expression"]
            add(source.indexOf("as", isNode(expression) ? expression.end : node.start), "a type cast")
        }
    })
    for (const comment of parsed.comments) if (/@ts-(ignore|expect-error|nocheck)/.test(comment.value)) add(comment.start, "a TypeScript suppression comment")
    const unmarked = [...found]
        .filter(([line]) => !isMarked(lines, line))
        .map(([line, what]): Finding => ({ file, line: line + 1, what }))
        .sort((a, b) => a.line - b.line)
    return { unmarked, marked: lines.filter((line) => line.includes(MARK)).length }
}

const readCount = (): number => {
    const parsed: unknown = JSON.parse(readFileSync(COUNT_FILE, "utf8"))
    if (typeof parsed === "object" && parsed !== null && "marked" in parsed && typeof parsed.marked === "number") return parsed.marked
    throw new Error(`${COUNT_FILE} should hold { "marked": <number> }`)
}

// this file names the mark, so it is left out
const files = [...ROOTS.flatMap(sourceFiles), ...FILES].filter((file) => file !== join("tools", "check-types.ts")).sort()
const results = files.map(checkFile)
const unmarked = results.flatMap((result) => result.unmarked)
const marked = results.reduce((sum, result) => sum + result.marked, 0)
const allowed = readCount()

for (const { file, line, what } of unmarked) console.error(`${file}:${line}: ${what}`)
if (unmarked.length > 0)
    console.error(
        `\n${unmarked.length} line(s) above add what the strict settings forbid. Write the code so that it needs none of them: DEVELOPING.md, "TypeScript", says how.`,
    )
if (marked > allowed)
    console.error(`\n${marked} lines are marked ${MARK}, more than the ${allowed} allowed. A new one may not be added, even with the mark.`)
if (marked < allowed) console.error(`\n${marked} lines are marked ${MARK}, fewer than ${allowed}: lower "marked" in ${COUNT_FILE} to ${marked}.`)
if (unmarked.length > 0 || marked !== allowed) process.exit(1)
console.log(`Types: no unmarked non-null assertion, cast, any or suppression; ${marked} marked lines left.`)
