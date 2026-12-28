// The submit view: the review, where the route is uploaded or downloaded as a
// file.
import { call, describeErrorHtml } from "./engineClient.ts"
import { getAccessToken, loginAvailable, onAuthChange } from "./auth.ts"
import { removeDraft } from "./core/drafts.ts"
import { iconSvg } from "./icons.ts"
import { escapeHtml } from "./core/text.ts"
import { ERROR_RELATION_CONFLICT, ERROR_WAY_CONFLICT, SEVERITY_HIGH, SEVERITY_UNCHANGED } from "./engine/codes.ts"
import { makeComment } from "./engine/changeset.ts"
import { showAllOnMap, showOnMap } from "./map.ts"
import { showMessage } from "./messageBox.ts"
import { downloadOsmChange } from "./oscDownload.ts"
import { session } from "./session.ts"
import { signIn } from "./signIn.ts"
import { attachSuggestions } from "./suggestions.ts"
import { currentView, onViewShown, switchView } from "./views.ts"
import type { CalcRoute, MethodResult } from "./engine/engine.ts"
import { byId } from "./elements.ts"

// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const submitBackBtn = document.querySelector("#view-submit .btn-back") as HTMLButtonElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const submitUploadBtn = document.querySelector("#view-submit .btn-upload") as HTMLButtonElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const submitDownloadBtn = document.querySelector("#view-submit .btn-download") as HTMLButtonElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const reviewBody = document.querySelector("#view-submit .review-body") as HTMLElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const reviewFooter = document.querySelector("#view-submit .review-footer") as HTMLElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const reviewDiscardBtn = document.querySelector("#view-submit .review-discard") as HTMLButtonElement
// the edit view's refresh button: it is what refreshes the map data, also from the review
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const refreshBtn = document.querySelector("#view-edit .btn-refresh") as HTMLButtonElement
const commentInput = byId("review-comment", HTMLTextAreaElement)
const sourceInput = byId("review-source", HTMLInputElement)
const reviewRequestedInput = byId("review-review-requested", HTMLInputElement)
// while the change is being worked out: nothing of it is shown, and nothing can be sent
let reviewWaiting = false
session.on("route", ({ route }) => {
    submitDownloadBtn.disabled = !route || reviewWaiting
    updateUploadButton()
})

submitBackBtn.onclick =() => switchView("edit")

// --- the review ---

// What the change does to the relation, worked out by the engine as the upload would build it
// (null while it is, or when it cannot be: see renderReview). It says more than the user's own
// edits: the route also puts the members in order, and can change the tags.
type Summary = MethodResult<"review_osm_change">

// The change as the design has it: the route with its members and tags, the ways that are split, and
// the other relations changed for them. A row is added (green), taken off (red) or changed (the old
// value struck through, then the new one).
type RowTone = "add" | "del" | "change" | "plain"
type SplitWay = Summary["splits"][number]

// A member as the page has it: its name (name, else local_ref, else ref) and where it is, from the
// loaded stops and ways. A member the page has not loaded has neither.
type MemberPlace = { name: string; latLng: [number, number] | null; zoom: number }
const tagName = (tags: Record<string, string> | undefined): string => tags?.["name"] || tags?.["local_ref"] || tags?.["ref"] || ""

// Where a piece of a split way is: halfway along the editor's pieces it joins.
const pieceMidpoint = (piece: SplitWay["pieces"][number]): [number, number] | null =>
    session.loaded()?.ways[piece.held[Math.floor(piece.held.length / 2)] ?? ""]?.midpoint ?? null

