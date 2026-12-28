// The engine's methods with a fake network: Overpass failover and error
// messages, and the changeset upload sequence.
import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { CHANGESET_ID_PLACEHOLDER } from "../src/engine/config.ts"
import { createEngine, makeComment } from "../src/engine/engine.ts"
import type { CalcRoute, Engine, ErrorDescription } from "../src/engine/engine.ts"
import { getRouteType } from "../src/engine/tags.ts"

const OSM = "https://api.openstreetmap.org/api"

const RELATION_JSON = JSON.stringify({
    elements: [
        {
            type: "relation",
            id: 1,
            version: 3,
            members: [{ type: "way", ref: 10, role: "" }],
            tags: { type: "route", route: "bus", "public_transport:version": "2", name: "Bus 1", ref: "1" },
        },
    ],
})
const RELATION_XML =
    '<osm version="0.6"><relation id="1" version="3" changeset="5" timestamp="2026-01-01T00:00:00Z" user="u" uid="7">' +
    '<member type="way" ref="10" role=""/><tag k="type" v="route"/></relation></osm>'
const ROUTE = {
    ways: [],
    latLngs: [],
    busStops: [],
    tags: { name: "Bus 1", ref: "1" },
    extraWaysToUpdate: [],
    members: [
        { id: "10", type: "way", role: "" },
        { id: "11", type: "way", role: "" },
    ],
    warnings: [],
}

type SentRequest = { method: string; url: string; body: string | null; headers: Record<string, string> }

let requests: SentRequest[]
let overpassStatus: Record<string, number | string>
let relationStatus: number
let engine: Engine

const transport = async (method: string, url: string, body: string | null, headers: Record<string, string>): Promise<{ status: number; text: string }> => {
    requests.push({ method, url, body, headers })

    if (url.startsWith(OSM)) {
        const path = url.slice(OSM.length)
        if (path.startsWith("/0.6/relations.json")) return relationStatus === 200 ? { status: 200, text: RELATION_JSON } : { status: relationStatus, text: "" }
        if (path.startsWith("/0.6/relations")) return { status: 200, text: RELATION_XML }
        if (path === "/0.6/user/details.json") {
            if (headers["Authorization"] !== "Bearer good-token") return { status: 401, text: "Unauthorized" }
            return { status: 200, text: JSON.stringify({ user: { id: 7, display_name: "u", changesets: { count: 41 } } }) }
        }
        // the signed-in user's changesets, newest first: a comment written twice, one without a source
        if (path.startsWith("/0.6/changesets.json"))
            return {
                status: 200,
                text: JSON.stringify({
                    changesets: [
                        { id: 3, tags: { comment: "Fix the stops", source: "survey" } },
                        { id: 2, tags: { comment: "  Update colour  " } },
                        { id: 1, tags: { comment: "Fix the stops", source: "survey" } },
                        { id: 0 },
                    ],
                }),
            }
        if (path === "/0.6/changeset/create") return { status: 200, text: "123" }
        if (path === "/0.6/changeset/123/upload") return { status: 200, text: "<diffResult/>" }
        if (path === "/0.6/changeset/123/close") return { status: 200, text: "" }
        return { status: 404, text: "Not found" }
    }

    const status = overpassStatus[url] ?? 200
    if (status === "unreachable") throw new TypeError(`cannot connect to ${url}`)
    if (status === "remark") return { status: 200, text: JSON.stringify({ elements: [], remark: "runtime error: Query timed out" }) }
    if (status === "not json") return { status: 200, text: "<html>busy</html>" }
    // TODO(ts-migration): cast to number, not checked
    if (status !== 200) return { status: status as number, text: "error page" }
    // the relations of split ways, or nothing
    const query = body === null ? null : new URLSearchParams(body).get("data")
    if (query === null) throw new Error("an Overpass request carries its query in the data field")
    const elements = query.includes("rel(bw)") ? PARENT_ELEMENTS : []
    return { status: 200, text: JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements }) }
}

