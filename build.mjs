// Bundles each script in src/ to a classic script at the root, where manifest.json and the HTML pages load it.
import { build } from "esbuild";

await build({
  entryPoints: ["core", "background", "content", "popup", "library"].map(name => `src/${name}.ts`),
  outdir: ".",
  bundle: true,
  format: "iife",
  target: ["chrome120", "firefox140"],
  logLevel: "warning",
  // core.ts sets module.exports on purpose so the Node tests can require the built core.js.
  logOverride: { "commonjs-variable-in-esm": "silent" }
});
