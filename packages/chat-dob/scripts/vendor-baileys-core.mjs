// workerd refuses to compile WebAssembly from bytes at runtime. baileys-core
// loads its wasm with `readFileSync` + `new WebAssembly.Module(bytes)`.
// Extract the SIMD build into a real .wasm file so wrangler can bundle it as a
// CompiledWasm module, then patch the loader to use it. wrangler.jsonc aliases
// `baileys-core` to the emitted vendor/baileys-core entry.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const outDir = fileURLToPath(
  new URL("../vendor/baileys-core", import.meta.url),
);

const resolved = require.resolve("baileys-core");
const packageRoot = dirname(dirname(resolved));
const sourcePath = join(packageRoot, "dist/index.js");
const wasmPath = join(packageRoot, "dist/wasm/simd.wasm");

const original = readFileSync(sourcePath, "utf8");
const importLine = 'import { readFileSync } from "node:fs";';
const loaderBlock = original.match(
  /var wasmLocations = \{[\s\S]*?var __wasmSimdActive = initializeWasm\(resolveWasm\);/,
);
const patchedInit =
  "initSync({ module: simdWasm });\nvar __wasmSimdActive = true;";

if (!loaderBlock) {
  throw new Error(
    "could not find baileys-core wasm loader; check the installed version",
  );
}

const patched = original
  .replace(importLine, 'import simdWasm from "./simd.wasm";')
  .replace(loaderBlock[0], patchedInit);

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "index.js"), patched, "utf8");
copyFileSync(wasmPath, join(outDir, "simd.wasm"));
console.log("vendored baileys-core: dist/index.js + simd.wasm");