// way 30, split, is in a relation of a type this editor does not update: a
// warning when the relations are found, none when they are taken to be none
const PARENT_ELEMENTS = [
    { type: "relation", id: 70, version: 1, members: [{ type: "way", ref: 30, role: "" }], tags: { type: "site" } },
    { type: "way", id: 30, nodes: [1, 2, 3] },
]

const overpassRequests = () => requests.filter((r) => r.body?.startsWith("data=")).map((r) => r.url)

beforeEach(async () => {
    requests = []
    overpassStatus = {}
    relationStatus = 200
    engine = createEngine({ transport })
    await engine.call("configure", { overpassUrls: ["https://a.example/api", "https://b.example/api"], website: "W" })
})

test("configure reports the settings in use", async () => {
    const result = await engine.call("configure", { overpassUrls: [" https://a.example/api ", ""] })
    assert.equal(result.overpassEndpoints, 1)
    assert.equal(result.dataSource, "Overpass")
    assert.match(result.createdBy, /^Wayline \d/)
    // none configured: the default endpoint
    assert.equal((await engine.call("configure", {})).overpassEndpoints, 1)
})

test("Overpass uses the first endpoint when it is healthy", async () => {
    const result = await engine.dispatch("query", { relationId: 1 })
    // an empty relation is the fake server's (valid) answer
    assert.deepEqual(result, { ok: false, error: { status: 400, detail: "Relation is empty, which is not supported" } })
    assert.deepEqual(overpassRequests(), ["https://a.example/api"])
})

test("Overpass falls back to the next endpoint", async () => {
    for (const failure of [429, 502, 504, "unreachable", "remark", "not json"]) {
        requests = []
        engine.clearCaches()
        overpassStatus = { "https://a.example/api": failure }
        const result = await engine.dispatch("query", { relationId: 1 })
        assert.partialDeepStrictEqual(result.error, { status: 400 }, String(failure))
        assert.deepEqual(overpassRequests(), ["https://a.example/api", "https://b.example/api"], String(failure))
    }
})

// A route that splits way 30 into 30_1_2 (used) and 30_2_2 (left over).
const SPLITTING_ROUTE = {
    ways: [{ way: { id: "30_1_2", nodes: [1, 2] } }],
    members: [{ id: "30_1_2" }],
    extraWaysToUpdate: [{ id: "30_2_2", nodes: [2, 3] }],
// TODO(ts-migration): the session's route type is looser than the engine's CalcRoute, so it is cast
} as unknown as CalcRoute

// https://github.com/watmildon/humPTy-osm/issues/33
test("the relations of split ways: a failed answer is not taken for none", async () => {
    for (const failure of [429, 502, 504, "unreachable", "remark", "not json"]) {
        requests = []
        engine.clearCaches()
        overpassStatus = { "https://a.example/api": failure }
        const result = await engine.dispatch("check_split_relations", { relationId: 1, route: SPLITTING_ROUTE })
        assert.deepEqual(result.result?.warnings.map((w) => w.code), ["relation_not_updated"], String(failure))
        assert.deepEqual(overpassRequests(), ["https://a.example/api", "https://b.example/api"], String(failure))
    }

    // both fail: an error, and nothing is kept, so the next try asks again
    engine.clearCaches()
    for (const failure of ["remark", "not json"]) {
        overpassStatus = { "https://a.example/api": failure, "https://b.example/api": failure }
        const result = await engine.dispatch("check_split_relations", { relationId: 1, route: SPLITTING_ROUTE })
        assert.equal(result.ok, false, String(failure))
        assert.partialDeepStrictEqual(result.error, { status: failure === "remark" ? 504 : 502 }, String(failure))
    }
    requests = []
    overpassStatus = {}
    const result = await engine.dispatch("check_split_relations", { relationId: 1, route: SPLITTING_ROUTE })
    assert.deepEqual(result.result?.warnings.map((w) => w.code), ["relation_not_updated"])
    assert.deepEqual(overpassRequests(), ["https://a.example/api"])
})

