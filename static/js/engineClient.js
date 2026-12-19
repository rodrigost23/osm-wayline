// Calls into the engine (static/js/engine), which runs in a worker (worker.js).
import { describeEngineError, describeEngineErrorHtml, escapeHtml } from "./core/text.js"

// An error of the engine: { status, detail, code, element } (see describeError in engine.js).
class ApiError extends Error {
    constructor(status, detail, code = null, element = null) {
        super(detail)
        this.status = status
        this.detail = detail
        this.code = code
        this.element = element
    }
}

const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" })
const pending = new Map()
const statusListeners = []
let nextId = 1
let status = { stage: "starting" }

worker.onmessage = (e) => {
    const message = e.data

    if (message.type === "status") {
        status = message
        for (const listener of statusListeners) listener(status)
        return
    }

    const { resolve, reject } = pending.get(message.id)
    pending.delete(message.id)

    const envelope = message.envelope
    if (envelope.ok) resolve(envelope.result)
    else reject(new ApiError(envelope.error.status, envelope.error.detail, envelope.error.code, envelope.error.element))
}

worker.onerror = (e) => {
    console.error(e)
    status = { stage: "failed", detail: e.message || "The background worker could not be started" }
    for (const listener of statusListeners) listener(status)
}

// Stages: starting, ready, failed
export const onEngineStatus = (listener) => {
    statusListeners.push(listener)
    listener(status)
}

// signal: of an AbortController, to stop the call. Only the route calculation
// can be stopped; it then fails with ERROR_ROUTE_CANCELLED.
export const call = (method, model, { signal = null } = {}) =>
    new Promise((resolve, reject) => {
        const id = nextId++
        const cancel = () => worker.postMessage({ type: "cancel", id })
        const settled = (settle) => (value) => {
            signal?.removeEventListener("abort", cancel)
            settle(value)
        }
        pending.set(id, { resolve: settled(resolve), reject: settled(reject) })
        worker.postMessage({ id, method, model })

        if (signal?.aborted) cancel()
        else signal?.addEventListener("abort", cancel)
    })

// Any error as text for the user: what went wrong, and for the errors of the
// engine that have a remedy in this page, what to do.
export const describeError = (error) => {
    if (error instanceof ApiError) return describeEngineError(error)
    return String(error?.message ?? error)
}

// The same as HTML, with a link to the object on OpenStreetMap that the error
// is about, if it names one.
export const describeErrorHtml = (error) => {
    if (error instanceof ApiError) return describeEngineErrorHtml(error)
    return escapeHtml(describeError(error))
}
