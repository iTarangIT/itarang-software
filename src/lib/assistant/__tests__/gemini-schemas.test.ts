// Every tool schema, as @langchain/google-genai hands it to Gemini, must use only
// the keywords Gemini's function-declaration Schema knows. Anything else is a
// 400 on EVERY model call of the role that has the tool — on 4 Dec 2026 one
// z.record (JSON schema `propertyNames`) in record_pjp_outcome made every ASM
// message answer "Something went wrong" while taps and "PJP" (no model) worked.
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/db", () => ({ db: {} }));

import { ROLE_TOOLS, toolsFor } from "../registry";

// https://ai.google.dev/api/caching#Schema — the fields of Gemini's Schema object.
const GEMINI_SCHEMA_KEYS = new Set([
    "type", "format", "title", "description", "nullable", "enum", "maxItems", "minItems", "properties", "required",
    "minProperties", "maxProperties", "minLength", "maxLength", "pattern", "example", "anyOf", "propertyOrdering",
    "default", "items", "minimum", "maximum",
]);

/** What @langchain/google-genai's removeAdditionalProperties strips before sending. */
function asGemini(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(asGemini);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === "additionalProperties" || k === "$schema" || k === "strict") continue;
        out[k] = asGemini(v);
    }
    return out;
}

/** Every keyword outside Gemini's Schema, with the JSON-pointer-ish path it sits at. */
function foreignKeys(node: unknown, path = "parameters"): string[] {
    if (Array.isArray(node)) return node.flatMap((x, i) => foreignKeys(x, `${path}[${i}]`));
    if (!node || typeof node !== "object") return [];
    const bad: string[] = [];
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === "properties" && v && typeof v === "object") {
            for (const [name, sub] of Object.entries(v as Record<string, unknown>)) bad.push(...foreignKeys(sub, `${path}.properties.${name}`));
            continue;
        }
        if (!GEMINI_SCHEMA_KEYS.has(k)) bad.push(`${path}.${k}`);
        else if (k === "items" || k === "anyOf") bad.push(...foreignKeys(v, `${path}.${k}`));
    }
    return bad;
}

describe("tool schemas are valid Gemini function declarations", () => {
    const roles = Object.keys(ROLE_TOOLS);
    const seen = new Map<string, z.ZodType>();
    for (const role of roles) for (const t of toolsFor(role, true)) seen.set(t.name, t.schema as z.ZodType);

    it("covers every tool of every role", () => {
        expect(seen.size).toBeGreaterThan(30);
        expect([...seen.keys()]).toContain("record_pjp_outcome");
    });

    for (const [name, schema] of seen) {
        it(`${name} uses only Gemini Schema keywords`, () => {
            const json = asGemini(z.toJSONSchema(schema, { unrepresentable: "any" }));
            expect(foreignKeys(json)).toEqual([]);
        });
    }

    it("would have caught the z.record answers field", () => {
        const json = asGemini(z.toJSONSchema(z.object({ answers: z.record(z.string().min(1), z.string()) }), { unrepresentable: "any" }));
        expect(foreignKeys(json)).toContain("parameters.properties.answers.propertyNames");
    });
});
