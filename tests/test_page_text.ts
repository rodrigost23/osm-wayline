// Text and HTML made from OpenStreetMap data (src/core/text.ts, page
// code). Names and tags are written by anyone, so they must never reach the
// page as markup.
import assert from "node:assert/strict"
import { test } from "node:test"

import {
    describeDataAge,
    describeEngineError,
    describeEngineErrorHtml,
    escapeHtml,
    stopNameHtml,
    hiddenMembers,
    routeRefsHtml,
    stopLabel,
    stopTitle,
    styleStopName,
    unsupportedWaysHtml,
} from "../src/core/text.ts"
import type { NamedCollection } from "../src/core/text.ts"

test("escapeHtml leaves no character that can start markup or end an attribute", () => {
    assert.equal(escapeHtml(`<img src=x onerror="alert(1)">`), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;")
    assert.equal(escapeHtml(`Fish & Chips 'n' "more"`), "Fish &amp; Chips &#39;n&#39; &quot;more&quot;")
    assert.equal(escapeHtml("&lt;already&gt;"), "&amp;lt;already&amp;gt;", "what is escaped already is escaped again, not trusted")
    assert.equal(escapeHtml(42), "42")
    assert.equal(escapeHtml(null), "null")
    assert.equal(escapeHtml("東京駅 → 晴海埠頭"), "東京駅 → 晴海埠頭")
})

const named = (platformName: string | null, stopName: string | null) => ({
    platform: platformName === null ? null : { name: platformName },
    stop: stopName === null ? null : { name: stopName },
})

test("a stop is named after the longer of its two names, the platform's on a tie", () => {
    assert.equal(stopNameHtml(named("Main St", "Main Street")), "Main Street")
    assert.equal(stopNameHtml(named("Main Street", "Main St")), "Main Street")
    assert.equal(stopNameHtml(named("Bay A", "Bay B")), "Bay A")
    assert.equal(stopNameHtml(named(null, "Only a stop")), "Only a stop")
    assert.equal(stopNameHtml(named("Only a platform", null)), "Only a platform")
})

test("a stop without a name says so, in markup of the page's own", () => {
    assert.equal(stopNameHtml(named("", "")), "<i>Unnamed</i>")
    assert.equal(stopNameHtml(named(null, null)), "<i>Unnamed</i>")
})

test("an unnamed stop says what it is, by the element it is known by", () => {
    // a kind is never "", so && gives the element or null
    const kind = (platform: string | null, stop: string | null): NamedCollection => ({
        // TODO(ts-migration): cast to NamedCollection["platform"], not checked
        platform: (platform && { name: "", public_transport: platform }) as NamedCollection["platform"],
        // TODO(ts-migration): cast to NamedCollection["stop"], not checked
        stop: (stop && { name: "", public_transport: stop }) as NamedCollection["stop"],
    })
    assert.equal(stopNameHtml(kind("platform", null)), "<i>Unnamed platform</i>")
    assert.equal(stopNameHtml(kind(null, "stop_position")), "<i>Unnamed stop position</i>")
    assert.equal(stopNameHtml(kind("platform", "stop_position")), "<i>Unnamed platform</i>")
    assert.equal(stopNameHtml(kind("<b>x</b>", null)), "<i>Unnamed</i>", "an unknown kind is not shown")
})

test("a stop in the label of a change: by its name, or as an unnamed stop", () => {
    assert.equal(stopLabel(named("Main St", null)), "stop Main St")
    assert.equal(stopLabel(named("", "Depot")), "stop Depot")
    assert.equal(stopLabel(named("", "")), "unnamed stop")
    assert.equal(stopLabel(named(null, null)), "unnamed stop")
})

test("the members that are not loaded are listed by name and role", () => {
    assert.deepEqual(
        hiddenMembers([
            { type: "node", id: 9, role: "" },
            { type: "relation", id: 88, role: "platform" },
        ]),
        [
            { name: "node/9", role: "no role" },
            { name: "relation/88", role: "platform" },
        ],
    )
    // the name becomes part of a link, so type and id are checked
    assert.deepEqual(
        hiddenMembers([
            { type: "javascript:alert(1)//", id: 1, role: "" },
            { type: "node", id: "1 onclick=x", role: "" },
        ]),
        [],
    )
    assert.deepEqual(hiddenMembers(undefined), [])
})

test("the route's ways that cannot be loaded are listed as links, with what they are as text", () => {
    assert.equal(
        unsupportedWaysHtml([
            { id: 20, kind: "highway=footway" },
            { id: 21, kind: null },
        ]),
        '<ul class="warning-members">' +
            '<li><a href="https://www.openstreetmap.org/way/20" target="_blank" rel="noopener">way/20</a> (highway=footway)</li>' +
            '<li><a href="https://www.openstreetmap.org/way/21" target="_blank" rel="noopener">way/21</a></li>' +
            "</ul>",
    )
    // a tag is written by anyone; the id is checked, not escaped
    assert.equal(
        unsupportedWaysHtml([{ id: 5, kind: "highway=<b>x</b>" }, { id: "1 onclick=x", kind: "" }]),
        '<ul class="warning-members"><li><a href="https://www.openstreetmap.org/way/5" target="_blank" rel="noopener">way/5</a> (highway=&lt;b&gt;x&lt;/b&gt;)</li></ul>',
    )
    assert.equal(unsupportedWaysHtml([]), "")
    assert.equal(unsupportedWaysHtml(undefined), "")
})

const tagged = (platform: Record<string, string> | null, stop: Record<string, string> | null) => ({
    platform: platform && { public_transport: "platform", tags: platform },
    stop: stop && { public_transport: "stop_position", tags: stop },
})

test("a stop's title: the name apart from the ref, which is the local_ref before the ref", () => {
    assert.deepEqual(stopTitle(tagged({ name: "Nation", local_ref: "B", ref: "14207" }, null)), { name: "Nation", unnamed: "Unnamed platform", ref: "B", differences: [] })
    assert.equal(stopTitle(tagged({ name: "Nation", ref: "3" }, null)).ref, "3")
    assert.equal(stopTitle(tagged({ "name": "Nation", "ref:RATP": "88" }, null)).ref, "RATP:88")
    assert.equal(stopTitle(tagged({ name: "Plataforma 2", local_ref: "2" }, null)).ref, "", "already in the name")
    assert.deepEqual(stopTitle(tagged(null, { local_ref: "B" })), { name: "", unnamed: "Unnamed stop position", ref: "B", differences: [] })
})

test("a stop's title says what its two parts disagree on", () => {
    assert.deepEqual(stopTitle(tagged({ name: "Gare de Lyon - Diderot" }, { name: "Gare de Lyon" })).differences, ["Stop position: Gare de Lyon"])
    assert.deepEqual(stopTitle(tagged({ name: "Nation", local_ref: "B" }, { name: "Nation", ref: "2" })).differences, [], "a ref gives way to a local_ref")
    assert.deepEqual(stopTitle(tagged({ name: "Nation", ref: "B" }, { name: "Nation", ref: "2" })).differences, ["Stop position: 2"])
    assert.deepEqual(stopTitle(tagged({ name: "Nation", local_ref: "B" }, {})).differences, [], "nothing is not a disagreement")
})

const served = (platformRefs: string | null | undefined, stopRefs: string | null | undefined) => ({
    platform: platformRefs === null ? null : { tags: platformRefs === undefined ? {} : { route_ref: platformRefs } },
    stop: stopRefs === null ? null : { tags: stopRefs === undefined ? {} : { route_ref: stopRefs } },
})
const refsLine = (text: string) => `<div class="map-tooltip-refs">Routes ${text}</div>`

test("the lines that serve a stop: from both elements, each once, in the order of the tags", () => {
    assert.equal(routeRefsHtml(served("8;43", null)), refsLine("8, 43"))
    assert.equal(routeRefsHtml(served(null, "10")), refsLine("10"))
    assert.equal(routeRefsHtml(served("8;43", "43;48")), refsLine("8, 43, 48"))
    assert.equal(routeRefsHtml(served(" 8 ; ;43; ", undefined)), refsLine("8, 43"), "spaces and empty parts are dropped")
})

test("a stop with no route_ref has no line of routes", () => {
    assert.equal(routeRefsHtml(served(undefined, undefined)), "")
    assert.equal(routeRefsHtml(served(null, null)), "")
    assert.equal(routeRefsHtml(served("", " ; ")), "")
    assert.equal(routeRefsHtml({ platform: { name: "Main St" }, stop: null }), "", "an element without tags")
})

test("the route's own ref is in bold among the lines that serve a stop", () => {
    assert.equal(routeRefsHtml(served("8;43;48", null), "43"), refsLine("8, <b>43</b>, 48"))
    assert.equal(routeRefsHtml(served("8;43", null), " 43 "), refsLine("8, <b>43</b>"))
    assert.equal(routeRefsHtml(served("8;43", null), "4"), refsLine("8, 43"), "only a whole ref matches")
    assert.equal(routeRefsHtml(served("8;43", null), ""), refsLine("8, 43"))
    assert.equal(routeRefsHtml(served("8;43", null), undefined), refsLine("8, 43"))
})

test("a hostile route_ref comes out as text", () => {
    const html = routeRefsHtml(served(`<img src=x onerror="alert(1)">;8`, null), `<img src=x onerror="alert(1)">`)
    assert.equal(html, refsLine("<b>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</b>, 8"))
})

test("a hostile stop name comes out as text", () => {
    const html = stopNameHtml(named(`<script>alert("x")</script>`, null))
    assert.equal(html, "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;")
    assert.ok(!html.includes("<"))

    // a name that is the page's own placeholder is escaped like any other
    assert.equal(stopNameHtml(named("<i>Unnamed</i>", null)), "&lt;i&gt;Unnamed&lt;/i&gt;")
})

test("a stop number at the start or the end of a name is set in boxed digits", () => {
    const digit = (d: number) => `<span class="digit">${d}</span>`

    assert.equal(styleStopName("12 Main St"), `${digit(1)}${digit(2)} Main St`)
    assert.equal(styleStopName("Main St 07"), `Main St ${digit(0)}${digit(7)}`)
    assert.equal(styleStopName("3rd Ave & 5th"), `${digit(3)}rd Ave & 5th`, "digits at the start, even of an ordinal")
    assert.equal(styleStopName("Route 66 Diner"), "Route 66 Diner", "digits in the middle are left alone")
    assert.equal(styleStopName("Main St"), "Main St")
    assert.equal(styleStopName("5 to 9"), `${digit(5)} to 9`, "only one of the two ends")
})

test("boxed digits do not undo the escaping of a name", () => {
    // "&#39;" ends in a digit-free ";" and "7&lt;8" starts with a digit
    assert.equal(styleStopName(stopNameHtml(named("7<8", null))), `<span class="digit">7</span>&lt;8`)
    assert.equal(styleStopName(stopNameHtml(named("Joe's", null))), "Joe&#39;s")
})

const NOW = Date.parse("2026-12-04T12:00:00Z")
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60000).toISOString()
const age = (minutes: number, dataSource = "Overpass") => describeDataAge({ overpassTimestamp: minutesAgo(minutes), dataSource }, NOW)

