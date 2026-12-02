import { NextResponse } from "next/server"

const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL || "https://pospro-new-server.onrender.com"

const baseUrl =
  process.env.NEXT_PUBLIC_SITE_URL
  || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null)
  || "https://pospro.kz"

// Должен совпадать с CHUNK_SIZE в app/sitemap.ts
const CHUNK_SIZE = 40000

/**
 * Sitemap-индекс по адресу /sitemap.xml.
 *
 * Next 14 с `trailingSlash:true` сам ТОЛЬКО подкарты из generateSitemaps()
 * отдаёт по `/sitemap/{id}.xml`, но корневой индекс не создаёт. Аудитор
 * (ТЗ #4468) требует именно `https://pospro.kz/sitemap.xml` — рендерим
 * его сами здесь, перечисляя подкарты.
 *
 * Количество подкарт считаем так же, как `generateSitemaps()` —
 * `ceil(products / CHUNK_SIZE)`, минимум 1.
 */
export const revalidate = 3600

export async function GET() {
  let productsCount = 0
  try {
    const res = await fetch(`${API_BASE_URL}/api/public/sitemap-slugs`, {
      next: { revalidate: 3600 },
    })
    if (res.ok) {
      const data = (await res.json()) as { products?: string[] }
      productsCount = data.products?.length ?? 0
    }
  } catch {
    // API упал — отдадим индекс хотя бы на одну подкарту
  }

  const chunks = Math.max(1, Math.ceil(productsCount / CHUNK_SIZE))
  const lastmod = new Date().toISOString()

  const items = Array.from({ length: chunks }, (_, i) => {
    const loc = `${baseUrl}/sitemap/${i}.xml`
    return `  <sitemap>\n    <loc>${loc}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </sitemap>`
  }).join("\n")

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `${items}\n` +
    `</sitemapindex>\n`

  return new NextResponse(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  })
}
