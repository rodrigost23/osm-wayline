// Vite builds the site into dist/ (npm run build) and serves it while developing (npm run dev).
// index.html is the entry; src/main.ts is its only script, and the three workers are
// found from the new Worker(new URL(...)) calls that start them. public/ is copied as it is.
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
import { imageryFrom } from "./src/core/imagery.ts"
import type { ImageryIndex } from "./src/core/imagery.ts"

const root = dirname(fileURLToPath(import.meta.url))

// The list of aerial imagery, "virtual:imagery" in the page: the Editor Layer Index,
// downloaded when it is built (or first asked for, while developing), and cut down to
// what the map can show (see src/core/imagery.ts).
const IMAGERY_INDEX_URL = "https://osmlab.github.io/editor-layer-index/imagery.geojson"

const imageryList = {
    name: "imagery-list",
    resolveId: (id: string) => (id === "virtual:imagery" ? "\0virtual:imagery" : null),
    async load(id: string) {
        if (id !== "\0virtual:imagery") return null
        const response = await fetch(IMAGERY_INDEX_URL)
        if (!response.ok) throw new Error(`The imagery index could not be downloaded (HTTP ${response.status})`)
        // TODO: the file is taken to be as the index's schema says, not checked
        // TODO(ts-migration): cast to ImageryIndex, not checked
        return `export default ${JSON.stringify(imageryFrom((await response.json()) as ImageryIndex))}`
    },
}

// Local development convenience: private Overpass endpoints are put in front of
// the defaults in the served copy of src/config.ts. The file on disk is not
// changed, and nothing is added to a build. Sources, in order: OVERPASS_URL or
// OVERPASS_PRIMARY_URL, then .overpass-url in this folder; followed by
// OVERPASS_SECONDARY_URL, then .overpass-secondary-url. These URLs can be
// secret, so they are never logged.
const readTrimmed = (path: string) => {
    try {
        return readFileSync(path, "utf8").trim() || null
    } catch {
        return null
    }
}

const privateOverpassUrls = () =>
    [
        process.env["OVERPASS_URL"] || process.env["OVERPASS_PRIMARY_URL"] || readTrimmed(join(root, ".overpass-url")),
        process.env["OVERPASS_SECONDARY_URL"] || readTrimmed(join(root, ".overpass-secondary-url")),
    ].filter((url) => url && /^https?:\/\//.test(url))

const privateEndpoints = {
    name: "private-overpass-endpoints",
    apply: "serve",
    configureServer() {
        const count = privateOverpassUrls().length
        if (count > 0) console.log(`Using ${count} private Overpass endpoint(s) from local configuration`)
    },
    transform(code: string, id: string) {
        if (id !== join(root, "src/config.ts")) return null
        const urls = privateOverpassUrls()
        if (urls.length === 0) return null
        return `${code}\n// added by vite.config.ts\nconfig.defaultOverpassUrls.unshift(...${JSON.stringify(urls)})\n`
    },
}

// The licence texts, which the AGPL and the libraries ask to keep, are not imported by the page,
// so the build does not find them. The images are in public/, which Vite copies as it is.
const copiedFiles = {
    name: "copy-unreferenced-files",
    apply: "build",
    closeBundle() {
        const out = join(root, "dist")
        mkdirSync(join(out, "licenses"), { recursive: true })
        cpSync(join(root, "LICENSE"), join(out, "LICENSE"))
        // TODO(ts-migration): cast to [from: string, to: string][], not checked
        for (const [from, to] of [
            ["node_modules/maplibre-gl/LICENSE.txt", "licenses/maplibre-gl.txt"],
            ["node_modules/bootstrap/LICENSE", "licenses/bootstrap.txt"],
            ["node_modules/rbush/LICENSE", "licenses/rbush.txt"],
            ["node_modules/preact/LICENSE", "licenses/preact.txt"],
            ["node_modules/osm-auth/LICENSE.md", "licenses/osm-auth.txt"],
            ["node_modules/which-polygon/LICENSE.txt","licenses/which-polygon.txt"],
        // TODO(ts-migration): cast to [from: string, to: string][], not checked
        ] as [from: string, to: string][])
            if (existsSync(join(root, from))) cpSync(join(root, from), join(out, to))
    },
}

export default defineConfig({
    root,
    // relative, so the site works from any folder: GitHub Pages serves it from /osm-wayline/
    base: "./",
    plugins: [privateEndpoints, imageryList, copiedFiles],
    // the workers import each other's modules, which needs the module format
    worker: { format: "es" },
    // prepared when the server starts, so that the page does not reload when it first finds them
    optimizeDeps: { include: ["bootstrap", "maplibre-gl", "preact", "preact/jsx-runtime", "preact/jsx-dev-runtime", "rbush", "which-polygon"] },
    server: { host: "127.0.0.1", port: 8000, strictPort: false },
    preview: { host: "127.0.0.1", port: 8000 },
    build: {
        outDir: "dist",
        emptyOutDir: true,
        sourcemap: true,
    },
})
