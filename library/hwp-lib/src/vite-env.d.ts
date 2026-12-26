// @rhwp/core ships only `.js` + `.d.ts`; the WASM blob is bundled by Vite's
// `?url` asset import. hwp-lib doesn't depend on vite directly (the host
// bundler does the bundling), so we declare the asset module shim by hand
// rather than pulling in `vite/client` types.
declare module "*.wasm?url" {
  const src: string;
  export default src;
}
