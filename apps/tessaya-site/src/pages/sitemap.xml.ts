import type { APIRoute } from "astro";

const pages = Object.keys(import.meta.glob("./**/*.astro"))
  .map((file) => file.slice(2).replace(/(index)?\.astro$/, ""))
  .filter((path) => path !== "404")
  .sort();

/** Every page of the site. A sitemap needs whole addresses, so it lists none until the domain is set. */
export const GET: APIRoute = ({ site }) => {
  const urls = site
    ? pages.map((path) => `  <url><loc>${new URL(path, site).href}</loc></url>\n`)
    : [];
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("")}</urlset>\n`,
  );
};
