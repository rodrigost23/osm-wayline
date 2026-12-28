// Fails when the code has a non-null assertion, a definite assignment (`let x!: T`
// or a class field `x!: T`), a type cast, an `any` type or a TypeScript suppression
// comment that is not marked TODO(ts-migration), when a mark sits on a line with
// nothing to mark, and when the marked findings of a file differ from the ones that
// tools/ts-migration-count.json allows for that file. Each finding is counted, not
// each line, so a marked line cannot take one more.
// The counts may only go down: after removing marked findings, run
// `node tools/check-types.ts --lower` to write the lower counts.
// See DEVELOPING.md, "TypeScript".
// usage: node tools/check-types.ts [--lower]
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseSync } from "rolldown/experimental"

const MARK = "TODO(ts-migration)"
const SKIPPED_DIRS = new Set([".git", "node_modules", "dist"])
const SELF = join("tools", "check-types.ts")
const COUNT_FILE = "tools/ts-migration-count.json"

const KINDS = ["non-null assertion", "definite assignment", "cast", "any", "suppression comment"] as const
type Kind = (typeof KINDS)[number]
type Finding = { file: string; line: number; what: string }
type Counts = Record<string, Partial<Record<Kind, number>>>

const isSource = (name: string): boolean => /\.(ts|tsx|mts|cts)$/.test(name)

const sourceFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = dir === "." ? entry.name : join(dir, entry.name)
        if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : sourceFiles(path)
        return isSource(entry.name) ? [path] : []
    })

const langOf = (file: string): "ts" | "tsx" | "dts" => {
    if (/\.d\.(ts|mts|cts)$/.test(file)) return "dts"
    return file.endsWith(".tsx") ? "tsx" : "ts"
}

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

// Calls visit for every node under value, depth first, a parent before its children.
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

const isCommentLine = (text: string): boolean => /^\s*(\/\/|\/\*|\*)/.test(text)

// Whether the line, or the comment lines right above it, carry the mark.
const isMarked = (lines: string[], line: number): boolean => {
    if (lines[line]?.includes(MARK)) return true
    for (let above = line - 1; above >= 0; above--) {
        const text = lines[above] ?? ""
        if (!isCommentLine(text)) return false
        if (text.includes(MARK)) return true
    }
    return false
}

// The line that a mark on this line is for: the line itself when it holds code,
// otherwise the first line below its comment lines.
const markedLineOf = (lines: string[], line: number): number => {
    let target = line
    while (target < lines.length && isCommentLine(lines[target] ?? "")) target++
    return target
}

