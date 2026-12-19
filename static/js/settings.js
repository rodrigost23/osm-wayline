import { config } from "../../config.js"
import { call } from "./api.js"
import { KEY_PREFIX } from "./core/storageKeys.js"

const STORAGE_KEY = `${KEY_PREFIX}overpassUrls`
const SOURCE_STORAGE_KEY = `${KEY_PREFIX}downloadSource`
const POSTPASS_STORAGE_KEY = `${KEY_PREFIX}postpassUrl`

const parseUrls = (text) =>
    text
        .split(/\s+/)
        .map((url) => url.trim())
        .filter((url) => url.length > 0)

export const getCustomOverpassUrls = () => {
    try {
        return parseUrls(localStorage.getItem(STORAGE_KEY) ?? "")
    } catch {
        return []
    }
}

export const getOverpassUrls = () => {
    const custom = getCustomOverpassUrls()
    return custom.length > 0 ? custom : config.defaultOverpassUrls
}

const validate = (urls) => {
    for (const url of urls) {
        let parsed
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
const unusualUrls = (urls) =>
    urls.filter((url) => {
        try {
            return !new URL(url).pathname.endsWith("/api/interpreter")
        } catch {
            return false // reported by validate() on save
        }
    })

// Where map data is downloaded from: "postpass" (the default) or "overpass".
// The choice is stored either way, so that it stays if the default changes.
export const getDownloadSource = () => {
    try {
        return localStorage.getItem(SOURCE_STORAGE_KEY) === "overpass" ? "overpass" : "postpass"
    } catch {
        return "postpass"
    }
}

export const getCustomPostpassUrl = () => {
    try {
        return (localStorage.getItem(POSTPASS_STORAGE_KEY) ?? "").trim()
    } catch {
        return ""
    }
}

export const getPostpassUrl = () => getCustomPostpassUrl() || config.defaultPostpassUrl

// Sends the current settings to the engine.
export const applySettings = () =>
    call("configure", {
        overpassUrls: getOverpassUrls(),
        usePostpass: getDownloadSource() === "postpass",
        postpassUrl: getPostpassUrl(),
        website: window.location.origin + window.location.pathname,
    })

const modalElement = document.getElementById("settings-modal")
const form = document.getElementById("settings-form")
const textarea = form.querySelector("textarea[name=overpass-urls]")
const errorElement = form.querySelector(".settings-error")
const warningElement = form.querySelector(".settings-warning")
const sourceSelect = form.querySelector("select[name=download-source]")
const postpassInput = form.querySelector("input[name=postpass-url]")
const sourceSections = form.querySelectorAll(".settings-source")

// Only the endpoints of the selected source are shown.
const updateSource = () => {
    for (const section of sourceSections) section.classList.toggle("d-none", section.dataset.source !== sourceSelect.value)
    updateWarning()
}

const updateWarning = () => {
    const postpass = sourceSelect.value === "postpass"
    const unusual = unusualUrls(postpass ? parseUrls(postpassInput.value) : parseUrls(textarea.value))
    warningElement.innerText =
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
    form.querySelector("[data-default=overpass]").innerText = config.defaultOverpassUrls.join("\n")
    form.querySelector("[data-default=postpass]").innerText = config.defaultPostpassUrl
    updateSource()
})

form.addEventListener("submit", async (e) => {
    e.preventDefault()

    const urls = parseUrls(textarea.value)
    const postpassUrls = parseUrls(postpassInput.value)
    const problem =
        validate(urls) ?? validate(postpassUrls) ?? (postpassUrls.length > 1 ? "Enter a single Postpass endpoint." : null)
    if (problem) {
        errorElement.innerText = problem
        errorElement.classList.remove("d-none")
        return
    }

    if (urls.length > 0) localStorage.setItem(STORAGE_KEY, urls.join("\n"))
    else localStorage.removeItem(STORAGE_KEY)

    if (postpassUrls.length > 0) localStorage.setItem(POSTPASS_STORAGE_KEY, postpassUrls[0])
    else localStorage.removeItem(POSTPASS_STORAGE_KEY)

    localStorage.setItem(SOURCE_STORAGE_KEY, sourceSelect.value === "overpass" ? "overpass" : "postpass")

    try {
        await applySettings()
        bootstrap.Modal.getInstance(modalElement).hide()
    } catch (error) {
        errorElement.innerText = error.detail ?? String(error)
        errorElement.classList.remove("d-none")
    }
})
