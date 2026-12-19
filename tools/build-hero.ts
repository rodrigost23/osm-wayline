// Draws public/img/hero.png, the picture at the top of the README and in the
// preview of a link to the site (the og: tags of index.html): the egg of the
// logo on a brick wall, with a street map for a shell and a route that stitches
// its crack.
//
//   node tools/build-hero.ts [output path]
//   node tools/build-hero.ts --sticker <output path, .png>
//
// With --sticker it draws only the egg, upright on a transparent background with
// a white border to cut along: a PNG of 2220 x 2940, and beside it the same as
// an .svg, which holds no text and no effects, for printers that take vectors.
//
// The picture is an SVG, written below, that headless Chrome or Edge turns into
// a PNG of 1920 x 960 (index.html gives the size too). The corners are square
// and nothing is see-through, as apps fill what is with a colour of their own.
// Some cut a preview to 1.91:1, so keep what matters off the left and right
// edges.
//
// The same input gives the same picture: what looks random comes from a fixed
// sequence (SEED). The file still differs from run to run, as the browser rounds
// a few shades differently, so only commit it when the drawing was changed.
//
// Run it on Windows: the text is in Segoe UI, which other systems do not have.
// They draw it in their own font, with other widths.
//
// To change it:
// - Another route type: add it to VEHICLES. Its pin is
//   public/img/pins/stop_<name>_on.svg. There is room for one more.
// - The words: NAME and TAGLINE. The tagline is made as wide as the name by
//   hand, with its font-size in STYLE.
// - The map: the streets are a grid, STREETS_X by STREETS_Y, and BLOCKS joins
//   cells of it into larger blocks and parks. The route and its stops are
//   points on the grid; the build stops when the route leaves the streets.
//   Nothing has to be drawn curved: wrap() bends the grid round the egg.
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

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
const WALL_TOP = 532

const NAME = `Hum<tspan fill="#b5462f">PT</tspan>y-osm`
const TAGLINE = `Put <tspan class="pt">P</tspan>ublic <tspan class="pt">T</tspan>ransport routes back together`
const VEHICLES: [name: string, label: string][] = [
    ["bus", "Bus"],
    ["trolleybus", "Trolleybus"],
    ["tram", "Tram"],
]

const STYLE = `
  text { font-family: "Segoe UI", system-ui, sans-serif; }
  .name { font-size: 103px; font-weight: 800; letter-spacing: -1px; fill: #2d211c; }
  .tagline { font-size: 36.5px; fill: #5b4439; }
  .pt { font-weight: 800; fill: #b5462f; }
  foreignObject, .vehicles svg { overflow: visible; }
  .vehicles { display: flex; gap: 30px; height: 60px; align-items: center;
    font: 600 25px "Segoe UI", system-ui, sans-serif; color: #5b4439; white-space: nowrap; }
  .vehicles div { display: flex; align-items: center; gap: 10px; }`

// --- the map on the egg: a grid of 450 x 450, the egg's height ---

const STREETS_X = [48, 107, 166, 225, 284, 343, 402]
const STREETS_Y = [-34, 52, 112, 170, 228, 286, 344, 402, 470]

// Blocks of more than one cell, and parks: [column, row, columns, rows, park].
// Every other cell is a block of its own.
// A block: [column, row, columns, rows, park]; a point of the grid: [x, y].
type Block = [column: number, row: number, columns: number, rows: number, park?: boolean]
type Point = [x: number, y: number]

const BLOCKS: Block[] = [
    [1, 0, 1, 2], [2, 1, 2, 1], [4, 1, 2, 1], [4, 2, 2, 1, true], [4, 3, 1, 1, true],
    [5, 3, 1, 2], [0, 3, 2, 2, true], [3, 2, 1, 2], [2, 4, 2, 1], [4, 4, 1, 2],
    [0, 5, 2, 1], [2, 5, 1, 2], [3, 6, 2, 1], [0, 6, 1, 2], [3, 7, 2, 1],
]

// From corner to corner, each at the end of a straight part.
const ROUTE: Point[] = [[225, 402], [166, 402], [166, 112], [284, 112], [284, 344], [343, 344], [343, 199]]
const STOPS: Point[] = [[166, 325], [166, 150], [225, 112], [284, 165], [313, 344]]

