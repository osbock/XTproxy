import { build } from "esbuild";
import { copyFile, mkdir, rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
const shared = { bundle: true, sourcemap: true, logLevel: "warning" } as const;
await Promise.all([
  build({ ...shared, entryPoints: ["src/app/main.ts"], outfile: "dist/main.mjs", platform: "node", format: "esm", external: ["electron"] }),
  build({ ...shared, entryPoints: ["src/app/preload.ts"], outfile: "dist/preload.cjs", platform: "node", format: "cjs", external: ["electron"] }),
  build({ ...shared, entryPoints: ["src/app/renderer.ts"], outfile: "dist/renderer.js", platform: "browser", format: "esm" }),
  copyFile("src/app/index.html", "dist/index.html"),
  copyFile("src/app/style.css", "dist/style.css"),
]);
