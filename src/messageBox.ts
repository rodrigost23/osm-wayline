import { Modal } from "bootstrap"
import { byId, bySelector } from "./elements.ts"
import { iconSvg } from "./icons.ts"

const messageModalSelector = byId("message-modal", HTMLElement)
const messageModal = new Modal(messageModalSelector, {})
const messageModalHeader = bySelector(messageModalSelector, ".modal-header", HTMLElement)
const messageModalTitle = bySelector(messageModalSelector, ".modal-title", HTMLElement)
const messageModalBody = bySelector(messageModalSelector, ".modal-body", HTMLElement)
const messageModalFooter = bySelector(messageModalSelector, ".modal-footer", HTMLElement)

// The symbol in front of the title, by state (the same marks as the cards on the route).
const ICONS: Record<string, string | undefined> = { danger: "error", success: "check_circle", warning: "warning" }

// color: the state of the message, one of the names in ICONS or "info" (see the header's
// data-state in theme.css). title and body are HTML.
// actions: buttons under the message, as { label, className, onClick }, with
// className a Bootstrap button class. A button closes the message, and then
// calls onClick. Without any, the message only has its close button.
export type MessageColor = "danger" | "success" | "warning" | "info"
export type MessageAction = { label: string; className: string; onClick: () => void }

export const showMessage = (color: MessageColor, title: string, body: string, { actions = [] }: { actions?: MessageAction[] } = {}): void => {
    messageModalHeader.dataset["state"] = color
    const icon = ICONS[color] ? `<span class="icon modal-state" aria-hidden="true">${iconSvg(ICONS[color] ?? "")}</span>` : ""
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
