import { build } from "esbuild";

await Promise.all([
  build({
    entryPoints: ["src/poster-island.jsx"],
    bundle: true,
    format: "iife",
    globalName: "PosterIsland",
    outfile: "public/create-poster.js",
    minify: true,
    jsx: "automatic"
  }),
  build({
    entryPoints: ["src/message-collaboration.js"],
    bundle: true,
    format: "iife",
    globalName: "CapsuleCollaboration",
    outfile: "public/create-collaboration.js",
    minify: true
  })
]);