test("Overpass errors are explained without URLs", async () => {
    const cases: [number | string, string, number][] = [
        [429, "rate limiting", 429],
        [504, "overloaded or unavailable", 504],
        ["unreachable", "Could not reach Overpass", 0],
        [400, "rejected the request (400)", 400],
    ]
    for (const [failure, expected, status] of cases) {
        engine.clearCaches()
        overpassStatus = { "https://a.example/api": failure, "https://b.example/api": failure }
        // TODO(ts-migration): cast to { error: ErrorDescription }, not checked
        const { error } = (await engine.dispatch("query", { relationId: 1 })) as { error: ErrorDescription }
        assert.ok(error.detail.includes(expected), error.detail)
        assert.ok(!error.detail.includes("example"), error.detail)
        assert.equal(error.status, status)
    }
})

test("the Overpass query is sent as a form field", async () => {
    await engine.dispatch("query", { relationId: 1 })
    const request = requests.find((r): r is SentRequest & { body: string } => r.body !== null && r.body.startsWith("data="))
    assert.ok(request, "an Overpass query was sent")
    assert.equal(new URLSearchParams(request.body).get("data"), "[out:json][timeout:60];rel(1);way(r);out ids geom qt;")
    assert.ok(request.headers["Content-Type"]?.startsWith("application/x-www-form-urlencoded"))
})

test("an invalid Overpass URL is rejected", async () => {
    const result = await engine.dispatch("configure", { overpassUrls: ["ftp://a.example/api"] })
    assert.partialDeepStrictEqual(result.error, { status: 400 })
})

test("relations that cannot be edited are refused", async () => {
    relationStatus = 404
    assert.deepEqual((await engine.dispatch("query", { relationId: 1 })).error, { status: 404, detail: "Relation not found" })
    engine.clearCaches()
    relationStatus = 410
    assert.partialDeepStrictEqual((await engine.dispatch("query", { relationId: 1 })).error, { status: 410 })

    assert.equal(getRouteType({ type: "route", route: "bus", "public_transport:version": "2" }), "bus")
    assert.equal(getRouteType({ type: "route", route: "trolleybus", "public_transport:version": "2" }), "bus")
    assert.equal(getRouteType({ type: "disused:route", "disused:route": "tram", "public_transport:version": "2" }), "tram")
    assert.equal(getRouteType({ type: "route", route: "bus" }), null)
    assert.equal(getRouteType({ type: "route", route: "ferry", "public_transport:version": "2" }), null)
    assert.equal(getRouteType({ type: "multipolygon", "public_transport:version": "2" }), null)
})

test("unknown methods and broken requests are reported, not thrown", async () => {
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    assert.partialDeepStrictEqual((await engine.dispatch("nope" as never, {} as never)).error, { status: 500 })
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const result = await engine.dispatch("calc_route", { relationId: 1, startWay: "1", stopWay: "1", ways: {}, busStops: [], tags: {} } as never)
    assert.deepEqual(result.error, { status: 400, detail: "Start way not in ways" })
})

test("download of the change", async () => {
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const osc = await engine.call("download_osm_change", { relationId: 1, route: ROUTE, tags: ROUTE.tags } as never)
    assert.ok(osc.includes('<relation id="1" version="3">'), osc)
    assert.equal(osc.match(/<member /g)?.length, 2)
    assert.ok(osc.indexOf("<member ") < osc.indexOf("<tag "))
    assert.ok(!osc.includes("changeset="))
    assert.ok(!osc.includes("timestamp="))
    assert.ok(!osc.includes("user="))

    // a second download gives the same document (nothing cached was changed)
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    assert.equal(await engine.call("download_osm_change", { relationId: 1, route: ROUTE, tags: ROUTE.tags } as never), osc)
})

test("upload requires a login", async () => {
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const result = await engine.dispatch("upload_osm", { relationId: 1, route: ROUTE, tags: ROUTE.tags } as never)
    assert.partialDeepStrictEqual(result.error, { status: 401 })
    assert.ok(!requests.some((r) => r.method === "PUT"))
})

