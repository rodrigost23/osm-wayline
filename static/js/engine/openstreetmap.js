// The OpenStreetMap API: reading elements, and uploading a change.
import { CHANGESET_ID_PLACEHOLDER, OSM_API_URL, OSM_MULTI_FETCH_CONCURRENCY, OSM_MULTI_FETCH_SIZE, TAG_MAX_LENGTH } from "./config.js"
import { assert, NetworkError } from "./errors.js"
import { buildXml, parseXml } from "./xml.js"

const SERVICE = "OpenStreetMap"

const asList = (value) => (value === undefined ? [] : Array.isArray(value) ? value : [value])

// Runs zero-argument async functions, at most OSM_MULTI_FETCH_CONCURRENCY at a
// time, and returns their results in order.
export const gatherLimited = async (calls) => {
    const results = new Array(calls.length)
    let next = 0
    const worker = async () => {
        while (next < calls.length) {
            const i = next++
            results[i] = await calls[i]()
        }
    }
    await Promise.all(Array.from({ length: Math.min(OSM_MULTI_FETCH_CONCURRENCY, calls.length) }, worker))
    return results
}

export const batches = (ids, size = OSM_MULTI_FETCH_SIZE) => {
    const result = []
    for (let i = 0; i < ids.length; i += size) result.push(ids.slice(i, i + size))
    return result
}

export class OpenStreetMap {
    // request: see net.js; cache: a TtlCache for element reads, or null
    constructor(request, { accessToken = null, cache = null } = {}) {
        this.request = request
        this.headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : {}
        this.cache = cache
    }

    _request(method, path, options = {}) {
        return this.request(SERVICE, method, OSM_API_URL + path, { ...options, headers: { ...this.headers, ...options.headers } })
    }

    // The current version of a relation, as in the API's JSON output.
    async getRelation(relationId) {
        return (await this._getElements("relations", [relationId], true))[0]
    }

    // The current version of a relation, as an XML element (see xml.js).
    async getRelationXml(relationId) {
        return (await this._getElements("relations", [relationId], false))[0]
    }

    getWaysXml(wayIds) {
        return this._getElements("ways", wayIds, false)
    }

    async _getElements(elementsType, elementIds, json) {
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

    // --- bulk reads, used by the Postpass download mode ---

    async _fetchBatch(elementsType, elementIds) {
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
    async fetchElements(elementsType, elementIds) {
        const ids = [...new Set(elementIds)].sort((a, b) => a - b)
        const results = await gatherLimited(batches(ids).map((batch) => () => this._fetchBatch(elementsType, batch)))
        const byId = new Map()
        for (const elements of results) for (const e of elements) if (e.visible ?? true) byId.set(e.id, e)
        return byId
    }

    // A relation with its members and the nodes of its member ways; null if it is gone.
    async getRelationFull(relationId) {
        const r = await this._request("GET", `/0.6/relation/${relationId}/full.json`, { timeout: 60 })
        if (r.statusCode === 404 || r.statusCode === 410) return null
        r.raiseForStatus()
        return r.json().elements
    }

    // The relations a way is a member of, as OSM XML text.
    async getWayRelationsXmlText(wayId) {
        const r = await this._request("GET", `/0.6/way/${wayId}/relations`)
        r.raiseForStatus()
        return r.text
    }

    // Ways as OSM XML text; null if any of them does not exist.
    async getWaysXmlText(wayIds) {
        const r = await this._request("GET", "/0.6/ways", { params: { ways: wayIds.join(",") } })
        if (r.statusCode === 404) return null
        r.raiseForStatus()
        return r.text
    }

    async getAuthorizedUser() {
        const r = await this._request("GET", "/0.6/user/details.json")
        r.raiseForStatus()
        return r.json().user
    }

    // Closes a changeset. -> whether it was closed. A changeset that is left
    // open is closed by OpenStreetMap itself after an hour without changes.
    async _closeChangeset(changesetIdRaw) {
        try {
            const r = await this._request("PUT", `/0.6/changeset/${changesetIdRaw}/close`)
            return r.isSuccess
        } catch (error) {
            if (error instanceof NetworkError) return false
            throw error
        }
    }

    // The number of changes in a changeset, or null when it cannot be read.
    async _changesCount(changesetId) {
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
    async uploadOsmChange(osmChange, tags) {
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

        let upload = null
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
            if ((await this._changesCount(changesetId)) > 0) return succeeded
            return { ok: false, error_code: null, error_message: null, changeset_id: changesetId, uncertain: true, ...leftOpen }
        }
        if (!upload.isSuccess) return { ok: false, error_code: upload.statusCode, error_message: upload.text, changeset_id: changesetId, ...leftOpen }
        return succeeded
    }
}
