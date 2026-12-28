// End-to-end smoke test in a real browser (headless Chrome or Edge), using the
// DevTools protocol directly so that no test framework is needed.
//
//   node tests/browser_smoke.ts [--overpass] [relation id] [screenshot path]
//
// It starts the development server and first opens the page as a first-time
// visitor: the tutorial opens by itself, is gone through step by step and
// closed, stays closed when the page is opened again, and comes back from
// the help button. Then it loads a relation, waits for the route to
// be calculated, picks entry and exit for a stop in its popup and undoes that,
// changes, adds and takes off a tag and undoes that, builds the .osc file with the export button of the edit view, then opens the
// summary and builds it again there. This talks to
// real servers: the OpenStreetMap API, and for the map data the Postpass
// server in src/config.ts. It leaves "Download from" in Settings as a first-time
// visitor finds it, which is Postpass, and checks that the data came from there.
//
// With --overpass it first sets "Download from" to Overpass in Settings, the
// way a visitor does, and uses the configured
// Overpass servers: those the development server is given (OVERPASS_URL,
// OVERPASS_SECONDARY_URL, or the files vite.config.ts reads in the repository root), and
// otherwise the public one in src/config.ts.
//
// SMOKE_SERVER_PORT and SMOKE_DEBUG_PORT change the two local ports it uses.

import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { findBrowser } from "../tools/browser.ts"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
const usePostpass = !process.argv.includes("--overpass")
const relationId = args[0] ?? "4748655"
const screenshotPath = args[1]
const serverPort = Number(process.env["SMOKE_SERVER_PORT"] ?? 8765)
const debugPort = Number(process.env["SMOKE_DEBUG_PORT"] ?? 9333)

const browserPath = findBrowser()

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const profileDir = mkdtempSync(join(tmpdir(), "wayline-smoke-"))