test("upload with a rejected token", async () => {
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const result = await engine.dispatch("upload_osm", { relationId: 1, route: ROUTE, tags: ROUTE.tags, accessToken: "bad" } as never)
    assert.partialDeepStrictEqual(result.error, { status: 401 })
    assert.ok(!requests.some((r) => r.method === "PUT"))
})

test("the review says what the change does to the relation's members and tags", async () => {
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const summary = await engine.call("review_osm_change", { relationId: 1, route: ROUTE } as never)
    // the relation had way 10; the route lists 10 and 11; no tag changes
    assert.deepEqual(summary.tags, [])
    assert.deepEqual(summary.members.added, [{ type: "way", ref: "11", role: "" }])
    assert.deepEqual(summary.members.removed, [])
    assert.deepEqual(summary.members.roleChanged, [])
    assert.equal(summary.members.reordered, false)
    assert.deepEqual(summary.splits, [])
    assert.deepEqual(summary.relations, [])
    // nothing was written
    assert.ok(requests.every((r) => r.method === "GET"))
})

test("the texts the user wrote in their latest changesets are offered again, each once, newest first", async () => {
    const texts = await engine.call("recent_changeset_texts", { accessToken: "good-token" })
    assert.deepEqual(texts, { comments: ["Fix the stops", "Update colour"], sources: ["survey"] })
    // the changesets are asked for by the user the token belongs to, and nothing is written
    const asked = requests.find((r) => r.url.includes("/0.6/changesets.json"))
    assert.ok(asked)
    assert.equal(new URL(asked.url).searchParams.get("user"), "7")
    assert.ok(requests.every((r) => r.method === "GET"))
})

test("the user's changesets are not read without a valid sign-in", async () => {
    await assert.rejects(engine.call("recent_changeset_texts", { accessToken: null }), { status: 401 })
    await assert.rejects(engine.call("recent_changeset_texts", { accessToken: "stale-token" }), { status: 401 })
    assert.ok(!requests.some((r) => r.url.includes("/0.6/changesets.json")))
})

test("the changeset has the comment, the source and the review request the user wrote", async () => {
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const result = await engine.call("upload_osm", {
        relationId: 1,
        route: ROUTE,
        tags: ROUTE.tags,
        accessToken: "good-token",
        changeset: { comment: "  Fix the stops of Bus 1  ", source: "survey", reviewRequested: true, imageryUsed: ["Rio 2019", "Esri World Imagery"] },
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    } as never)
    assert.equal(result.ok, true)

    const changeset = requests.find((r) => r.url.endsWith("/0.6/changeset/create"))?.body
    assert.ok(typeof changeset === "string")
    assert.ok(changeset.includes('k="imagery_used" v="Rio 2019;Esri World Imagery"'), changeset)
    assert.ok(changeset.includes('k="comment" v="Fix the stops of Bus 1"'), changeset)
    assert.ok(changeset.includes('k="source" v="survey"'), changeset)
    assert.ok(changeset.includes('k="review_requested" v="yes"'), changeset)
})

test("a changeset without them has the made comment, and no source or review request", async () => {
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    await engine.call("upload_osm", { relationId: 1, route: ROUTE, tags: ROUTE.tags, accessToken: "good-token", changeset: { comment: " ", source: "" } } as never)
    const changeset = requests.find((r) => r.url.endsWith("/0.6/changeset/create"))?.body
    assert.ok(typeof changeset === "string")
    assert.ok(changeset.includes('k="comment" v="Updated route: Bus 1, #1"'), changeset)
    assert.ok(!changeset.includes('k="source"') && !changeset.includes("review_requested") && !changeset.includes("imagery_used"), changeset)
})

