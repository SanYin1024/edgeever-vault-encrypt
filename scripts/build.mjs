import { build } from "esbuild";
import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

await mkdir(distDir, { recursive: true });

await build({
  entryPoints: [path.join(rootDir, "src/index.ts")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  outfile: path.join(rootDir, "main.js"),
  minify: false,
  sourcemap: false,
  logLevel: "info",
});

// 同时复制分发文件到 dist/，方便直接上传 GitHub Release
await copyFile(path.join(rootDir, "manifest.json"), path.join(distDir, "manifest.json"));
await copyFile(path.join(rootDir, "main.js"), path.join(distDir, "main.js"));
await copyFile(path.join(rootDir, "styles.css"), path.join(distDir, "styles.css"));

const mainStat = await stat(path.join(rootDir, "main.js"));
const cssStat = await stat(path.join(rootDir, "styles.css"));

console.log(
  `Build complete: main.js (${(mainStat.size / 1024).toFixed(1)} KiB), styles.css (${(cssStat.size / 1024).toFixed(1)} KiB)`
);
