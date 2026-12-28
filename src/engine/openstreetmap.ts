// The OpenStreetMap API: reading elements, and uploading a change.
import { CHANGESET_ID_PLACEHOLDER, OSM_API_URL, OSM_MULTI_FETCH_CONCURRENCY, OSM_MULTI_FETCH_SIZE, TAG_MAX_LENGTH } from "./config.ts"
import { assert, HttpStatusError, NetworkError } from "./errors.ts"
import { isList, isNumberList, isObject, isTags, parseJson } from "./json.ts"
import type { JsonObject } from "./json.ts"
import type { Request, RequestOptions } from "./net.ts"
import type { OsmMember } from "./osm.ts"
import type { Tags } from "./tags.ts"
import type { TtlCache } from "./ttlCache.ts"
import { buildXml, parseXml } from "./xml.ts"

// Elements as the API gives them in JSON, with the fields the engine reads.
// Each is checked as it comes in. A deleted element is left out where many are
// read, and a deleted relation read by itself is answered as the API answers it
// by its own address: gone.
export type ApiNode = { type: "node"; id: number; lat: number; lon: number; tags?: Tags; version?: number }
export type ApiWay = { type: "way"; id: number; nodes: number[]; tags?: Tags; version?: number }
export type ApiRelation = { type: "relation"; id: number; members: OsmMember[]; tags?: Tags; version?: number }
export type ApiElement = ApiNode | ApiWay | ApiRelation

// The elements of each kind, by the name of the API's list of them.
type ApiElements = { nodes: ApiNode; ways: ApiWay; relations: ApiRelation }
export type ElementsType = keyof ApiElements

// The signed-in user, with the fields the engine reads.
export type ApiUser = { id: number; changesets: { count: number } }

// An element as the API's XML gives it (see xml.ts): its attributes as text,
// its tags, and for a relation its members, one or a list of them. A member
// that is written back may have a number for its ref.
type XmlTag = { "@k": string; "@v": string }
type XmlMember = { "@type": string; "@ref": number | string; "@role": string }
export type XmlApiElement = { "@id": string; "@version"?: string; tag?: XmlTag | XmlTag[]; [key: string]: unknown }
export type XmlApiRelation = XmlApiElement & { member?: XmlMember | XmlMember[] }

const isMember = (value: unknown): value is OsmMember =>
    isObject(value) && typeof value["type"] === "string" && typeof value["ref"] === "number" && typeof value["role"] === "string"

// The fields every element has, and its tags and version where it has them.
const isElementOf = (value: JsonObject, type: string): boolean =>
    value["type"] === type && typeof value["id"] === "number" && (value["tags"] === undefined || isTags(value["tags"])) && (value["version"] === undefined || typeof value["version"] === "number")

export const isApiNode = (value: unknown): value is ApiNode =>
    isObject(value) && isElementOf(value, "node") && typeof value["lat"] === "number" && typeof value["lon"] === "number"
export const isApiWay = (value: unknown): value is ApiWay => isObject(value) && isElementOf(value, "way") && isNumberList(value["nodes"])
export const isApiRelation = (value: unknown): value is ApiRelation => {
    if (!isObject(value) || !isElementOf(value, "relation")) return false
    const members = value["members"]
    return isList(members) && members.every(isMember)
}
const isApiElement = (value: unknown): value is ApiElement => isApiNode(value) || isApiWay(value) || isApiRelation(value)

const ELEMENT_CHECKS: { [T in ElementsType]: (value: unknown) => value is ApiElements[T] } = { nodes: isApiNode, ways: isApiWay, relations: isApiRelation }

const isApiUser = (value: unknown): value is ApiUser => {
    if (!isObject(value) || typeof value["id"] !== "number") return false
    const changesets = value["changesets"]
    return isObject(changesets) && typeof changesets["count"] === "number"
}

const isXmlTag = (value: unknown): value is XmlTag => isObject(value) && typeof value["@k"] === "string" && typeof value["@v"] === "string"
const isXmlMember = (value: unknown): value is XmlMember =>
    isObject(value) && typeof value["@type"] === "string" && typeof value["@ref"] === "string" && typeof value["@role"] === "string"
// One child element, or a list of them, or none (see xml.ts).
const isChildren = (value: unknown, isChild: (child: unknown) => boolean): boolean => value === undefined || isChild(value) || (isList(value) && value.every(isChild))

const isXmlElement = (value: unknown): value is XmlApiElement =>
    isObject(value) && typeof value["@id"] === "string" && (value["@version"] === undefined || typeof value["@version"] === "string") && isChildren(value["tag"], isXmlTag)
const isXmlRelation = (value: unknown): value is XmlApiRelation => isXmlElement(value) && isChildren(value["member"], isXmlMember)

// What a message says an element is: its type and id, where it has them.
const describe = (value: unknown): string =>
    isObject(value) && typeof value["type"] === "string" && typeof value["id"] === "number" ? `${value["type"]} ${value["id"]}` : "an element without a type and id"

// The list of elements of an answer in JSON, each to be checked.
const elementsOf = (data: unknown): unknown[] => {
    const elements = isObject(data) ? data["elements"] : undefined
    if (!isList(elements)) throw new Error("OpenStreetMap answered without a list of elements")
    return elements
}

