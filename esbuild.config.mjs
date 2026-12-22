import * as esbuild from "esbuild";

const production = process.argv[2] === "production";
const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
  format: "cjs",
  target: "es2022",
  outfile: "main.js",
  platform: "browser",
  sourcemap: production ? false : "inline",
  logLevel: "info",
  minify: production,
});
if (production) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
