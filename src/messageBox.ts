// @ts-expect-error TODO(ts-migration): bootstrap ships no type declarations and @types/bootstrap is not installed
import { Modal } from "bootstrap"

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const messageModalSelector = document.getElementById("message-modal")!
const messageModal = new Modal(messageModalSelector, {})
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const messageModalHeader = messageModalSelector.querySelector<HTMLElement>(".modal-header")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const messageModalTitle = messageModalSelector.querySelector<HTMLElement>(".modal-title")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const messageModalBody = messageModalSelector.querySelector<HTMLElement>(".modal-body")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const messageModalFooter = messageModalSelector.querySelector<HTMLElement>(".modal-footer")!

// The symbol in front of the title, by state (the same marks as the cards on the route).
const ICONS: Record<string, string | undefined> = { danger: "error_outline", success: "check_circle", warning: "warning" }

// color: the state of the message, one of the names in ICONS or "info" (see the header's
// data-state in theme.css). title and body are HTML.
// actions: buttons under the message, as { label, className, onClick }, with
// className a Bootstrap button class. A button closes the message, and then
// calls onClick. Without any, the message only has its close button.
export type MessageColor = "danger" | "success" | "warning" | "info"
export type MessageAction = { label: string; className: string; onClick: () => void }

export const showMessage = (color: MessageColor, title: string, body: string, { actions = [] }: { actions?: MessageAction[] } = {}): void => {
    messageModalHeader.dataset["state"] = color
    const icon = ICONS[color] ? `<span class="icon modal-state" aria-hidden="true">${ICONS[color]}</span>` : ""
    messageModalTitle.innerHTML = icon + `<span class="modal-title-text">${title}</span>`
    messageModalBody.innerHTML = body

    messageModalFooter.replaceChildren()
    messageModalFooter.classList.toggle("d-none", actions.length === 0)
    for (const { label, className, onClick } of actions) {
        const button = document.createElement("button")
        button.type = "button"
        button.className = `btn ${className}`
        button.innerText = label
        button.onclick = () => {
            // once it is gone, so that onClick can show another message
            messageModalSelector.addEventListener("hidden.bs.modal", onClick, { once: true })
            messageModal.hide()
        }
        messageModalFooter.appendChild(button)
    }

    messageModal.show()
}
