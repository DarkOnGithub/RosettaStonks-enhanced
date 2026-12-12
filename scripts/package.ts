import * as esbuild from "npm:esbuild";

import { denoPlugins } from "jsr:@luca/esbuild-deno-loader";

const configs = {
  frontend: {
    entryPoints: ["./src/frontend/index.tsx"],
    outfile: "./dist/frontend.esm.js",
  },
  worker: {
    entryPoints: ["./src/worker/index.ts"],
    outfile: "./dist/worker.esm.js",
  },
  pathScoreHook: {
    entryPoints: ["./src/content/path_score_hook.ts"],
    outfile: "./dist/path_score_hook.js",
    format: "iife",
  },
  automationBackground: {
    entryPoints: ["./src/content/automation_background.ts"],
    outfile: "./dist/automation_background.js",
    format: "iife",
  },
};

if (Deno.args.length != 1 || !Object.keys(configs).includes(Deno.args[0])) {
  throw new Error(
    "Expected an argument for packaging, expected one of '" +
      Object.keys(configs) +
      "', got " +
      Deno.args[0],
  );
}

const config = configs[Deno.args[0]];

await esbuild.build({
  plugins: denoPlugins(),
  bundle: true,
  format: "esm",
  ...config,
});

esbuild.stop();
