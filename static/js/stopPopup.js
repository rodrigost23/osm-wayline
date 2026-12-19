// The popup of a stop on the map: whether passengers get on, get off or both
// there, for a stop on the route, and a button that opens the stop on
// OpenStreetMap.
import { typedId } from "./engine/stops.js"
import { openInOpenStreetMap, openPopup } from "./map.js"

let closePopup = null
let entryExitShown = null // the entryExit of the popup that is open, as given

// The choices of entry and exit at a stop (see ENTRY_EXIT_CHOICES), as the popup shows them.
const CHOICE_TEXT = { entry_and_exit: "Entry and exit", entry_only: "Entry only", exit_only: "Exit only" }

export function clearBusStopsPopup() {
    closePopup?.()
    closePopup = null
    entryExitShown = null
}

// Marks the choice in effect in the open popup again (or none, for null),
// as when the route was calculated anew.
export function markEntryExit(choice) {
    if (!entryExitShown) return
    entryExitShown.choice = choice
    for (const button of document.querySelectorAll("button[data-choice]")) {
        const active = button.dataset.choice === choice
        button.classList.toggle("active", active)
        button.setAttribute("aria-pressed", String(active))
    }
}

// entryExit: for a stop on the route, { choice, choose(choice) }: the choice
// in effect (or null when it is not known yet), and what to do when the user
// picks one. null for other stops, which get no choices.
export function showContextMenu(latLng, stop, entryExit = null) {
    clearBusStopsPopup()
    entryExitShown = entryExit

    // Each button in a box of its own: the popup's button style draws a
    // line between buttons side by side, which these are not.
    const choices = entryExit
        ? `
            <div class="d-grid gap-1 p-2 pb-1" role="group" aria-label="Passengers at this stop">
                ${Object.entries(CHOICE_TEXT)
                    .map(([choice, text]) => {
                        const active = choice === entryExit.choice
                        return `<div class="d-grid"><button class="btn btn-sm btn-outline-primary${active ? " active" : ""}" data-choice="${choice}" aria-pressed="${active}">${text}</button></div>`
                    })
                    .join("")}
            </div>`
        : ""

    closePopup = openPopup(
        latLng,
        `${choices}
            <div class="btn-group text-center d-flex justify-content-center">
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center flex-grow-0" id="bs-open-osm">
                    <img class="mb-1" src="static/img/brands/openstreetmap.svg" width="24" height="24" alt="OpenStreetMap logo">
                    <div>Inspect</div>
                </button>
            </div>`,
        { className: "popup-sm" },
    )

    const openOsmButton = document.getElementById("bs-open-osm")

    openOsmButton.onclick = () => {
        openInOpenStreetMap(typedId(stop))
        clearBusStopsPopup()
    }

    // picking the choice in effect changes nothing
    for (const button of document.querySelectorAll("button[data-choice]")) {
        button.onclick = () => {
            const choice = button.dataset.choice
            const changed = choice !== entryExit.choice
            clearBusStopsPopup()
            if (changed) entryExit.choose(choice)
        }
    }
}

export const entryExitText = (choice) => CHOICE_TEXT[choice]
