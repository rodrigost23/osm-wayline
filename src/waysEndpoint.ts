// The line of the calculated route on the map, its start, its end, its
// turn-round points and the ends of the ways at its gaps, and the menu on a
// way that sets them.
import { endpointEntry, turnEntry, waysEntry } from "./core/history.ts"
import { menuDivider, menuHtml, menuItem, setMenuHeading } from "./mapMenu.ts"
import { endpointPositions, nearerEnd, nodeLatLng } from "./core/wayPieces.ts"
import { baseWayId } from "./engine/elementId.ts"
import { openInOpenStreetMap, openPopup } from "./map.ts"
import { showEndpoints, showGaps, showRoute, showTurnPoints } from "./mapView.ts"
import { session } from "./session.ts"
import type { Route } from "./core/session.ts"
import type { WayPiece } from "./core/wayPieces.ts"
import type { LatLng } from "./engine/geo.ts"

let closePopup: ReturnType<typeof openPopup> | null = null

// The route the line and the pins go by: the last one stays while a new one
// is being calculated, so that they do not flicker or jump back and forth
// with every change. A pin whose way was moved since does not go by it.
let shownRoute: Route | null = null

const draw = () => {
    const { start, stop } = endpointPositions(session.startWay, session.stopWay, shownRoute)
    showEndpoints(start, stop)
}

// The ends of the selected ways that no other selected way touches, except the
// start's and the end's: each is marked, as a gap is.
const looseEnds = (): LatLng[] => {
    const members = Object.values(session.ways ?? {}).filter((way: WayPiece) => way.member)
    const skipped = new Set([session.startWay?.id, session.stopWay?.id])
    // TODO(ts-migration): cast to LatLng[], not checked
    const endsOf = (way: WayPiece): LatLng[] => [way.latLngs[0], way.latLngs[way.latLngs.length - 1]] as LatLng[]
    const same = (a: LatLng, b: LatLng): boolean => a[0] === b[0] && a[1] === b[1]
    return members
        .filter((way) => !skipped.has(way.id))
        .flatMap((way) => endsOf(way).filter((end) => !members.some((other) => other.id !== way.id && endsOf(other).some((p) => same(p, end)))))
}

session.on("route", ({ route, pending }) => {
    if (route) shownRoute = route
    else if (!pending) shownRoute = null
    else return
    showRoute(shownRoute?.latLngs ?? null)
    showGaps(looseEnds())
    draw()
})

// A turn-round point is shown where its node is on a loaded way.
// TODO(ts-migration): cast to LatLng[], not checked
const drawTurnPoints = () => showTurnPoints(session.turnNodes.map((node) => nodeLatLng(session.ways, node)).filter(Boolean) as LatLng[])

session.on("load", ({ endpointsMoved }) => {
    if (endpointsMoved) clearPopup()
    draw()
    drawTurnPoints()
})

session.on("clear", () => {
    clearPopup()
    showGaps([])
    draw()
    drawTurnPoints()
})

session.on("edit", ({ changes }) => {
    if ((changes.turnNodes?.length ?? 0) > 0) {
        clearPopup()
        drawTurnPoints()
    }
    if (!changes.start && !changes.stop) return
    clearPopup()
    draw()
})

function clearPopup(): void {
    closePopup?.()
    closePopup = null
}

