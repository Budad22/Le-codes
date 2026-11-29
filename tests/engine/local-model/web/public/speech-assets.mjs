export const speechAsset = (base, name) => typeof base === "string" ? base + name : base[name]

export const wasmPaths = base => typeof base === "string" ? base : {
  mjs: base["ort-wasm-simd-threaded.mjs"], wasm: base["ort-wasm-simd-threaded.wasm"],
}
