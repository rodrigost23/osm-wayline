// What the page's own GPU layers share: a custom layer of the map that draws one mesh of triangles
// with its own shader. The mesh goes to the GPU when it changes; a frame only sets uniforms. Nothing
// here knows the map library beyond the shape of a custom layer.
import type { CustomLayerInterface, CustomRenderMethodInput } from "maplibre-gl"

export type LngLat = [lng: number, lat: number]

export type Mesh = {
    // where the vertices are relative to, so that the GPU's single precision keeps them exact
    origin: [number, number]
    vertices: Float32Array
    indices: Uint32Array
}

export type Uniform = (name: string) => WebGLUniformLocation | null

export type Shader = {
    // what it draws, for errors
    what: string
    // the vertex shader gets u_matrix, from positions relative to the mesh's origin to clip space
    vertex: string
    fragment: string
    uniforms: string[]
    // in the order their floats come in a vertex
    attributes: [name: string, size: number][]
}

// Web Mercator, with the world as a unit square, as the map's matrices expect
export const mercator = ([lng, lat]: LngLat): [number, number] => [
    (180 + lng) / 360,
    (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360,
]

// The map's matrix from mercator to clip space, moved to start at the origin. Done in double
// precision here, so that the GPU only gets small numbers.
const matrixFrom = (main: ArrayLike<number>, [originX, originY]: [number, number]): Float32Array => {
    const matrix = Float32Array.from(main)
    for (let row = 0; row < 4; row++) {
        matrix[12 + row] = (main[row] ?? 0) * originX + (main[4 + row] ?? 0) * originY + (main[12 + row] ?? 0)
    }
    return matrix
}

// Pixels per mercator unit: the map's matrix from mercator is its matrix from world pixels,
// scaled by the size of the world in pixels.
export const worldSizeOf = (args: CustomRenderMethodInput): number => {
    const main = args.defaultProjectionData.mainMatrix
    const world = args.modelViewProjectionMatrix
    const columnLength = (matrix: ArrayLike<number>) => Math.hypot(matrix[0] ?? 0, matrix[1] ?? 0, matrix[2] ?? 0, matrix[3] ?? 0)
    const pixels = columnLength(world)
    return pixels > 0 ? columnLength(main) / pixels : 0
}

type Resources = {
    program: WebGLProgram
    vertexArray: WebGLVertexArrayObject
    vertexBuffer: WebGLBuffer
    indexBuffer: WebGLBuffer
    uniforms: Record<string, WebGLUniformLocation | null>
}

const compile = (gl: WebGL2RenderingContext, what: string, type: number, source: string): WebGLShader => {
    const shader = gl.createShader(type)
    if (!shader) throw new Error(`Could not create a shader for ${what}`)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`The shader for ${what} does not compile: ${gl.getShaderInfoLog(shader) ?? ""}`)
    return shader
}

const createResources = (gl: WebGL2RenderingContext, shader: Shader): Resources => {
    const program = gl.createProgram()
    gl.attachShader(program, compile(gl, shader.what, gl.VERTEX_SHADER, shader.vertex))
    gl.attachShader(program, compile(gl, shader.what, gl.FRAGMENT_SHADER, shader.fragment))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`The shader for ${shader.what} does not link: ${gl.getProgramInfoLog(program) ?? ""}`)

    const vertexArray = gl.createVertexArray()
    const vertexBuffer = gl.createBuffer()
    const indexBuffer = gl.createBuffer()
    gl.bindVertexArray(vertexArray)
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer)
    const stride = shader.attributes.reduce((floats, [, size]) => floats + size, 0) * 4
    let offset = 0
    for (const [name, size] of shader.attributes) {
        const location = gl.getAttribLocation(program, name)
        gl.enableVertexAttribArray(location)
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset * 4)
        offset += size
    }
    gl.bindVertexArray(null)

    const uniforms = Object.fromEntries(["u_matrix", ...shader.uniforms].map((name) => [name, gl.getUniformLocation(program, name)]))
    return { program, vertexArray, vertexBuffer, indexBuffer, uniforms }
}

const deleteResources = (gl: WebGL2RenderingContext, resources: Resources) => {
    gl.deleteProgram(resources.program)
    gl.deleteVertexArray(resources.vertexArray)
    gl.deleteBuffer(resources.vertexBuffer)
    gl.deleteBuffer(resources.indexBuffer)
}

export type MeshLayer = {
    layer: CustomLayerInterface
    // the mesh is built again at the next frame
    changed: () => void
}

// build gives the mesh as it is now; setUniforms sets the shader's own uniforms for a frame.
// A layer with a minZoom is not drawn below it (MapLibre ignores a custom layer's minzoom).
export const meshLayer = (
    id: string,
    shader: Shader,
    build: () => Mesh,
    setUniforms: (gl: WebGL2RenderingContext, uniform: Uniform, args: CustomRenderMethodInput) => void,
    minZoom = 0,
): MeshLayer => {
    let resources: Resources | null = null
    let failed = false
    let uploaded = false // whether the GPU has the mesh as it is now
    let origin: [number, number] = [0, 0]
    let indexCount = 0
    let zoom = () => minZoom

    const create = (gl: WebGL2RenderingContext) => {
        uploaded = false
        try {
            resources = createResources(gl, shader)
        } catch (error) {
            // the rest of the map still works without this layer
            console.error(error)
            resources = null
            failed = true
        }
    }

    const upload = (gl: WebGL2RenderingContext, current: Resources) => {
        const mesh = build()
        origin = mesh.origin
        indexCount = mesh.indices.length
        // the buffers are bound to the vertex array, so it is bound while they are filled
        gl.bindVertexArray(current.vertexArray)
        gl.bindBuffer(gl.ARRAY_BUFFER, current.vertexBuffer)
        gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW)
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW)
        gl.bindVertexArray(null)
        uploaded = true
    }

    const layer: CustomLayerInterface = {
        id,
        type: "custom",
        renderingMode: "2d",
        onAdd: (map, gl) => {
            zoom = () => map.getZoom()
            failed = false
            create(gl)
        },
        onRemove: (_map, gl) => {
            if (resources) deleteResources(gl, resources)
            resources = null
        },
        render: (gl, args) => {
            if (failed || zoom() < minZoom) return
            // after the graphics context is lost and comes back, what was on the GPU is gone
            if (!resources || !gl.isProgram(resources.program)) create(gl)
            const current = resources
            if (!current) return
            if (!uploaded) upload(gl, current)
            if (indexCount === 0) return

            gl.useProgram(current.program)
            gl.uniformMatrix4fv(current.uniforms["u_matrix"] ?? null, false, matrixFrom(args.defaultProjectionData.mainMatrix, origin))
            setUniforms(gl, (name) => current.uniforms[name] ?? null, args)
            gl.bindVertexArray(current.vertexArray)
            gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0)
            gl.bindVertexArray(null)
        },
    }

    return {
        layer,
        changed: () => {
            uploaded = false
        },
    }
}
