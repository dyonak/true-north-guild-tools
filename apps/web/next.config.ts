import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: new URL("../../", import.meta.url).pathname,
  transpilePackages: ["@tn/config", "@tn/core", "@tn/db"],
  serverExternalPackages: ["postgres", "googleapis"],
  experimental: { serverActions: { bodySizeLimit: "200mb" } },
};

export default nextConfig;
