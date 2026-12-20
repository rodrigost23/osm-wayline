// The stops of the route, in the first tab of the edit view (checked off one
// by one, to verify them against the map), and the submit view: the review,
// where the route is uploaded or downloaded as a file.
import { call, describeErrorHtml } from "./engineClient.ts"
import { getAccessToken, loginAvailable } from "./auth.ts"
import { removeDraft } from "./core/drafts.ts"
import { hydrateIcons, iconSvg } from "./icons.ts"
import { entryExitChoiceOf, showCheckedStops, startReplacingMember, stopMenuFor } from "./busStopsLayer.ts"
import { entryExitText } from "./stopPopup.ts"
import type { StopMenu } from "./stopPopup.ts"
import type { EntryExitChoice } from "./core/stops.ts"
import { collectionKey, stopKeys, stopKindOf } from "./core/stops.ts"
import { removeMemberEntry } from "./core/history.ts"
import { escapeHtml, memberRowHtml, stopNameHtml, styleStopName } from "./core/text.ts"
import { pinPlacer } from "./core/visibility.ts"
import { SEVERITY_HIGH, WARNING_MEMBER_NOT_FOUND, WARNING_MEMBER_WRONG_ROLE } from "./engine/codes.ts"
import { makeComment } from "./engine/changeset.ts"
import { loginAndReturn } from "./loginReturn.ts"
import { showOnMap, slideTo } from "./map.ts"
import { showMessage } from "./messageBox.ts"
import { downloadOsmChange } from "./oscDownload.ts"
import { session } from "./session.ts"
import { attachSuggestions } from "./suggestions.ts"
import { createElementFromHTML } from "./utils.ts"
import { currentView, onViewShown, switchView } from "./views.ts"
import type { Route, Warning } from "./core/session.ts"
import type { StopCollection, StopElement } from "./core/stops.ts"
import type { CalcRoute, MethodResult } from "./engine/engine.ts"
import type { UnmatchedMember } from "./engine/stops.ts"
import { byId } from "./elements.ts"

// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const submitBackBtn = document.querySelector("#view-submit .btn-back") as HTMLButtonElement
const routeSummary = byId("route-summary", HTMLElement)
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const submitUploadBtn = document.querySelector("#view-submit .btn-upload") as HTMLButtonElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const submitDownloadBtn = document.querySelector("#view-submit .btn-download") as HTMLButtonElement
const reviewName = document.querySelector("#view-submit .review-name") as HTMLElement
const reviewErrors = document.querySelector("#view-submit .review-errors") as HTMLElement
const reviewBlocked = document.querySelector("#view-submit .review-blocked") as HTMLElement
const reviewDiff = document.querySelector("#view-submit .review-diff") as HTMLElement
const reviewNone = document.querySelector("#view-submit .review-none") as HTMLElement
const reviewShowBtn = document.querySelector("#view-submit .review-show") as HTMLButtonElement
const reviewRevertBtn = document.querySelector("#view-submit .review-revert") as HTMLButtonElement
const commentInput = byId("review-comment", HTMLTextAreaElement)
const sourceInput = byId("review-source", HTMLInputElement)
const reviewRequestedInput = byId("review-review-requested", HTMLInputElement)
// while the change is being worked out: nothing of it is shown, and nothing can be sent
let reviewWaiting = false
// what scrolls with the list: the edit view, below its heading and its tabs
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const summaryScroller = document.querySelector("#view-edit .view-scroll") as HTMLElement

// --- the stops ---

// The stops the user has checked off, by their place on the route: the key of
// the collection and which time the route passes it ("node,1#0"), as a route
// can pass a stop twice. Kept by stop rather than by place in the list, so the
// checks survive stops added or removed while the summary is open, and going
// back to the edit view; kept only while the relation is open, not in drafts.
let checked = new Set<string>()

// The stops that came into the list while it was there (added on the map, in
// the summary or in the edit view, or put back with undo), by the same keys:
// marked until they are checked off, so that they can be found in it.
let marked = new Set<string>()

// What the list shows now: its key for each item, and what it was built from,
// to leave it alone when a new route has the same stops (the other relations
// of split ways checked, a way changed elsewhere). null before the first list.
let shownKeys: string[] | null = null
let shownSignature: string | null = null
let shownPlaces: Place[] = []

// The stops that left the list while the route had errors, by the same keys. Such a route can be
// cut short, by a missing way, and leave out the stops after the gap; they keep their checks and
// marks, and are not new when the gap is mended. A route without errors settles the list.
let heldKeys = new Set<string>()

// Whether stops can be checked off: not while the route has errors, as it may be cut short and
// its list of stops is not the route's yet.
let ticking = true

// A stop at its place on the route, with the key of that place (see checked).
type Place = { key: string; collection: StopCollection }