const server = spawn(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "--port", String(serverPort), "--strictPort"], { cwd: root, stdio: "ignore" })
const browser = spawn(
    browserPath,
    [
        "--headless=new",
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${profileDir}`,
        "--no-first-run",
        "--disable-gpu",
        "--window-size=1400,900",
        "about:blank",
    ],
    { stdio: "ignore" },
)

const cleanup = async () => {
    browser.kill()
    server.kill()
    await sleep(500)
    try {
        rmSync(profileDir, { recursive: true, force: true })
    } catch {}
}

const fail = async (message: string): Promise<never> => {
    console.error(`FAIL: ${message}`)
    await cleanup()
    process.exit(1)
}

// What the browser's DevTools protocol sends: a reply to a call (with an id),
// or an event (with a method and its params).
type CdpReply = {
    id?: number
    result?: { exceptionDetails?: { exception?: { description?: string } }; result?: { value?: unknown }; data?: string }
    method?: string
    params?: { type: string; args: { value?: unknown; description?: string }[]; exceptionDetails: { exception?: { description?: string }; text: string } }
}
type DebugTarget = { type: string; webSocketDebuggerUrl: string }

// connect to the page
let found: DebugTarget | null | undefined = null
for (let attempt = 0; attempt < 50 && !found; attempt++) {
    await sleep(200)
    try {
        const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
        found = targets.find((t: DebugTarget) => t.type === "page")
    } catch {}
}
const target = found ?? (await fail("could not connect to the browser"))

const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
})

let nextId = 1
const waiting = new Map<number, (reply: CdpReply) => void>()
const consoleLines: string[] = []
const pageErrors: string[] = []

socket.onmessage = (event) => {
    // TODO(ts-migration): the browser's messages are assumed to have this shape, not checked
    const message: CdpReply = JSON.parse(event.data)
    if (message.id) {
        waiting.get(message.id)?.(message)
        waiting.delete(message.id)
    } else if (message.method === "Runtime.consoleAPICalled") {
        const params = message.params
        if (!params) throw new Error(`${message.method} came without its params`)
        const text = params.args.map((a) => a.value ?? a.description ?? "").join(" ")
        consoleLines.push(`[${params.type}] ${text}`)
    } else if (message.method === "Runtime.exceptionThrown") {
        const params = message.params
        if (!params) throw new Error(`${message.method} came without its params`)
        const details = params.exceptionDetails
        pageErrors.push(details.exception?.description ?? details.text)
    }
}

const send = (method: string, params: object = {}) =>
    new Promise<CdpReply>((resolve) => {
        const id = nextId++
        waiting.set(id, resolve)
        socket.send(JSON.stringify({ id, method, params }))
    })

// What a script on the page gives back: any value that JSON can carry.
const evaluate = async (expression: string): Promise<unknown> => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
    if (reply.result?.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description)
    return reply.result?.result?.value
}
// The same, for a script that gives back text (or null, or a number): the
// smoke test stops here when it gives back something else.
const evaluateText = async (expression: string): Promise<string> => {
    const value = await evaluate(expression)
    if (typeof value !== "string") throw new Error(`The page gave ${JSON.stringify(value)} for ${expression.slice(0, 80)}, not text`)
    return value
}
const evaluateTextOrNull = async (expression: string): Promise<string | null> => {
    const value = await evaluate(expression)
    if (value !== null && typeof value !== "string") throw new Error(`The page gave ${JSON.stringify(value)} for ${expression.slice(0, 80)}, not text or null`)
    return value
}
const evaluateNumber = async (expression: string): Promise<number> => {
    const value = await evaluate(expression)
    if (typeof value !== "number") throw new Error(`The page gave ${JSON.stringify(value)} for ${expression.slice(0, 80)}, not a number`)
    return value
}

const waitFor = async (description: string, expression: string, timeoutMs: number) => {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
        if (await evaluate(expression)) {
            console.log(`ok   ${description} (${((Date.now() - started) / 1000).toFixed(1)}s)`)
            return
        }
        // an error dialog means the step will never succeed
        const dialog = await evaluate(
            `document.querySelector("#message-modal.show") ? document.querySelector("#message-modal .modal-title").innerText + ": " + document.querySelector("#message-modal .modal-body").innerText : null`,
        )
        if (dialog) await fail(`${description}: the page showed "${dialog}"`)
        await sleep(250)
    }
    console.error(consoleLines.slice(-15).join("\n"))
    await fail(`${description}: timed out after ${timeoutMs / 1000}s`)
}

// false while the page is still loading and the element does not exist yet
const visible = (selector: string) =>
    `(document.querySelector(${JSON.stringify(selector)})?.classList.contains("d-none") === false)`

// false while the page is still loading, and while the button is disabled
const enabled = (selector: string) => `(document.querySelector(${JSON.stringify(selector)})?.disabled === false)`

process.on("uncaughtException", async (error) => {
    console.error(error)
    await cleanup()
    process.exit(1)
})
process.on("unhandledRejection", async (error) => {
    console.error(error)
    await cleanup()
    process.exit(1)
})

await send("Runtime.enable")
await send("Page.enable")

// A first visit: the tutorial opens by itself, and that it was shown is kept.
// Its steps are gone through with the arrows and the dots, and the dialog is
// closed. Opened again, the page leaves it closed, and the help button brings
// it back.
const tutorialSteps = `[...document.querySelectorAll("#tutorial-modal .tutorial-step")]`
// Bootstrap puts the focus in the dialog once it has faded in, and ignores a close until then
const tutorialShown = `(document.querySelector("#tutorial-modal.show")?.contains(document.activeElement) === true)`
const tutorialClosed = `(!document.querySelector("#tutorial-modal.show") && !document.body.classList.contains("modal-open"))`
const tutorialDots = `[...document.querySelectorAll("#tutorial-modal .tutorial-dot")]`
// step: 1..5; only that one is shown, and of the five dots only its dot is marked
const tutorialAt = (step: number) =>
    `(${tutorialSteps}.length === 5 && ${tutorialSteps}.filter((s) => !s.hidden).length === 1 && !${tutorialSteps}[${step - 1}].hidden` +
    ` && ${tutorialDots}.length === 5 && ${tutorialDots}.filter((d) => d.hasAttribute("aria-current")).length === 1 && ${tutorialDots}[${step - 1}].hasAttribute("aria-current")` +
    ` && document.querySelector("#tutorial-modal .tutorial-indicator").innerText === "Step ${step} of 5")`
const clickTutorial = (selector: string) => evaluate(`document.querySelector(${JSON.stringify(`#tutorial-modal ${selector}`)}).click()`)

await send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/` })
await waitFor("tutorial opened on a first visit, at step 1 of 5", `${tutorialShown} && ${tutorialAt(1)}`, 30000)
if ((await evaluate(`localStorage.getItem("wayline.tutorialSeen")`)) !== "1") await fail("that the tutorial was shown is not kept")
if (await evaluate(`document.querySelector("#tutorial-modal .tutorial-back").disabled !== true`)) await fail("the first step has a way back")
for (let step = 2; step <= 5; step++) {
    await clickTutorial(".tutorial-next")
    await waitFor(`tutorial at step ${step}`, tutorialAt(step), 5000)
}
const lastButton = await evaluate(`document.querySelector("#tutorial-modal .tutorial-next").getAttribute("aria-label")`)
if (lastButton !== "Done") await fail(`the last step's button says "${lastButton}"`)
await clickTutorial(".tutorial-back")
await waitFor("tutorial back at step 4", tutorialAt(4), 5000)
await clickTutorial(".tutorial-next")
await waitFor("tutorial forward at step 5", tutorialAt(5), 5000)
await clickTutorial(".tutorial-dot:nth-child(2)")
await waitFor("tutorial at step 2, by its dot", tutorialAt(2), 5000)
await clickTutorial(".tutorial-dot:nth-child(5)")
await waitFor("tutorial at step 5, by its dot", tutorialAt(5), 5000)
await clickTutorial(".tutorial-next")
await waitFor("tutorial closed from its last step", tutorialClosed, 5000)
const focused = await evaluate(`document.activeElement?.name ?? null`)
if (focused !== "relation-id") await fail(`after the tutorial the focus is on ${focused}, not the relation ID field`)

