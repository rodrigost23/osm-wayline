// The objects of OpenStreetMap as Overpass and the OpenStreetMap API give
// them in JSON. Only types: the engine reads these objects in many places.
import type { Tags } from "./tags.ts"

export type OsmMember = { type: string; ref: number; role: string }

export type OsmRelation = { id: number; tags?: Tags; members: OsmMember[] }