const placesOf = (busStops: StopCollection[]): Place[] => {
    const passes = new Map<string | null, number>()
    return busStops.map((collection) => {
        const key = collectionKey(collection)
        const pass = passes.get(key) ?? 0
        passes.set(key, pass + 1)
        return { key: `${key}#${pass}`, collection }
    })
}

const forgetChecks = () => {
    checked = new Set()
    marked = new Set()
    shownKeys = null
    shownSignature = null
    shownPlaces = []
    heldKeys = new Set()
    ticking = true
    routeSummary.innerHTML = ""
    showCheckedOnMap()
}

// The members the route cannot use as they are, from its warnings (see
// engine/codes.ts, WARNING_MEMBER_NOT_FOUND), with what the query found out
// about each: name, place, what it is. after: the typed id of the stop on the
// route that the relation lists before it, or null.
type MemberProblemRow = { member: UnmatchedMember; after: string | null }
const memberProblemsOf = (warnings: Warning[]): MemberProblemRow[] =>
    warnings.flatMap((warning): MemberProblemRow[] => {
        if (warning["code"] !== WARNING_MEMBER_NOT_FOUND && warning["code"] !== WARNING_MEMBER_WRONG_ROLE) return []
        // the session does not type its warnings: what is read is checked
        const listed: { type?: unknown; id?: unknown; role?: unknown } | undefined = Array.isArray(warning["members"]) ? warning["members"][0] : undefined
        if (!listed || typeof listed.type !== "string" || typeof listed.id !== "number" || typeof listed.role !== "string") return []
        const key = `${listed.type}/${listed.id}`
        const found = session.unmatchedMembers.find((member) => member.key === key)
        const reason = warning["code"] === WARNING_MEMBER_WRONG_ROLE ? "wrong_role" : "not_found"
        const member: UnmatchedMember = found ?? {
            key,
            type: listed.type,
            id: listed.id,
            role: listed.role,
            reason,
            kind: /^stop(_|$)/.test(listed.role) ? "stop_position" : "platform",
            latLng: null,
            name: "",
            description: "",
        }
        const after = warning["after"]
        return [{ member, after: typeof after === "string" ? after : null }]
    })

// Puts each member the route cannot use as it is in the list, as a red row
// with Replace and Remove, in its place: after the stop on the route that the
// relation lists before it, or at the top. Several after one stop keep their
// order.
const showMemberRows = (problems: MemberProblemRow[], busStops: StopCollection[]): void => {
    const items = [...routeSummary.querySelectorAll<HTMLElement>(".route-summary-item")]
    const holds = (collection: StopCollection, key: string): boolean =>
        [collection.platform, collection.stop].some((element) => element && `${element.type}/${element.id}` === key)
    // where the next row after each stop goes: after the last one put there
    const lastAfter = new Map<number, Element>()
    for (const { member, after } of problems) {
        const index = after === null ? -1 : busStops.findIndex((collection) => holds(collection, after))
        const row = createElementFromHTML(memberRowHtml(member))
        if (!(row instanceof HTMLElement)) continue
        const previous = lastAfter.get(index) ?? (index === -1 ? null : (items[index] ?? null))
        if (previous) previous.after(row)
        else routeSummary.prepend(row)
        lastAfter.set(index, row)

        hydrateIcons(row)
        row.querySelector<HTMLElement>(".member-row-zoom")?.addEventListener("click", () => {
            if (member.latLng) showOnMap(member.latLng, 19)
        })
        row.querySelector<HTMLElement>(".member-row-replace")?.addEventListener("click", () => startReplacingMember(member))
        row.querySelector<HTMLElement>(".member-row-remove")?.addEventListener("click", () => {
            session.commit(removeMemberEntry(`Remove ${member.key}`, member.key, session))
        })
    }
}

// The red row of a member in the list, to bring it into view and focus its
// Replace button (see the member warnings in editView.ts).
export const focusMemberRow = (key: string): void => {
    const row = [...routeSummary.querySelectorAll<HTMLElement>(".member-row")].find((element) => element.dataset["member"] === key)
    if (!row) return
    reveal(row)
    row.querySelector<HTMLElement>(".member-row-replace")?.focus()
}

// The menu of a stop of the list, where its row was right-clicked. It closes when one of its rows
// is picked, when a click is made elsewhere, or with Escape.
let listMenu: HTMLElement | null = null

const closeListMenu = (): void => {
    listMenu?.remove()
    listMenu = null
}

const openListMenu = (menu: StopMenu, x: number, y: number): void => {
    closeListMenu()
    const box = document.createElement("div")
    box.className = "list-menu"
    box.innerHTML = menu.html
    menu.wire(box, closeListMenu)
    document.body.append(box)
    // kept on the screen
    box.style.left = `${Math.max(0, Math.min(x, innerWidth - box.offsetWidth - 8))}px`
    box.style.top = `${Math.max(0, Math.min(y, innerHeight - box.offsetHeight - 8))}px`
    listMenu = box
}

document.addEventListener("pointerdown", (e) => {
    if (listMenu && !listMenu.contains(e.target as Node)) closeListMenu()
})
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeListMenu()
})

