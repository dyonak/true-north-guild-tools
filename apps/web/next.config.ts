import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@tn/config", "@tn/core", "@tn/db"],
  serverExternalPackages: ["postgres", "googleapis"],
  experimental: { serverActions: { bodySizeLimit: "200mb" } },
};

export default nextConfig;
