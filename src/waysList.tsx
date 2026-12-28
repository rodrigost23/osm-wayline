// The Ways tab of the edit view: the ways of the route in order, with its gaps
// (see core/wayList.ts). A way can be shown on the map and taken off the route.
import { render } from "preact"
import { endpointEntry, waysEntry } from "./core/history.ts"
import type { Route } from "./core/session.ts"
import { problemTabOf, wayMarks } from "./core/problems.ts"
import type { Mark } from "./core/problems.ts"
import { errorPieces, hasError, unusedWayIds, wayList } from "./core/wayList.ts"
import { showErrorWays } from "./mapView.ts"
import type { GapRow, ListGap, WayList, WayRow } from "./core/wayList.ts"
import { joinedLines } from "./engine/geo.ts"
import type { WayPiece } from "./core/wayPieces.ts"
import { WARNING_ROUTE_GAP, WARNING_WAYS_AFTER_END, WARNING_WAYS_BEFORE_START } from "./engine/codes.ts"
import type { Warning } from "./engine/warnings.ts"
import { byId } from "./elements.ts"
import { openListMenu } from "./listMenu.ts"
import { wayRowMenu } from "./waysEndpoint.ts"
import { showAllOnMap, showOnMap, slideTo } from "./map.ts"
import { session } from "./session.ts"
import { Icon } from "./ui/Icon.tsx"
import { rowAction } from "./ui/rowAction.ts"
import { RowButton } from "./ui/RowButton.tsx"
import { ListRow } from "./ui/ListRow.tsx"