const memberPlace = ({ type, ref }: { type: string; ref: string }, splits: SplitWay[]): MemberPlace => {
    const none: MemberPlace = { name: "", latLng: null, zoom: 19 }
    const loaded = session.loaded()
    if (!loaded) return none
    if (type === "way") {
        for (const split of splits) {
            const piece = split.pieces.find((piece) => piece.id === ref)
            if (piece) return { name: split.name, latLng: pieceMidpoint(piece), zoom: 17 }
        }
        // a way cut into the editor's pieces is loaded under their ids
        const way = loaded.ways[ref] ?? Object.entries(loaded.ways).find(([id]) => id.startsWith(`${ref}_`))?.[1]
        return way ? { name: way.name ?? "", latLng: way.midpoint, zoom: 17 } : none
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

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
    const result = document.createElement(tag)
    result.className = className
    result.append(...children)
    return result
}

const icon = (name: string, className = ""): HTMLElement => {
    const result = element("span", `icon ${className}`)
    result.setAttribute("aria-hidden", "true")
    result.innerHTML = iconSvg(name)
    return result
}

const textButton = (text: string, onClick: () => void, className = "btn-text"): HTMLButtonElement => {
    const button = element("button", className, text)
    button.type = "button"
    button.addEventListener("click", onClick)
    return button
}

// A member's row: its name with its id under it, or its id alone when it has no name. The name comes
// from the change (read from OpenStreetMap for the review) or from what is loaded, as the place for
// the "show me" does.
const memberRow = (
    tone: RowTone,
    member: { type: string; ref: string; name?: string | undefined },
    splits: SplitWay[],
    values: HTMLElement[],
    tag?: HTMLElement,
): HTMLElement => {
    const place = memberPlace(member, splits)
    const name = member.name || place.name
    const id = `${member.type} ${member.ref}`
    if (!name) return reviewRow(tone, id, values, tag, place)
    const label = element("span", "review-member", element("span", "review-member-name", name), element("span", "review-member-id", id))
    return reviewRow(tone, label, values, tag, place)
}

// The members changed, in the order the relation has them, as the engine's diff gives them, and a row
// for the order, which is not counted as a member.
const memberSection = (summary: Summary): HTMLElement | null => {
    const { changes, reordered } = summary.members
    const rows = changes.map((change) => {
        if (change.op === "role")
            return memberRow("change", change, summary.splits, [reviewChange(change.before || "(none)", change.after || "(none)")])
        // the role of a member taken off or put in is a chip beside its name
        const role = change.role ? reviewChip(change.role, "value") : undefined
        return memberRow(change.op === "del" ? "del" : "add", change, summary.splits, [], role)
    })
    if (reordered) {
        const row = reviewRow("change", "Members put in the route's order", [])
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        row.querySelector(".review-row-sign")!.replaceChildren(icon("swap_vert"))
        rows.push(row)
    }
    return rows.length > 0 ? reviewSection("Route members", changes.length || null, rows) : null
}

// The tags: each with its key in a column of its own, and what became of its value
const tagSection = (summary: Summary): HTMLElement | null => {
    const rows = summary.tags.map(({ key, before, after }) => {
        const tone = before === null ? "add" : after === null ? "del" : "plain"
        const sign = tone === "add" ? "+ " : tone === "del" ? "− " : ""
        const value =
            before !== null && after !== null
                ? element("span", "review-tag-value", reviewChip(before, "old"), reviewArrow(), reviewChip(after, "new"))
                : element("span", "review-tag-value", after ?? before ?? "")
        return element("li", `review-tag-row review-row-${tone}`, element("span", "review-tag-key", sign + key), value)
    })
    return rows.length > 0 ? reviewSection("Route tags", rows.length, rows) : null
}

// the route's warnings, over what changes in it
const warningCards = (): HTMLElement[] =>
    (session.route?.warnings ?? [])
        .filter((warning) => warning.severity !== SEVERITY_UNCHANGED)
        .map((warning) => {
            const tone = warning.severity === SEVERITY_HIGH ? "HIGH" : "LOW"
            const text = element("div", "warning-message", String(warning["title"]))
            if (warning["description"]) text.append(element("div", "warning-detail", String(warning["description"])))
            return element("div", `warning warning-${tone}`, element("div", "warning-body", text))
        })

const routeBlock = (summary: Summary): HTMLElement => {
    const name = session.loaded()?.tags["name"] || session.loaded()?.tags["ref"] || "Route"
    const head = element(
        "div",
        "review-head",
        element(
            "div",
            "review-head-text",
            element("div", "review-head-title", icon("alt_route", "review-head-icon"), element("h2", "", name)),
            element("div", "review-code", `relation ${session.relationId}`),
        ),
        textButton("Show me", () => switchView("edit")),
    )
    const sections = [memberSection(summary), newNodeSection(summary), untaggedSection(summary), tagSection(summary)].filter((section) => section !== null)
    return element("section", "review-block", head, ...warningCards(), ...sections)
}

// The stops that are created: each with its tags, and a stop position with the road it goes into.
const newNodeSection = (summary: Summary): HTMLElement | null => {
    const rows = summary.newNodes.map((node) => {
        const road = node.wayId === undefined ? [] : [element("span", "review-code", `in way ${node.wayId}${node.wayName ? ` (${node.wayName})` : ""}`)]
        const tags = Object.entries(node.tags).map(([key, value]) => reviewChip(`${key}=${value}`, "value"))
        return memberRow("add", { type: "node", ref: node.id, name: node.tags["name"] }, summary.splits, [...road, element("span", "review-new-tags", ...tags)])
    })
    return rows.length > 0 ? reviewSection("New stops", rows.length, rows) : null
}

// The stop positions that lose highway=bus_stop to the new platform beside them.
const untaggedSection = (summary: Summary): HTMLElement | null => {
    const rows = summary.untaggedStops.map((node) =>
        memberRow("change", { type: "node", ref: node.id, name: node.name }, summary.splits, [element("span", "review-new-tags", reviewChip("highway=bus_stop removed", "value"))]),
    )
    return rows.length > 0 ? reviewSection("Tag moved to the new platform", rows.length, rows) : null
}

// the split ways and the relations the user opened or closed, and whether all relations are listed
let toggledSplits = new Set<string>()
let allRelations = false

// The first split way is open, the others closed, until the user says otherwise.
const splitCard = (split: SplitWay, index: number, alone: boolean): HTMLElement => {
    const open = alone || (index === 0) !== toggledSplits.has(split.wayId)
    const added = split.pieces.length - 1
    const text = element(
        "span",
        "review-head-text",
        element("span", "review-split-name", split.name || `way ${split.wayId}`),
        element("span", "review-code", `way ${split.wayId} → ${split.pieces.length} pieces (+${added} new)`),
    )
    const toggle = element("button", "review-split-toggle", ...(alone ? [] : [icon(open ? "expand_more" : "chevron_right")]), text)
    toggle.type = "button"
    toggle.disabled = alone
    toggle.setAttribute("aria-expanded", String(open))
    toggle.addEventListener("click", () => {
        if (!toggledSplits.delete(split.wayId)) toggledSplits.add(split.wayId)
        renderReview(false)
    })
    const points = split.pieces.map(pieceMidpoint).filter((point) => point !== null)
    const head = element("div", "review-split-head", toggle, ...(points.length > 0 ? [textButton("Show me", () => showAllOnMap(points, 18))] : []))
    const card = element("div", "review-split", head)
    if (!open) return card
    const pieces = split.pieces.map((piece, i) => {
        const kept = i === 0
        return element(
            "li",
            `review-piece ${kept ? "review-piece-kept" : "review-row-add"}`,
            element("span", "review-row-sign", kept ? "~" : "+"),
            element("span", "review-piece-id", `way ${piece.id}`),
            element("span", "review-piece-detail", kept ? `${split.nodes} → ${piece.nodes} nodes` : `${piece.nodes} nodes · same tags`),
            element("span", `review-chip ${piece.onRoute ? "review-chip-on" : "review-chip-value"}`, piece.onRoute ? "on route" : "off route"),
        )
    })
    card.append(element("ul", "review-pieces", ...pieces))
    return card
}

const splitBlock = (splits: SplitWay[]): HTMLElement =>
    element(
        "section",
        "review-block",
        element("div", "review-head-title", icon("call_split", "review-head-icon"), element("h2", "review-section-title", `Split ways (${splits.length})`)),
        ...splits.map((split, i) => splitCard(split, i, splits.length === 1)),
    )

const PLURALS: Record<string, string> = { boundary: "boundaries", connectivity: "connectivity relations" }

// The other relations: how many of each kind, and on "Show all" what each gets.
const relationBlock = (relations: Summary["relations"]): HTMLElement => {
    const counts = new Map<string, number>()
    for (const { kind } of relations) counts.set(kind, (counts.get(kind) ?? 0) + 1)
    const text = [...counts].map(([kind, count]) => `${count} ${count === 1 ? kind : (PLURALS[kind] ?? `${kind}s`)}`).join(", ")
    const toggle = textButton(allRelations ? "Hide" : "Show all", () => {
        allRelations = !allRelations
        renderReview(false)
    })
    toggle.setAttribute("aria-expanded", String(allRelations))
    const block = element(
        "section",
        "review-block",
        element("div", "review-head", element("h2", "review-section-title", `Other relations (${relations.length})`), toggle),
        element("div", "review-relation-kinds", text),
    )
    if (!allRelations) return block
    const rows = relations.map((relation) => {
        // a turn restriction and the like take the role into account: it is said
        const roles = ["turn restriction", "connectivity", "destination sign"].includes(relation.kind)
        const changes = relation.changes.map(({ wayId, pieces, role }) => `${wayId} → ${pieces.join(", ")}${roles && role ? ` (${role})` : ""}`)
        return element(
            "li",
            "review-relation",
            element(
                "div",
                "review-relation-line",
                element("span", "review-chip review-chip-value", relation.kind),
                element("span", "review-relation-name", relation.name),
                element("span", "review-code", `rel ${relation.id}`),
            ),
            element(
                "div",
                "review-relation-line",
                element("span", "review-code review-relation-change", ...changes.map((change) => element("span", "", change))),
                element("span", `review-chip ${relation.allPieces ? "review-chip-new" : "review-chip-role"}`, relation.allPieces ? "all pieces" : "junction piece"),
            ),
        )
    })
    block.append(element("ul", "review-list", ...rows))
    return block
}

// the number of objects the upload changes: the route, the pieces of split ways, the other relations,
// the new stops, each stop position with its way when that is not split, and the stop positions
// that lose a tag
const changeCount = (summary: Summary): number => {
    const split = new Set(summary.splits.map((split) => split.wayId))
    const ways = new Set(summary.newNodes.flatMap((node) => (node.wayId === undefined || split.has(node.wayId) ? [] : [node.wayId])))
    return 1 + summary.splits.reduce((sum, split) => sum + split.pieces.length, 0) + summary.relations.length + summary.newNodes.length + ways.size + summary.untaggedStops.length
}

const uploadText = (): string => {
    if (summary === null) return "Upload changes"
    const count = changeCount(summary)
    return `Upload ${count} ${count === 1 ? "change" : "changes"}`
}

const nothingChanged = (summary: Summary): boolean =>
    summary.members.changes.length === 0 && !summary.members.reordered && summary.tags.length === 0 && summary.splits.length === 0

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

// What someone else changed on OpenStreetMap, so that the change cannot be uploaded until the map data
// is refreshed: found while working out the change, or by the upload itself.
type Conflict = { type: string; id: number | string; refused: boolean }
let summaryConflict: Conflict | null = null
let uploadConflict: Conflict | null = null

const conflictOf = (error: unknown, refused: boolean): Conflict | null => {
    // TODO(ts-migration): cast to { code?: string; element?: { type: string; id: number | stri, not checked
    const { code, element } = error as { code?: string; element?: { type: string; id: number | string } }
    return (code === ERROR_WAY_CONFLICT || code === ERROR_RELATION_CONFLICT) && element ? { type: element.type, id: element.id, refused } : null
}

const askSummary = (): void => {
    const asked = ++summaryAsked
    const relationId = session.relationId
    const route = session.route
    summary = null
    summaryProblem = null
    summaryConflict = null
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
            if (asked !== summaryAsked) return
            summaryProblem = error instanceof Error ? error.message : String(error)
            summaryConflict = conflictOf(error, false)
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
    const unchanged = summary !== null && nothingChanged(summary)

    // While it is worked out, the controls wait for it
    reviewWaiting = waiting
    commentInput.disabled = waiting
    sourceInput.disabled = waiting
    reviewRequestedInput.disabled = waiting
    submitDownloadBtn.disabled = waiting || session.route === null
    updateUploadButton()

    // Discarding gives back what the user changed. What the app does by itself when it uploads (roles
    // of stops, the order of members, cut ways) is not theirs to discard: it comes from the route.
    reviewDiscardBtn.disabled = !session.edited
    reviewDiscardBtn.title = session.edited ? "" : "Nothing you changed to discard: these changes are made by the app from the route"
    reviewDiscardBtn.classList.toggle("d-none", unchanged)
    reviewFooter.classList.toggle("d-none", unchanged)

    reviewBody.replaceChildren(...reviewContent(waiting, unchanged))

    if (!commentWritten) commentInput.value = makeComment(relationId, loaded.tags)
}

const reviewContent = (waiting: boolean, unchanged: boolean): HTMLElement[] => {
    if (waiting) {
        const spinner = element("span", "spinner-border")
        spinner.setAttribute("aria-hidden", "true")
        return [element("div", "review-state", spinner, element("p", "review-state-title", "Working out the change…"))]
    }
    if (unchanged)
        return [
            element(
                "div",
                "review-state",
                icon("check_circle", "review-state-icon"),
                element("p", "review-state-title", "Nothing changed"),
                element("p", "review-state-text", "There are no pending edits to the route, split ways, or tags."),
                textButton("Back to route", () => switchView("edit"), "btn btn-light btn-sm"),
            ),
        ]

    const conflict = uploadConflict ?? summaryConflict
    const content = conflict ? [conflictBanner(conflict)] : []

    // the engine's account of the change; the edits made stand in for it when it cannot be worked out
    if (summary === null) {
        if (summaryProblem !== null && !conflict) {
            const problem = element(
                "div",
                "warning warning-HIGH",
                element("div", "warning-body", element("div", "warning-message", element("strong", "d-block", "The change could not be worked out"), summaryProblem)),
            )
            problem.setAttribute("role", "alert")
            content.push(element("section", "review-block", problem))
        }
        const edits = session.changeLabels
        if (edits.length > 0)
            content.push(element("section", "review-block", reviewSection("Your edits", null, edits.map((label) => element("li", "review-edit", label)))))
        return content
    }

    const { splits, relations } = summary
    const chips = [
        "1 route",
        ...(splits.length ? [`${splits.length} split ${splits.length === 1 ? "way" : "ways"}`] : []),
        ...(relations.length ? [`${relations.length} other ${relations.length === 1 ? "relation" : "relations"}`] : []),
    ]
    content.push(element("div", "review-strip", ...chips.map((chip) => element("span", "review-strip-chip", chip))), routeBlock(summary))
    if (splits.length) content.push(splitBlock(splits))
    if (relations.length) content.push(relationBlock(relations))
    return content
}

const conflictBanner = ({ type, id, refused }: Conflict): HTMLElement => {
    const what = type === "relation" ? "the relation" : `way ${id}`
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const title = refused ? `Upload refused: ${what} was changed by someone else` : `${what[0]!.toUpperCase()}${what.slice(1)} was changed by someone else`
    const text = element(
        "div",
        "review-conflict-text",
        element("strong", "", title),
        element("span", "", "Your edits are kept. Refresh map data, then check the route again before uploading."),
    )
    if (type === "relation") {
        const link = element("a", "", `View relation ${id} on OpenStreetMap `, icon("open_in_new"))
        link.href = `https://www.openstreetmap.org/relation/${id}`
        link.target = "_blank"
        link.rel = "noopener"
        text.append(link)
    }
    const refresh = textButton(refreshBtn.disabled ? "Refreshing the map data…" : "Refresh map data", () => refreshBtn.click(), "btn btn-light btn-sm")
    refresh.disabled = refreshBtn.disabled
    const banner = element("div", "review-conflict", element("div", "review-conflict-body", icon("sync_problem"), text), refresh)
    banner.setAttribute("role", "alert")
    return element("section", "review-block", banner)
}

new MutationObserver(() => {
    if (currentView() === "submit") renderReview(false)
}).observe(refreshBtn, { attributes: true, attributeFilter: ["disabled"] })

// the same question and the same start over as the button over the map (editView.tsx)
reviewDiscardBtn.onclick = () => document.querySelector<HTMLButtonElement>("#changes-bar .btn-start-over")?.click()

const forgetReview = () => {
    uploadConflict = null
    toggledSplits = new Set()
    allRelations = false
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
session.on("load", ({ merge, rebase }) => {
    if (!merge) forgetReview()
    // the map data was refreshed: the change is built on what is there now
    else if (rebase) uploadConflict = null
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
const updateUploadButton = (): void => {
    // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
    const label = submitUploadBtn.querySelector(".upload-label") as HTMLElement
    if (uploading) {
        label.innerText = "Uploading…"
        submitUploadBtn.disabled = true
    } else if (getAccessToken() && !routeReady()) {
        label.innerText = "Checking the route…"
        submitUploadBtn.disabled = true
    } else if (reviewWaiting || uploadConflict || summaryConflict) {
        label.innerText = uploadText()
        submitUploadBtn.disabled = true
    } else if (getAccessToken()) {
        label.innerText = uploadText()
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

// a sign-in or sign-out leaves the review as it is, with what was typed into it
onAuthChange(() => {
    // what was offered was written by the account before
    recent = { comments: [], sources: [] }
    recentFor = null
    updateUploadButton()
    if (currentView() === "submit") loadRecent()
})

submitUploadBtn.onclick = () => {
    if (!getAccessToken()) {
        signIn()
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
        changeset: {
            comment: commentInput.value,
            source: sourceInput.value,
            reviewRequested: reviewRequestedInput.checked,
            imageryUsed: session.imageryUsed,
        },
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
            // a conflict is said in the review, with the way to get past it
            uploadConflict = conflictOf(error, true)
            if (uploadConflict) renderReview(false)
            else showMessage("danger", "Upload failed", describeErrorHtml(error))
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
