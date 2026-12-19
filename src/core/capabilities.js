// What the browser must offer for the page to work at all, and what to tell
// the user when it does not. No DOM of its own: the checks are handed the
// window, so that they also run under Node (see preflight.js for the page).

// The map (MapLibre GL JS) draws with WebGL 2. A browser may lack it, or have
// it turned off (hardware acceleration off, a blocklisted graphics driver).
export const hasWebGl2 = (win) => {
    try {
        return Boolean(win.document.createElement("canvas").getContext("webgl2"))
    } catch {
        return false
    }
}

// The sign-in, the settings and unsaved changes are kept in site storage.
// Where the user blocks it, some browsers throw on any use of it, even
// naming window.localStorage. Reading is checked, not writing: a storage that
// is full can still be read, and writes are guarded where they are made.
export const hasStorage = (win) => {
    try {
        win.localStorage.getItem("")
        win.sessionStorage.getItem("")
        return true
    } catch {
        return false
    }
}

// The capabilities that are missing, as keys of PROBLEMS, in that order.
export const missingCapabilities = (win) => [!hasWebGl2(win) && "webgl2", !hasStorage(win) && "storage"].filter(Boolean)

// What each missing capability means for the user, and what they can do
// about it. HTML.
export const PROBLEMS = {
    webgl2: {
        title: "Your browser cannot draw the map",
        body:
            "The map needs WebGL 2, which this browser does not have or has turned off. " +
            "Use a recent version of Firefox, Chrome, Edge or Safari, and check that hardware acceleration " +
            "(it may be called graphics acceleration) is turned on in the browser's settings.",
    },
    storage: {
        title: "Your browser blocks this site from storing data",
        body:
            "This page keeps your sign-in, your settings and your unsaved changes in the browser, " +
            "and cannot work while that is blocked. Allow cookies and site data for this site in the browser's settings, " +
            "then reload the page.",
    },
}
