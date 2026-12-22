// The diagonal hatch of the platforms, drawn by the GPU as a custom layer of the map: the shapes go
// to it once, as triangles, and it works out each pixel's stripe, so the stripes keep their size and
// spacing on the screen at any zoom. mapView.ts adds the layer.
import earcut from "earcut"
import type { CustomLayerInterface } from "maplibre-gl"
import { mercator, meshLayer, worldSizeOf } from "./meshLayer.ts"
import type { LngLat, Mesh, Shader } from "./meshLayer.ts"

export type HatchShape = {
    // the outline, then any holes in it, each closed
    rings: LngLat[][]
    // across the stripes, as a direction on the screen (see hatchNormal in core/area.ts)
    normal: [number, number]
}

export type Hatch = {
    layer: CustomLayerInterface
    setShapes: (shapes: HatchShape[]) => void
    // red, green and blue, each as a fraction of full
    setColor: (color: [number, number, number]) => void
}

// all in CSS pixels; the spacing is across the stripes: the design's 8px tile at 45 degrees
const SPACING = 5.7
const WIDTH = 1.5
const OPACITY = 0.34

// Each vertex: its point relative to the mesh's origin, the same relative to the first point of its
// shape, which the stripes are fixed to, and the direction across the stripes.
const FLOATS_PER_VERTEX = 6

const SHADER: Shader = {
    what: "the platforms' hatch",
    vertex: `#version 300 es
uniform mat4 u_matrix;
uniform float u_world_size;
in vec2 a_pos;
in vec2 a_local;
in vec2 a_normal;
out float v_across;
void main() {
    gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0);
    v_across = dot(a_local * u_world_size, a_normal);
}`,
    fragment: `#version 300 es
precision highp float;
uniform vec4 u_color;
uniform float u_spacing;
uniform float u_half_width;
in float v_across;
out vec4 fragColor;
void main() {
    // how far this pixel is from the middle of the nearest stripe; its edge is a device pixel soft
    float from = abs(mod(v_across, u_spacing) - u_spacing * 0.5);
    float soft = fwidth(v_across) * 0.5;
    fragColor = u_color * (1.0 - smoothstep(u_half_width - soft, u_half_width + soft, from));
}`,
    uniforms: ["u_world_size", "u_color", "u_spacing", "u_half_width"],
    attributes: [
        ["a_pos", 2],
        ["a_local", 2],
        ["a_normal", 2],
    ],
}

const buildMesh = (shapes: HatchShape[]): Mesh => {
    let origin: [number, number] | null = null
    const vertices: number[] = []
    const indices: number[] = []
    for (const { rings, normal } of shapes) {
        // without the closing point
        const points = rings.map((ring) => ring.slice(0, -1).map(mercator))
        const [x0, y0] = points[0]?.[0] ?? [0, 0]
        origin ??= [x0, y0]
        const [originX, originY] = origin
        const first = vertices.length / FLOATS_PER_VERTEX
        const flat: number[] = []
        const holes: number[] = []
        points.forEach((ring, i) => {
            if (i > 0) holes.push(flat.length / 2)
            for (const [x, y] of ring) {
                // relative to the shape, so that the triangles are worked out on numbers far from zero's noise
                flat.push(x - x0, y - y0)
                vertices.push(x - originX, y - originY, x - x0, y - y0, ...normal)
            }
        })
        for (const index of earcut(flat, holes)) indices.push(first + index)
    }
    return { origin: origin ?? [0, 0], vertices: Float32Array.from(vertices), indices: Uint32Array.from(indices) }
}

export const createHatch = (id: string, minZoom: number): Hatch => {
    let shapes: HatchShape[] = []
    let color: [number, number, number, number] = [0, 0, 0, 0] // premultiplied

    const { layer, changed } = meshLayer(
        id,
        SHADER,
        () => buildMesh(shapes),
        (gl, uniform, args) => {
            gl.uniform1f(uniform("u_world_size"), worldSizeOf(args))
            gl.uniform4fv(uniform("u_color"), color)
            gl.uniform1f(uniform("u_spacing"), SPACING)
            gl.uniform1f(uniform("u_half_width"), WIDTH / 2)
        },
        minZoom,
    )

    return {
        layer,
        setShapes: (next) => {
            shapes = next
            changed()
        },
        setColor: ([red, green, blue]) => {
            color = [red * OPACITY, green * OPACITY, blue * OPACITY, OPACITY]
        },
    }
}
