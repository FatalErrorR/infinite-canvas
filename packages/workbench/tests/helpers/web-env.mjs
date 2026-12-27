import { readFileSync } from "node:fs";

// Match Vite's host version, with isolated preferences in each Node test worker.
globalThis.__APP_VERSION__ = readFileSync(new URL("../../../../VERSION", import.meta.url), "utf8").trim();
const preferences = new Map();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => preferences.get(key) ?? null,
    setItem: (key, value) => preferences.set(key, String(value)),
    removeItem: key => preferences.delete(key),
    clear: () => preferences.clear(),
} });
