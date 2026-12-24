import { createHash } from "node:crypto";

// vosk-browser 0.0.8 embeds an entire worker as base64, which in turn embeds
// the WASM binary. Ship both as local siblings so the worker can fetch its
// module relative to its own URL, without decoding two copies in JavaScript.
export default function voskAssets() {
  return {
    name: "yilian-vosk-assets",
    apply: "build",
    enforce: "pre",
    transform(code, id) {
      if (!id.endsWith("/vosk-browser/dist/vosk.js")) return;
      const factory = /createBase64WorkerFactory\('([A-Za-z0-9+/=]+)', null, false\)/.exec(code);
      if (!factory) this.error("Check the embedded worker format after upgrading vosk-browser.");
      const worker = Buffer.from(factory[1], "base64").toString("utf8");
      const binary = /"data:application\/octet-stream;base64,([A-Za-z0-9+/=]+)"/.exec(worker);
      if (!binary) this.error("The embedded Vosk WASM module was not found.");
      const wasm = Buffer.from(binary[1], "base64");
      const hash = createHash("sha256").update(wasm).digest("hex").slice(0, 12);
      const name = `vosk-${hash}.wasm`;
      this.emitFile({ type: "asset", fileName: `assets/${name}`, source: wasm });
      const ref = this.emitFile({
        type: "asset",
        name: "vosk-worker.js",
        source: worker.replace(binary[0], JSON.stringify(name)),
      });
      return {
        code: code.replace(factory[0], `function(options) {
          return new Worker(import.meta.ROLLUP_FILE_URL_${ref}, options);
        }`),
        map: null,
      };
    },
  };
}
