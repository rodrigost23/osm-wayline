// Text and HTML for the page, worked out from data. No DOM.
import {
    ERROR_AREA_TOO_LARGE,
    ERROR_OVERPASS_RATE_LIMITED,
    ERROR_OVERPASS_UNAVAILABLE,
    ERROR_POSTPASS_REJECTED,
    ERROR_POSTPASS_UNAVAILABLE,
    ERROR_POSTPASS_UNREACHABLE,
    ERROR_RELATION_CONFLICT,
    ERROR_WAY_CONFLICT,
} from "../engine/codes.ts"
import { baseWayId } from "../engine/elementId.ts"

// What the text of a stop is made from: the names, kinds and tags of its two elements, as a
// StopCollection has them (see stops.ts).
type NamedElement = { name?: string; public_transport?: string; tags?: Record<string, string> }
export type NamedCollection = { platform?: NamedElement | null | undefined; stop?: NamedElement | null | undefined }

// OSM data (names, tags) is written by anyone. Escape it before putting it into HTML.
export const escapeHtml = (text: unknown): string =>
    String(text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;")

// What an unnamed stop is called, by the kind of the element it is known by
// (its public_transport): the relation's own stops are shown even when they
// have no name (https://github.com/watmildon/humPTy-osm/issues/19).
const UNNAMED: Record<string, string> = { platform: "Unnamed platform", stop_position: "Unnamed stop position" }

// The name of a stop collection: the longer of the platform's and the stop
// position's. Returns HTML.
export const stopNameHtml = (collection: NamedCollection): string => {
    // the engine gives every element a name, "" when it has none
    // TODO(ts-migration): cast to string, not checked
    const displayName = (stop: NamedElement | null | undefined) => (stop ? (stop.name as string) : "")
    const platformName = displayName(collection.platform)
    const stopName = displayName(collection.stop)
    const longestDisplayName = platformName.length >= stopName.length ? platformName : stopName
    if (longestDisplayName) return escapeHtml(longestDisplayName)
    const kind = (collection.platform ?? collection.stop)?.public_transport
    // TODO(ts-migration): cast to PropertyKey, not checked
    return `<i>${Object.hasOwn(UNNAMED, kind as PropertyKey) ? UNNAMED[kind as string] : "Unnamed"}</i>`
}

// The lines that serve a stop, from the route_ref tags of its platform and its
// stop position, for under its name when it is pointed at: "Routes 8, 43, 48",
// in the order the tags give them, each once. ownRef: the ref of the route
// being edited, set in bold where it is among them. Returns HTML, or "" when
// neither element has a route_ref.
// (https://github.com/Zaczero/osm-relatify/issues/114)
export const routeRefsHtml = (collection: NamedCollection, ownRef?: string | null): string => {
    const refs = new Set<string>()
    for (const element of [collection.platform, collection.stop])
        for (const ref of String(element?.tags?.["route_ref"] ?? "").split(";")) if (ref.trim()) refs.add(ref.trim())
    if (refs.size === 0) return ""

    const own = String(ownRef ?? "").trim()
    const items = [...refs].map((ref) => (ref === own ? `<b>${escapeHtml(ref)}</b>` : escapeHtml(ref)))
    return `<div class="map-tooltip-refs">Routes ${items.join(", ")}</div>`
}

// A stop in the label of a change, for the undo button: "stop Main St", or
// "unnamed stop". Plain text.
export const stopLabel = (collection: NamedCollection): string => {
    const name = collection.platform?.name || collection.stop?.name
    return name ? `stop ${name}` : "unnamed stop"
}

// The types of the objects of OpenStreetMap. Unknown values are checked against them.
const ELEMENT_TYPES: readonly unknown[] = ["node", "way", "relation"]

// The members of the relation that the editor did not load (the warning
// members_not_loaded, see engine/codes.ts), as a list of links to them on
// OpenStreetMap with the role after each. Returns HTML.
export const hiddenMembersHtml = (members: { type: unknown; id: unknown; role?: string }[] | null | undefined): string => {
    const items = (members ?? [])
        .filter((m) => ELEMENT_TYPES.includes(m.type) && Number.isSafeInteger(m.id))
        .map((m) => {
            const name = `${m.type}/${m.id}`
            const role = m.role ? escapeHtml(m.role) : "no role"
            return `<li><a href="https://www.openstreetmap.org/${name}" target="_blank" rel="noopener">${name}</a> (${role})</li>`
        })
    return items.length > 0 ? `<ul class="warning-members">${items.join("")}</ul>` : ""
}

// The text of a warning card: its title, and the description under it when it has one. HTML.
export const warningTextHtml = (title: string, description?: string): string =>
    `${escapeHtml(title)}${description ? `<div class="warning-detail">${escapeHtml(description)}</div>` : ""}`

// The line under a gap's warning (see engine/codes.ts, WARNING_ROUTE_GAP): the
// two ways on either side of it, by their OpenStreetMap ids ("123", not the
// piece "123_2" the editor cut it into). Returns HTML; "" without two ways.
export const gapDetailHtml = (wayIds: unknown[] | null | undefined): string => {
    const [a, b] = (wayIds ?? []).map((id) => baseWayId(String(id)))
    if (a === undefined || b === undefined) return ""
    return `<div class="warning-detail">${a === b ? `Part of way ${escapeHtml(a)} is missing` : `Way ${escapeHtml(a)} and way ${escapeHtml(b)} are disconnected`}</div>`
}

// The route's ways that the editor could not load (unsupportedWays of the
// engine's query: { id, kind }), as a list of links to them on OpenStreetMap
// with what they are after each ("highway=footway"). Returns HTML.
export const unsupportedWaysHtml = (ways: { id: unknown; kind?: string | null }[] | null | undefined): string => {
    const items = (ways ?? [])
        .filter((way) => Number.isSafeInteger(way.id))
        .map((way) => {
            const name = `way/${way.id}`
            const kind = way.kind ? ` (${escapeHtml(way.kind)})` : ""
            return `<li><a href="https://www.openstreetmap.org/${name}" target="_blank" rel="noopener">${name}</a>${kind}</li>`
        })
    return items.length > 0 ? `<ul class="warning-members">${items.join("")}</ul>` : ""
}

// Sets a stop number at the start or the end of a name in boxed digits.
// Takes and returns HTML.
export const styleStopName = (name: string): string =>
    name.replace(/^(?:\d+)|(?:\d+)$/, (match) =>
        match
            .split("")
            .map((d) => `<span class="digit">${d}</span>`)
            .join(""),
    )

// What the user can do in this page about an error of the engine, by the
// error's code (see engine/codes.ts). The engine says what went wrong; the
// names of the page's buttons and settings belong here.
const OVERPASS_ADVICE = "You can also set a different Overpass endpoint in Settings."
const POSTPASS_ADVICE = 'You can also set "Download from" to Overpass in Settings.'
const ERROR_ADVICE: Record<string, string> = {
    [ERROR_OVERPASS_RATE_LIMITED]: OVERPASS_ADVICE,
    [ERROR_OVERPASS_UNAVAILABLE]: OVERPASS_ADVICE,
    [ERROR_POSTPASS_REJECTED]: POSTPASS_ADVICE,
    [ERROR_POSTPASS_UNAVAILABLE]: POSTPASS_ADVICE,
    [ERROR_POSTPASS_UNREACHABLE]: POSTPASS_ADVICE,
    [ERROR_AREA_TOO_LARGE]: "Zoom in and search again.",
    [ERROR_WAY_CONFLICT]: 'Go back and click "Refresh the map data", then check the route there.',
    [ERROR_RELATION_CONFLICT]:
        'Uploading would replace what was changed there. Look at the relation on OpenStreetMap first. To go on with your route, go back and click "Refresh the map data", then check the route there.',
}

// An error of the engine, as the engine client gives it.
export type EngineError = {
    status?: number | null
    detail: string
    code?: string | null
    // an object of OpenStreetMap, as the server named it: checked before it is linked
    element?: { type?: unknown; id?: unknown } | null
}

// An error of the engine ({ status, detail, code }) as text for the user.
export const describeEngineError = ({ status, detail, code }: EngineError): string => {
    // TODO(ts-migration): cast to string, not checked
    const advice = ERROR_ADVICE[code as string]
    return `${detail}${advice ? ` ${advice}` : ""}${status ? ` (${status})` : ""}`
}

// The same as HTML. An error about one object of OpenStreetMap (element:
// { type, id }) gets a link to that object's history there, to see who
// changed it and what.
export const describeEngineErrorHtml = (error: EngineError): string => {
    const text = escapeHtml(describeEngineError(error))
    const { type, id } = error.element ?? {}
    // TODO(ts-migration): cast to number, not checked
    if (!ELEMENT_TYPES.includes(type) || !Number.isSafeInteger(id) || (id as number) <= 0) return text

    const url = `https://www.openstreetmap.org/${type}/${id}/history`
    return `${text}<br><br><a href="${url}" target="_blank" rel="noopener">See the history of ${type} ${id} on OpenStreetMap</a>`
}

// When a draft was saved, in the reader's own date format.
export const formatSavedAt = (savedAt: number | string): string => new Date(savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })

// Data older than this many minutes gets a warning.
const STALE_DATA_MINUTES = 30

// How old the downloaded data is, for the banner in the editor: { text, stale },
// or null when the age is not known. data: a result of the engine's query;
// now: milliseconds, as Date.now().
//
// Edits are built on the downloaded data, so the text warns when the server is
// behind. With Postpass the objects themselves are current; only the list of
// which objects to download can be behind.
export const describeDataAge = (data: { overpassTimestamp?: string | null; dataSource?: string | null }, now: number): { text: string; stale: boolean } | null => {
    const timestamp = data.overpassTimestamp ? Date.parse(data.overpassTimestamp) : Number.NaN
    if (Number.isNaN(timestamp)) return null

    const minutes = Math.max(0, Math.round((now - timestamp) / 60000))
    const stale = minutes > STALE_DATA_MINUTES
    const age = minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} hours`

    let text: string
    if (data.dataSource === "Postpass")
        text = stale
            ? `The Postpass index is ${age} old. Roads and stops added since then are missing. Everything shown is current OpenStreetMap data.`
            : `Postpass index: ${age} old, objects downloaded live from OpenStreetMap`
    else
        text = stale
            ? `The Overpass data is ${age} old. Recent map changes are missing, and uploading may undo or conflict with them.`
            : `Overpass data: ${age} old`

    return { text, stale }
}

// A member of the relation that the route cannot use as it is (see
// engine/stops.ts, UnmatchedMember), as a row among the stops, after the
// design's stop list: a red "!" on the spine, its name (or its typed id), a
// line on what is wrong, a button to zoom to where it was when that is known,
// and Replace and Remove. reason: "not_found" or "wrong_role". Returns HTML.
export const memberRowHtml = (member: { key: string; role: string; reason: string; name?: string; description?: string; latLng?: [number, number] | null }): string => {
    const kind = /^stop(_|$)/.test(member.role) ? "stop position" : "platform"
    const problem = member.reason === "wrong_role" ? `is ${member.description ? `a ${member.description}` : "the other kind"}` : "not in map data"
    const zoom = member.latLng
        ? '<button type="button" class="btn member-row-zoom" aria-label="Zoom to last known position" title="Zoom to last known position"><span class="icon" data-icon="my_location" aria-hidden="true"></span></button>'
        : ""
    // what it is, its name when it has one, and where it is when that is known
    const where = member.latLng ? ` · ${member.latLng[0].toFixed(5)}, ${member.latLng[1].toFixed(5)}` : ""
    // (a wrong role's problem already says what it is)
    const what = [kind, member.reason === "not_found" ? member.description : "", member.key, problem].filter(Boolean).join(" · ")
    return (
        `<div class="member-row" data-member="${escapeHtml(member.key)}">` +
        '<span class="member-row-mark" title="Member the route cannot use">!</span>' +
        '<div class="member-row-body"><div class="member-row-head"><div class="member-row-text">' +
        `<span class="member-row-name">${escapeHtml(member.name || `Unnamed ${kind}`)}</span>` +
        `<span class="member-row-detail">${escapeHtml(`${what}${where}`)}</span>` +
        `</div>${zoom}</div>` +
        '<div class="member-row-actions"><button type="button" class="btn btn-sm btn-outline-secondary member-row-replace">Replace</button>' +
        '<button type="button" class="btn btn-sm btn-danger member-row-remove">Remove</button></div>' +
        "</div></div>"
    )
}