// --- the egg: "egg_with_crack" from Pinhead (https://pinhead.ink, CC0), as in
// public/img/favicon/icon.svg, in its own units, EGG_UNIT to one of the map ---

const EGG_UNIT = 30
const EGG_TILT = 5
const STICKER_BORDER = 16 // of white, in units of the map
const STICKER_OUTLINE = 5 // between the shell and the border, which are both white in places
const STICKER_MARGIN = 4 // transparent, around the border
const EGG_OUTLINE = "M7.5 0C10.5 0 13 5 13 9C13 12 11.5 15 7.5 15C3.5 15 2 12 2 9C2 5 4.5 0 7.5 0Z"
const EGG_UPPER =
    "M7.5 0C10.5 0 13 5 13 9C13 9.63 12.93 10.26 12.79 10.86L11.12 7.93L8.52 8.89L8.22 5.85L4.96 7.25L4.66 4.21L2.99 4.3C3.99 1.91 5.65 0 7.5 0Z"
const EGG_LOWER =
    "M2.44 5.9L3.48 5.99L3.41 9.22L7.16 7.7L7.81 10.12L10.72 9.34L12.48 10.91L12.72 11.14C12.13 13.28 10.53 15 7.5 15C3.5 15 2 12 2 9C2 8.14 2.12 7.23 2.33 6.34L2.44 5.9Z"
// the right side of the outline, as [x values, y values] of its two curves
// the four control values of a curve along one axis
type Curve = [number, number, number, number]
const EGG_SIDE: [xs: Curve, ys: Curve][] = [
    [[7.5, 10.5, 13, 13], [0, 0, 5, 9]],
    [[13, 13, 11.5, 7.5], [9, 12, 15, 15]],
]

// A fixed sequence of numbers from 0 to 1. The bricks take theirs first, then
// the buildings, so a change to either also changes what comes after it.
const SEED = 7
let state = SEED
const random = () => (state = (state * 16807) % 2147483647) / 2147483647

// --- the wall ---

const BRICK = { width: 96, height: 31, gap: 5, rows: 4, colours: ["#b5462f", "#ad412b", "#bd4e36", "#a83e29", "#b94a33"] }

const drawBricks = () => {
    let bricks = ""
    for (let row = 0; row < BRICK.rows; row++) {
        const first = row % 2 ? -BRICK.width / 2 - 12 : -12
        for (let x = first; x < WIDTH; x += BRICK.width + BRICK.gap) {
            const colour = BRICK.colours[Math.floor(random() * BRICK.colours.length)]
            const y = WALL_TOP + 3 + row * (BRICK.height + BRICK.gap)
            bricks += `<rect x="${x}" y="${y}" width="${BRICK.width}" height="${BRICK.height}" rx="3" fill="${colour}"/>`
        }
    }
    return bricks
}

// --- bending the grid round the egg ---

const bezier = (p: Curve, t: number) => (1 - t) ** 3 * p[0] + 3 * (1 - t) ** 2 * t * p[1] + 3 * (1 - t) * t * t * p[2] + t ** 3 * p[3]

const side: [y: number, halfWidth: number][] = []
for (const [xs, ys] of EGG_SIDE) {
    for (let t = 0; t <= 1; t += 0.005) side.push([bezier(ys, t) * EGG_UNIT, (bezier(xs, t) - 7.5) * EGG_UNIT])
}
const halfWidth = (y: number) => {
    const next = side.findIndex(([sideY]) => sideY >= y)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (next === 0) return side[0]![1]
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (next === -1) return side.at(-1)![1]
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [[y1, w1], [y2, w2]] = [side[next - 1]!, side[next]!]
    return w1 + ((w2 - w1) * (y - y1)) / (y2 - y1)
}

// Streets that go up follow the shell like meridians, streets across sag like
// parallels.
const wrap = ([x, y]: Point): Point => {
    const across = (x - 225) / 165
    const narrowing = 0.4 + 0.6 * (halfWidth(Math.max(0, Math.min(450, y))) / 165)
    return [225 + (x - 225) * narrowing, y + 16 * (1 - across * across) - 8]
}