// The mark after the name of a stop where passengers only get on or only get off, as the design has
// it: a login or logout icon (none when they both get on and off).
const entryExitMarkHtml = (choice: EntryExitChoice | null): string => {
    if (choice === "entry_only") return `<span class="stop-role" title="${entryExitText(choice)}"><span class="icon" aria-hidden="true">${iconSvg("login")}</span></span>`
    if (choice === "exit_only") return `<span class="stop-role" title="${entryExitText(choice)}"><span class="icon" aria-hidden="true">${iconSvg("logout")}</span></span>`
    return ""
}

// blocked: whether the route has errors, so that its stops may not be all the route's stops
const processRouteStops = (data: Route, blocked: boolean): void => {
    // the vehicle of the route, as on the map pins
    const stopKind = stopKindOf(session.tags)

    // While the route has errors the relation's stops that it does not reach are listed too, after
    // those it does, so that a gap does not leave the list empty. They are not on the route.
    const unreached: StopCollection[] = blocked ? ((data["unreachedStops"] ?? []) as StopCollection[]) : []
    const listed = [...(data.busStops as StopCollection[]), ...unreached]
    const reachedCount = data.busStops.length

    const places = placesOf(listed)
    const keys = places.map(({ key }) => key)
    const problems = memberProblemsOf(data.warnings)
    const choices = listed.map((collection) => entryExitChoiceOf(collection) ?? "").join(",")
    const signature = `${stopKind}|${blocked}|${keys.join("|")}|${choices}|${problems.map((problem) => `${problem.member.key}@${problem.after}`).join("|")}`
    if (signature === shownSignature) return

    // a stop that was not in the list before, nor held, is marked
    const previousKeys = shownKeys === null ? null : new Set(shownKeys)
    const added = previousKeys === null ? [] : keys.filter((key) => !previousKeys.has(key) && !heldKeys.has(key))

    ticking = !blocked
    if (!blocked) {
        // a stop taken off the route loses its check and its mark: one put back
        // (or added again elsewhere) is to be checked again
        checked = new Set(keys.filter((key) => checked.has(key)))
        marked = new Set([...keys.filter((key) => marked.has(key)), ...added])
        heldKeys = new Set()
    } else {
        // a stop that left the list is held, with its check and its mark, until the route has no errors
        const shown = new Set(keys)
        heldKeys = new Set([...heldKeys, ...(previousKeys ?? [])].filter((key) => !shown.has(key)))
        marked = new Set([...marked, ...added])
    }

    // the list is built again in place: where it was scrolled to stays
    const scrollTop = summaryScroller.scrollTop
    routeSummary.innerHTML = ""

    // TODO(ts-migration): core's stop types and the engine's disagree (ids are numbers in one, text in the other), so they are cast
    for (const [index, collection] of listed.entries()) {
        // The badges say which of the stop's parts it has, stop position first as
        // in the design; one it lacks is shown dimmed, so that the columns line up.
        const badge = (element: StopElement | null | undefined, letter: string, className: string, title: string, missingTitle: string): string =>
            element
                ? `<a class="stop-badge ${className}" title="${title}"
                    href="https://www.openstreetmap.org/${encodeURIComponent(element.type)}/${encodeURIComponent(element.id)}"
                    target="_blank" rel="noopener">${letter}</a>`
                : `<span class="stop-badge stop-badge-missing" title="${missingTitle}">${letter}</span>`

        // the stop area, as a relation to link to: the platform's, else the stop position's
        const stopArea = (collection: StopCollection): StopElement | null => {
            const area = collection.platform?.stopArea ?? collection.stop?.stopArea ?? null
            return area === null ? null : { type: "relation", id: area }
        }

        // the spine of the route runs through the numbers: not above the first, nor under the last
        const item = createElementFromHTML(`
        <div class="route-summary-item${index === 0 ? " route-summary-item-first" : ""}${index === listed.length - 1 ? " route-summary-item-last" : ""}${index >= reachedCount ? " route-summary-item-unreached" : ""}" ${index >= reachedCount ? 'title="Not reached by the route"' : ""}>
            <button type="button" class="stop-icon"><span class="stop-number">${index + 1}</span><span class="icon">${iconSvg("check")}</span></button>
            <div class="stop-name">${styleStopName(stopNameHtml(collection))}${entryExitMarkHtml(entryExitChoiceOf(collection))}</div>
            <div class="stop-info">${badge(collection.stop, "S", "stop-info-stop", "This stop has a stopping position", "No stopping position")}${badge(collection.platform, "P", "stop-info-platform", "This stop has a platform", "No platform")}${badge(stopArea(collection), "A", "stop-info-area", "This stop is in a stop area", "No stop area")}</div>
        </div>`)

        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        routeSummary.appendChild(item!)
    }

    showMemberRows(problems, listed)

    shownKeys = keys
    shownSignature = signature
    shownPlaces = places
    showChecks()

    summaryScroller.scrollTop = scrollTop
    // a stop just added in the summary is brought into view
    const [firstAdded] = added
    if (firstAdded !== undefined) reveal(itemAt(keys.indexOf(firstAdded)))

    // Clicking the icon of a stop that is not checked checks it off, and every
    // stop before it; the checks after it stay, as a stop added while checking
    // comes in between them. Clicking one that is checked takes its check off,
    // and only its own. Clicking anywhere else on the stop (but its links)
    // moves the map to it.
    for (const [index, item] of Array.from(routeSummary.querySelectorAll<HTMLElement>(".route-summary-item")).entries()) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        item.querySelector<HTMLButtonElement>(".stop-icon")!.onclick = (e) => {
            e.stopPropagation()

            const key = keys[index]
            if (key === undefined) throw new Error(`Stop ${index + 1} of the list has no key`)
            if (checked.has(key)) checked = new Set([...checked].filter((other) => other !== key))
            else checked = new Set([...checked, ...keys.slice(0, index + 1)])

            // a marked stop checked off is no longer marked
            marked = new Set([...marked].filter((other) => !checked.has(other)))
            showChecks()
        }

        item.onclick = (e) => {
            e.stopPropagation()
            // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
            if ((e.target as Element).closest("a")) return
            const loaded = session.loaded()
            if (!loaded) throw new Error("A stop of the route is shown, but no relation is loaded")
            // where its pin is, placed among all the stops as on the map
            const collection = listed[index]
            if (collection === undefined) throw new Error(`Stop ${index + 1} of the list is not one of the stops`)
            slideTo(pinPlacer(loaded.stops)(collection), 17)
        }

        // the stop's menu, where the row was right-clicked: the same options as on the map
        item.oncontextmenu = (e) => {
            e.preventDefault()
            e.stopPropagation()
            const collection = listed[index]
            if (collection === undefined) return
            const sessionIndex = (session.stops ?? []).findIndex((other) => collectionKey(other) === collectionKey(collection))
            if (sessionIndex === -1) return
            const menu = stopMenuFor(sessionIndex)
            if (menu) openListMenu(menu, e.clientX, e.clientY)
        }
    }
}

