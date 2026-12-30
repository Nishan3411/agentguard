import type { NextConfig } from "next";

const config: NextConfig = {
  output: "export",
  // A second build beside the one a running gateway serves: DIST=.preview npm run build
  ...(process.env.DIST ? { distDir: process.env.DIST } : {}),
  // Keep Next from writing instruction files into the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
  trailingSlash: true,
  images: { unoptimized: true },
  poweredByHeader: false,
};

export default config;
