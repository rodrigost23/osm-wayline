// Checks for data that comes from outside: a server's JSON answer, parsed XML.
// Such data is taken as unknown, and each field is checked before it is read.
import type { Tags } from "./tags.ts"

// An object with named fields, not a list.
export type JsonObject = { [key: string]: unknown }

export const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value)

// A list, whatever it holds: each item is checked where it is read.
export const isList = (value: unknown): value is unknown[] => Array.isArray(value)

export const isNumberList = (value: unknown): value is number[] => isList(value) && value.every((item) => typeof item === "number")

export const isTags = (value: unknown): value is Tags => isObject(value) && Object.values(value).every((item) => typeof item === "string")

// The text as JSON, to be checked by the caller.
export const parseJson = (text: string): unknown => JSON.parse(text)