const itemAt = (index: number): HTMLElement | null => routeSummary.querySelectorAll<HTMLElement>(".route-summary-item")[index] ?? null

const showChecks = () => {
    for (const [index, item] of routeSummary.querySelectorAll(".route-summary-item").entries()) {
        const key = shownKeys?.[index]
        if (key === undefined) throw new Error(`Stop ${index + 1} of the list has no key`)
        const isChecked = checked.has(key)
        item.classList.toggle("route-summary-item-checked", isChecked)
        item.classList.toggle("route-summary-item-new", marked.has(key))

        // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
        const icon = item.querySelector(".stop-icon") as HTMLButtonElement
        icon.disabled = !ticking
        if (!ticking) icon.title = "Fix the route's errors to check off stops"
        else icon.title = isChecked ? "Take the check off" : "Check off, with the stops before it"
        icon.setAttribute("aria-pressed", String(isChecked))
        icon.setAttribute("aria-label", `Stop ${index + 1}, ${isChecked ? "checked off" : "not checked off"}`)
    }
    showCheckedOnMap()
}

// While a relation is open, the stops checked off have a ring on the map. A
// stop that the route passes twice has one when both are checked off.
const showCheckedOnMap = () => {
    if (currentView() === "load" || shownKeys === null) {
        showCheckedStops(new Set())
        return
    }

    const unchecked = new Set(shownPlaces.filter(({ key }) => !checked.has(key)).map(({ collection }) => collectionKey(collection)))
    const done = shownPlaces.map(({ collection }) => collection).filter((collection) => !unchecked.has(collectionKey(collection)))
    showCheckedStops(new Set(done.flatMap(stopKeys)))
}

// Shows an item of the list: the list is scrolled only when the item is out
// of view, and then to put it in the middle, with the stops around it. Only
// while the list is shown: a hidden one has no size.
const reveal = (item: HTMLElement | null): void => {
    if (!item || item.offsetParent === null) return
    const scroller = summaryScroller
    const top = item.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    const bottom = top + item.offsetHeight
    const inView = top >= scroller.scrollTop && bottom <= scroller.scrollTop + scroller.clientHeight

    if (!inView) scroller.scrollTop = (top + bottom) / 2 - scroller.clientHeight / 2
}

// Back in the stops, they are where they were left (see views.ts), with the
// first stop that is not checked off, where checking goes on, in view.
export const revealNextStop = (): void => {
    if (shownKeys === null) return
    const next = shownKeys.findIndex((key) => !checked.has(key))
    if (next !== -1) reveal(itemAt(next))
}

onViewShown((name: string) => {
    showCheckedOnMap()
    if (name === "edit") revealNextStop()
})

