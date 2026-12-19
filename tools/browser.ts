// Chrome or Edge on this computer, for the tools that make pictures and the
// browser smoke test.
// BROWSER_PATH names another one.
import { existsSync } from "node:fs"

export const findBrowser = () => {
    const path = [
        process.env["BROWSER_PATH"],
        "C:/Program Files/Google/Chrome/Application/chrome.exe",
        "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ].find((path) => path && existsSync(path))

    if (!path) {
        console.error("No Chrome or Edge found; set BROWSER_PATH")
        process.exit(2)
    }
    return path
}
