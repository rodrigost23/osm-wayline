// The Ways tab of the edit view: the ways of the route in order, with its gaps
// (see core/wayList.ts). A way can be shown on the map and taken off the route.
import { waysEntry } from "./core/history.ts"
import type { Route } from "./core/session.ts"
import { problemTabOf } from "./core/problems.ts"
import { escapeHtml } from "./core/text.ts"
import { unusedWayIds, wayList } from "./core/wayList.ts"
import type { GapRow, ListGap, WayList, WayRow } from "./core/wayList.ts"
import type { WayPiece } from "./core/wayPieces.ts"
import { WARNING_ROUTE_GAP } from "./engine/codes.ts"
import type { Warning } from "./engine/warnings.ts"
import { byId } from "./elements.ts"
import { iconSvg } from "./icons.ts"
import { showAllOnMap, showOnMap, slideTo } from "./map.ts"
import { session } from "./session.ts"
import { createElementFromHTML } from "./utils.ts"

const container = byId("edit-ways", HTMLElement)
const count = byId("edit-tab-ways-count", HTMLElement)

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`

const element = (html: string): HTMLElement => createElementFromHTML(html) as HTMLElement

const loadedWays = () => {
    const loaded = session.loaded()
    if (!loaded) throw new Error("A way of the list is used, but no relation is loaded")
    return loaded.ways
}

const piecesOf = (row: WayRow): WayPiece[] => {
    const ways = loadedWays()
    // a way driven twice in one row has its piece twice
    return [...new Set(row.pieces)].flatMap((id) => ways[id] ?? [])
}

// A click on a row, or Enter or Space when it has the focus, moves the map to
// what it says; its buttons do what they say.
const onRowChosen = (item: HTMLElement, choose: () => void) => {
    item.tabIndex = 0
    item.addEventListener("click", (e) => {
        if (!(e.target instanceof Element && e.target.closest("button"))) choose()
    })
    item.addEventListener("keydown", (e) => {
        if (e.target !== item || (e.key !== "Enter" && e.key !== " ")) return
        e.preventDefault()
        choose()
    })
}

const wayElement = (row: WayRow): HTMLElement => {
    const detail = [row.name || "unnamed", row.direction, row.unused ? "not used by the route" : ""].filter(Boolean).join(" · ")
    // the first and the last way stay on the route
    const ends = `${row.start ? '<span class="way-row-end way-row-start">Start</span>' : ""}${row.end ? '<span class="way-row-end way-row-finish">End</span>' : ""}`
    const item = element(`
    <div class="way-row${row.unused ? " way-row-problem" : ""}">
        <div class="way-row-text">
            <span class="way-row-id">way ${escapeHtml(row.id)}</span>
            <span class="way-row-detail">${escapeHtml(detail)}</span>
        </div>
        ${ends}
        ${ends ? "" : '<button type="button" class="way-row-remove">Remove</button>'}
    </div>`)

    onRowChosen(item, () => {
        // as a stop of the list does: slides to it, never zooming out
        const pieces = piecesOf(row)
        const middle = pieces[Math.floor(pieces.length / 2)]
        if (middle) slideTo(middle.midpoint, 17)
    })
    item.querySelector<HTMLButtonElement>(".way-row-remove")?.addEventListener("click", () => {
        session.commit(waysEntry("Remove way", piecesOf(row), false))
    })
    return item
}

const gapKey = ([from, to]: readonly unknown[]): string => `${from}|${to}`

const gapElement = (row: GapRow): HTMLElement => {
    const item = element(`
    <div class="way-gap" data-gap="${escapeHtml(gapKey(row.pieces))}">
        <div class="way-row-text">
            <span class="way-gap-title">${iconSvg("link_off")}Gap · disconnected</span>
            <span class="way-gap-detail">Between way ${escapeHtml(row.from)} and way ${escapeHtml(row.to)}</span>
        </div>
        <button type="button" class="way-gap-show">${iconSvg("my_location")}Show me</button>
    </div>`)

    item.querySelector<HTMLButtonElement>(".way-gap-show")?.addEventListener("click", () => {
        // both ends across the gap, close up but each in sight
        if (row.ends.length > 0) showAllOnMap(row.ends, 18)
        else if (row.at) showOnMap(row.at, 19)
    })
    return item
}

// wrong: whether the route has an error about its ways (see core/problems.ts)
const render = (list: WayList, wrong: boolean) => {
    const gaps = list.gaps > 0 ? ` · ${plural(list.gaps, "gap")}` : ""
    container.replaceChildren(
        element(`<div class="section-label way-list-head">${plural(list.ways, "way")}${gaps}</div>`),
        ...list.rows.map((row) => {
            if (row.kind === "way") return wayElement(row)
            if (row.kind === "gap") return gapElement(row)
            return element('<div class="section-label way-list-unused">Not used by the route</div>')
        }),
    )

    count.textContent = String(list.ways)
    count.classList.remove("d-none")
    count.classList.toggle("view-tab-count-high", wrong)
    count.classList.toggle("view-tab-count-neutral", !wrong)
    count.title = `${plural(list.ways, "way")}${gaps}`
    count.setAttribute("aria-label", count.title)
}

// Scrolls to the row of a gap (by the two pieces the route's warning names).
export const revealGapRow = (pieces: readonly unknown[]): void => {
    const key = gapKey(pieces)
    const row = [...container.querySelectorAll<HTMLElement>(".way-gap")].find((item) => item.dataset["gap"] === key)
    row?.scrollIntoView({ block: "nearest" })
}

// Scrolls the rows of the ways the route leaves out to the middle of the view: all of them
// together when they fit in it, else the first.
export const revealUnusedRows = (): void => {
    const rows = container.querySelectorAll<HTMLElement>(".way-row-problem")
    const first = rows[0]
    const scroller = container.closest<HTMLElement>(".view-scroll")
    if (!first || !scroller) return
    const view = scroller.getBoundingClientRect()
    const top = first.getBoundingClientRect().top
    const bottom = rows[rows.length - 1]!.getBoundingClientRect().bottom
    const middle = bottom - top <= view.height ? (top + bottom) / 2 : top + first.offsetHeight / 2
    scroller.scrollTop += middle - (view.top + view.height / 2)
}

const show = (route: Route | null) => {
    const ways = session.ways
    if (!ways) return

    const gaps: ListGap[] = ((route?.warnings ?? []) as Warning[])
        .filter((warning) => warning.code === WARNING_ROUTE_GAP)
        .map((warning) => ({ pieces: warning.extra as [string, string], ends: warning.ends, at: warning.at }))
    const routeWays = route?.ways as { way: { id: string }; reversed_latLngs: boolean }[] | undefined

    render(
        wayList({
            ways,
            route: routeWays?.map(({ way, reversed_latLngs }) => ({ id: way.id, reversed: reversed_latLngs })) ?? null,
            gaps,
            startWayId: session.startWay?.id ?? null,
            endWayId: session.stopWay?.id ?? null,
            unused: unusedWayIds(route),
        }),
        ((route?.warnings ?? []) as Warning[]).some((warning) => problemTabOf(warning.code) === "ways"),
    )
}

session.on("route", ({ route, pending }) => {
    // While a route is on its way the list stays, but what it says may no
    // longer hold, so nothing is taken off from it.
    if (!route && pending) {
        for (const button of container.querySelectorAll<HTMLButtonElement>(".way-row-remove")) button.disabled = true
    } else show(route)
})

session.on("clear", () => {
    container.replaceChildren()
    count.classList.add("d-none")
})