// latLng: where on the way the menu was asked for. The turn-round point it
// offers is at the end of the way that is nearer to there. A way that is not
// on the route can only be inspected, so that its tags can be checked without
// adding it first (https://github.com/Zaczero/osm-relatify/issues/59).
export function showContextMenu(latLng: LatLng, way: WayPiece): void {
    clearPopup()

    const inspectItem = menuItem({ id: "ep-open-osm", icon: "open_in_new", label: "Inspect in OpenStreetMap" })

    if (!way.member) {
        closePopup = openPopup(latLng, menuHtml("Way actions", inspectItem), { className: "popup-menu" })
        setMenuHeading(closePopup.element, `way ${baseWayId(way.id)}`)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        closePopup.element.querySelector<HTMLButtonElement>("#ep-open-osm")!.onclick = () => inspect(way)
        return
    }

    const end = nearerEnd(way, latLng)
    const turns = session.turnNodes.includes(end.node)
    // a one-way road cannot be driven back; a point that is there can still be taken away
    const canTurn = turns || way.oneway === 0
    const turnTitle = !canTurn
        ? "A one-way road cannot be driven back"
        : turns
          ? "The route no longer turns round at the nearer end of this road"
          : "The route may turn round at the nearer end of this road and drive back along it"

    closePopup = openPopup(
        latLng,
        menuHtml(
            "Way actions",
            `${menuItem({ id: "ep-set-start", icon: "resume", label: "Set as start of route", className: "is-start" })}
             ${menuItem({ id: "ep-set-stop", icon: "sports_score", label: "Set as end of route", className: "is-end" })}
             ${menuItem({ id: "ep-set-turn", icon: "u_turn_left", label: `${turns ? "Remove" : "Add"} U-turn`, attrs: `title="${turnTitle}"${canTurn ? "" : " disabled"}` })}
             ${menuDivider}
             ${inspectItem}`,
        ),
        { className: "popup-menu" },
    )
    setMenuHeading(closePopup.element, `way ${baseWayId(way.id)}`)

    // scoped to this popup, not the document, as the menus of the map are closed and opened again
    const content = closePopup.element
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const setStartButton = content.querySelector<HTMLButtonElement>("#ep-set-start")!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const setStopButton = content.querySelector<HTMLButtonElement>("#ep-set-stop")!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const setTurnButton = content.querySelector<HTMLButtonElement>("#ep-set-turn")!
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const openOsmButton = content.querySelector<HTMLButtonElement>("#ep-open-osm")!

    setStartButton.onclick = () => {
        clearPopup()
        session.commit(endpointEntry("Set start", "start", session.startWay, way))
    }

    setStopButton.onclick = () => {
        clearPopup()
        session.commit(endpointEntry("Set end", "stop", session.stopWay, way))
    }

    setTurnButton.onclick = () => {
        clearPopup()
        session.commit(turnEntry(turns ? "Remove U-turn" : "Add U-turn", end.node, !turns, turns))
    }

    openOsmButton.onclick = () => inspect(way)
}

// The menu of a row of the ways list, which stands for one or more pieces of a way, in the order
// driven: the route can be made to start at the first of them or end at the last, and the way
// taken off it, unless it holds the start or the end.
export function wayRowMenu(pieces: WayPiece[]): { html: string; wire: (root: HTMLElement, close: () => void) => void } {
    const first = pieces[0]
    const last = pieces[pieces.length - 1]
    if (!first || !last) throw new Error("The menu of a way is asked for, but the way has no pieces")
    const locked = pieces.some((piece) => piece.id === session.startWay?.id || piece.id === session.stopWay?.id)

    return {
        html: menuHtml(
            "Way actions",
            `${menuItem({ id: "wr-set-start", icon: "resume", label: "Set as start of route", className: "is-start" })}
             ${menuItem({ id: "wr-set-stop", icon: "sports_score", label: "Set as end of route", className: "is-end" })}
             ${locked ? "" : menuItem({ id: "wr-remove", icon: "delete", label: "Remove way from route", className: "is-remove" })}`,
        ),
        wire: (root, close) => {
            setMenuHeading(root, `way ${baseWayId(first.id)}`)
            const pick = (id: string, run: () => void) => {
                const button = root.querySelector<HTMLButtonElement>(`#${id}`)
                if (button)
                    button.onclick = () => {
                        close()
                        run()
                    }
            }
            pick("wr-set-start", () => session.commit(endpointEntry("Set start", "start", session.startWay, first)))
            pick("wr-set-stop", () => session.commit(endpointEntry("Set end", "stop", session.stopWay, last)))
            pick("wr-remove", () => session.commit(waysEntry("Remove way", pieces, false)))
        },
    }
}

// Opens the way on OpenStreetMap: the whole way, of which this may be a piece.
function inspect(way: WayPiece): void {
    openInOpenStreetMap(`way/${baseWayId(way.id)}`)
    clearPopup()
}
