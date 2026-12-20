import { Modal } from "bootstrap"
import { byId } from "./elements.ts"
import { iconSvg } from "./icons.ts"

// A question the user has to answer before anything else: the page behind it is blocked, and it
// does not close on a click outside it nor on Escape. It replaces the browser's confirm().
const modalElement = byId("confirm-modal", HTMLElement)
const modal = new Modal(modalElement)
const titleElement = byId("confirm-modal-title", HTMLElement)
const bodyElement = byId("confirm-modal-body", HTMLElement)
const cancelButton = byId("confirm-modal-cancel", HTMLElement)
const confirmButton = byId("confirm-modal-confirm", HTMLElement)

// the red mark of the design's destructive questions
const ICON = `<span class="icon modal-state" aria-hidden="true">${iconSvg("error")}</span>`

// title and body are HTML. confirmLabel: what the button that goes ahead says (the action, not
// "OK"). className: its Bootstrap button class. -> whether the user went ahead.
export const confirmDialog = ({
    title,
    body,
    confirmLabel,
    cancelLabel = "Cancel",
    className = "btn-danger",
}: {
    title: string
    body: string
    confirmLabel: string
    cancelLabel?: string
    className?: string
}): Promise<boolean> =>
    new Promise((resolve) => {
        titleElement.innerHTML = ICON + `<span class="modal-title-text">${title}</span>`
        bodyElement.innerHTML = body
        cancelButton.textContent = cancelLabel
        confirmButton.textContent = confirmLabel
        confirmButton.className = `btn ${className}`

        let answer = false
        cancelButton.onclick = () => modal.hide()
        confirmButton.onclick = () => {
            answer = true
            modal.hide()
        }
        // answered once it is gone, so that what follows can show another message
        modalElement.addEventListener("hidden.bs.modal", () => resolve(answer), { once: true })
        // the safe choice has the focus
        modalElement.addEventListener("shown.bs.modal", () => cancelButton.focus(), { once: true })
        modal.show()
    })