test("upload sequence", async () => {
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const result = await engine.call("upload_osm", { relationId: 1, route: ROUTE, tags: ROUTE.tags, accessToken: "good-token" } as never)
    assert.deepEqual(result, { ok: true, error_code: null, error_message: null, changeset_id: 123 })

    const writes = requests.filter((r) => r.method !== "GET")
    assert.deepEqual(
        writes.map((r) => [r.method, r.url.slice(OSM.length)]),
        [
            ["PUT", "/0.6/changeset/create"],
            ["POST", "/0.6/changeset/123/upload"],
            ["PUT", "/0.6/changeset/123/close"],
        ],
    )
    for (const write of writes) assert.equal(write.headers["Authorization"], "Bearer good-token")
    // reading the relation and the ways does not need the token
    assert.ok(requests.filter((r) => r.url.includes("/0.6/relations")).every((r) => !r.headers["Authorization"]))

    const changeset = writes[0]?.body
    assert.ok(typeof changeset === "string", "the changeset is created with a body")
    assert.ok(changeset.includes('k="comment" v="Updated route: Bus 1, #1"'), changeset)
    assert.ok(changeset.includes('k="created_by" v="Wayline '))
    assert.ok(changeset.includes('k="changesets_count" v="42"'))
    assert.ok(changeset.includes('k="host" v="W"'))

    const upload = writes[1]?.body
    assert.ok(typeof upload === "string", "the changes are uploaded with a body")
    assert.ok(upload.includes('<relation id="1" version="3" changeset="123">'), upload)
    assert.ok(!upload.includes(CHANGESET_ID_PLACEHOLDER))
    assert.ok(!upload.includes("\n\t"))
})

test("a failed upload still closes the changeset", async () => {
    const failing = createEngine({
        transport: async (method, url, body, headers) => {
            if (url.endsWith("/0.6/changeset/123/upload")) {
                requests.push({ method, url, body, headers })
                return { status: 409, text: "Version mismatch" }
            }
            return transport(method, url, body, headers)
        },
    })
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const result = await failing.call("upload_osm", { relationId: 1, route: ROUTE, tags: ROUTE.tags, accessToken: "good-token" } as never)
    assert.deepEqual(result, { ok: false, error_code: 409, error_message: "Version mismatch", changeset_id: 123 })
    assert.ok(requests.some((r) => r.url.endsWith("/0.6/changeset/123/close")))
})

// An engine whose fake OpenStreetMap answers the given paths its own way:
// path -> () => answer (or throws, as a request that gets no answer)
const engineWith = (overrides: Record<string, () => { status: number; text: string }>) =>
    createEngine({
        transport: async (method, url, body, headers) => {
            const override = url.startsWith(OSM) ? overrides[url.slice(OSM.length)] : undefined
            if (!override) return transport(method, url, body, headers)
            requests.push({ method, url, body, headers })
            return override()
        },
    })

// TODO(ts-migration): types disagree here and the cast hides it; check and remove
const UPLOAD = { relationId: 1, route: ROUTE, tags: ROUTE.tags, accessToken: "good-token" } as never
const SUCCEEDED = { ok: true, error_code: null, error_message: null, changeset_id: 123 }
const timeout = () => {
    throw new DOMException("The operation timed out.", "TimeoutError")
}
const changeset = (count: number) => () => ({ status: 200, text: JSON.stringify({ changeset: { id: 123, open: false, changes_count: count } }) })
const paths = () => requests.filter((r) => r.url.startsWith(`${OSM}/0.6/changeset/`)).map((r) => [r.method, r.url.slice(OSM.length)])

test("an upload that went in is a success, though the changeset cannot be closed", async () => {
    for (const close of [() => ({ status: 503, text: "Service Unavailable" }), timeout]) {
        const result = await engineWith({ "/0.6/changeset/123/close": close }).call("upload_osm", UPLOAD)
        assert.deepEqual(result, { ...SUCCEEDED, changeset_left_open: true })
    }
})

test("a failed upload whose changeset cannot be closed says so", async () => {
    const failing = engineWith({
        "/0.6/changeset/123/upload": () => ({ status: 409, text: "Version mismatch" }),
        "/0.6/changeset/123/close": () => ({ status: 503, text: "" }),
    })
    const result = await failing.call("upload_osm", UPLOAD)
    assert.deepEqual(result, { ok: false, error_code: 409, error_message: "Version mismatch", changeset_id: 123, changeset_left_open: true })
})