test("fresh data: its age, in minutes up to two hours and then in hours", () => {
    assert.deepEqual(age(0), { text: "Overpass data: 0 min old", stale: false })
    assert.deepEqual(age(2), { text: "Overpass data: 2 min old", stale: false })
    assert.deepEqual(age(30), { text: "Overpass data: 30 min old", stale: false })
})

test("data more than 30 minutes behind is stale, and the text says what that means", () => {
    assert.deepEqual(age(31), {
        text: "The Overpass data is 31 min old. Recent map changes are missing, and uploading may undo or conflict with them.",
        stale: true,
    })
    assert.equal(age(119)?.text.startsWith("The Overpass data is 119 min old."), true)
    assert.equal(age(120)?.text.startsWith("The Overpass data is 2 hours old."), true)
    assert.equal(age(60 * 49)?.text.startsWith("The Overpass data is 49 hours old."), true)
})

test("with Postpass only the index can be behind", () => {
    assert.deepEqual(age(5, "Postpass"), { text: "Postpass index: 5 min old, objects downloaded live from OpenStreetMap", stale: false })
    assert.deepEqual(age(90, "Postpass"), {
        text: "The Postpass index is 90 min old. Roads and stops added since then are missing. Everything shown is current OpenStreetMap data.",
        stale: true,
    })
})

