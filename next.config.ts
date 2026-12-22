import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  // Invite links carry a one-time token in the path: never send it on to another site.
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), interest-cohort=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];

// A video visit runs in Daily's frame, which needs the camera and microphone the rest of the site turns off.
const daily = ['"https://*.daily.co"', process.env.DAILY_DOMAIN ? `"https://${process.env.DAILY_DOMAIN}.daily.co"` : ""].filter(Boolean).join(" ");
const visitPolicy = `camera=(self ${daily}), microphone=(self ${daily}), display-capture=(self ${daily}), autoplay=(self ${daily}), fullscreen=(self ${daily}), geolocation=()`;

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    // Job photos are shrunk in the browser first; this leaves room for one at a time.
    serverActions: { bodySizeLimit: "4mb" },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/visit/:path*", headers: [{ key: "Permissions-Policy", value: visitPolicy }] },
      // The scribe records the visit from the chart, so the workspace may use the microphone (nothing else).
      { source: "/w/:path*", headers: [{ key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), interest-cohort=()" }] },
      // The check-in tablet reads members' codes with its own camera.
      { source: "/kiosk/:path*", headers: [{ key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" }] },
    ];
  },
};

export default nextConfig;
