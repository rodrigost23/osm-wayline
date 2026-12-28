// Calls into the engine (src/engine), which runs in a worker (worker.ts).
import { describeEngineError, describeEngineErrorHtml, escapeHtml } from "./core/text.ts"
import type { ErrorDescription, MethodModel, MethodName, MethodResult } from "./engine/engine.ts"

// What the engine worker is doing: starting, ready or failed (then with the reason as detail).
export type EngineStatus = { stage: "starting" | "ready" | "failed"; detail?: string }

export type EngineStatusListener = (status: EngineStatus) => void

// An error of the engine: { status, detail, code, element } (see describeError in engine.ts).
class ApiError extends Error {
    declare status: number
    declare detail: string
    declare code: string | null
    declare element: NonNullable<ErrorDescription["element"]> | null
    constructor(status: number, detail: string, code: string | null = null, element: NonNullable<ErrorDescription["element"]> | null = null) {
        super(detail)
        this.status = status
        this.detail = detail
        this.code = code
        this.element = element
    }
}

const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })
// The calls that wait for the engine's answer, by id: each settles its promise
// with the worker's message that answers it.
const pending = new Map<number, (message: MessageEvent) => void>()
const statusListeners: EngineStatusListener[] = []
let nextId = 1
let status: EngineStatus = { stage: "starting" }

worker.onmessage = (e) => {
    const message = e.data

    if (message.type === "status") {
        status = message
        for (const listener of statusListeners) listener(status)
        return
    }

    const answer = pending.get(message.id)
    if (!answer) throw new Error(`The engine answered call ${message.id}, which is not waiting`)
    pending.delete(message.id)
    answer(e)
}

worker.onerror = (e) => {
    console.error(e)
    status = { stage: "failed", detail: e.message || "The background worker could not be started" }
    for (const listener of statusListeners) listener(status)
}

// Stages: starting, ready, failed
export const onEngineStatus = (listener: EngineStatusListener): void => {
    statusListeners.push(listener)
    listener(status)
}

// signal: of an AbortController, to stop the call. Only the route calculation
// can be stopped; it then fails with ERROR_ROUTE_CANCELLED.
export const call = <M extends MethodName>(method: M, model: MethodModel<M>, { signal = null }: { signal?: AbortSignal | null } = {}): Promise<MethodResult<M>> =>
    new Promise((resolve, reject) => {
        const id = nextId++
        const cancel = () => worker.postMessage({ type: "cancel", id })
        // the worker posts the engine's answer to this call under its id (see worker.ts)
        pending.set(id, (answer) => {
            signal?.removeEventListener("abort", cancel)
            const envelope = answer.data.envelope
            if (envelope.ok) resolve(envelope.result)
            else reject(new ApiError(envelope.error.status, envelope.error.detail, envelope.error.code, envelope.error.element))
        })
        worker.postMessage({ id, method, model })

        if (signal?.aborted) cancel()
        else signal?.addEventListener("abort", cancel)
    })

// Any error as text for the user: what went wrong, and for the errors of the
// engine that have a remedy in this page, what to do.
export const describeError = (error: unknown): string => {
    if (error instanceof ApiError) return describeEngineError(error)
    // TODO(ts-migration): the thrown value is assumed to have this shape, not checked
    return String((error as Error | null | undefined)?.message ?? error)
}

// The same as HTML, with a link to the object on OpenStreetMap that the error
// is about, if it names one.
export const describeErrorHtml = (error: unknown): string => {
    if (error instanceof ApiError) return describeEngineErrorHtml(error)
    return escapeHtml(describeError(error))
}