test("a timestamp in the future counts as now, and one that is missing or unreadable gives nothing", () => {
    assert.deepEqual(age(-10), { text: "Overpass data: 0 min old", stale: false })
    assert.equal(describeDataAge({ dataSource: "Overpass" }, NOW), null)
    assert.equal(describeDataAge({ overpassTimestamp: "", dataSource: "Overpass" }, NOW), null)
    assert.equal(describeDataAge({ overpassTimestamp: "not a date", dataSource: "Overpass" }, NOW), null)
})

test("an error of the engine is shown with what to do about it in this page", () => {
    assert.equal(
        describeEngineError({ status: 429, detail: "The Overpass server is rate limiting requests (429). Wait a minute and try again.", code: "overpass_rate_limited" }),
        "The Overpass server is rate limiting requests (429). Wait a minute and try again. You can also set a different Overpass endpoint in Settings. (429)",
    )
    assert.ok(describeEngineError({ status: 503, detail: "Busy.", code: "overpass_unavailable" }).includes("a different Overpass endpoint in Settings"))

    for (const code of ["postpass_rejected", "postpass_unavailable", "postpass_unreachable"])
        assert.ok(describeEngineError({ status: 0, detail: "No Postpass.", code }).includes('set "Download from" to Overpass in Settings'), code)

    assert.equal(
        describeEngineError({ status: 409, detail: "Conflict: Relation 1 was modified.", code: "relation_conflict" }),
        'Conflict: Relation 1 was modified. Uploading would replace what was changed there. Look at the relation on OpenStreetMap first. To go on with your route, go back and click "Refresh the map data", then check the route there. (409)',
    )
    assert.equal(
        describeEngineError({ status: 409, detail: "Conflict: Way 20 was modified on OpenStreetMap after it was downloaded.", code: "way_conflict" }),
        'Conflict: Way 20 was modified on OpenStreetMap after it was downloaded. Go back and click "Refresh the map data", then check the route there. (409)',
    )
})

