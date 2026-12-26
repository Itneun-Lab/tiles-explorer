// `?url` import suffix — needed for hwp-lib's @rhwp/core WASM bundling.
// Vite resolves the asset and returns its bundled URL at runtime.
// We declare just this one shim instead of pulling in `vite/client` whole
// (which would shadow @ts-expect-error suppressions in pdf-lib/etc.).
declare module "*.wasm?url" {
  const src: string;
  export default src;
}