await send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/` })
// the tutorial opens before the editor loads, which focuses the relation ID field
await waitFor("editor loaded", `document.activeElement?.name === "relation-id"`, 30000)
await sleep(1000)
if (!(await evaluate(tutorialClosed))) await fail("the tutorial opened again on a second visit")
await evaluate(`document.querySelector('[data-bs-target="#tutorial-modal"]').click()`)
await waitFor("tutorial opened from the help button, at step 1", `${tutorialShown} && ${tutorialAt(1)}`, 5000)
await clickTutorial(".btn-close")
await waitFor("tutorial closed", tutorialClosed, 5000)

if (!usePostpass) {
    // through the Settings dialog, the way a visitor does it
    await evaluate(`
        bootstrap.Modal.getOrCreateInstance(document.getElementById("settings-modal")).show()
        const select = document.querySelector("#settings-form select[name=download-source]")
        if (select.value !== "postpass") throw new Error("Settings does not show Postpass as the default")
        select.value = "overpass"
        select.dispatchEvent(new Event("change"))
        if (document.querySelector("#settings-form [data-source=overpass]").classList.contains("d-none")) throw new Error("the Overpass endpoints field is hidden")
        document.querySelector("#settings-form button[type=submit]").click()
    `)
    await waitFor("Overpass turned on in Settings", `localStorage.getItem("wayline.downloadSource") === "overpass" && !document.querySelector("#settings-modal.show")`, 10000)
}

await send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/?relation=${relationId}&load=1` })

await waitFor("the page says which relation is being opened", `document.getElementById("load-title-sub")?.textContent ==="Opening relation ${relationId}…"`, 30000)

await waitFor("relation loaded, editor shown", visible("#view-edit"), 180000)
await waitFor("route calculated, warnings rendered or finish button enabled", `${enabled("#view-edit .btn-next")} || document.querySelectorAll("#edit-warnings .problem-summary").length > 0`, 60000)

await waitFor("map layers set up", `(async () => (await import("/src/mapView.ts")).shownCounts().ready)()`, 30000)

const summary = await evaluateText(`(async () => JSON.stringify({
    tags: [...document.querySelectorAll("#edit-tags tr")].map((tr) => tr.innerText.replace(/\\s+/g, " ")),
    dataAge: document.getElementById("edit-data-age").innerText,
    warnings: [...document.querySelectorAll("#edit-warnings .problem-text, #edit-warnings .problem-summary-alone .problem-summary-text")].map((e) => e.innerText),
    // the members that are not loaded, each a link to it on OpenStreetMap
    memberLinks: [...document.querySelectorAll("#edit-warnings .warning-members a")].map((a) => a.href),
    // the relation's stops without a name, which are shown too
    unnamedStops: (await import("/src/session.ts")).session.stops
        .filter((c) => !(c.platform?.name || c.stop?.name))
        .map((c) => [c.platform, c.stop].filter(Boolean).map((e) => e.type + "/" + e.id + (e.member ? " on" : "")).join("+")),
    // high warnings, and no changes to upload (the button says so): nothing to finish
    blockingWarnings: document.querySelectorAll("#edit-warnings .problem-summary-error").length +Number(document.querySelector("#view-edit .btn-next").textContent === "No changes to upload"),
    finishShown: ${visible("#view-edit .btn-next")},
    canFinish: ${enabled("#view-edit .btn-next")},
    stopMarkers: (await import("/src/mapView.ts")).shownCounts().stops,
    mapReady: (await import("/src/mapView.ts")).shownCounts().ready,
    pinImages: (await import("/src/mapView.ts")).shownCounts().pinImages,
    pinImagesExpected: (await import("/src/mapView.ts")).shownCounts().pinImagesExpected,
    engineStatus: document.getElementById("engine-status").innerText,
}))()`)
console.log(`     ${summary}`)
const state = JSON.parse(summary)
if (state.stopMarkers === 0) await fail("no stop markers on the map")
if (!state.mapReady) await fail("the map layers were not set up")
if (state.pinImages !== state.pinImagesExpected) await fail(`only ${state.pinImages} of the ${state.pinImagesExpected} pin images loaded`)
if (usePostpass !== state.dataAge.includes("Postpass"))
    await fail(`expected data from ${usePostpass ? "Postpass" : "Overpass"}, the page says "${state.dataAge}"`)

