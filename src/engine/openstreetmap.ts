// The OpenStreetMap API: reading elements, and uploading a change.
import { CHANGESET_ID_PLACEHOLDER, OSM_API_URL, OSM_MULTI_FETCH_CONCURRENCY, OSM_MULTI_FETCH_SIZE, TAG_MAX_LENGTH } from "./config.ts"
import { assert, NetworkError } from "./errors.ts"
import type { Request, RequestOptions } from "./net.ts"
import type { TtlCache } from "./ttlCache.ts"
import { buildXml, parseXml } from "./xml.ts"

// Elements, users and changesets come as the API gives them, in JSON or as
// XML elements (see xml.ts), and are not typed here.

// What an upload came to (see uploadOsmChange).
export type UploadResult = {
    ok: boolean
    error_code: number | null
    error_message: string | null
    changeset_id: number
    changeset_left_open?: boolean
    uncertain?: boolean
}

const SERVICE = "OpenStreetMap"

const asList = <T>(value: T | T[] | undefined): T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value])

// Runs zero-argument async functions, at most OSM_MULTI_FETCH_CONCURRENCY at a
// time, and returns their results in order.
export const gatherLimited = async <T>(calls: (() => Promise<T>)[]): Promise<T[]> => {
    const results = new Array(calls.length)
    // one iterator shared by all workers: each call is taken by exactly one
    const queue = calls.entries()
    const worker = async () => {
        for (const [i, call] of queue) results[i] = await call()
    }
    await Promise.all(Array.from({ length: Math.min(OSM_MULTI_FETCH_CONCURRENCY, calls.length) }, worker))
    return results
}

export const batches = <T>(ids: T[]): T[][] => {
    const result: T[][] = []
    for (let i = 0; i < ids.length; i += OSM_MULTI_FETCH_SIZE) result.push(ids.slice(i, i + OSM_MULTI_FETCH_SIZE))
    return result
}

export class OpenStreetMap {
    declare request: Request
    declare headers: Record<string, string>
    declare cache: TtlCache<string, string> | null

    // request: see net.ts; cache: a TtlCache for element reads, or null
    constructor(request: Request, { accessToken = null, cache = null }: { accessToken?: string | null; cache?: TtlCache<string, string> | null } = {}) {
        this.request = request
        this.headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : {}
        this.cache = cache
    }

    _request(method: string, path: string, options: RequestOptions = {}) {
        return this.request(SERVICE, method, OSM_API_URL + path, { ...options, headers: { ...this.headers, ...options.headers } })
    }

    // The current version of a relation, as in the API's JSON output.
    // TODO(ts-migration): typed as any, not checked
    async getRelation(relationId: number): Promise<any> {
        return (await this._getElements("relations", [relationId], true))[0]
    }

    // The current version of a relation, as an XML element (see xml.ts).
    // TODO(ts-migration): typed as any, not checked
    async getRelationXml(relationId: number): Promise<any> {
        return (await this._getElements("relations", [relationId], false))[0]
    }

    // TODO(ts-migration): typed as any, not checked
    getWaysXml(wayIds: (number | string)[]): Promise<any[]> {
        return this._getElements("ways", wayIds, false)
    }

    // TODO(ts-migration): typed as any, not checked
    getNodesXml(nodeIds: (number | string)[]): Promise<any[]> {
        return this._getElements("nodes", nodeIds, false)
    }

    // TODO(ts-migration): typed as any, not checked
    async _getElements(elementsType: string, elementIds: (number | string)[], json: boolean): Promise<any[]> {
        const load = async () => {
            const r = await this._request("GET", `/0.6/${elementsType}${json ? ".json" : ""}`, {
                params: { [elementsType]: elementIds.join(",") },
            })
            r.raiseForStatus()
            return r.text
        }
        const key = `${elementsType}:${elementIds.join(",")}:${json}`
        const text = this.cache ? await this.cache.get(key, load) : await load()
        // parsed on every call: callers are free to change what they get
        if (json) return JSON.parse(text).elements
        return asList(parseXml(text).osm[elementsType.slice(0, -1)])
    }

    // --- bulk reads ---

    // TODO(ts-migration): typed as any, not checked
    async _fetchBatch(elementsType: string, elementIds: number[]): Promise<any[]> {
        const r = await this._request("GET", `/0.6/${elementsType}.json`, {
            params: { [elementsType]: elementIds.join(",") },
            timeout: 60,
        })
        if (r.statusCode === 404) {
            // One unknown id fails the whole call: narrow it down and drop that id.
            if (elementIds.length === 1) return []
            const middle = elementIds.length >> 1
            return [
                ...(await this._fetchBatch(elementsType, elementIds.slice(0, middle))),
                ...(await this._fetchBatch(elementsType, elementIds.slice(middle))),
            ]
        }
        r.raiseForStatus()
        return r.json().elements
    }

    // Current versions of many elements, as a Map by id. Deleted and unknown ids are left out.
    // TODO(ts-migration): typed as any, not checked
    async fetchElements(elementsType: string, elementIds: Iterable<number>): Promise<Map<number, any>> {
        const ids = [...new Set(elementIds)].sort((a, b) => a - b)
        const results = await gatherLimited(batches(ids).map((batch) => () => this._fetchBatch(elementsType, batch)))
        // TODO(ts-migration): typed as any, not checked
        const byId = new Map<number, any>()
        for (const elements of results) for (const e of elements) if (e.visible ?? true) byId.set(e.id, e)
        return byId
    }

