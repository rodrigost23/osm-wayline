// The undo and redo buttons and their keys. The changes themselves, and what
// can be undone, are in the session.
import { isAnyInView, moveToShow } from "./map.ts"
import { session } from "./session.ts"
import type { ResolvedEntry } from "./core/history.ts"
import { currentView, onViewShown } from "./views.ts"

// The bar over the map, at the top centre, shown while a relation is open (the edit view and the
// summary): the buttons to undo and redo, how many changes there are, and the button to
// discard them (which editView.ts takes care of).
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const bar = document.getElementById("changes-bar")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const undoBtn = bar.querySelector<HTMLButtonElement>(".btn-undo")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const redoBtn = bar.querySelector<HTMLButtonElement>(".btn-redo")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const discardBtn = bar.querySelector<HTMLButtonElement>(".btn-start-over")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const countElement = document.getElementById("changes-count")!

const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

// What a button says on hover, and to screen readers.
const describe = (button: HTMLElement, text: string): void => {
    button.title = text
    button.setAttribute("aria-label", text)
}

const updateButtons = () => {
    const { undoLabel, redoLabel } = session
    undoBtn.disabled = undoLabel === null
    describe(undoBtn, undoLabel === null ? "Nothing to undo" : `Undo: ${undoLabel} (${isMac ? "⌘Z" : "Ctrl+Z"})`)
    redoBtn.disabled = redoLabel === null
    describe(redoBtn, redoLabel === null ? "Nothing to redo" : `Redo: ${redoLabel} (${isMac ? "⇧⌘Z" : "Ctrl+Y"})`)
}

// "3 changes": what can be undone. A draft can come without its history, and is then "Edited".
const updateCount = () => {
    const { edited, undoCount } = session
    const text = !edited ? "No changes" : undoCount === 0 ? "Edited" : undoCount === 1 ? "1 change" : `${undoCount} changes`
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    countElement.querySelector(".changes-bar-text")!.textContent = text
    countElement.classList.toggle("changes-bar-count-edited", edited)
    discardBtn.disabled = !edited
}

const updateBar = () => {
    bar.classList.toggle("d-none", currentView() === "load")
    updateButtons()
    updateCount()
}

for (const event of (["history", "edit", "load", "clear"] as const)) session.on(event, updateBar)
onViewShown(updateBar)
updateBar()

// Moves the map to a change (as returned by the session) when none of it is in view.
const showChange = (changes: ResolvedEntry | null): void => {
    if (changes && changes.points.length > 0 && !isAnyInView(changes.points)) moveToShow(changes.points)
}

const undo = () => showChange(session.undo())
const redo = () => showChange(session.redo())

undoBtn.onclick = undo
redoBtn.onclick = redo

document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return
    // the summary takes changes too (stops and ways clicked on the map), so it
    // can undo them
    if (currentView() === "load" || document.querySelector(".modal.show")) return
    if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]")) return

    const key = e.key.toLowerCase()
    if (key === "z" && !e.shiftKey) undo()
    else if ((key === "z" && e.shiftKey) || (key === "y" && !e.shiftKey)) redo()
    else return

    e.preventDefault()
})