if (screenshotPath) {
    await sleep(1500) // let map tiles arrive
    const shot = await send("Page.captureScreenshot", { format: "png" })
    const data = shot.result?.data
    if (data === undefined) throw new Error("the browser sent no screenshot")
    writeFileSync(screenshotPath, Buffer.from(data, "base64"))
    console.log(`     screenshot saved`)
}

// "Finish editing" is always there, and can be used only when nothing blocks it
if (!state.finishShown) await fail("the finish button is hidden")
if (state.canFinish !== (state.blockingWarnings === 0))
    await fail(`the finish button is ${state.canFinish ? "enabled" : "disabled"} with ${state.blockingWarnings} blocking warning(s)`)

// A stop's entry and exit: right-click a stop in the middle of the route, and
// its popup marks the choice in effect; picking another changes the stop's
// role in the route, and undo takes it back.
const roleScript = (collectionKey: string) => `(async () => {
    const { session } = await import("/src/session.ts")
    const { collectionKey } = await import("/src/core/stops.ts")
    const collection = session.route?.busStops.find((c) => collectionKey(c) === ${JSON.stringify(collectionKey)})
    const element = collection && (collection.platform ?? collection.stop)
    return element ? session.route.members.find((m) => m.type === element.type && m.id === element.id)?.role ?? null : null
})()`
const rightClickStop = async (point: { x: number; y: number }) => {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
        await send("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: type === "mouseMoved" ? "none" : "right", clickCount: 1 })
    await waitFor("stop popup with the entry and exit choices", `document.querySelectorAll("button[data-choice]").length === 3`, 5000)
    return evaluate(`document.querySelector("button[data-choice].active")?.dataset.choice ?? null`)
}
const stopTarget = JSON.parse(
    await evaluateText(`(async () => {
        const { session } = await import("/src/session.ts")
        const { collectionKey, stopElement } = await import("/src/core/stops.ts")
        const { map } = await import("/src/map.ts")
        const stops = session.route.busStops
        const key = collectionKey(stops[stops.length >> 1])
        const latLng = stopElement(session.stops.find((c) => collectionKey(c) === key)).latLng
        map.jumpTo({ center: [latLng[1], latLng[0]], zoom: 19 })
        await new Promise((resolve) => map.once("idle", resolve))
        const point = map.project([latLng[1], latLng[0]])
        const box = map.getCanvas().getBoundingClientRect()
        return JSON.stringify({ key, x: box.left + point.x, y: box.top + point.y })
    })()`),
)
const roleBefore = await evaluateTextOrNull(roleScript(stopTarget.key))
const shownBefore = await rightClickStop(stopTarget)
const inEffect = (role: string | null) => (role?.endsWith("_entry_only") ? "entry_only" : role?.endsWith("_exit_only") ? "exit_only" : "entry_and_exit")
console.log(`     stop ${stopTarget.key}: role "${roleBefore}", popup marks ${shownBefore}`)
if (shownBefore !== inEffect(roleBefore)) await fail(`the popup marks ${shownBefore} for a stop with the role ${roleBefore}`)
const picked = shownBefore === "exit_only" ? "entry_only" : "exit_only"
await evaluate(`document.querySelector('button[data-choice="${picked}"]').click()`)
await waitFor(`route calculated with the stop ${picked.replace("_", " ")}`, `(async () => ((await ${roleScript(stopTarget.key)}) ?? "").endsWith("_${picked}"))()`, 60000)
const shownAfter = await rightClickStop(stopTarget)
if (shownAfter !== picked) await fail(`after picking ${picked}, the popup marks ${shownAfter}`)
// picking the choice in effect again only closes the popup
const undoTip = `document.querySelector("#changes-bar .btn-undo").title`
const tipBefore = await evaluate(undoTip)
await evaluate(`document.querySelector('button[data-choice="${picked}"]').click()`)
if ((await evaluate(`document.querySelectorAll("button[data-choice]").length`)) !== 0) await fail("the popup stayed open after picking the choice in effect")
if ((await evaluate(undoTip)) !== tipBefore) await fail(`picking the choice in effect was recorded: ${await evaluate(undoTip)}`)
// a new route while the popup is open: it marks what that route says
await rightClickStop(stopTarget)
const remarked = await evaluate(`(async () => {
    const { session } = await import("/src/session.ts")
    const { collectionKey, stopKeys } = await import("/src/core/stops.ts")
    const keys = stopKeys(session.stops.find((c) => collectionKey(c) === ${JSON.stringify(stopTarget.key)}))
    const plain = (m) => (keys.includes(m.type + "," + m.id) ? { ...m, role: m.role.replace(/_(entry|exit)_only$/, "") } : m)
    session.setRoute(session.revision, { ...session.route, members: session.route.members.map(plain) })
    return document.querySelector("button[data-choice].active")?.dataset.choice ?? null
})()`)
if (remarked !== "entry_and_exit") await fail(`after a new route, the open popup marks ${remarked}`)
console.log("     the choice in effect changes nothing; the open popup follows a new route")
await evaluate(`document.querySelector("#changes-bar .btn-undo").click()`)
await waitFor("undo puts the role back", `(async () => (await ${roleScript(stopTarget.key)}) === ${JSON.stringify(roleBefore)})()`, 60000)

// capture the generated files instead of saving them
await evaluate(`
    URL.createObjectURL = (blob) => { blob.text().then((text) => { window.__osc = text }); return "blob:captured" }
    HTMLAnchorElement.prototype.click = function () {}
`)

// The tags: "Edit tags" shows all of them; one is changed, one added by typing
// and going on to something else, one taken off. The file has the changes, and
// undo takes them back.
const tagState = `(async () => {
    const { session } = await import("/src/session.ts")
    return JSON.stringify({ changes: session.tagChanges, all: Object.keys(session.relationTags).length, rows: document.querySelectorAll("#edit-tags tr:not(.tag-empty, #edit-tags-add)").length, problem: document.getElementById("edit-tags-problem").innerText })
})()`
// the tags are on their own tab of the edit view
await evaluate(`document.getElementById("edit-tab-tags").click()`)
const tagsNow = async () => JSON.parse(await evaluateText(tagState))
const clickToggle = () => evaluate(`document.getElementById("edit-tags-toggle").click()`)
const rowOf = (key: string) => `[...document.querySelectorAll("#edit-tags tr")].find((tr) => tr.querySelector(".key")?.innerText === ${JSON.stringify(key)})`
const typeInto = async (element: string, text: string) => {
    await evaluate(`{ const input = ${element}; input.focus(); input.select() }`)
    await send("Input.insertText", { text })
}
const pressEnter = async () => {
    for (const type of ["keyDown", "keyUp"])
        await send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" && { text: "\r" }) })
}
await clickToggle()
let tags = await tagsNow()
if (tags.rows !== tags.all) await fail(`editing the tags shows ${tags.rows} of ${tags.all}`)
// a standard tag that is not there is an empty field: left empty it changes nothing, filled in it is a new tag
const emptyKey = await evaluateTextOrNull(`document.querySelector("#edit-tags .tag-empty .key")?.innerText ?? null`)
if (emptyKey) {
    const emptyInput = `${rowOf(emptyKey)}.querySelector("input")`
    await typeInto(emptyInput, "  ")
    await evaluate(`document.activeElement.blur()`)
    tags = await tagsNow()
    if (Object.keys(tags.changes).length !== 0 || tags.problem) await fail(`leaving ${emptyKey} empty gives ${JSON.stringify(tags)}`)
    await typeInto(emptyInput, "smoke")
    await evaluate(`document.activeElement.blur()`)
    tags = await tagsNow()
    if (JSON.stringify(tags.changes) !== JSON.stringify({ [emptyKey]: "smoke" })) await fail(`filling in ${emptyKey} changes ${JSON.stringify(tags.changes)}`)
    await evaluate(`document.querySelector("#changes-bar .btn-undo").click()`)
    if (!(await evaluate(`${rowOf(emptyKey)}.classList.contains("tag-empty") && ${emptyInput}.value === ""`))) await fail(`undo does not empty ${emptyKey} again`)
    console.log(`     empty field ${emptyKey}: filled in and undone`)
}
await typeInto(`${rowOf("name")}.querySelector("input")`, "Smoke <b>test</b>")
await pressEnter()
await typeInto(`document.querySelector("#edit-tags-add input[name=tag-key]")`, "smoke_test=yes")
await evaluate(`document.activeElement.blur()`)
if (!(await tagsNow()).problem.includes("=")) await fail("a key with = in it is not refused")
await typeInto(`document.querySelector("#edit-tags-add input[name=tag-key]")`, "smoke_test")
await pressEnter()
await send("Input.insertText", { text: "yes" })
await evaluate(`document.activeElement.blur()`)
await evaluate(`${rowOf("to")}.querySelector("button").click()`)
// refused, and said so: the editor needs it
if (!(await evaluate(`${rowOf("type")}.querySelector(".tag-button").classList.contains("d-none")`))) await fail("the tag type can be taken off")
const rowOrder = JSON.parse(await evaluateText(`JSON.stringify([...document.querySelectorAll("#edit-tags tr")].map((tr) => tr.id || tr.querySelector(".key").innerText))`))
if (rowOrder.slice(0, 7).join() !== "name,ref,operator,network,from,to,via") await fail(`the standard tags are not first: ${rowOrder}`)
if (rowOrder.slice(-3).sort().join() !== "public_transport:version,route,type") await fail(`the tags that cannot be taken off are not last: ${rowOrder}`)
if (rowOrder.slice(-5, -3).join() !== "smoke_test,edit-tags-add") await fail(`the row for a new tag is not between the new tag and those that cannot be taken off: ${rowOrder}`)
await typeInto(`${rowOf("type")}.querySelector("input")`, "multipolygon")
await pressEnter()
if ((await evaluate(`${rowOf("type")}.querySelector("input").value`)) !== "route") await fail("a refused value stays in the table")
tags = await tagsNow()
if (JSON.stringify(tags.changes) !== JSON.stringify({ name: "Smoke <b>test</b>", smoke_test: "yes", to: null })) await fail(`the changed tags are ${JSON.stringify(tags.changes)}`)
if (!tags.problem.includes("type")) await fail(`changing the tag type says "${tags.problem}"`)
if (screenshotPath) {
    const shot = await send("Page.captureScreenshot", { format: "png" })
    const data = shot.result?.data
    if (data === undefined) throw new Error("the browser sent no screenshot")
    writeFileSync(screenshotPath.replace(/(\.\w+)?$/, "-tags$1"), Buffer.from(data, "base64"))
}
const editTitle = await evaluate(`document.querySelector("#view-edit .route-title").innerText`)
if (editTitle !== "Smoke <b>test</b>") await fail(`with the name changed, the title is "${editTitle}"`)
await clickToggle()
console.log(`     tags shown after editing: ${await evaluate(`JSON.stringify([...document.querySelectorAll("#edit-tags tr")].map((tr) => tr.innerText.replace(/\\s+/g, " ").trim()))`)}`)
await waitFor("route calculated with the changed tags", `(async () => Boolean((await import("/src/session.ts")).session.route?.tagChanges))()`, 60000)
await waitFor("review possible with the changed tags", enabled("#view-edit .btn-next"), 60000)
for (let i = 0; i < 3; i++) await evaluate(`document.querySelector("#changes-bar .btn-undo").click()`)
if (Object.keys((await tagsNow()).changes).length !== 0) await fail("undo left changed tags")
await waitFor("route calculated with the tags put back", `(async () => { const { route } = (await import("/src/session.ts")).session; return Boolean(route) && !route.tagChanges && route.relationCheck !== "pending" })()`, 60000)

// Clicks a download button and checks the file it builds.
const downloadOsc = async (description: string, selector: string) => {
    await evaluate(`window.__osc = null; document.querySelector(${JSON.stringify(selector)}).click()`)
    await waitFor(description, `window.__osc !== null`, 60000)
    const osc = await evaluateText(`window.__osc`)
    if (!osc.includes("<osmChange") || !osc.includes(`<relation id="${relationId}"`))
        await fail(`${description}: the generated file is not an osmChange for this relation`)
    console.log(`     ${osc.length} characters, ${(osc.match(/<member /g) ?? []).length} members`)
}

if (state.canFinish) {
    // the stops are the first tab of the edit view (the tags tab was chosen above)
    await evaluate(`document.getElementById("edit-tab-stops").click()`)
    await waitFor("stops listed", `${visible("#view-edit")} && document.querySelectorAll("#route-summary .route-summary-item").length > 0`, 10000)

    // Changing the stops keeps what was checked off: take the second stop
    // off the route, and put it back with undo.
    const itemCount = Number(await evaluate(`document.querySelectorAll("#route-summary .route-summary-item").length`))
    if (itemCount >= 4) {
        const summaryState = `JSON.stringify({
            edit: ${visible("#view-edit")},
            names: [...document.querySelectorAll("#route-summary .route-summary-item .stop-name")].map((e) => e.innerText),
            checked: [...document.querySelectorAll("#route-summary .route-summary-item")].map((e) => e.classList.contains("route-summary-item-checked")),
            fresh: [...document.querySelectorAll("#route-summary .route-summary-item")].map((e) => e.classList.contains("route-summary-item-new")),
        })`
        const routeSettled = `(async () => { const { route } = (await import("/src/session.ts")).session; return Boolean(route) && route.relationCheck !== "pending" })()`

        // clicking the name of a stop moves the map to its pin, and checks nothing off
        await evaluate(`document.querySelectorAll("#route-summary .route-summary-item .stop-name")[3].click()`)
        await waitFor(
            "map moved to the fourth stop",
            `(async () => {
                const { session } = await import("/src/session.ts")
                const { pinPlacer } = await import("/src/core/visibility.ts")
                const { map } = await import("/src/map.ts")
                const [lat, lon] = pinPlacer(session.stops)(session.route.busStops[3])
                const center = map.getCenter()
                return !map.isMoving() && Math.abs(center.lat - lat) < 1e-5 && Math.abs(center.lng - lon) < 1e-5
            })()`,
            5000,
        )
        const navigated = JSON.parse(await evaluateText(summaryState))
        if (navigated.checked.some(Boolean)) await fail(`clicking the name of a stop checked ${JSON.stringify(navigated.checked)}`)

        // check off the first three, with the icon of the third
        await evaluate(`document.querySelectorAll("#route-summary .route-summary-item .stop-icon")[2].click()`)
        const before = JSON.parse(await evaluateText(summaryState))
        if (before.checked.slice(0, 4).join() !== "true,true,true,false") await fail(`clicking the third stop checked ${JSON.stringify(before.checked)}`)

        // the stops checked off have a ring on the map
        const ringCounts = `import("/src/mapView.ts").then(({ shownCounts }) => JSON.stringify(shownCounts().checkedStops))`
        const ringed = Number(await evaluate(ringCounts))
        if (ringed < 1 || ringed > 3) await fail(`${ringed} stops have the ring of a checked stop, after three were checked off`)

        await evaluate(`(async () => {
            const { session } = await import("/src/session.ts")
            const { stopEntry } = await import("/src/core/history.ts")
            const { collectionKey } = await import("/src/core/stops.ts")
            const key = collectionKey(session.route.busStops[1])
            const collection = session.stops.find((c) => collectionKey(c) === key)
            session.commit(stopEntry("Remove smoke test stop", collection, false))
        })()`)
        await waitFor("route calculated without the second stop", routeSettled, 60000)
        await waitFor("stops without the second stop", `document.querySelectorAll("#route-summary .route-summary-item").length === ${itemCount - 1}`, 10000)
        const removed = JSON.parse(await evaluateText(summaryState))
        if (!removed.edit) await fail("the edit view closed when a stop was taken off the route")
        if (removed.checked.slice(0, 3).join() !== "true,true,false")
            await fail(`the checks did not follow the stops: ${JSON.stringify(removed.checked.slice(0, 3))} for ${JSON.stringify(removed.names.slice(0, 3))}`)

        const reviewUndoTip = await evaluateTextOrNull(`document.querySelector("#changes-bar .btn-undo").disabled ? null : document.querySelector("#changes-bar .btn-undo").title`)
        if (!reviewUndoTip?.startsWith("Undo: Remove smoke test stop")) await fail(`the undo button of the edit view says ${JSON.stringify(reviewUndoTip)}`)

        await evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }))`)
        await waitFor("route calculated with the stop put back", routeSettled, 60000)
        const reviewRedoTip = await evaluateTextOrNull(`document.querySelector("#changes-bar .btn-redo").disabled ? null : document.querySelector("#changes-bar .btn-redo").title`)
        if (!reviewRedoTip?.startsWith("Redo: Remove smoke test stop")) await fail(`the redo button of the edit view says ${JSON.stringify(reviewRedoTip)}`)
        await waitFor("stops with the stop put back", `document.querySelectorAll("#route-summary .route-summary-item").length === ${itemCount}`, 10000)
        const restored = JSON.parse(await evaluateText(summaryState))
        if (!restored.edit) await fail("the edit view closed when the stop was put back")
        if (restored.names.join("|") !== before.names.join("|")) await fail("undo did not put the stop back in its place")
        if (restored.checked.slice(0, 4).join() !== "true,false,true,false")
            await fail(`after undo the checks are ${JSON.stringify(restored.checked.slice(0, 4))}, expected the stop put back unchecked`)
        if (restored.fresh.join() !== before.names.map((_: unknown, i: number) => i === 1).join()) await fail(`the stop put back is not marked as new: ${JSON.stringify(restored.fresh)}`)
        console.log(`     checks kept through removing and restoring a stop`)

        // A way taken off the middle of the route leaves a gap: the route
        // cannot be reviewed until it is mended. Undone, the list still has
        // its checks, and is where it was scrolled to.
        const gap = await evaluate(`(async () => {
            const { session } = await import("/src/session.ts")
            const { waysEntry } = await import("/src/core/history.ts")
            const way = Object.values(session.ways).find((w) => w.member && w.id !== session.startWay.id && w.id !== session.stopWay.id)
            if (!way) return false
            session.commit(waysEntry("Remove smoke test way", [way], false))
            return true
        })()`)
        const scrolledTo = await evaluateNumber(`document.querySelector("#view-edit .view-scroll").scrollTop = 40, document.querySelector("#view-edit .view-scroll").scrollTop`)
        if (gap) {
            await waitFor("review blocked for the route with a gap", `${visible("#view-edit")} && document.querySelector("#view-edit .btn-next").disabled`, 60000)
            await evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }))`)
            await waitFor("review possible again", enabled("#view-edit .btn-next"), 60000)
            if (Number(await evaluate(ringCounts)) === 0) await fail("the rings of the checked stops did not stay on the map through the route with a gap")
            const again = JSON.parse(await evaluateText(summaryState))
            if (again.names.join("|") !== restored.names.join("|") || again.checked.join() !== restored.checked.join())
                await fail(`the checks did not survive the route with a gap: ${JSON.stringify(again.checked)}`)
            if (again.fresh.join() !== restored.fresh.join()) await fail(`the marks did not survive the route with a gap: ${JSON.stringify(again.fresh)}`)
            const scrollAgain = await evaluateNumber(`document.querySelector("#view-edit .view-scroll").scrollTop`)
            if (Math.abs(scrollAgain - scrolledTo) > 1) await fail(`the stops were scrolled to ${scrolledTo}, and are at ${scrollAgain} after the route with a gap`)
            console.log(`     checks, marks and scrolling kept through a route with a gap`)
        } else {
            console.log("     no way between the first and the last; a gap not exercised")
        }

        // a marked stop is marked until it is checked off
        await evaluate(`document.querySelectorAll("#route-summary .route-summary-item .stop-icon")[1].click()`)
        const accepted = JSON.parse(await evaluateText(summaryState))
        if (accepted.fresh.some(Boolean)) await fail(`the stop checked off is still marked: ${JSON.stringify(accepted.fresh)}`)

        // clicking a checked stop takes its check off, and only its own
        await evaluate(`document.querySelectorAll("#route-summary .route-summary-item .stop-icon")[1].click()`)
        const toggled = JSON.parse(await evaluateText(summaryState))
        if (toggled.checked.slice(0, 3).join() !== "true,false,true")
            await fail(`clicking the checked second stop left ${JSON.stringify(toggled.checked.slice(0, 3))}`)
    } else {
        console.log("     fewer than four stops; editing the stops not exercised")
    }

    // on to the review: the route as a file, and the upload
    await evaluate(`document.querySelector("#view-edit .btn-next").click()`)
    await waitFor("review shown", visible("#view-submit"), 10000)
    await downloadOsc("osmChange file built from the review", "#view-submit .btn-download")

    const uploadLabel = await evaluate(`document.querySelector(".upload-label").innerText`)
    console.log(`     upload button: "${uploadLabel}"`)
} else {
    console.log("     route has blocking warnings; summary not exercised")
}

