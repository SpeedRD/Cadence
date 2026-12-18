import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    serverActions: {
      // Room for one bank statement (C3, STATEMENT_MAX_BYTES = 4 MB) plus the
      // multipart overhead, under Vercel's 4.5 MB request body limit. Every
      // other action's body is a few kilobytes.
      bodySizeLimit: "4.4mb",
    },
  },
};

export default nextConfig;