// TypeScript reads a directive only at the start of a comment, or of a line in a block comment.
const isSuppression = (comment: { type: string; value: string }): boolean => {
    const directive = /^@ts-(ignore|expect-error|nocheck)\b/
    if (comment.type === "Line") return directive.test(comment.value.replace(/^\/?\s*/, ""))
    return comment.value.split("\n").some((line) => directive.test(line.replace(/^[\s/*]*/, "")))
}

const checkFile = (file: string): { unmarked: Finding[]; marked: Partial<Record<Kind, number>> } => {
    const source = readFileSync(file, "utf8")
    const parsed = parseSync(file, source, { lang: langOf(file) })
    if (parsed.errors.length > 0) return { unmarked: [{ file, line: 1, what: "the file does not parse" }], marked: {} }
    const starts = lineStartsOf(source)
    const lines = source.split("\n")
    const found: { line: number; kind: Kind }[] = []
    const add = (pos: number, kind: Kind) => found.push({ line: lineAt(starts, pos), kind })
    // `x as unknown as T` is one cast: the inner `as` is left out.
    const innerCasts = new Set<number>()
    walk(parsed.program, (node) => {
        if (node.type === "TSNonNullExpression") add(node.end - 1, "non-null assertion")
        else if (node.type === "TSAnyKeyword") add(node.start, "any")
        else if (node.type === "TSTypeAssertion") add(node.start, "cast")
        else if (node["definite"] === true) add(node.start, "definite assignment")
        else if (node.type === "TSAsExpression") {
            if (innerCasts.has(node.start)) return
            const target = node["typeAnnotation"]
            if (isNode(target) && source.slice(target.start, target.end) === "const") return
            const expression = node["expression"]
            if (isNode(expression) && expression.type === "TSAsExpression") innerCasts.add(expression.start)
            add(source.indexOf("as", isNode(expression) ? expression.end : node.start), "cast")
        }
    })
    for (const comment of parsed.comments) if (isSuppression(comment)) add(comment.start, "suppression comment")

    const unmarked: Finding[] = []
    const marked: Partial<Record<Kind, number>> = {}
    for (const { line, kind } of found) {
        if (isMarked(lines, line)) marked[kind] = (marked[kind] ?? 0) + 1
        else unmarked.push({ file, line: line + 1, what: `a ${kind}` })
    }
    const findingLines = new Set(found.map(({ line }) => line))
    lines.forEach((text, line) => {
        if (text.includes(MARK) && !findingLines.has(markedLineOf(lines, line)))
            unmarked.push({ file, line: line + 1, what: `a ${MARK} mark with nothing to mark below it: remove it` })
    })
    unmarked.sort((a, b) => a.line - b.line)
    return { unmarked, marked }
}

const isCounts = (value: unknown): value is Counts =>
    typeof value === "object" &&
    value !== null &&
    Object.values(value).every(
        (kinds: unknown) =>
            typeof kinds === "object" &&
            kinds !== null &&
            Object.entries(kinds).every(([kind, count]) => KINDS.some((known) => known === kind) && typeof count === "number"),
    )

const readCounts = (): Counts => {
    const parsed: unknown = JSON.parse(readFileSync(COUNT_FILE, "utf8"))
    if (isCounts(parsed)) return parsed
    throw new Error(`${COUNT_FILE} should map each file to its marked count of each kind`)
}

const total = (counts: Counts): number =>
    Object.values(counts).reduce((sum, kinds) => sum + Object.values(kinds).reduce((s, count) => s + count, 0), 0)

const lower = process.argv.includes("--lower")
const files = sourceFiles(".")
    .filter((file) => file !== SELF)
    .sort()
const current: Counts = {}
const unmarked: Finding[] = []
for (const file of files) {
    const result = checkFile(file)
    unmarked.push(...result.unmarked)
    if (Object.keys(result.marked).length > 0) current[file] = result.marked
}
const allowed = readCounts()

const raised: string[] = []
const lowered: string[] = []
for (const file of new Set([...Object.keys(current), ...Object.keys(allowed)])) {
    for (const kind of KINDS) {
        const now = current[file]?.[kind] ?? 0
        const before = allowed[file]?.[kind] ?? 0
        if (now > before) raised.push(`${file}: ${now} marked ${kind}, ${before} allowed`)
        if (now < before) lowered.push(`${file}: ${now} marked ${kind}, ${before} allowed`)
    }
}

for (const { file, line, what } of unmarked) console.error(`${file}:${line}: ${what}`)
if (unmarked.length > 0)
    console.error(
        `\n${unmarked.length} finding(s) above add what the strict settings forbid. Write the code so that it needs none of them: DEVELOPING.md, "TypeScript", says how.`,
    )
for (const line of raised) console.error(line)
if (raised.length > 0) console.error(`\nA new ${MARK} finding may not be added, even with the mark.`)

if (lower && unmarked.length === 0 && raised.length === 0) {
    writeFileSync(COUNT_FILE, `${JSON.stringify(current, null, 4)}\n`)
    console.log(`Wrote ${COUNT_FILE}: ${total(current)} marked findings left.`)
    process.exit(0)
}
for (const line of lowered) console.error(line)
if (lowered.length > 0) console.error(`\nFewer marked findings than ${COUNT_FILE} allows: run node tools/check-types.ts --lower.`)
if (unmarked.length > 0 || raised.length > 0 || lowered.length > 0) process.exit(1)
console.log(`Types: no unmarked non-null assertion, definite assignment, cast, any or suppression; ${total(current)} marked findings left.`)