// Moving the map keeps the address up to date, in place: no history entry for
// each move. A view put in the address moves the map.
const mapAddress = JSON.parse(
    await evaluateText(`(async () => {
        const { map } = await import("/src/map.ts")
        const before = history.length
        for (const center of [[-122.30, 47.60], [-122.31, 47.61], [-122.32, 47.62]]) map.jumpTo({ center, zoom: 14 })
        const afterMoves = { added: history.length - before, hash: location.hash }
        location.hash = "#map=12/47.500000/-122.200000"
        await new Promise((resolve) => setTimeout(resolve, 100))
        const { lat, lng } = map.getCenter()
        return JSON.stringify({ ...afterMoves, typed: [lat, lng] })
    })()`),
)
console.log(`     map address: ${JSON.stringify(mapAddress)}`)
if (mapAddress.added !== 0) await fail(`moving the map added ${mapAddress.added} history entries`)
if (mapAddress.hash !== "#map=15/47.620000/-122.320000") await fail(`the address does not follow the map: ${mapAddress.hash}`)
if (Math.abs(mapAddress.typed[0] - 47.5) > 1e-6 || Math.abs(mapAddress.typed[1] + 122.2) > 1e-6)
    await fail(`the map did not move to the view put in the address: ${mapAddress.typed}`)
