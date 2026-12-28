// Takes docs/editor.webp, the picture of the editor in the README: opens a
// relation in headless Chrome or Edge and waits for its route.
//
//   node tools/build-screenshot.ts [output path]
//
// Take it again when the page has changed. It shows the relation as it is on
// OpenStreetMap that day, so look at the picture before using it: RELATION and
// VIEW below say what is shown, for when the route was changed or mended.
//
// It uses the development server with a new browser profile, so the map data
// comes from where a first-time visitor's does: the Postpass server in
// src/config.ts.
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { findBrowser } from "./browser.ts"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = resolve(process.argv[2] ?? join(ROOT, "docs/editor.webp"))

const RELATION = 19653067 // bus 5 in Le Mans
const VIEW = { center: [48.00085, 0.2211], zoom: 16 } // where the route goes round the panel
// The size of the window. README.md gives the same size; the picture has twice
// the pixels.
const WIDTH = 1147
const HEIGHT = 865
const SCALE = 2
const QUALITY = 88

const SERVER_PORT = 8766
const DEBUG_PORT = 9334

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const work = mkdtempSync(join(tmpdir(), "wayline-screenshot-"))
const browserPath = findBrowser()
const server = spawn(process.execPath, [join(ROOT, "node_modules/vite/bin/vite.js"), "--port", String(SERVER_PORT), "--strictPort", "--bypass-lock"],{ cwd: ROOT, stdio: "ignore" })
const browser = spawn(
    browserPath,
    ["--headless=new", `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${work}`, "--no-first-run", "--enable-gpu", "--ignore-gpu-blocklist","about:blank"],
    { stdio: "ignore" },
)

const take = async () => {
    let target: { type: string; webSocketDebuggerUrl: string } | null | undefined = null
    for (let attempt = 0; attempt < 50 && !target; attempt++) {
        await sleep(200)
        try {
            const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()
            target = targets.find((t: { type: string }) => t.type === "page")
        } catch {}
    }
    if (!target) throw new Error("could not connect to the browser")

    const socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
        socket.onopen = resolve
        socket.onerror = () => reject(new Error("could not connect to the browser"))
    })
    let nextId = 1
    // What the browser's DevTools protocol answers to a call.
    type Answer = { id: number; result?: unknown; error?: { message: string } }
    const waiting = new Map<number, (answer: Answer) => void>()
    socket.onmessage = (event) => {
        // TODO(ts-migration): the browser's answers are assumed to have this shape, not checked
        const message: Answer = JSON.parse(event.data)
        waiting.get(message.id)?.(message)
        waiting.delete(message.id)
    }
    // What a call gives back, which each caller checks.
    const send = async (method: string, params: object = {}): Promise<unknown> => {
        const id = nextId++
        const answer = new Promise<Answer>((resolve) => waiting.set(id, resolve))
        socket.send(JSON.stringify({ id, method, params }))
        const { result, error } = await answer
        if (error) throw new Error(`${method}: ${error.message}`)
        return result
    }
    // What the page threw, as the browser describes it.
    const exceptionText = (details: object): string | undefined => {
        const exception = "exception" in details ? details.exception : undefined
        const description = typeof exception === "object" && exception !== null && "description" in exception ? exception.description : undefined
        if (typeof description === "string") return description
        return "text" in details && typeof details.text === "string" ? details.text : undefined
    }
    // What the expression gives on the page: any value that JSON can carry.
    const evaluate = async (expression: string): Promise<unknown> => {
        const answer = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
        if (typeof answer !== "object" || answer === null) throw new Error("Runtime.evaluate: the browser gave no result")
        if ("exceptionDetails" in answer && answer.exceptionDetails) {
            const details = answer.exceptionDetails
            throw new Error(typeof details === "object" && details !== null ? exceptionText(details) : undefined)
        }
        if (!("result" in answer) || typeof answer.result !== "object" || answer.result === null) throw new Error("Runtime.evaluate: the browser gave no result")
        return "value" in answer.result ? answer.result.value : undefined
    }
    // Waits until the expression is true; stops at once when the page shows an error.
    const waitFor = async (what: string, expression: string, timeout = 180000) => {
        const start = Date.now()
        while (!(await evaluate(expression))) {
            const message = await evaluate(`document.querySelector("#message-modal.show")?.innerText ?? ""`)
            if (typeof message !== "string") throw new Error(`${what}: the page's message is not text`)
            if (message) throw new Error(`${what}: the page says "${message.trim().replace(/\s+/g, " ")}"`)
            if (Date.now() - start > timeout) throw new Error(`${what}: not within ${timeout / 1000} s`)
            await sleep(200)
        }
    }

    await send("Page.enable")
    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: SCALE, mobile: false })
    // the default map, picked: otherwise a new visitor gets the aerial imagery of the place
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("baseLayer", "VersaTiles Colorful")` })
    // the server may still be starting, and a page it refuses does not try again
    for (let attempt = 0; !(await fetch(`http://127.0.0.1:${SERVER_PORT}/`).then((r) => r.ok, () => false)); attempt++) {
        if (attempt === 150) throw new Error("the development server did not start")
        await sleep(200)
    }
    await send("Page.navigate", { url: `http://127.0.0.1:${SERVER_PORT}/?relation=${RELATION}&load=1` })
    await waitFor("loading the relation", `document.getElementById("view-edit")?.classList.contains("d-none") === false`)
    await waitFor(
        "calculating the route",
        `import("/src/session.ts").then(({ session }) => Boolean(session.route) && session.route.relationCheck !== "pending")`,
    )
    await evaluate(`import("/src/map.ts").then(({ showOnMap }) => void showOnMap(${JSON.stringify(VIEW.center)}, ${VIEW.zoom}))`)
    // the panel is see-through unless the pointer is on it
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 200, y: 92 })
    await waitFor("drawing the map", `import("/src/map.ts").then(({ map }) => map.areTilesLoaded())`, 60000)
    await sleep(3000) // the tiles and the panel fade in

    const shot = await send("Page.captureScreenshot", { format: "webp", quality: QUALITY })
    const data = typeof shot === "object" && shot !== null && "data" in shot ? shot.data : undefined
    if (typeof data !== "string") throw new Error("Page.captureScreenshot: the browser gave no picture")
    writeFileSync(OUT, Buffer.from(data, "base64"))
    console.log(`wrote ${OUT} (${Math.round(statSync(OUT).size / 1024)} kB)`)
}

try {
    await take()
} catch (error) {
    // TODO(ts-migration): cast to Error, not checked
    console.error(`FAIL: ${(error as Error).message}`)
    process.exitCode = 1
} finally {
    browser.kill()
    server.kill()
    await sleep(500)
    try {
        rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch {}
}
process.exit()
