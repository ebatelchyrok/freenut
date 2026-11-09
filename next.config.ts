import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

// `next dev` keeps its build and the Turbopack cache in distDir. With "dist"
// that was dist/dev, inside the folder Tauri embeds into every build with the
// custom-protocol feature: the cache went into the crate, each write to it
// made Cargo rebuild, and a file deleted mid-read failed the build ("failed to
// read asset ... .del"). The dev server works in .next; `next build` still
// exports to dist.
export default function nextConfig(phase: string): NextConfig {
  return {
    reactStrictMode: true,
    output: "export",
    images: {
      unoptimized: true,
    },
    distDir: phase === PHASE_DEVELOPMENT_SERVER ? ".next" : "dist",
    compiler: {
      removeConsole: process.env.NODE_ENV === "production",
    },
  };
}