// The elements of an answer in JSON, each checked.
const checkedElements = <E>(data: unknown, isElement: (value: unknown) => value is E): E[] =>
    elementsOf(data).map((element) => {
        if (!isElement(element)) throw new Error(`OpenStreetMap sent ${describe(element)}, which is not as expected`)
        return element
    })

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
    async getRelation(relationId: number): Promise<ApiRelation> {
        const [relation] = elementsOf(parseJson(await this._getElementsText("relations", [relationId], true)))
        if (isObject(relation) && relation["visible"] === false) throw new HttpStatusError(SERVICE, 410)
        if (!isApiRelation(relation)) throw new Error(`OpenStreetMap sent ${describe(relation)} for relation ${relationId}, which is not as expected`)
        return relation
    }

    // The current version of a relation, as an XML element (see xml.ts).
    async getRelationXml(relationId: number): Promise<XmlApiRelation> {
        const [relation] = await this._getElementsXml("relations", [relationId])
        if (!isXmlRelation(relation)) throw new Error(`OpenStreetMap sent relation ${relationId} in XML that is not as expected`)
        return relation
    }

    // TODO(ts-migration): typed as any, not checked
    getWaysXml(wayIds: (number | string)[]): Promise<any[]> {
        return this._getElementsXml("ways", wayIds)
    }

    async getNodesXml(nodeIds: (number | string)[]): Promise<XmlApiElement[]> {
        return (await this._getElementsXml("nodes", nodeIds)).map((node) => {
            if (!isXmlElement(node)) throw new Error("OpenStreetMap sent a node in XML that is not as expected")
            return node
        })
    }

    // The elements as XML elements (see xml.ts), each to be checked.
    async _getElementsXml(elementsType: ElementsType, elementIds: (number | string)[]): Promise<unknown[]> {
        const document: unknown = parseXml(await this._getElementsText(elementsType, elementIds, false))
        const root = isObject(document) ? document["osm"] : undefined
        if (!isObject(root)) throw new Error("OpenStreetMap answered without an osm element")
        return asList(root[elementsType.slice(0, -1)])
    }

    // The answer, as text, in JSON or in XML.
    async _getElementsText(elementsType: ElementsType, elementIds: (number | string)[], json: boolean): Promise<string> {
        const load = async () => {
            const r = await this._request("GET", `/0.6/${elementsType}${json ? ".json" : ""}`, {
                params: { [elementsType]: elementIds.join(",") },
            })
            r.raiseForStatus()
            return r.text
        }
        const key = `${elementsType}:${elementIds.join(",")}:${json}`
        // parsed by the caller on every call: callers are free to change what they get
        return this.cache ? await this.cache.get(key, load) : await load()
    }

    // --- bulk reads ---

    // The elements, each to be checked.
    async _fetchBatch(elementsType: ElementsType, elementIds: number[]): Promise<unknown[]> {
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
        return elementsOf(r.json())
    }

    // Current versions of many elements, as a Map by id. Deleted and unknown ids are left out.
    async fetchElements<T extends ElementsType>(elementsType: T, elementIds: Iterable<number>): Promise<Map<number, ApiElements[T]>> {
        const ids = [...new Set(elementIds)].sort((a, b) => a - b)
        const results = await gatherLimited(batches(ids).map((batch) => () => this._fetchBatch(elementsType, batch)))
        const isElement = ELEMENT_CHECKS[elementsType]
        const byId = new Map<number, ApiElements[T]>()
        for (const elements of results)
            for (const e of elements) {
                // a deleted element has nothing else
                if (isObject(e) && !(e["visible"] ?? true)) continue
                if (!isElement(e)) throw new Error(`OpenStreetMap sent ${describe(e)} among the ${elementsType}, which is not as expected`)
                byId.set(e.id, e)
            }
        return byId
    }

    // A relation with its members and the nodes of its member ways; null if it is gone.
    async getRelationFull(relationId: number | string): Promise<ApiElement[] | null> {
        const r = await this._request("GET", `/0.6/relation/${relationId}/full.json`, { timeout: 60 })
        if (r.statusCode === 404 || r.statusCode === 410) return null
        r.raiseForStatus()
        return checkedElements(r.json(), isApiElement)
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

    async getAuthorizedUser(): Promise<ApiUser> {
        const r = await this._request("GET", "/0.6/user/details.json")
        r.raiseForStatus()
        const data = r.json()
        const user = isObject(data) ? data["user"] : undefined
        if (!isApiUser(user)) throw new Error("OpenStreetMap sent the user's details without an id and a changeset count")
        return user
    }

    // The tags of the latest closed changesets of a user, newest first (up to 100; the API's own
    // limit). Changesets are public: no sign-in is needed to read them.
    async getUserChangesetTags(userId: number): Promise<Record<string, string>[]> {
        const r = await this._request("GET", "/0.6/changesets.json", { params: { user: String(userId), closed: "true" } })
        r.raiseForStatus()
        const data = r.json()
        if (!isObject(data)) throw new Error("OpenStreetMap answered with no changesets")
        const changesets = data["changesets"]
        return isList(changesets)
            ? changesets.map((changeset) => {
                  const tags = isObject(changeset) ? changeset["tags"] : undefined
                  if (typeof tags !== "object" || tags === null) return {}
                  if (!isTags(tags)) throw new Error("OpenStreetMap sent a changeset's tags that are not all text")
                  return tags
              })
            : []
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
            const data = r.json()
            if (data === null) throw new Error("OpenStreetMap answered with no changeset")
            const changeset = isObject(data) ? data["changeset"] : undefined
            const count = isObject(changeset) ? changeset["changes_count"] : undefined
            return typeof count === "number" && Number.isInteger(count) ? count : null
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