// a path through the points, bent: each straight part in short steps
const bentPath = (points: Point[], close = "") => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const bent = [wrap(points[0]!)]
    for (let i = 1; i < points.length; i++) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [[x1, y1], [x2, y2]] = [points[i - 1]!, points[i]!]
        const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 4))
        for (let k = 1; k <= steps; k++) bent.push(wrap([x1 + ((x2 - x1) * k) / steps, y1 + ((y2 - y1) * k) / steps]))
    }
    return "M" + bent.map((point) => point.map((c) => c.toFixed(2)).join(" ")).join("L") + close
}
const bentBox = (x: number, y: number, w: number, h: number) => bentPath([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], "Z")

// --- blocks, streets and buildings ---

const COLUMNS = STREETS_X.length - 1
const ROWS = STREETS_Y.length - 1

const blocks: Block[] = []
const blockOf = new Map<string, Block>() // "column,row" -> its block
const addBlock = (block: Block) => {
    const [column, row, columns, rows] = block
    for (let c = column; c < column + columns; c++) {
        for (let r = row; r < row + rows; r++) {
            if (blockOf.has(`${c},${r}`)) throw new Error(`cell ${c},${r} is in two of BLOCKS`)
            blockOf.set(`${c},${r}`, block)
        }
    }
    blocks.push(block)
}
BLOCKS.forEach(addBlock)
for (let c = 0; c < COLUMNS; c++) {
    for (let r = 0; r < ROWS; r++) if (!blockOf.has(`${c},${r}`)) addBlock([c, r, 1, 1])
}

// A street runs wherever the cells on its two sides are in different blocks.
// -> its parts, one cell long: [from, to]
const streets: [from: Point, to: Point][] = []
for (let c = 0; c <= COLUMNS; c++) {
    for (let r = 0; r < ROWS; r++) {
        if (c === 0 || c === COLUMNS || blockOf.get(`${c - 1},${r}`) !== blockOf.get(`${c},${r}`))
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            streets.push([[STREETS_X[c]!, STREETS_Y[r]!], [STREETS_X[c]!, STREETS_Y[r + 1]!]])
    }
}
for (let r = 0; r <= ROWS; r++) {
    for (let c = 0; c < COLUMNS; c++) {
        if (r === 0 || r === ROWS || blockOf.get(`${c},${r - 1}`) !== blockOf.get(`${c},${r}`))
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            streets.push([[STREETS_X[c]!, STREETS_Y[r]!], [STREETS_X[c + 1]!, STREETS_Y[r]!]])
    }
}

// The route and the stops are on streets: looked at every unit of the way.
const onStreet = (x: number, y: number) => streets.some(([[x1, y1], [x2, y2]]) => x >= x1 && x <= x2 && y >= y1 && y <= y2)
for (let i = 1; i < ROUTE.length; i++) {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const [[x1, y1], [x2, y2]] = [ROUTE[i - 1]!, ROUTE[i]!]
    const length = Math.abs(x2 - x1) + Math.abs(y2 - y1)
    for (let k = 0; k <= length; k++) {
        const [x, y] = [x1 + ((x2 - x1) * k) / length, y1 + ((y2 - y1) * k) / length]
        if (!onStreet(x, y)) throw new Error(`no street under the route at ${x},${y}: see BLOCKS`)
    }
}
for (const [x, y] of STOPS) if (!onStreet(x, y)) throw new Error(`no street at the stop ${x},${y}`)

