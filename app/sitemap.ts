import type { MetadataRoute } from "next"

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || "https://pospro-new-server.onrender.com"

// Канонический домен; падаем сразу на pospro.kz (не на onrender), чтобы
// в sitemap никогда не утекли адреса технической копии.
const baseUrl = process.env.NEXT_PUBLIC_SITE_URL
  || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null)
  || "https://pospro.kz"

// Google кладёт предел 50 000 URL на одну карту. Аудитор прислал жалобу
// 24.11 — у нас было 65k в одной sitemap.xml. Берём 40k с запасом (на рост
// каталога до следующего пересчёта кэша). Next 14 сам рендерит индекс с
// подкартами /sitemap/{id}.xml когда есть generateSitemaps().
const CHUNK_SIZE = 40000

type SitemapSlugs = {
  products?: string[]
  categories?: string[]
}

// Один общий fetch с revalidate — Next кэширует ответ на 1 час, поэтому
// generateSitemaps() и каждый вызов sitemap({id}) бьют по кэшу, а не
// по API N раз. Если API упал — отдаём пустое и строим хотя бы главную.
async function fetchSlugs(): Promise<SitemapSlugs> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/public/sitemap-slugs`, {
      next: { revalidate: 3600 },
    })
    if (!res.ok) return {}
    return (await res.json()) as SitemapSlugs
  } catch {
    return {}
  }
}

// Next 14 читает длину массива и генерит столько подкарт + индекс.
// Возвращаем {id: 0..N}. Важно: `id` число, не строка.
export async function generateSitemaps(): Promise<{ id: number }[]> {
  const { products = [] } = await fetchSlugs()
  const chunks = Math.max(1, Math.ceil(products.length / CHUNK_SIZE))
  return Array.from({ length: chunks }, (_, id) => ({ id }))
}

export default async function sitemap({
  id,
}: {
  id: number
}): Promise<MetadataRoute.Sitemap> {
  // ВАЖНО: все URL со слэшом в конце — соответствует trailingSlash:true
  // в next.config и canonical, который рендерит Next. Иначе Google
  // засчитает каждый URL как редиректный.
  //
  // lastModified: ставим только главной (её редко переоткрываем). Для
  // карточек не ставим — пусть Google сам решает по контенту; иначе
  // «все обновились прямо сейчас» обесценит поле.
  const { products = [], categories = [] } = await fetchSlugs()

  const entries: MetadataRoute.Sitemap = []

  // Главная и все категории — в первой подкарте. Категорий ~1700,
  // легко помещаются вместе с первыми товарами в лимит 50k.
  if (id === 0) {
    entries.push({
      url: `${baseUrl}/`,
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 1,
    })
    for (const slug of categories) {
      if (slug) {
        entries.push({
          url: `${baseUrl}/category/${encodeURIComponent(slug)}/`,
          changeFrequency: "weekly",
          priority: 0.8,
        })
      }
    }
  }

  const start = id * CHUNK_SIZE
  const end = start + CHUNK_SIZE
  for (const slug of products.slice(start, end)) {
    if (slug) {
      entries.push({
        url: `${baseUrl}/product/${encodeURIComponent(slug)}/`,
        changeFrequency: "weekly",
        priority: 0.7,
      })
    }
  }

  return entries
}
