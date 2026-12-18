const messageModalSelector = document.getElementById("message-modal")
const messageModal = new bootstrap.Modal(messageModalSelector, {})
const messageModalHeader = messageModalSelector.querySelector(".modal-header")
const messageModalTitle = messageModalSelector.querySelector(".modal-title")
const messageModalBody = messageModalSelector.querySelector(".modal-body")
const messageModalFooter = messageModalSelector.querySelector(".modal-footer")

// The symbol in front of the title, by colour.
const ICONS = { danger: "x", success: "checkmark", warning: "warning" }
// colours that white text cannot be read on
const LIGHT = new Set(["warning"])

// color: a Bootstrap colour name. title and body are HTML.
// actions: buttons under the message, as { label, className, onClick }, with
// className a Bootstrap button class. A button closes the message, and then
// calls onClick. Without any, the message only has its close button.
export const showMessage = (color, title, body, { actions = [] } = {}) => {
    for (const className of messageModalHeader.classList) {
        if (className.startsWith("bg-")) {
            messageModalHeader.classList.remove(className)
        }
    }

    messageModalHeader.classList.add(`bg-${color}`)
    messageModalHeader.classList.toggle("text-white", !LIGHT.has(color))
    messageModalHeader.classList.toggle("text-dark", LIGHT.has(color))
    const icon = ICONS[color] ? `<span class="ph ph-${ICONS[color]}" aria-hidden="true"></span> ` : ""
    messageModalTitle.innerHTML = icon + title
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

window.showMessage = showMessage
