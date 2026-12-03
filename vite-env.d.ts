/** Vite turns this import into the address of the copied file. */
declare module '*.wasm?url' {
  const url: string;
  export default url;
}