// The list stays while a change is being calculated, greyed out: the route
// that comes next fills it in again, with the checks kept. It is shown for any
// route that was worked out, whatever its warnings and errors: the stops are
// what those are about. Only a calculation that failed leaves it as it was.
// A route with errors can be cut short, so the stops it leaves out are held
// (see heldKeys) rather than taken off the list's checks, and no stop can be
// checked off until the errors are fixed.
session.on("route", ({ route }) => {
    routeSummary.classList.toggle("route-summary-stale", !route)
    submitDownloadBtn.disabled = !route || reviewWaiting
    if (route) processRouteStops(route, route.warnings.some((warning) => warning.severity === SEVERITY_HIGH))
    updateUploadButton()
})

// another relation, or this one loaded again as it is on OpenStreetMap, starts
// with nothing checked; refreshing the map data keeps the checks
session.on("load", ({ merge }) => {
    if (!merge) forgetChecks()
})
session.on("clear", forgetChecks)

submitBackBtn.onclick = () => switchView("edit")

// --- the review ---

// What the change does to the relation, worked out by the engine as the upload would build it
// (null while it is, or when it cannot be: see renderReview). It says more than the user's own
// edits: the route also puts the members in order, and can change the tags.
type Summary = MethodResult<"review_osm_change">

// The change as the design has it: a section for the members and one for the tags, each a list of
// rows. A row is added (green), taken off (red) or changed (the old value struck through, then the
// new one), with the label of the member or tag in a column of its own.
type RowTone = "add" | "del" | "change" | "plain"

// A member's label as the design writes it: "node 4091283". A way made by cutting another has an id
// that is not yet its own (a negative one): "new way".
const memberLabel = ({ type, ref }: { type: string; ref: string }): string =>
    type === "way" && ref.startsWith("-") ? "new way" : `${type} ${ref}`

// A member as the page has it: its name (name, else local_ref, else ref) and where it is, from the
// loaded stops and ways. A member the page has not loaded has neither, and is named by its id alone.
type MemberPlace = { name: string; latLng: [number, number] | null; zoom: number }
const tagName = (tags: Record<string, string> | undefined): string => tags?.["name"] || tags?.["local_ref"] || tags?.["ref"] || ""
const memberPlace = ({ type, ref }: { type: string; ref: string }): MemberPlace => {
    const none: MemberPlace = { name: "", latLng: null, zoom: 19 }
    const loaded = session.loaded()
    if (!loaded) return none
    if (type === "way") {
        const way = loaded.ways[ref]
        // a way's tags are not kept on the loaded ways, so it is named by its id alone
        return way ? { name: "", latLng: way.midpoint, zoom: 17 } : none
    }
    const key = `${type}/${ref}`
    for (const collection of loaded.stops) {
        for (const element of [collection.platform, collection.stop]) {
            if (element && `${element.type}/${element.id}` === key) return { name: element.name || tagName(element.tags), latLng: element.latLng ?? null, zoom: 19 }
        }
    }
    return none
}

// tag: a chip in a column of its own between the label and the values (the role of a member).
// show: where the row's member is, for its "show me" button.
// A row of the review: its sign (+, −, or ~ for a change), its name, a chip beside the name (the
// role), what changes below the name, and the "show me" at the end when the place is on the map.
const reviewRow = (tone: RowTone, label: string | HTMLElement, values: (HTMLElement | string)[], chip?: HTMLElement, show?: MemberPlace): HTMLElement => {
    const row = document.createElement("li")
    row.className = `review-row review-row-${tone}`

    const sign = document.createElement("span")
    sign.className = "review-row-sign"
    sign.setAttribute("aria-hidden", "true")
    sign.textContent = tone === "add" ? "+" : tone === "del" ? "−" : tone === "change" ? "~" : ""
    row.append(sign)

    const body = document.createElement("div")
    body.className = "review-row-body"
    const head = document.createElement("div")
    head.className = "review-row-head"
    const name = document.createElement("div")
    name.className = "review-row-name"
    if (typeof label === "string") name.textContent = label
    else name.append(label)
    head.append(name)
    if (chip) head.append(chip)
    body.append(head)
    if (values.length > 0) {
        const detail = document.createElement("div")
        detail.className = "review-row-detail"
        detail.append(...values)
        body.append(detail)
    }
    row.append(body)

    if (show?.latLng) {
        const latLng = show.latLng
        const button = document.createElement("button")
        button.type = "button"
        button.className = "review-show-member"
        button.setAttribute("aria-label", "Show me")
        button.title = "Show me"
        button.innerHTML = `<span class="icon" aria-hidden="true">${iconSvg("my_location")}</span>`
        button.addEventListener("click", () => showOnMap(latLng, show.zoom))
        row.append(button)
    }
    return row
}

const reviewChip = (text: string, tone: "old" | "new" | "role" | "value"): HTMLElement => {
    const chip = document.createElement("span")
    chip.className = `review-chip review-chip-${tone}`
    chip.textContent = text
    return chip
}

