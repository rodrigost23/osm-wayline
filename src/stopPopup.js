// The popup of a stop on the map: whether passengers get on, get off or both
// there, for a stop on the route, and a button that opens the stop on
// OpenStreetMap.
import { typedId } from "./engine/stops.ts"
import { menuDivider, menuHtml, menuItem, setMenuHeading } from "./mapMenu.js"
import { openInOpenStreetMap, openPopup } from "./map.js"

let closePopup = null
let entryExitShown = null // the entryExit of the popup that is open, as given

// The choices of entry and exit at a stop (see ENTRY_EXIT_CHOICES), as the popup shows them.
const CHOICE_TEXT = { entry_and_exit: "Board & exit", entry_only: "Board only (entry_only)", exit_only: "Exit only (exit_only)" }

// the mark after the choice in effect
const CHECK_HTML = '<span class="material-symbols-outlined map-menu-check" aria-hidden="true">check</span>'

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
        button.classList.toggle("is-active", active)
        button.setAttribute("aria-checked", String(active))
        // the check after the label, as showContextMenu draws it
        const check = button.querySelector(".map-menu-check")
        if (active && !check) button.insertAdjacentHTML("beforeend", CHECK_HTML)
        else if (!active) check?.remove()
    }
}

// entryExit: for a stop on the route, { choice, choose(choice) }: the choice
// in effect (or null when it is not known yet), and what to do when the user
// picks one. null for other stops, which get no choices.
export function showContextMenu(latLng, stop, entryExit = null, position = null) {
    clearBusStopsPopup()
    entryExitShown = entryExit

    // the passengers' choices, as radio items: the one in effect is checked, and picking it again changes nothing
    const choices = entryExit
        ? Object.entries(CHOICE_TEXT)
              .map(([choice, text]) => {
                  const active = choice === entryExit.choice
                  return menuItem({
                      role: "menuitemradio",
                      label: text,
                      className: active ? "is-active active" : "",
                      trailing: active ? CHECK_HTML : "",
                      attrs: `data-choice="${choice}" aria-checked="${active}"`,
                  })
              })
              .join("") + menuDivider
        : ""

    closePopup = openPopup(
        latLng,
        menuHtml(
            "Stop actions",
            `${choices}${menuItem({ id: "bs-open-osm", icon: "open_in_new", label: "Inspect in OpenStreetMap" })}`,
        ),
        { className: "popup-menu" },
    )
    // the position on the route, when it is on one, and the name, as the design's "05 · Denfert-Rochereau"
    const heading = [position ? String(position).padStart(2, "0") : "", stop.name || typedId(stop)].filter(Boolean).join(" · ")
    setMenuHeading(closePopup.element, heading)

    const content = closePopup.element
    const openOsmButton = content.querySelector("#bs-open-osm")

    openOsmButton.onclick = () => {
        openInOpenStreetMap(typedId(stop))
        clearBusStopsPopup()
    }

    // picking the choice in effect changes nothing
    for (const button of content.querySelectorAll("button[data-choice]")) {
        button.onclick = () => {
            const choice = button.dataset.choice
            const changed = choice !== entryExit.choice
            clearBusStopsPopup()
            if (changed) entryExit.choose(choice)
        }
    }
}

export const entryExitText = (choice) => CHOICE_TEXT[choice]
