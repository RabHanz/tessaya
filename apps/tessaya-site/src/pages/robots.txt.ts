import type { APIRoute } from "astro";

// The domain is a setting (astro.config.mjs), so the sitemap line appears only when it is set.
export const GET: APIRoute = ({ site }) =>
  new Response(
    `User-agent: *\nAllow: /\n${site ? `\nSitemap: ${new URL("sitemap.xml", site).href}\n` : ""}`,
  );
