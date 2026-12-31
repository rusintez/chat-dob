/**
 * Wrangler's `CompiledWasm` rule turns `*.wasm` imports into a
 * `WebAssembly.Module`, which is what `WebCryptoProvider` expects for
 * `wasmInput`. Workerd needs this rule in the consumer's wrangler config.
 */
declare module "*.wasm" {
  const wasmModule: WebAssembly.Module;
  export default wasmModule;
}