test("an upload that gets no answer closes the changeset, and asks it whether the change went in", async () => {
    const result = await engineWith({ "/0.6/changeset/123/upload": timeout, "/0.6/changeset/123.json": changeset(3) }).call("upload_osm", UPLOAD)
    assert.deepEqual(result, SUCCEEDED)
    assert.deepEqual(paths(), [
        ["PUT", "/0.6/changeset/create"],
        ["POST", "/0.6/changeset/123/upload"],
        ["PUT", "/0.6/changeset/123/close"],
        ["GET", "/0.6/changeset/123.json"],
    ])
})

test("an upload that gets no answer, and leaves no sign that it went in, is not known to have failed", async () => {
    const uncertain = { ok: false, error_code: null, error_message: null, changeset_id: 123, uncertain: true }
    const answers = [changeset(0), () => ({ status: 503, text: "" }), timeout, () => ({ status: 200, text: "<html>busy</html>" })]
    for (const answer of answers) {
        const result = await engineWith({ "/0.6/changeset/123/upload": timeout, "/0.6/changeset/123.json": answer }).call("upload_osm", UPLOAD)
        assert.deepEqual(result, uncertain)
    }

    const unclosed = engineWith({ "/0.6/changeset/123/upload": timeout, "/0.6/changeset/123/close": timeout, "/0.6/changeset/123.json": changeset(0) })
    assert.deepEqual(await unclosed.call("upload_osm", UPLOAD), { ...uncertain, changeset_left_open: true })
})

test("an upload reads the relation afresh, and empties the caches for what comes after it", async () => {
    const relationReads = () => requests.filter((r) => r.url.startsWith(`${OSM}/0.6/relations?`)).length
    // TODO(ts-migration): types disagree here and the cast hides it; check and remove
    const download = () => engine.call("download_osm_change", { relationId: 1, route: ROUTE, tags: ROUTE.tags } as never)

    await download()
    await download()
    assert.equal(relationReads(), 1) // the second from the cache

    await engine.call("upload_osm", UPLOAD)
    assert.equal(relationReads(), 2) // not from the cache

    await download()
    assert.equal(relationReads(), 3) // the cache was emptied
})

test("changeset comments", () => {
    assert.equal(makeComment(5, { name: "Bus 1", ref: "1" }), "Updated route: Bus 1, #5")
    assert.equal(makeComment(5, { name: "Downtown", ref: "33" }), "Updated route: 33 Downtown, #5")
    assert.equal(makeComment(5, { ref: "33" }), "Updated route: 33, #5")
    assert.equal(makeComment(5, {}), "Updated route #5")
})

test("errors that have a remedy say which they are, and leave the page's wording to the page", async () => {
    const cases: [number | string, string][] = [
        [429, "overpass_rate_limited"],
        [504, "overpass_unavailable"],
        ["unreachable", "overpass_unreachable"],
    ]
    for (const [failure, code] of cases) {
        engine.clearCaches()
        overpassStatus = { "https://a.example/api": failure, "https://b.example/api": failure }
        // TODO(ts-migration): cast to { error: ErrorDescription }, not checked
        const { error } = (await engine.dispatch("query", { relationId: 1 })) as { error: ErrorDescription }
        assert.equal(error.code, code)
        assert.ok(!error.detail.includes("Settings"), error.detail)
    }

    // an error with nothing particular to do about it has no code at all
    engine.clearCaches()
    overpassStatus = { "https://a.example/api": 400, "https://b.example/api": 400 }
    // TODO(ts-migration): cast to { error: ErrorDescription }, not checked
    const { error } = (await engine.dispatch("query", { relationId: 1 })) as { error: ErrorDescription }
    assert.deepEqual(Object.keys(error).sort(), ["detail", "status"])
})

test("the engine hands out its methods, and nothing of its insides", () => {
    assert.deepEqual(Object.keys(createEngine()).sort(), ["call", "clearCaches", "dispatch", "source"])
})
