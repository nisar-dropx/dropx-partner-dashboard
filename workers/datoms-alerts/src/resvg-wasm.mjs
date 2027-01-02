/** Cloudflare-only Resvg loader. OpsPulse uses native @resvg/resvg-js instead. */
export async function loadWasmResvg() {
  const wasm = await import("@resvg/resvg-wasm");
  const wasmMod = await import("@resvg/resvg-wasm/index_bg.wasm");
  await wasm.initWasm(wasmMod.default ?? wasmMod);
  return wasm.Resvg;
}