// an old value and the new one it became, on a line of their own under what they change
const reviewChange = (before: string, after: string): HTMLElement => {
    const change = document.createElement("span")
    change.className = "review-change"
    change.append(reviewChip(before, "old"), reviewArrow(), reviewChip(after, "new"))
    return change
}

const reviewArrow = (): HTMLElement => {
    const arrow = document.createElement("span")
    arrow.className = "icon review-arrow"
    arrow.setAttribute("aria-hidden", "true")
    arrow.innerHTML = iconSvg("arrow_forward")
    return arrow
}

const reviewSection = (title: string, count: number | null, rows: HTMLElement[]): HTMLElement => {
    // once one row has a "show me", every row keeps its room for one, so that the chips line up
    if (rows.some((row) => row.querySelector(".review-show-member"))) {
        for (const row of rows) {
            if (row.querySelector(".review-show-member")) continue
            const slot = document.createElement("span")
            slot.className = "review-show-slot"
            slot.setAttribute("aria-hidden", "true")
            row.append(slot)
        }
    }
    const section = document.createElement("div")
    section.className = "review-section"
    const heading = document.createElement("h2")
    heading.className = "review-section-title"
    heading.textContent = count === null ? title : `${title} (${count})`
    const list = document.createElement("ul")
    list.className = "review-list"
    list.setAttribute("aria-label", title)
    list.append(...rows)
    section.append(heading, list)
    return section
}

// The members: a role that changes is one row (its old and new role); the stops taken off or put in
// are red or green; the ways that are cut, and the notes on the order and the other relations
// A member's row, named by its name when the page has it, with its id under the name.
// The name and the kind come from the change (read from OpenStreetMap for the review); the place from
// what is loaded, for the "show me". Under the name: what it is, and its id.
const memberRow = (
    tone: RowTone,
    member: { type: string; ref: string; name?: string | undefined; kind?: string | undefined },
    values: (HTMLElement | string)[],
    tag?: HTMLElement,
): HTMLElement => {
    const place = memberPlace(member)
    const name = member.name || place.name
    const kind = member.kind ?? ""
    // the id alone, as the kind is said in words: "stop position · 4091283"
    const id = member.ref
    const what = kind || (member.type === "way" ? "way" : member.type === "node" ? "node" : member.type)
    if (!name && !kind) return reviewRow(tone, memberLabel(member), values, tag, place)
    const label = document.createElement("span")
    label.className = "review-member"
    const top = document.createElement("span")
    top.className = "review-member-name"
    top.textContent = name || what
    const bottom = document.createElement("span")
    bottom.className = "review-member-id"
    bottom.textContent = name ? `${what} · ${id}` : id
    label.append(top, bottom)
    return reviewRow(tone, label, values, tag, place)
}

const memberRows = (summary: Summary): { rows: HTMLElement[]; count: number } => {
    const { changes, reordered } = summary.members
    const cut = summary.ways.modified
    // in the order the relation has them, as the engine's diff gives them
    const rows: HTMLElement[] = [
        ...changes.map((change) => {
            if (change.op === "role")
                return memberRow("change", change, [reviewChange(change.before || "(none)", change.after || "(none)")])
            // the role of a member taken off or put in is a chip beside its name
            const role = change.role ? reviewChip(change.role, "value") : undefined
            return memberRow(change.op === "del" ? "del" : "add", change, [], role)
        }),
        ...cut.map((id) => reviewRow("add", `way ${id}`, ["split at junction"])),
        ...(reordered ? [reviewRow("plain", "order", ["members put in the route's order"])] : []),
        ...(summary.relationsUpdated > 0
            ? [reviewRow("plain", "relations", [`${summary.relationsUpdated} other ${summary.relationsUpdated === 1 ? "relation" : "relations"} updated for the split ways`])]
            : []),
    ]
    return { rows, count: changes.length + cut.length }
}

// The tags: a tag changed is its old and new value; a tag put in or taken off is one row of its colour
const tagRows = (summary: Summary): HTMLElement[] =>
    summary.tags.map(({ key, before, after }) => {
        if (before !== null && after !== null) return reviewRow("plain", key, [reviewChip(before, "old"), reviewArrow(), reviewChip(after, "new")])
        if (after !== null) return reviewRow("add", key, [after])
        return reviewRow("del", key, [before ?? ""])
    })

// The change's headline: how many changes it is (a role that changes is one change, two rows)
const changeCount = (summary: Summary): number => {
    const { added, removed, roleChanged, reordered } = summary.members
    return summary.tags.length + removed.length + roleChanged.length + added.length + (reordered ? 1 : 0) + summary.ways.modified.length
}

// The comment is the one the engine would make, until the user writes their own (it follows the
// relation's name and ref while it is not written over).
let commentWritten = false
commentInput.addEventListener("input", () => {
    commentWritten = true
})

