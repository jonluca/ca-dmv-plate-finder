import type { NextConfig } from "next";

export default {
  reactStrictMode: true,
  async redirects() {
    return [{ source: "/en", destination: "/", permanent: true }];
  },
} satisfies NextConfig;