const container = byId("edit-ways", HTMLElement)
const count = byId("edit-tab-ways-count", HTMLElement)

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`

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

// stale: the route has gone, so nothing is changed from the list
const Way = ({ row, stale }: { row: WayRow; stale: boolean }) => {
    const notes: Pick<Mark, "tone" | "note">[] = [...(row.unused ? [{ tone: "error" as const, note: "Not used by the route" }] : []), ...row.marks]
    const inError = hasError(row)
    const beyond = row.marks.find((mark) => mark.setThere)
    const atEnd = beyond?.setThere === "end"
    // A way the route should not have can be taken off with a button, any other from its menu.
    // The first and the last way stay on the route.
    const unwanted = row.unused || row.marks.some((mark) => mark.code === WARNING_WAYS_BEFORE_START || mark.code === WARNING_WAYS_AFTER_END)
    const removable = unwanted && !row.start && !row.end
    // makes the route end, or start, at this way
    const setThere = () => {
        const way = beyond?.piece === undefined ? undefined : loadedWays()[beyond.piece]
        if (!way) return
        if (atEnd) session.commit(endpointEntry("Set end", "stop", session.stopWay, way))
        else session.commit(endpointEntry("Set start", "start", session.startWay, way))
    }
    const openMenu = (e: MouseEvent) => {
        e.preventDefault()
        if (!stale) openListMenu(wayRowMenu(piecesOf(row)), e.clientX, e.clientY)
    }
    // as a stop of the list does: slides to it, never zooming out
    const show = () => {
        const pieces = piecesOf(row)
        const middle = pieces[Math.floor(pieces.length / 2)]
        if (middle) slideTo(middle.midpoint, 17)
    }
    return (
        <ListRow
            class="way-row"
            tone={inError ? "error" : notes.length > 0 ? "warning" : undefined}
            data-codes={row.marks.map((mark) => mark.code).join(" ")}
            onContextMenu={openMenu}
            end={
                <>
                    {beyond && (
                        <button type="button" class={`way-row-set ${atEnd ? "way-row-set-end" : "way-row-set-start"}`} disabled={stale} onClick={setThere}>
                            <Icon name={atEnd ? "sports_score" : "resume"} />
                            Set as {atEnd ? "End" : "Start"}
                        </button>
                    )}
                    {row.start && (
                        <span class="way-row-end way-row-start">
                            <Icon name="resume" />
                            Start
                        </span>
                    )}
                    {row.end && (
                        <span class="way-row-end way-row-finish">
                            <Icon name="sports_score" />
                            End
                        </span>
                    )}
                    {removable && <RowButton label={`Remove way ${row.id}`} disabled={stale} onClick={() => session.commit(waysEntry("Remove way", piecesOf(row), false))} />}
                </>
            }
            {...rowAction(show)}
        >
            <span class={row.name ? "list-row-title" : "list-row-title way-row-unnamed"}>{row.name || "Unnamed"}</span>
            <span class="list-row-sub way-row-id">{row.id}</span>
            {notes.map((mark) => (
                <span class={`row-note row-note-${mark.tone}`} key={mark.note}>
                    <Icon name={mark.tone} />
                    {mark.note}
                </span>
            ))}
        </ListRow>
    )
}

const gapKey = ([from, to]: readonly unknown[]): string => `${from}|${to}`

const Gap = ({ row }: { row: GapRow }) => {
    // both ends across the gap, close up but each in sight
    const show = () => {
        if (row.ends.length > 0) showAllOnMap(row.ends, 18)
        else if (row.at) showOnMap(row.at, 19)
    }
    return (
        <div class="way-gap" data-gap={gapKey(row.pieces)}>
            <span class="way-gap-title">
                <Icon name="link_off" />
                The route is broken here
            </span>
            <button type="button" class="way-gap-show" onClick={show}>
                <Icon name="my_location" />
                Show me
            </button>
        </div>
    )
}

const summaryOf = (list: WayList): string => `${plural(list.ways, "way")}${list.gaps > 0 ? ` · ${plural(list.gaps, "gap")}` : ""}`

// the list shown, which stays while its route is calculated again
let shown: WayList | null = null

const renderList = (stale: boolean) =>
    render(
        shown && <>{shown.rows.map((row) => (row.kind === "way" ? <Way row={row} stale={stale} /> : <Gap row={row} />))}</>,
        container,
    )

// wrong: whether the route has an error about its ways (see core/problems.ts)
const showCount = (list: WayList, wrong: boolean) => {
    count.textContent = String(list.ways)
    count.classList.remove("d-none")
    count.classList.toggle("view-tab-count-high", wrong)
    count.classList.toggle("view-tab-count-neutral", !wrong)
    count.title = summaryOf(list)
    count.setAttribute("aria-label", count.title)
}

// Scrolls to the row of a gap (by the two pieces the route's warning names).
export const revealGapRow = (pieces: readonly unknown[]): void => {
    const key = gapKey(pieces)
    const row = [...container.querySelectorAll<HTMLElement>(".way-gap")].find((item) => item.dataset["gap"] === key)
    row?.scrollIntoView({ block: "nearest" })
}

// Scrolls marked rows to the middle of the view: all of them together when they fit in it,
// else the first. code: those of that warning; without it, the ways the route leaves out.
export const revealWayRows = (code?: string): void => {
    const rows = container.querySelectorAll<HTMLElement>(code === undefined ? ".way-row.list-row-error" :`.way-row[data-codes~="${code}"]`)
    const first = rows[0]
    const scroller = container.closest<HTMLElement>(".view-scroll")
    if (!first || !scroller) return
    const view = scroller.getBoundingClientRect()
    const top = first.getBoundingClientRect().top
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const bottom = rows[rows.length - 1]!.getBoundingClientRect().bottom
    const middle = bottom - top <= view.height ? (top + bottom) / 2 : top + first.offsetHeight / 2
    scroller.scrollTop += middle - (view.top + view.height / 2)
}

const show = (route: Route | null) => {
    const ways = session.ways
    if (!ways) return

    // TODO(ts-migration): cast to Warning[], not checked
    const gaps: ListGap[] = ((route?.warnings ?? []) as Warning[])
        .filter((warning) => warning.code === WARNING_ROUTE_GAP)
        // TODO(ts-migration): cast to [string, string], not checked
        .map((warning) => ({ pieces: warning.extra as [string, string], ends: warning.ends, at: warning.at }))
    // TODO(ts-migration): cast to { way: { id: string }; reversed_latLngs: boolean }[] | undef, not checked
    const routeWays = route?.ways as { way: { id: string }; reversed_latLngs: boolean }[] | undefined

    shown = wayList({
        ways,
        route: routeWays?.map(({ way, reversed_latLngs }) => ({ id: way.id, reversed: reversed_latLngs })) ?? null,
        gaps,
        startWayId: session.startWay?.id ?? null,
        endWayId: session.stopWay?.id ?? null,
        unused: unusedWayIds(route),
        // TODO(ts-migration): cast to Warning[], not checked
        marks: wayMarks((route?.warnings ?? []) as Warning[], session.stopWay?.id ?? null),
    })
    renderList(false)
    showErrorWays(joinedLines(errorPieces(shown.rows).flatMap((id) => (ways[id] ? [ways[id].latLngs] : []))))
    showCount(
        shown,
        // TODO(ts-migration): cast to Warning[], not checked
        ((route?.warnings ?? []) as Warning[]).some((warning) => problemTabOf(warning.code) === "ways"),
    )
}

session.on("route", ({ route, pending }) => {
    // While a route is on its way the list stays, but what it says may no
    // longer hold, so nothing is taken off from it.
    if (!route && pending) renderList(true)
    else show(route)
})

session.on("clear", () => {
    shown = null
    renderList(false)
    showErrorWays([])
    count.classList.add("d-none")
})
