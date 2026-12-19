// The TypeScript check, while the code is part JavaScript and part TypeScript.
//
//   node tools/typecheck.mjs        (npm run typecheck)
//
// 1. tsconfig.strict.json, the files already in TypeScript: every error fails.
// 2. tsconfig.json, everything: an error fails when it is about syntax, an import that names
//    no file or an export that does not exist, as the check script used to find. The other
//    errors of the JavaScript are what the migration will fix, and are only counted. So are
//    its other errors in the TypeScript, which the strict config checks: read without
//    strictNullChecks, code that tells types apart by a property that is undefined does
//    not type-check.
//
// TODO: once the code is TypeScript, run tsc on the strict config alone and delete this file.
import { spawnSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const TSC = join(ROOT, "node_modules/typescript/bin/tsc")

// -> [{ file, code, text }], one for each error tsc reports
const runTsc = (config) => {
    const result = spawnSync(process.execPath, [TSC, "-p", join(ROOT, config), "--pretty", "false"], { cwd: ROOT, encoding: "utf8" })
    if (result.error) throw result.error

    const errors = []
    for (const line of result.stdout.split("\n")) {
        const match = line.match(/^(.+?)\(\d+,\d+\): error TS(\d+): /)
        if (match) errors.push({ file: match[1], code: Number(match[2]), text: line })
        // a line that starts with blanks goes on with the error before it
        else if (/^\s/.test(line) && errors.length > 0) errors.at(-1).text += `\n${line}`
    }
    // an error tsc reports without a file, such as one in the config, is not lost
    if (result.status !== 0 && errors.length === 0) errors.push({ file: config, code: 0, text: (result.stdout + result.stderr).trim() })
    return errors
}

// Cannot find module; has no exported member; has no exported member, did you mean; is not a
// module; declares it locally but does not export it.
const IMPORT_ERRORS = new Set([2307, 2305, 2724, 2306, 2459])
// the codes of syntax errors are the ones below this
const SYNTAX_ERRORS_BELOW = 2000

const failsLoosely = ({ code }) => code < SYNTAX_ERRORS_BELOW || IMPORT_ERRORS.has(code)

const strictErrors = runTsc("tsconfig.strict.json")
const looseErrors = runTsc("tsconfig.json")
const failing = [...strictErrors, ...looseErrors.filter(failsLoosely)]

for (const { text } of failing) console.error(text)
console.log(
    `${strictErrors.length} error(s) in the strict config, ${looseErrors.length} in the loose one, of which ${failing.length - strictErrors.length} fail the check`,
)
process.exitCode = failing.length > 0 ? 1 : 0