// What the user wrote in their latest changesets on OpenStreetMap, offered when a field is focused
// or clicked. Asked of the engine when the review is shown, once for a sign-in; nothing is offered
// until it has come, or when the user is not signed in or it cannot be read (it is only a help).
type Recent = MethodResult<"recent_changeset_texts">
let recent: Recent = { comments: [], sources: [] }
let recentFor: string | null = null

const loadRecent = (): void => {
    const token = getAccessToken()
    if (!token || recentFor === token) return
    recentFor = token
    call("recent_changeset_texts", { accessToken: token })
        .then((answer) => {
            if (recentFor === token) recent = answer
        })
        .catch((error) => {
            console.error(error)
            // asked again the next time the review is shown
            if (recentFor === token) recentFor = null
        })
}

// After the listener above: the list is narrowed by what the user typed, and the comment made for
// them is not that.
attachSuggestions(commentInput, () => recent.comments, () => (commentWritten ? commentInput.value : ""))
attachSuggestions(sourceInput, () => recent.sources)

// The change as the engine works it out for the route as it is now; asked again when the route or
// an edit changes it. An answer that comes after a newer question is dropped.
let summary: Summary | null = null
let summaryProblem: string | null = null
let summaryAsked = 0

const askSummary = (): void => {
    const asked = ++summaryAsked
    const relationId = session.relationId
    const route = session.route
    summary = null
    summaryProblem = null
    if (relationId === null || !route || !routeReady()) return

    call("review_osm_change", {
        relationId,
        // TODO(ts-migration): the session's route type is looser than the engine's CalcRoute, so it is cast
        route: route as CalcRoute,
        relationVersion: session.baseVersion,
    })
        .then((answer) => {
            if (asked === summaryAsked) summary = answer
        })
        .catch((error) => {
            console.error(error)
            if (asked === summaryAsked) summaryProblem = error instanceof Error ? error.message : String(error)
        })
        .finally(() => {
            if (asked === summaryAsked && currentView() === "submit") renderReview(false)
        })
}

// ask: work out the change again (the route or an edit has changed it); not when it is only shown again
const renderReview = (ask = true): void => {
    const loaded = session.loaded()
    const relationId = session.relationId
    if (!loaded || relationId === null) return
    if (ask) askSummary()

    const waiting = summary === null && summaryProblem === null && session.route !== null
    // the engine's account of the change; the edits made stand in for it while it is worked out
    // and when it cannot be
    const edits = session.changeLabels
    const count = summary !== null ? changeCount(summary) : edits.length
    reviewName.textContent = waiting ? "Working out the changes…" : count === 0 ? "No changes" : count === 1 ? "1 change" : `${count} changes`
    reviewNone.classList.toggle("d-none", waiting || count !== 0 || summaryProblem !== null)

    // While it is worked out, the list is empty and the controls wait for it
    reviewWaiting = waiting
    commentInput.disabled = waiting
    sourceInput.disabled = waiting
    reviewRequestedInput.disabled = waiting
    submitDownloadBtn.disabled = waiting || session.route === null
    updateUploadButton()

    const sections: HTMLElement[] = []
    if (!waiting && summary !== null) {
        const members = memberRows(summary)
        if (members.rows.length > 0) sections.push(reviewSection("Members", members.count, members.rows))
        const tags = tagRows(summary)
        if (tags.length > 0) sections.push(reviewSection("Tags", tags.length, tags))
    } else if (!waiting && edits.length > 0) {
        sections.push(reviewSection("Changes", edits.length, edits.map((label) => reviewRow("plain", label, []))))
    }
    if (summaryProblem !== null) {
        sections.push(reviewSection("Changes", null, [reviewRow("plain", `The change could not be worked out: ${summaryProblem}`, [])]))
    }
    reviewDiff.replaceChildren(...sections)

    const errors = session.route?.warnings.filter((warning) => warning.severity === SEVERITY_HIGH).length ?? 0
    reviewErrors.classList.toggle("d-none", errors === 0)
    reviewErrors.classList.toggle("view-tab-count-high", errors > 0)
    reviewErrors.textContent = String(errors)
    reviewErrors.setAttribute("aria-label", errors === 1 ? "1 error" : `${errors} errors`)
    reviewErrors.title = errors === 1 ? "1 error" : `${errors} errors`
    reviewBlocked.classList.toggle("d-none", errors === 0)

    // Revert gives back what the user changed. What the app does by itself when it uploads (roles
    // of stops, the order of members, cut ways) is not theirs to revert: it comes from the route.
    reviewRevertBtn.disabled = !session.edited
    reviewRevertBtn.title = session.edited ? "Discard your changes" : "Nothing you changed to revert: these changes are made by the app from the route"

    if (!commentWritten) commentInput.value = makeComment(relationId, loaded.tags)
}

reviewShowBtn.onclick = () => switchView("edit")
// the same question and the same start over as the button over the map (editView.ts)
reviewRevertBtn.onclick = () => document.querySelector<HTMLButtonElement>("#changes-bar .btn-start-over")?.click()

