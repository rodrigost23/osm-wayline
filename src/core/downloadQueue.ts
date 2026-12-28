// Downloads map data for the open relation: more map around the ways the user
// adds to the route, and the same map again on request (a refresh). No DOM.
//
// One query runs at a time, and each is built when it starts, from the map
// cells the session has by then. So a refresh that is asked for during a
// download downloads what that download brought in as well, and a download
// asked for during a refresh adds to the refreshed data. Neither can put older
// data back over the other's.
//
// A download that fails is tried again, after a wait that doubles each time.
// A refresh that fails is reported to whoever asked for it.
//
// An answer for a relation that has been closed in the meantime is dropped
// (see "epoch" in session.ts).
//
// call(method, model) -> promise: runs an engine method (see engineClient.ts).
// schedule(fn, milliseconds): as setTimeout.
// onBusy(busy): called when downloads start, and when none is left.
// onError(error): called for each failed download, before it is tried again.

import type { MethodResult } from "../engine/engine.ts"
import type { CallError, Cell, EngineCall, Session } from "./session.ts"

export type DownloadQueueOptions = {
    session: Session
    call: EngineCall
    schedule?: (fn: () => void, milliseconds: number) => unknown
    onBusy?: (busy: boolean) => void
    onError?: (error: CallError) => void
}

// What a query came to: { data }, { error } or { stale: true }.
type Answer =
    | { data: MethodResult<"query">; error?: undefined; stale?: undefined }
    | { error: CallError; data?: undefined; stale?: undefined }
    | { stale: true; data?: undefined; error?: undefined }

export const MIN_RETRY_INTERVAL = 1000
export const MAX_RETRY_INTERVAL = 30000

export const createDownloadQueue = ({ session, call, schedule = (fn, ms) => setTimeout(fn, ms), onBusy = () => {}, onError = () => {} }: DownloadQueueOptions) => {
    let epoch = session.epoch
    let waitingCells: Cell[] = [] // to download next
    let downloadingCells: Cell[] = [] // being downloaded, or waiting to be tried again
    let refreshes: { resolve: (done: boolean) => void; reject: (error: CallError) => void }[] = [] // of the refreshes asked for
    let running = false
    let waitingToRetry = false
    let retryInterval = MIN_RETRY_INTERVAL
    let busy = false

    // cells are compared by their JSON
    const cellKey = (cell: Cell): string => JSON.stringify(cell)

    const reportBusy = () => {
        const now = downloadingCells.length > 0 || waitingCells.length > 0
        if (now === busy) return
        busy = now
        onBusy(busy)
    }

    // Another relation, or none: what was asked for the last one no longer counts.
    const followSession = () => {
        if (epoch === session.epoch) return
        epoch = session.epoch

        waitingCells = []
        downloadingCells = []
        waitingToRetry = false
        retryInterval = MIN_RETRY_INTERVAL

        for (const { resolve } of refreshes) resolve(false)
        refreshes = []

        reportBusy()
    }

    // -> { data } | { error } | { stale: true }
        const query = async (model: object): Promise<Answer> => {
        const startedIn = session.epoch
        running = true

        try {
            const relationId = session.relationId
            if (relationId === null) throw new Error("Map is downloaded for a relation, but none is open")
            const data = await call("query", { relationId, downloadHistory: session.downloadHistory, ...model })
            return startedIn === session.epoch ? { data } : { stale: true }
        } catch (error) {
            // TODO(ts-migration): cast to CallError, not checked
            return startedIn === session.epoch ? { error: error as CallError } : { stale: true }
        } finally {
            running = false
        }
    }

    const refresh = async () => {
        const asked = refreshes
        refreshes = []

        const answer = await query({ downloadTargets: [], reload: true })

        if (answer.stale) for (const { resolve } of asked) resolve(false)
        else if (answer.error) for (const { reject } of asked) reject(answer.error)
        else {
            // asked for by the user: the changes carry on from the relation as it is now
            session.load(answer.data, null, { rebase: true })
            for (const { resolve } of asked) resolve(true)
        }

        next()
    }

    const download = async () => {
        const answer = await query({ downloadTargets: downloadingCells })

        if (answer.stale) {
            next()
            return
        }

        if (answer.error) {
            // back off: the usual cause is a rate-limited or overloaded server
            onError(answer.error)

            const startedIn = session.epoch
            waitingToRetry = true
            schedule(() => {
                if (startedIn !== session.epoch) return
                waitingToRetry = false
                next()
            }, retryInterval)
            retryInterval = Math.min(retryInterval * 2, MAX_RETRY_INTERVAL)

            // a refresh can run in the meantime
            next()
            return
        }

        retryInterval = MIN_RETRY_INTERVAL
        downloadingCells = []
        session.load(answer.data)
        reportBusy()
        next()
    }

    // Starts what is to be done next, unless a query is running.
    const next = () => {
        followSession()
        if (running || session.relationId === null) return

        if (refreshes.length > 0) {
            refresh()
            return
        }

        if (waitingToRetry) return

        if (downloadingCells.length === 0) {
            if (waitingCells.length === 0) return
            downloadingCells = waitingCells
            waitingCells = []
        }

        download()
    }

    // Asks for the given map cells, leaving out those already asked for.
    const request = (cells: Cell[]) => {
        followSession()

        const known = new Set([...waitingCells, ...downloadingCells].map(cellKey))
        for (const cell of cells) {
            if (known.has(cellKey(cell))) continue
            known.add(cellKey(cell))
            waitingCells.push(cell)
        }

        reportBusy()
        next()
    }

    // the surroundings of ways added to the route may have to be downloaded
    session.on("edit", ({ changes }) => {
        const cells = changes.ways.flatMap(([id, member]) => (member ? (session.downloadTriggers?.[id] ?? []) : []))
        if (cells.length > 0) request(cells)
    })

    session.on("clear", followSession)

    return {
        // Downloads the map that is loaded again, keeping the user's changes.
        // Resolves to true when the session has the new data, to false when
        // the relation was closed in the meantime; rejects when it failed.
        refresh() {
            followSession()
            if (session.relationId === null) return Promise.resolve(false)

            const result = new Promise<boolean>((resolve, reject) => refreshes.push({ resolve, reject }))
            next()
            return result
        },

        get busy() {
            return busy
        },
    }
}
