// The tutorial: a dialog of five steps that says how the editor is used. It
// opens by itself once, for a visitor who has not been shown it (when exactly
// is in core/tutorial.ts), and the help item in the account chip's menu brings it back
// at any time. The steps are static in index.html.
import { Modal } from "bootstrap"
import { clampStep, markSeen, opensOnLoad, readSeen } from "./core/tutorial.ts"
import { iconSvg } from "./icons.ts"
import type { StartParams } from "./core/startParams.ts"
import { byId } from "./elements.ts"
import { offRoutePinSvg } from "./core/pins.ts"
import { VEHICLE_SYMBOLS } from "./pins.ts"

const modalElement = byId("tutorial-modal", HTMLElement)
const modal = Modal.getOrCreateInstance(modalElement)
const steps = [...modalElement.querySelectorAll<HTMLElement>(".tutorial-step")]
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const dotsElement = modalElement.querySelector(".tutorial-dots")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const indicator = modalElement.querySelector<HTMLElement>(".tutorial-indicator")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const backButton = modalElement.querySelector<HTMLButtonElement>(".tutorial-back")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const nextButton = modalElement.querySelector<HTMLButtonElement>(".tutorial-next")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const nextIcon = nextButton.querySelector(".icon")!

// the pin of a stop that is not on the route, as the map draws it
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
modalElement.querySelector(".tutorial-pin-off")!.innerHTML = offRoutePinSvg(VEHICLE_SYMBOLS.bus, false)

let current = 0
let openedOnLoad = false

// A dot for each step, between the arrows. The one of the step that is shown
// is marked, and a click on a dot goes to its step.
const dots = steps.map((_, index) => {
    const dot = document.createElement("button")
    dot.type = "button"
    dot.className = "tutorial-dot"
    dot.setAttribute("aria-label", `Step ${index + 1} of ${steps.length}`)
    dot.addEventListener("click", () => showStep(index))
    dotsElement.appendChild(dot)
    return dot
})

// Shows one step and hides the others, also from screen readers.
const showStep = (index: number): void => {
    current = clampStep(index, steps.length)
    for (const [i, step] of steps.entries()) step.hidden = i !== current
    for (const [i, dot] of dots.entries()) {
        if (i === current) dot.setAttribute("aria-current", "step")
        else dot.removeAttribute("aria-current")
    }

    // read out by screen readers, which do not see the dots change
    indicator.innerText = `Step ${current + 1} of ${steps.length}`

    // there is no step before the first; the focus must not go with the button
    const first = current === 0
    if (first && document.activeElement === backButton) nextButton.focus()
    backButton.disabled = first
    backButton.classList.toggle("invisible", first)

    // after the last step the forward button is a tick, which closes the dialog
    const last = current === steps.length - 1
    nextIcon.innerHTML = iconSvg(last ? "check" : "arrow_forward")
    nextButton.title = last ? "Done" : "Next"
    nextButton.setAttribute("aria-label", last ? "Done" : "Next step")
}

backButton.addEventListener("click", () => showStep(current - 1))

nextButton.addEventListener("click", () => {
    if (current === steps.length - 1) modal.hide()
    else showStep(current + 1)
})

// The arrow keys move between the steps.
modalElement.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return

    e.preventDefault()
    showStep(current + (e.key === "ArrowRight" ? 1 : -1))
})

// Every time it is shown it starts at the first step. That it was shown is
// saved at once, however it is closed after. When the browser will not keep
// that, the tutorial opens again on the next visit.
modalElement.addEventListener("show.bs.modal", () => {
    showStep(0)
    markSeen(localStorage)
})

// Closed after it opened by itself: the focus goes back to the relation ID
// field of the load view, as the page would have it (see loadView.ts).
modalElement.addEventListener("hidden.bs.modal", () => {
    if (!openedOnLoad) return
    openedOnLoad = false

    const loadView = byId("view-load", HTMLElement)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const relationIdInput = loadView.querySelector<HTMLInputElement>("input[name=relation-id]")!
    if (!loadView.classList.contains("d-none") && !relationIdInput.disabled) relationIdInput.focus()
})

// Opens the tutorial as the page loads, unless it should not (see opensOnLoad).
// start: from readStartParams.
export const showTutorialOnLoad = ({ start }: { start: StartParams | null | undefined }): void => {
    if (!opensOnLoad({ seen: readSeen(localStorage), start })) return
    openedOnLoad = true
    modal.show()
}