const savedView = await evaluate(`localStorage.getItem("wayline.mapView")`)
if (savedView !== "map=12/47.500000/-122.200000") await fail(`the map view is not kept for next time: ${savedView}`)

// The locate button moves the map to where the browser says the user is.
const HERE = { latitude: 47.25, longitude: -122.45, accuracy: 50 }
await send("Browser.grantPermissions", { permissions: ["geolocation"], origin: `http://127.0.0.1:${serverPort}` })
await send("Emulation.setGeolocationOverride", HERE)
await evaluate(`document.querySelector(".maplibregl-ctrl-geolocate").click()`)
await waitFor(
    "map moved to the user's location",
    `(async () => { const { map } = await import("/src/map.ts"); const c = map.getCenter(); return !map.isMoving() && Math.abs(c.lat - ${HERE.latitude}) < 0.01 && Math.abs(c.lng - ${HERE.longitude}) < 0.01 })()`,
    10000,
)

// Opened again without a view in the address, the map is where it was left.
await send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/` })
await waitFor("page opened again", `document.readyState === "complete" && document.querySelector(".maplibregl-canvas") !== null`, 30000)
const reopened = JSON.parse(await evaluateText(`(async () => { const c = (await import("/src/map.ts")).map.getCenter(); return JSON.stringify([c.lat, c.lng]) })()`))
console.log(`     reopened at ${reopened.map((x: number) => x.toFixed(4)).join(", ")}`)
if (Math.abs(reopened[0] - HERE.latitude) > 0.01 || Math.abs(reopened[1] - HERE.longitude) > 0.01)
    await fail(`the map did not open where it was left: ${reopened}`)

if (pageErrors.length > 0) await fail(`uncaught errors on the page:\n${pageErrors.join("\n")}`)

console.log("smoke test passed")
await cleanup()
process.exit(0)