test("an error about an object of OpenStreetMap links to that object's history", () => {
    const way = describeEngineErrorHtml({ status: 409, detail: "Conflict: Way 20 was modified.", code: "way_conflict", element: { type: "way", id: 20 } })
    assert.ok(way.startsWith("Conflict: Way 20 was modified. Go back and click &quot;Refresh the map data&quot;"), way)
    assert.ok(way.includes('<a href="https://www.openstreetmap.org/way/20/history" target="_blank" rel="noopener">See the history of way 20 on OpenStreetMap</a>'), way)

    const relation = describeEngineErrorHtml({ status: 409, detail: "Conflict: Relation 1 was modified.", code: "relation_conflict", element: { type: "relation", id: 1 } })
    assert.ok(relation.includes('href="https://www.openstreetmap.org/relation/1/history"'), relation)
})

test("an error as HTML has its text escaped, and no link unless it names a real object", () => {
    assert.equal(describeEngineErrorHtml({ status: 400, detail: "<b>Bad</b> & worse" }), "&lt;b&gt;Bad&lt;/b&gt; &amp; worse (400)")

    for (const element of [null, {}, { type: "changeset", id: 5 }, { type: "way", id: "20" }, { type: "way", id: -1 }, { type: 'way"><script>', id: 20 }])
        assert.ok(!describeEngineErrorHtml({ status: 409, detail: "Conflict.", code: "way_conflict", element }).includes("<a"), JSON.stringify(element))
})

test("an error without a remedy, or with a code this page does not know, is shown as it is", () => {
    assert.equal(describeEngineError({ status: 404, detail: "Relation not found" }), "Relation not found (404)")
    assert.equal(describeEngineError({ status: 400, detail: "Start way not in ways", code: null }), "Start way not in ways (400)")
    assert.equal(describeEngineError({ status: 500, detail: "Something new", code: "from_a_later_engine" }), "Something new (500)")
    // no status: the network, or something that is not an answer of a server
    assert.equal(describeEngineError({ status: 0, detail: "Could not reach Overpass (timeout). Check your connection.", code: "overpass_unreachable" }), "Could not reach Overpass (timeout). Check your connection.")
})

