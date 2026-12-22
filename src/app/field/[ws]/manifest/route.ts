import { loadWorkspace } from "@/lib/workspace";

/** Lets a pumper add the field app to their home screen, opening straight to their route. */
export async function GET(_req: Request, { params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const { ws } = await loadWorkspace(slug);
  const start = `/field/${slug}`;
  return Response.json(
    {
      name: `${ws.name}: gauge`,
      short_name: "Gauge",
      description: "Gauge readings for your route, with or without signal.",
      start_url: start,
      scope: start,
      display: "standalone",
      orientation: "portrait",
      background_color: "#f6f8fb",
      theme_color: "#1c2633",
      icons: [
        { src: "/field-icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/field-icon-512.png", sizes: "512x512", type: "image/png" },
        { src: "/field-icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    },
    { headers: { "content-type": "application/manifest+json", "cache-control": "private, max-age=3600" } },
  );
}
