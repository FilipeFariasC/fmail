import { FmailValidationError } from "./errors";
import { templateValidationError } from "./template-errors";
import type { JsonValue, TemplateData } from "./types";

// Bounds for caller-supplied stored-template data. Depth and node limits keep
// recursive validation and later JSON serialization bounded; the byte limit is
// enforced by the request validator.
const MAX_DEPTH = 16;
const MAX_NODES = 50_000;

// These names are not needed for email templates and would make prototype
// handling dependent on the rendering engine. Reject them before rendering.
const forbiddenKeys = new Set(["__proto__", "prototype", "constructor"]);

interface ValidationState {
  nodes: number;
  ancestors: WeakSet<object>;
}

export function parseStoredTemplateData(input: unknown): TemplateData {
  if (!isPlainObject(input)) {
    throw templateValidationError();
  }

  const state: ValidationState = { nodes: 0, ancestors: new WeakSet() };
  try {
    for (const [key, value] of Object.entries(input)) {
      assertSafeKey(key);
      assertJsonValue(value, 1, state);
    }
  } catch (error) {
    if (error instanceof FmailValidationError) {
      throw error;
    }
    // Defensive: a hostile getter/proxy must fail closed as a template error,
    // never as an unhandled internal failure.
    throw templateValidationError();
  }

  return input as TemplateData;
}

function assertJsonValue(value: unknown, depth: number, state: ValidationState): void {
  state.nodes += 1;
  if (depth > MAX_DEPTH || state.nodes > MAX_NODES) {
    throw templateValidationError();
  }

  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw templateValidationError();
    }
    return;
  }
  if (Array.isArray(value)) {
    assertNotCircular(value, state);
    for (const item of value) {
      assertJsonValue(item, depth + 1, state);
    }
    state.ancestors.delete(value);
    return;
  }
  if (isPlainObject(value)) {
    assertNotCircular(value, state);
    for (const [key, item] of Object.entries(value)) {
      assertSafeKey(key);
      assertJsonValue(item, depth + 1, state);
    }
    state.ancestors.delete(value);
    return;
  }

  throw templateValidationError();
}

function assertNotCircular(value: object, state: ValidationState): void {
  if (state.ancestors.has(value)) {
    throw templateValidationError();
  }
  state.ancestors.add(value);
}

function assertSafeKey(key: string): void {
  if (forbiddenKeys.has(key)) {
    throw templateValidationError();
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null;
}

export type { JsonValue };
