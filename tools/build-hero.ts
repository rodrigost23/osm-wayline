// Draws public/img/hero.png, the picture at the top of the README and in the
// preview of a link to the site (the og: tags of index.html): the name, the
// tagline and the route types, beside the logo.
//
//   node tools/build-hero.ts [output path]
//   node tools/build-hero.ts --sticker <output path, .png>
//
// With --sticker it draws only the logo, on a transparent background with a
// white border to cut along: a PNG of 2220 x 2220, and beside it the same as
// an .svg, which holds no text and no effects, for printers that take vectors.
//
// The picture is an SVG, written below, that headless Chrome or Edge turns into
// a PNG of 1920 x 960 (index.html gives the size too). The corners are square
// and nothing is see-through, as apps fill what is with a colour of their own.
// Some cut a preview to 1.91:1, so keep what matters off the left and right
// edges.
//
// The text is in the computer's own font (see STYLE), so it differs from one
// system to another: only commit the picture when the drawing was changed.
//
// To change it:
// - Another route type: add it to VEHICLES, with the Material Symbol on its
//   pin. The row has to end before the logo.
// - The words: NAME and TAGLINE, with their font-sizes in STYLE.
// - The logo: public/img/favicon/icon.svg.
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { routePinSvg, vehicleSymbols } from "../src/core/pins.ts"
import { findBrowser } from "./browser.ts"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const STICKER = process.argv.includes("--sticker")
const outPath = process.argv.slice(2).find((arg) => !arg.startsWith("--"))
if (STICKER && extname(outPath ?? "") !== ".png") {
    console.error("usage: node tools/build-hero.ts --sticker <output path, .png>")
    process.exit(2)
}
const OUT = resolve(outPath ?? join(ROOT, "public/img/hero.png"))

const WIDTH = 1280
const HEIGHT = 640
const SCALE = 1.5 // pixels of the PNG to one of the drawing
const LOGO_SIZE = 340

// the neutral of a route's number when the route has no colour (--wl-on-surface-variant)
const SLATE = "#475569"

const NAME = "Wayline"
const TAGLINE = "A public transport editor for OpenStreetMap"
// a Material Symbol, as the pins of the page have it
const symbol = (name: string) => readFileSync(join(ROOT, `node_modules/@material-symbols/svg-500/outlined/${name}.svg`), "utf8")
const SYMBOLS = vehicleSymbols({
    bus: symbol("directions_bus"),
    tram: symbol("tram"),
    subway: symbol("directions_subway"),
    train: symbol("directions_railway"),
})
const VEHICLES: [symbol: string, label: string][] = [
    [SYMBOLS.bus, "Bus"],
    [SYMBOLS.trolleybus, "Trolleybus"],
    [SYMBOLS.tram, "Tram"],
    [SYMBOLS.subway, "Subway"],
    [SYMBOLS.train, "Train"],
]

const STYLE = `
  text { font-family: "Segoe UI", system-ui, sans-serif; }
  .name { font-size: 120px; font-weight: 800; letter-spacing: -1px; fill: #0f172a; }
  .tagline { font-size: 34px; fill: ${SLATE}; }
  foreignObject, .vehicles svg { overflow: visible; }
  .vehicles { display: flex; gap: 18px; height: 60px; align-items: center;
    font: 600 23px "Segoe UI", system-ui, sans-serif; color: ${SLATE}; white-space: nowrap; }
  .vehicles div { display: flex; align-items: center; gap: 8px; }`

// the shapes of an SVG, and the width of its square view box
const artOf = (source: string, what: string) => {
    const size = source.match(/viewBox="0 0 (?<size>\d+)/)?.groups?.["size"]
    if (size === undefined) throw new Error(`${what} has no viewBox of the form "0 0 <size> ..."`)
    return {
        size: Number(size),
        shapes: source.replace(/<!--[\s\S]*?-->/g, "").replace(/^[\s\S]*?<svg[^>]*>/, "").replace("</svg>", ""),
    }
}

const logo = artOf(readFileSync(join(ROOT, "public/img/favicon/icon.svg"), "utf8"), "the logo")

const drawVehicle = ([vehicle, label]: [string, string]) => {
    const pin = artOf(routePinSvg(vehicle, SLATE, "#fff"), `the pin of ${label}`)
    return `<div><svg width="38" height="38" viewBox="0 0 ${pin.size} ${pin.size}"><g filter="url(#pin-shadow)">${pin.shapes}</g></svg>${label}</div>`
}

const drawHero = () => `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
<defs>
  <filter id="pin-shadow" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="1" stdDeviation="1" flood-opacity=".35"/></filter>
</defs>
<style>${STYLE}</style>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="#f8fafc"/>
  <text x="76" y="270" class="name">${NAME}</text>
  <text x="82" y="344" class="tagline">${TAGLINE}</text>
  <foreignObject x="82" y="404" width="740" height="60"><div xmlns="http://www.w3.org/1999/xhtml" class="vehicles">${VEHICLES.map(drawVehicle).join("")}</div></foreignObject>
  <g transform="translate(860 ${(HEIGHT - LOGO_SIZE) / 2}) scale(${LOGO_SIZE / logo.size})">${logo.shapes}</g>
</svg>`

// the logo with 2 of white round it and 1 transparent round that, in its own units
const drawSticker = () => `<svg xmlns="http://www.w3.org/2000/svg" width="740" height="740" viewBox="-3 -3 ${logo.size + 6} ${logo.size + 6}">
<rect x="-2" y="-2" width="${logo.size + 4}" height="${logo.size + 4}" rx="9" fill="#fff"/>${logo.shapes}
</svg>`

const { svg, width, height, scale } = STICKER
    ? { svg: drawSticker(), width: 740, height: 740, scale: 3 }
    : { svg: drawHero(), width: WIDTH, height: HEIGHT, scale: SCALE }

const work = mkdtempSync(join(tmpdir(), "wayline-hero-"))
const page = join(work, "hero.html")
const picture = join(work, "hero.png")
try {
    writeFileSync(page, `<!DOCTYPE html><meta charset="utf-8"><style>html, body { margin: 0; background: transparent } body > svg { display: block }</style>${svg}`)
    const result = spawnSync(
        findBrowser(),
        [
            "--headless=new",
            `--user-data-dir=${join(work, "profile")}`,
            "--no-first-run",
            "--hide-scrollbars",
            // a hero with nothing see-through, a sticker with nothing behind it
            ...(STICKER ? ["--default-background-color=00000000"] : []),
            `--force-device-scale-factor=${scale}`,
            `--window-size=${width},${height}`,
            `--screenshot=${picture}`,
            pathToFileURL(page).href,
        ],
        { encoding: "utf8", timeout: 60000 },
    )
    if (!statSync(picture, { throwIfNoEntry: false })) throw new Error(`the browser made no picture\n${result.stderr ?? result.error}`)
    writeFileSync(OUT, readFileSync(picture))
    const written = [OUT]
    if (STICKER) {
        const vector = `${OUT.slice(0, -".png".length)}.svg`
        writeFileSync(vector, svg)
        written.push(vector)
    }
    for (const path of written) console.log(`wrote ${path} (${Math.round(statSync(path).size / 1024)} kB)`)
} finally {
    try {
        rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch {}
}
