import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // better-sqlite3 is a native module — keep it external so Turbopack/Next
  // doesn't try to bundle the .node binary into the server build.
  serverExternalPackages: ["better-sqlite3"],
};

export default nextConfig;
