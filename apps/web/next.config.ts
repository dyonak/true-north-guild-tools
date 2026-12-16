import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@tn/config", "@tn/core", "@tn/db"],
  serverExternalPackages: ["postgres", "googleapis"],
  experimental: { serverActions: { bodySizeLimit: "200mb" } },
  // Old addresses from before the Admin section was reorganized.
  async redirects() {
    return [
      { source: "/admin/system", destination: "/admin/backups", permanent: false },
      { source: "/admin/catalog", destination: "/admin/taxonomy", permanent: false },
      { source: "/admin/audit", destination: "/audit", permanent: false },
    ];
  },
};

export default nextConfig;