const forgetReview = () => {
    commentWritten = false
    commentInput.value = ""
    reviewRequestedInput.checked = false
}

onViewShown((name) => {
    if (name !== "submit") return
    renderReview()
    loadRecent()
})
for (const event of ["route", "edit", "history"] as const) {
    session.on(event, () => {
        if (currentView() === "submit") renderReview()
    })
}
session.on("clear", forgetReview)
session.on("load", ({ merge }) => {
    if (!merge) forgetReview()
})

// --- uploading and downloading ---

// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const pageElement = document.querySelector(".container-full-screen") as HTMLElement
let uploading = false

// A route can be uploaded once it is calculated and the other relations of
// the ways it splits are checked.
const routeReady = () => {
    const route = session.route
    return route !== null && route.relationCheck !== "pending"
}

// Uploading needs an OpenStreetMap login; everything else works without one.
export const updateUploadButton = (): void => {
    // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
    const label = submitUploadBtn.querySelector(".upload-label") as HTMLElement
    if (uploading) {
        label.innerText = "Uploading…"
        submitUploadBtn.disabled = true
    } else if (reviewWaiting) {
        submitUploadBtn.disabled = true
    } else if (getAccessToken() && !routeReady()) {
        label.innerText = "Checking the route…"
        submitUploadBtn.disabled = true
    } else if (getAccessToken()) {
        label.innerText = "Upload to OSM"
        submitUploadBtn.disabled = false
    } else if (loginAvailable()) {
        label.innerText = "Sign in to upload"
        submitUploadBtn.disabled = false
    } else {
        label.innerText = "Upload unavailable (sign-in is not configured)"
        submitUploadBtn.disabled = true
    }
}

updateUploadButton()

submitUploadBtn.onclick = () => {
    if (!getAccessToken()) {
        loginAndReturn({ toSummary: true })
        return
    }

    // no route of what is on the screen: nothing to upload
    if (!routeReady() || uploading) return

    // a route is only calculated for a loaded relation
    const uploadRelationId = session.relationId
    const loaded = session.loaded()
    if (uploadRelationId === null || !loaded) throw new Error("There is a route, but no relation is loaded")
    const uploadEpoch = session.epoch
    setUploading(true)

    call("upload_osm", {
        relationId: uploadRelationId,
        // TODO(ts-migration): the session's route type is looser than the engine's CalcRoute, so it is cast
        route: session.route as CalcRoute,
        tags: loaded.tags,
        relationVersion: session.baseVersion,
        accessToken: getAccessToken(),
        changeset: { comment: commentInput.value, source: sourceInput.value, reviewRequested: reviewRequestedInput.checked },
    })
        .then((data) => {
            const changesetId = Number(data.changeset_id)
            const changesetLink = `<a href="https://www.openstreetmap.org/changeset/${changesetId}" target="_blank">${changesetId}</a>`
            const leftOpen = data.changeset_left_open
                ? `<br><br>The changeset could not be closed. OpenStreetMap closes it by itself after an hour.`
                : ""

            if (data.uncertain) {
                showMessage(
                    "warning",
                    "Upload not confirmed",
                    `OpenStreetMap did not answer in time, and changeset ${changesetLink} does not show the change. It may still go in.<br><br>Your changes are kept here. Look at the changeset before you upload again.${leftOpen}`,
                )
                return
            }
            if (!data.ok) {
                showMessage("danger", `Upload failed - ${data.error_code}`, escapeHtml(data.error_message) + leftOpen)
                return
            }

            showMessage(
                "success",
                "Upload successful",
                `The changeset ${changesetLink} has been uploaded.<br><br><i>Something broke? Use <a href="https://revert.monicz.dev/?changesets=${changesetId}" target="_blank">this tool</a> to revert it.</i>${leftOpen}`,
            )
            // this changeset is now among their latest: asked again when the review is next shown
            recentFor = null
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            removeDraft(uploadRelationId!)
            // only the relation that was uploaded is closed
            if (session.epoch === uploadEpoch) session.clear()
        })
        .catch((error) => {
            console.error(error)
            showMessage("danger", "Upload failed", describeErrorHtml(error))
        })
        .finally(() => setUploading(false))
}

// While an upload runs, the page cannot be used: an edit made then would be
// lost when the upload succeeds and the relation is closed.
const warnBeforeLeaving = (e: BeforeUnloadEvent) => e.preventDefault()

const setUploading = (value: boolean): void => {
    uploading = value
    pageElement.inert = value
    document.body.classList.toggle("uploading", value)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    submitUploadBtn.querySelector(".spinner-border")!.classList.toggle("d-none", !value)
    if (value) window.addEventListener("beforeunload", warnBeforeLeaving)
    else window.removeEventListener("beforeunload", warnBeforeLeaving)
    updateUploadButton()
}

submitDownloadBtn.onclick = () => downloadOsmChange(submitDownloadBtn)
