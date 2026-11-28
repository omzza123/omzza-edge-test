// Edge bundle சரிபார்ப்பு: src/index.ts-ஐ worker நிபந்தனைகளுடன் bundle செய்து, Node-only / dev modules சேரவில்லை என்று உறுதி.
import { build } from "esbuild";

const result = await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  format: "esm",
  platform: "neutral",
  mainFields: ["module", "main"],
  conditions: ["worker", "browser"],
  write: false,
  metafile: true,
  logLevel: "error",
});
const inputs = Object.keys(result.metafile.inputs);
const forbidden = inputs.filter((i) => /(^|\/)dev\/|node:sqlite|node_modules\/(ws|@hono\/node-server|esbuild|tsx)\//.test(i));
const bytes = result.outputFiles[0].contents.length;
console.log(`edge bundle: ${inputs.length} inputs, ${(bytes / 1024).toFixed(1)} KB`);
if (forbidden.length) {
  console.error("Forbidden modules in edge bundle:", forbidden);
  process.exit(1);
}
console.log("OK — no Node-only or dev modules");
