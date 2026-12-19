// The line of the calculated route on the map, its start, its end and its
// turn-round points, and the menu on a way that sets them.
import { endpointEntry, turnEntry } from "./core/history.js"
import { endpointPositions, nearerEnd, nodeLatLng } from "./core/wayPieces.js"
import { baseWayId } from "./engine/elementId.js"
import { openInOpenStreetMap, openPopup } from "./map.js"
import { pinSource, showEndpoints, showRoute, showTurnPoints } from "./mapView.js"
import { session } from "./session.js"

let closePopup = null

// The route the line and the pins go by: the last one stays while a new one
// is being calculated, so that they do not flicker or jump back and forth
// with every change. A pin whose way was moved since does not go by it.
let shownRoute = null

const draw = () => {
    const { start, stop } = endpointPositions(session.startWay, session.stopWay, shownRoute)
    showEndpoints(start, stop)
}

session.on("route", ({ route, pending }) => {
    if (route) shownRoute = route
    else if (!pending) shownRoute = null
    else return
    showRoute(shownRoute?.latLngs ?? null)
    draw()
})

// A turn-round point is shown where its node is on a loaded way.
const drawTurnPoints = () => showTurnPoints(session.turnNodes.map((node) => nodeLatLng(session.ways, node)).filter(Boolean))

session.on("load", ({ endpointsMoved }) => {
    if (endpointsMoved) clearPopup()
    draw()
    drawTurnPoints()
})

session.on("clear", () => {
    clearPopup()
    draw()
    drawTurnPoints()
})

session.on("edit", ({ changes }) => {
    if (changes.turnNodes?.length > 0) {
        clearPopup()
        drawTurnPoints()
    }
    if (!changes.start && !changes.stop) return
    clearPopup()
    draw()
})

function clearPopup() {
    closePopup?.()
    closePopup = null
}

// latLng: where on the way the menu was asked for. The turn-round point it
// offers is at the end of the way that is nearer to there. A way that is not
// on the route can only be inspected, so that its tags can be checked without
// adding it first (https://github.com/Zaczero/osm-relatify/issues/59).
export function showContextMenu(latLng, way) {
    clearPopup()

    const inspectButton = `
        <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="ep-open-osm">
            <img class="mb-1" src="static/img/brands/openstreetmap.svg" width="24" height="24" alt="OpenStreetMap logo">
            <div>Inspect</div>
        </button>`

    if (!way.member) {
        closePopup = openPopup(latLng, `<div class="btn-group text-center">${inspectButton}</div>`, { className: "popup-sm" })
        document.getElementById("ep-open-osm").onclick = () => inspect(way)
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

    // The map's own copies of the pins, already loaded, so they show at once.
    closePopup = openPopup(
        latLng,
        `
            <div class="btn-group text-center">
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="ep-set-start">
                    <img class="mb-1" src="${pinSource("start")}" width="24" height="24" alt="">
                    <div>Set <b>START</b></div>
                </button>
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="ep-set-stop">
                    <img class="mb-1" src="${pinSource("finish")}" width="24" height="24" alt="">
                    <div>Set <b>END</b></div>
                </button>
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="ep-set-turn" title="${turnTitle}"${canTurn ? "" : " disabled"}>
                    <img class="mb-1" src="${pinSource("turn")}" width="24" height="24" alt="">
                    <div>${turns ? "Remove" : "Add"} <b>U-TURN</b></div>
                </button>
                ${inspectButton}
            </div>`,
        { className: "popup-sm" },
    )

    const setStartButton = document.getElementById("ep-set-start")
    const setStopButton = document.getElementById("ep-set-stop")
    const setTurnButton = document.getElementById("ep-set-turn")
    const openOsmButton = document.getElementById("ep-open-osm")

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

// Opens the way on OpenStreetMap: the whole way, of which this may be a piece.
function inspect(way) {
    openInOpenStreetMap(`way/${baseWayId(way.id)}`)
    clearPopup()
}
