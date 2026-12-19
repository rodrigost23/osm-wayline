// Vite builds the site into dist/ (npm run build) and serves it while developing (npm run dev).
// index.html is the entry; static/js/app.js is its only script, and the three workers are
// found from the new Worker(new URL(...)) calls that start them.
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

const root = dirname(fileURLToPath(import.meta.url))

// Local development convenience: private Overpass endpoints are put in front of
// the defaults in the served copy of config.js. The file on disk is not
// changed, and nothing is added to a build. Sources, in order: OVERPASS_URL or
// OVERPASS_PRIMARY_URL, then .overpass-url in this folder; followed by
// OVERPASS_SECONDARY_URL, then .overpass-secondary-url. These URLs can be
// secret, so they are never logged.
const readTrimmed = (path) => {
    try {
        return readFileSync(path, "utf8").trim() || null
    } catch {
        return null
    }
}

const privateOverpassUrls = () =>
    [
        process.env.OVERPASS_URL || process.env.OVERPASS_PRIMARY_URL || readTrimmed(join(root, ".overpass-url")),
        process.env.OVERPASS_SECONDARY_URL || readTrimmed(join(root, ".overpass-secondary-url")),
    ].filter((url) => url && /^https?:\/\//.test(url))

const privateEndpoints = {
    name: "private-overpass-endpoints",
    apply: "serve",
    configureServer() {
        const count = privateOverpassUrls().length
        if (count > 0) console.log(`Using ${count} private Overpass endpoint(s) from local configuration`)
    },
    transform(code, id) {
        if (id !== join(root, "config.js")) return null
        const urls = privateOverpassUrls()
        if (urls.length === 0) return null
        return `${code}\n// added by vite.config.js\nconfig.defaultOverpassUrls.unshift(...${JSON.stringify(urls)})\n`
    },
}

// What the page names by a string and not an import is not found by the build: the map pins and
// icons (static/img/..., see mapView.js), and the licence texts, which the AGPL and the libraries ask to keep.
const copiedFiles = {
    name: "copy-unreferenced-files",
    apply: "build",
    closeBundle() {
        const out = join(root, "dist")
        cpSync(join(root, "static/img"), join(out, "static/img"), { recursive: true })
        mkdirSync(join(out, "licenses"), { recursive: true })
        cpSync(join(root, "LICENSE"), join(out, "LICENSE"))
        for (const [from, to] of [
            ["node_modules/maplibre-gl/LICENSE.txt", "licenses/maplibre-gl.txt"],
            ["node_modules/bootstrap/LICENSE", "licenses/bootstrap.txt"],
            ["node_modules/rbush/LICENSE", "licenses/rbush.txt"],
        ])
            if (existsSync(join(root, from))) cpSync(join(root, from), join(out, to))
    },
}

export default defineConfig({
    root,
    // relative, so the site works from any folder: GitHub Pages serves it from /humPTy-osm/
    base: "./",
    publicDir: false,
    plugins: [privateEndpoints, copiedFiles],
    // the workers import each other's modules, which needs the module format
    worker: { format: "es" },
    // prepared when the server starts, so that the page does not reload when it first finds them
    optimizeDeps: { include: ["bootstrap", "maplibre-gl", "rbush"] },
    server: { host: "127.0.0.1", port: 8000, strictPort: false },
    preview: { host: "127.0.0.1", port: 8000 },
    build: {
        outDir: "dist",
        emptyOutDir: true,
        sourcemap: true,
    },
})