const drawMap = () => {
    let parks = ""
    let buildings = ""
    for (const [column, row, columns, rows, park] of blocks) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [x, y] = [STREETS_X[column]!, STREETS_Y[row]!]
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const [w, h] = [STREETS_X[column + columns]! - x, STREETS_Y[row + rows]! - y]
        if (park) {
            parks += bentBox(x, y, w, h)
            continue
        }
        // a row of buildings along the longer side, of uneven widths and
        // depths, at the front and the back of the block in turn
        const wide = w === h ? random() < 0.5 : w > h
        const length = (wide ? w : h) - 24
        const depth = (wide ? h : w) - 24
        const count = Math.max(2, Math.round(length / 27))
        const shares = Array.from({ length: count }, () => 0.75 + 0.5 * random())
        const total = shares.reduce((sum, share) => sum + share)
        let at = 0
        shares.forEach((share, i) => {
            const size = ((length - 4 * (count - 1)) * share) / total
            const deep = depth * (0.62 + 0.38 * random())
            const back = i % 2 ? depth - deep : 0
            buildings += wide ? bentBox(x + 12 + at, y + 12 + back, size, deep) : bentBox(x + 12 + back, y + 12 + at, deep, size)
            at += size + 4
        })
    }
    const lines = streets.map((street) => bentPath(street)).join("")
    return `<rect width="450" height="450" fill="#f4f0e8"/>
      <path d="${parks}" fill="#c9e7ae"/>
      <path d="${buildings}" fill="#dccfc4" stroke="#c9b8aa"/>
      <g fill="none" stroke-linejoin="round" stroke-linecap="round">
        <path d="${lines}" stroke="#cfc6bb" stroke-width="13"/>
        <path d="${lines}" stroke="#fff" stroke-width="10"/>
      </g>`
}

// --- pins: the page's own ---

