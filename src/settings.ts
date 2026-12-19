import { Modal } from "bootstrap"
import { config } from "./config.ts"
import { call } from "./engineClient.ts"
import { KEY_PREFIX } from "./core/storageKeys.ts"

const STORAGE_KEY = `${KEY_PREFIX}overpassUrls`
const SOURCE_STORAGE_KEY = `${KEY_PREFIX}downloadSource`
const POSTPASS_STORAGE_KEY = `${KEY_PREFIX}postpassUrl`

const parseUrls = (text: string): string[] =>
    text
        .split(/\s+/)
        .filter((url: string) => url.length > 0)

const getCustomOverpassUrls = () => parseUrls(localStorage.getItem(STORAGE_KEY) ?? "")

const getOverpassUrls = (): string[] => {
    const custom = getCustomOverpassUrls()
    return custom.length > 0 ? custom : config.defaultOverpassUrls
}

const validate = (urls: string[]): string | null => {
    for (const url of urls) {
        let parsed: URL
        try {
            parsed = new URL(url)
        } catch {
            return `Not a valid URL: ${url}`
        }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return `URL must start with https:// or http://: ${url}`
        const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
        if (window.location.protocol === "https:" && parsed.protocol === "http:" && !isLocal)
            return `This page is served over https, so the browser will block ${parsed.protocol}// endpoints. Use an https:// URL.`
    }
    return null
}

// Overpass servers normally expose the query endpoint at .../api/interpreter.
// Some are set up differently, so this is a warning and does not block saving.
const unusualUrls = (urls: string[]): string[] =>
    urls.filter((url: string) => {
        try {
            return !new URL(url).pathname.endsWith("/api/interpreter")
        } catch {
            return false // reported by validate() on save
        }
    })

// Where map data is downloaded from: "postpass" (the default) or "overpass".
// The choice is stored either way, so that it stays if the default changes.
const getDownloadSource = (): "postpass" | "overpass" => (localStorage.getItem(SOURCE_STORAGE_KEY) === "overpass" ? "overpass" : "postpass")

const getCustomPostpassUrl = (): string => (localStorage.getItem(POSTPASS_STORAGE_KEY) ?? "").trim()

const getPostpassUrl = (): string => getCustomPostpassUrl() || config.defaultPostpassUrl

// Sends the current settings to the engine.
export const applySettings = (): Promise<unknown> =>
    call("configure", {
        overpassUrls: getOverpassUrls(),
        usePostpass: getDownloadSource() === "postpass",
        postpassUrl: getPostpassUrl(),
        website: window.location.origin + window.location.pathname,
    })

// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const modalElement = document.getElementById("settings-modal") as HTMLElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const form = document.getElementById("settings-form") as HTMLFormElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const textarea = form.querySelector("textarea[name=overpass-urls]") as HTMLTextAreaElement
// the cards: their text is in .warning-message
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const errorElement = form.querySelector(".settings-error") as HTMLElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const errorText = errorElement.querySelector(".warning-message") as HTMLElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const warningElement = form.querySelector(".settings-warning") as HTMLElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const warningText = warningElement.querySelector(".warning-message") as HTMLElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const sourceSelect = form.querySelector("select[name=download-source]") as HTMLSelectElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const postpassInput = form.querySelector("input[name=postpass-url]") as HTMLInputElement
const sourceSections = form.querySelectorAll<HTMLElement>(".settings-source")

// Only the endpoints of the selected source are shown.
const updateSource = (): void => {
    for (const section of sourceSections) section.classList.toggle("d-none", section.dataset["source"] !== sourceSelect.value)
    updateWarning()
}

const updateWarning = (): void => {
    const postpass = sourceSelect.value === "postpass"
    const unusual = unusualUrls(postpass ? parseUrls(postpassInput.value) : parseUrls(textarea.value))
    warningText.innerText =
        unusual.length > 0
            ? `${postpass ? "Postpass" : "Overpass"} endpoints normally end with /api/interpreter. Check that this is the full address:\n${unusual.join("\n")}`
            : ""
    warningElement.classList.toggle("d-none", unusual.length === 0)
}

sourceSelect.addEventListener("change", updateSource)
textarea.addEventListener("input", updateWarning)
postpassInput.addEventListener("input", updateWarning)

modalElement.addEventListener("show.bs.modal", () => {
    sourceSelect.value = getDownloadSource()
    textarea.value = getCustomOverpassUrls().join("\n")
    postpassInput.value = getCustomPostpassUrl()
    postpassInput.placeholder = config.defaultPostpassUrl
    errorElement.classList.add("d-none")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    form.querySelector<HTMLElement>("[data-default=overpass]")!.innerText = config.defaultOverpassUrls.join("\n")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    form.querySelector<HTMLElement>("[data-default=postpass]")!.innerText = config.defaultPostpassUrl
    updateSource()
})

form.addEventListener("submit", async (e) => {
    e.preventDefault()

    const urls = parseUrls(textarea.value)
    const postpassUrls = parseUrls(postpassInput.value)
    const problem =
        validate(urls) ?? validate(postpassUrls) ?? (postpassUrls.length > 1 ? "Enter a single Postpass endpoint." : null)
    if (problem) {
        errorText.innerText = problem
        errorElement.classList.remove("d-none")
        return
    }

    if (urls.length > 0) localStorage.setItem(STORAGE_KEY, urls.join("\n"))
    else localStorage.removeItem(STORAGE_KEY)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (postpassUrls.length > 0) localStorage.setItem(POSTPASS_STORAGE_KEY, postpassUrls[0]!)
    else localStorage.removeItem(POSTPASS_STORAGE_KEY)

    localStorage.setItem(SOURCE_STORAGE_KEY, sourceSelect.value === "overpass" ? "overpass" : "postpass")

    try {
        await applySettings()
        const modal = Modal.getInstance(modalElement)
        if (modal === null) throw new Error("the settings dialog has no modal to hide")
        modal.hide()
    } catch (error) {
        // TODO(ts-migration): the thrown value is assumed to have this shape, not checked
        errorText.innerText = (error as { detail?: string }).detail ?? String(error)
        errorElement.classList.remove("d-none")
    }
})
