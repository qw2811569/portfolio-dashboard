// Shared JSON-safe value types used across api hooks and serialization boundaries.
// Lives in .d.ts because JSDoc @typedef does not support recursive type aliases.

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | { [k: string]: JsonValue }
export type JsonObject = { [k: string]: JsonValue }