    // A relation with its members and the nodes of its member ways; null if it is gone.
    // TODO(ts-migration): typed as any, not checked
    async getRelationFull(relationId: number | string): Promise<any[] | null> {
        const r = await this._request("GET", `/0.6/relation/${relationId}/full.json`, { timeout: 60 })
        if (r.statusCode === 404 || r.statusCode === 410) return null
        r.raiseForStatus()
        return r.json().elements
    }

    // The relations a way is a member of, as OSM XML text.
    async getWayRelationsXmlText(wayId: number | string): Promise<string> {
        const r = await this._request("GET", `/0.6/way/${wayId}/relations`)
        r.raiseForStatus()
        return r.text
    }

    // Ways as OSM XML text; null if any of them does not exist.
    async getWaysXmlText(wayIds: (number | string)[]): Promise<string | null> {
        const r = await this._request("GET", "/0.6/ways", { params: { ways: wayIds.join(",") } })
        if (r.statusCode === 404) return null
        r.raiseForStatus()
        return r.text
    }

    // TODO(ts-migration): typed as any, not checked
    async getAuthorizedUser(): Promise<any> {
        const r = await this._request("GET", "/0.6/user/details.json")
        r.raiseForStatus()
        return r.json().user
    }

    // The tags of the latest closed changesets of a user, newest first (up to 100; the API's own
    // limit). Changesets are public: no sign-in is needed to read them.
    async getUserChangesetTags(userId: number): Promise<Record<string, string>[]> {
        const r = await this._request("GET", "/0.6/changesets.json", { params: { user: String(userId), closed: "true" } })
        r.raiseForStatus()
        const changesets: unknown = r.json().changesets
        return Array.isArray(changesets) ? changesets.map((changeset) => (changeset?.tags && typeof changeset.tags === "object" ? changeset.tags : {})) : []
    }

    // Closes a changeset. -> whether it was closed. A changeset that is left
    // open is closed by OpenStreetMap itself after an hour without changes.
    async _closeChangeset(changesetIdRaw: string): Promise<boolean> {
        try {
            const r = await this._request("PUT", `/0.6/changeset/${changesetIdRaw}/close`)
            return r.isSuccess
        } catch (error) {
            if (error instanceof NetworkError) return false
            throw error
        }
    }

    // The number of changes in a changeset, or null when it cannot be read.
    async _changesCount(changesetId: number): Promise<number | null> {
        try {
            const r = await this._request("GET", `/0.6/changeset/${changesetId}.json`)
            if (!r.isSuccess) return null
            const count = r.json().changeset?.changes_count
            return Number.isInteger(count) ? count : null
        } catch (error) {
            if (error instanceof NetworkError || error instanceof SyntaxError) return null
            throw error
        }
    }

    // Opens a changeset with the given tags, uploads the change and closes it.
    // -> { ok, error_code, error_message, changeset_id }, and:
    //   changeset_left_open: true when the changeset could not be closed
    //   uncertain: true when the upload got no answer (it timed out, or the
    //              connection was lost) and the changeset does not show
    //              whether it went in. ok is false then, but the change may
    //              be in, or still go in.
    // The upload's own answer decides ok: a failure to close the changeset
    // after it does not undo the change.
    async uploadOsmChange(osmChange: string, tags: Record<string, string | number | boolean | null | undefined>): Promise<UploadResult> {
        assert("comment" in tags, "You must provide a comment")

        const changesetTags = []
        for (let [key, value] of Object.entries(tags)) {
            if (!value) continue // remove empty tags
            value = String(value)
            if (value.length > TAG_MAX_LENGTH) {
                console.warn(`Trimming ${key} value because it exceeds ${TAG_MAX_LENGTH} characters: ${value}`)
                value = `${value.slice(0, TAG_MAX_LENGTH - 1)}…`
            }
            changesetTags.push({ "@k": key, "@v": value })
        }
        const changeset = buildXml({ osm: { changeset: { tag: changesetTags } } })

        const xmlHeaders = { "Content-Type": "text/xml; charset=utf-8" }
        const r = await this._request("PUT", "/0.6/changeset/create", { content: changeset, headers: xmlHeaders })
        r.raiseForStatus()
        const changesetIdRaw = r.text
        const changesetId = Number.parseInt(changesetIdRaw, 10)
        if (!Number.isInteger(changesetId)) throw new Error("OpenStreetMap did not return a changeset id")

        let upload: Awaited<ReturnType<Request>> | null = null
        try {
            upload = await this._request("POST", `/0.6/changeset/${changesetIdRaw}/upload`, {
                content: osmChange.replaceAll(CHANGESET_ID_PLACEHOLDER, changesetIdRaw),
                headers: xmlHeaders,
                timeout: 150,
            })
        } catch (error) {
            if (!(error instanceof NetworkError)) throw error
            // no answer: OpenStreetMap may have taken the change all the same
        }

        const closed = await this._closeChangeset(changesetIdRaw)
        const leftOpen = closed ? {} : { changeset_left_open: true }
        const succeeded = { ok: true, error_code: null, error_message: null, changeset_id: changesetId, ...leftOpen }

        if (upload === null) {
            // read after the close, so that it is as late as can be
            // null, when the count cannot be read, is no change: null > 0 is false
            const count = await this._changesCount(changesetId)
            if (count !== null && count > 0) return succeeded
            return { ok: false, error_code: null, error_message: null, changeset_id: changesetId, uncertain: true, ...leftOpen }
        }
        if (!upload.isSuccess) return { ok: false, error_code: upload.statusCode, error_message: upload.text, changeset_id: changesetId, ...leftOpen }
        return succeeded
    }
}