const readPin = (name: string) => {
    const source = readFileSync(join(ROOT, `public/img/pins/${name}.svg`), "utf8")
    return {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        size: Number(source.match(/viewBox="0 0 (\d+)/)![1]),
        shapes: source.replace(/<!--[\s\S]*?-->/g, "").replace(/^[\s\S]*?<svg[^>]*>/, "").replace("</svg>", ""),
    }
}

// on the egg, at a point of the grid, upright when the egg leans by tilt degrees
const pinOnMap = (name: string, point: Point, size: number, { tilt, shadows }: { tilt: number; shadows: boolean }) => {
    const [x, y] = wrap(point)
    const pin = readPin(name)
    return `<g transform="rotate(${-tilt} ${x} ${y}) translate(${x - size / 2} ${y - size / 2}) scale(${size / pin.size})"${shadows ? ' filter="url(#pin-shadow)"' : ""}>${pin.shapes}</g>`
}

const drawVehicle = ([name, label]: [string, string]) => {
    const pin = readPin(`stop_${name}_on`)
    return `<div><svg width="44" height="44" viewBox="0 0 ${pin.size} ${pin.size}"><g filter="url(#pin-shadow)">${pin.shapes}</g></svg>${label}</div>`
}

// --- all of it ---

const bricks = drawBricks()
const map = drawMap()
const route = bentPath(ROUTE)

const EGG_DEFS = `
  <clipPath id="upper"><path transform="scale(${EGG_UNIT})" d="${EGG_UPPER}"/></clipPath>
  <clipPath id="lower"><path transform="scale(${EGG_UNIT})" d="${EGG_LOWER}"/></clipPath>
  <clipPath id="whole"><path transform="scale(${EGG_UNIT})" d="${EGG_OUTLINE}"/></clipPath>
  <radialGradient id="shading" cx=".38" cy=".3" r=".78"><stop offset=".45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#6b2a1a" stop-opacity=".34"/></radialGradient>`

// The egg, 450 high, in units of the map. border: how far the white round it
// reaches. outline: the width of a dark line round the shell, or 0. shadows:
// whether the egg and its pins cast any.
// TODO(ts-migration): the route's first and last points, for the start and finish pins, are asserted to exist, not checked
const drawEgg = ({ tilt, border, outline, shadows }: { tilt: number; border: number; outline: number; shadows: boolean }) => `
    <path transform="scale(${EGG_UNIT})" d="${EGG_OUTLINE}" fill="#7c2f1e" stroke="#fff" stroke-width="${(2 * border) / EGG_UNIT}" stroke-linejoin="round"${shadows ? ' filter="url(#egg-shadow)"' : ""}/>${outline ? `
    <!-- over the inner half of the border, so that the crack reaches the outline -->
    <path transform="scale(${EGG_UNIT})" d="${EGG_OUTLINE}" fill="#7c2f1e"/>` : ""}
    <g clip-path="url(#upper)">${map}</g>
    <g clip-path="url(#lower)">${map}</g>
    <g transform="scale(${EGG_UNIT})" fill="none" stroke="#fff" stroke-width=".15" stroke-linejoin="round">
      <path d="${EGG_LOWER}"/>
      <path d="${EGG_UPPER}"/>
    </g>
    <rect width="450" height="450" fill="url(#shading)" clip-path="url(#whole)"/>${outline ? `
    <path transform="scale(${EGG_UNIT})" d="${EGG_OUTLINE}" fill="none" stroke="#7c2f1e" stroke-width="${outline / EGG_UNIT}" stroke-linejoin="round"/>` : ""}
    <g fill="none" stroke-linejoin="round">
      <path d="${route}" stroke="#fff" stroke-width="17" stroke-linecap="round"/>
      <path d="${route}" stroke="orangered" stroke-width="12" stroke-linecap="round"/>
      <path d="${route}" stroke="#fff" stroke-opacity=".75" stroke-width="4.5" stroke-dasharray="13 12"/>
    </g>
    ${STOPS.map((stop) => pinOnMap("stop_bus_on", stop, 32, { tilt, shadows })).join("")}
    ${pinOnMap("start", ROUTE[0]!, 38, { tilt, shadows })}${pinOnMap("finish", ROUTE.at(-1)!, 38, { tilt, shadows })}`

const drawHero = () => `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
<defs>${EGG_DEFS}
  <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#fdf3e3"/><stop offset="1" stop-color="#f9dfc4"/></linearGradient>
  <!-- in the units of the egg, which is drawn ${EGG_UNIT} times larger -->
  <filter id="egg-shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy=".12" stdDeviation=".26" flood-color="#6b2a1a" flood-opacity=".38"/></filter>
  <filter id="pin-shadow" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="1" stdDeviation="1" flood-opacity=".35"/></filter>
  <filter id="blur" x="-30%" y="-300%" width="160%" height="700%"><feGaussianBlur stdDeviation="7"/></filter>
</defs>
<style>${STYLE}</style>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#sky)"/>
  <rect y="${WALL_TOP}" width="${WIDTH}" height="${HEIGHT - WALL_TOP}" fill="#e3b9a0"/>
  ${bricks}
  <ellipse cx="1000" cy="${WALL_TOP + 7}" rx="120" ry="9" fill="#3a120a" opacity=".45" filter="url(#blur)"/>
  <g transform="translate(1000 ${WALL_TOP + 3}) rotate(${EGG_TILT}) scale(1.12) translate(-225 -450)">${drawEgg({ tilt: EGG_TILT, border: 2.55, outline: 0, shadows: true })}
  </g>
  <text x="76" y="236" class="name">${NAME}</text>
  <text x="82" y="304" class="tagline">${TAGLINE}</text>
  <foreignObject x="82" y="388" width="740" height="60"><div xmlns="http://www.w3.org/1999/xhtml" class="vehicles">${VEHICLES.map(drawVehicle).join("")}</div></foreignObject>
</svg>`

// the egg is 330 wide, from 60 to 390
const around = STICKER_BORDER + STICKER_MARGIN
const stickerBox = { x: 60 - around, y: -around, width: 330 + 2 * around, height: 450 + 2 * around }
const drawSticker = () => `<svg xmlns="http://www.w3.org/2000/svg" width="${2 * stickerBox.width}" height="${2 * stickerBox.height}" viewBox="${stickerBox.x} ${stickerBox.y} ${stickerBox.width} ${stickerBox.height}">
<defs>${EGG_DEFS}
</defs>${drawEgg({ tilt: 0, border: STICKER_BORDER, outline: STICKER_OUTLINE, shadows: false })}
</svg>`

const { svg, width, height, scale } = STICKER
    ? { svg: drawSticker(), width: 2 * stickerBox.width, height: 2 * stickerBox.height, scale: 3 }
    : { svg: drawHero(), width: WIDTH, height: HEIGHT, scale: SCALE }

const work = mkdtempSync(join(tmpdir(), "humpty-hero-"))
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
