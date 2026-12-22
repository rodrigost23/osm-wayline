// The dashes that flow along the calculated route, drawn by the GPU as a custom layer of the map.
// The route goes to the GPU once, as one strip along its line, joined at the bends so that the
// dashes are drawn once there too; each frame only the offset of the dashes changes, so the map
// has no data to rebuild. The dashes keep their size in pixels whatever the zoom, and have round
// ends, as the line layer drew them before. mapView.ts adds the layer and asks for the frames.
import type { CustomLayerInterface } from "maplibre-gl"
import { mercator, meshLayer, worldSizeOf } from "./meshLayer.ts"
import type { LngLat, Mesh, Shader } from "./meshLayer.ts"

export type { LngLat } from "./meshLayer.ts"

export type RouteFlowStyle = {
    // red, green and blue, each as a fraction of full
    color: [number, number, number]
    opacity: number
    // all in CSS pixels
    width: number
    dashOn: number
    dashPeriod: number
}

export type RouteFlow = {
    layer: CustomLayerInterface
    // the route as [lng, lat] points, or null for none
    setRoute: (points: LngLat[] | null) => void
    // how far the dashes have moved along the route, in CSS pixels
    setPhase: (pixels: number) => void
}

// Each vertex: its point, the points before and after it along the route (all relative to the
// origin, in mercator units), which side of the line it is on, and its distance from the start of
// the route (mercator units). Every point has a vertex on each side.
const FLOATS_PER_VERTEX = 8

const VERTEX_SHADER = `#version 300 es
uniform mat4 u_matrix;
uniform vec2 u_viewport;
uniform float u_half_width;
in vec2 a_pos;
in vec2 a_prev;
in vec2 a_next;
in float a_side;
in float a_dist;
out float v_across;
out float v_dist;
// a point on the screen, in pixels from its centre
vec2 screen(vec4 clip) {
    return clip.xy / clip.w * u_viewport * 0.5;
}
void main() {
    vec4 here = u_matrix * vec4(a_pos, 0.0, 1.0);
    vec2 at = screen(here);
    vec2 before = at - screen(u_matrix * vec4(a_prev, 0.0, 1.0));
    vec2 after = screen(u_matrix * vec4(a_next, 0.0, 1.0)) - at;
    // a segment too short to have a direction on the screen takes the other's
    if (length(before) < 1e-6) before = after;
    if (length(after) < 1e-6) after = before;
    // and where both are, the line is too small to see: any direction will do
    if (length(after) < 1e-6) {
        before = vec2(1.0, 0.0);
        after = before;
    }
    vec2 normalBefore = normalize(vec2(-before.y, before.x));
    vec2 normalAfter = normalize(vec2(-after.y, after.x));
    // at a bend the two sides meet on the line that halves it, further out the sharper it is,
    // up to twice the width, so that a turn round does not draw a spike
    vec2 halves = normalBefore + normalAfter;
    vec2 miter = length(halves) < 1e-6 ? normalAfter : normalize(halves);
    float stretch = 1.0 / max(dot(miter, normalAfter), 0.5);
    vec2 offset = miter * a_side * u_half_width * stretch;
    gl_Position = here + vec4(offset / (u_viewport * 0.5) * here.w, 0.0, 0.0);
    v_across = a_side * u_half_width;
    v_dist = a_dist;
}`

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform vec4 u_color;
uniform float u_world_size;
uniform float u_phase;
uniform float u_dash_on;
uniform float u_dash_period;
uniform float u_radius;
in float v_across;
in float v_dist;
out vec4 fragColor;
void main() {
    // how far this point is from the middle of its dash, along the route and across it, in pixels;
    // a dash is its length with a round end of the line's half width at each end, and its edge is
    // a pixel soft
    float along = mod(v_dist * u_world_size - u_phase - u_dash_on * 0.5 + u_dash_period * 0.5, u_dash_period) - u_dash_period * 0.5;
    float beyond = max(abs(along) - u_dash_on * 0.5, 0.0);
    float reach = length(vec2(beyond, v_across));
    fragColor = u_color * (1.0 - smoothstep(u_radius - 0.5, u_radius + 0.5, reach));
}`

const SHADER: Shader = {
    what: "the route's dashes",
    vertex: VERTEX_SHADER,
    fragment: FRAGMENT_SHADER,
    uniforms: ["u_viewport", "u_half_width", "u_color", "u_world_size", "u_phase", "u_dash_on", "u_dash_period", "u_radius"],
    attributes: [
        ["a_pos", 2],
        ["a_prev", 2],
        ["a_next", 2],
        ["a_side", 1],
        ["a_dist", 1],
    ],
}

// The strip along the route, around an origin (its first point). A point that repeats the one
// before it is left out, as it has no direction.
const buildStrip = (points: LngLat[]): Mesh => {
    const projected: [number, number][] = []
    for (const point of points.map(mercator)) {
        const last = projected.at(-1)
        if (!last || last[0] !== point[0] || last[1] !== point[1]) projected.push(point)
    }
    const [originX, originY] = projected[0] ?? [0, 0]
    const relative = projected.map(([x, y]): [number, number] => [x - originX, y - originY])
    const count = relative.length
    const vertices = new Float32Array(count * 2 * FLOATS_PER_VERTEX)
    const indices = new Uint32Array(Math.max(count - 1, 0) * 6)

    let distance = 0
    relative.forEach((point, i) => {
        const before = relative[i - 1]
        const after = relative[i + 1]
        if (before) distance += Math.hypot(point[0] - before[0], point[1] - before[1])
        // at the ends, the missing neighbour is the other one mirrored, so the line runs straight on
        const prev = before ?? (after ? [2 * point[0] - after[0], 2 * point[1] - after[1]] : point)
        const next = after ?? (before ? [2 * point[0] - before[0], 2 * point[1] - before[1]] : point)
        vertices.set([...point, ...prev, ...next, -1, distance], i * 2 * FLOATS_PER_VERTEX)
        vertices.set([...point, ...prev, ...next, 1, distance], (i * 2 + 1) * FLOATS_PER_VERTEX)
        if (after) {
            const first = i * 2
            indices.set([first, first + 1, first + 2, first + 1, first + 3, first + 2], i * 6)
        }
    })
    return { origin: [originX, originY], vertices, indices }
}

export const createRouteFlow = (id: string, style: RouteFlowStyle): RouteFlow => {
    let points: LngLat[] | null = null
    let phase = 0

    const radius = style.width / 2
    const halfWidth = radius + 1 // with the soft edge
    const [red, green, blue] = style.color
    const color = [red * style.opacity, green * style.opacity, blue * style.opacity, style.opacity] // premultiplied

    const { layer, changed } = meshLayer(
        id,
        SHADER,
        () => buildStrip(points ?? []),
        (gl, uniform, args) => {
            // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
            const canvas = gl.canvas as HTMLCanvasElement
            gl.uniform2f(uniform("u_viewport"), canvas.clientWidth, canvas.clientHeight)
            gl.uniform1f(uniform("u_half_width"), halfWidth)
            gl.uniform4fv(uniform("u_color"), color)
            gl.uniform1f(uniform("u_world_size"), worldSizeOf(args))
            gl.uniform1f(uniform("u_phase"), phase)
            gl.uniform1f(uniform("u_dash_on"), style.dashOn)
            gl.uniform1f(uniform("u_dash_period"), style.dashPeriod)
            gl.uniform1f(uniform("u_radius"), radius)
        },
    )

    return {
        layer,
        setRoute: (next) => {
            points = next
            changed()
        },
        setPhase: (pixels) => {
            phase = pixels
        },
    }
}
