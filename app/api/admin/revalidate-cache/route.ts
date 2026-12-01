import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { revalidateTag, revalidatePath } from 'next/cache'

/**
 * Утилита инвалидации Next.js `unstable_cache`. Нужна когда поведение бэка
 * поменялось (не данные, которые бы триггерили `revalidateTag` на обычных
 * мутациях), а фронт продолжает отдавать старый кэш TTL 1ч. Пример —
 * SEO-правки гостевых эндпоинтов 2026-12-01 без изменения данных.
 *
 * POST /api/admin/revalidate-cache  { tags: ["homepage", "footer"], paths: ["/"] }
 * Только для admin+system — gating по JWT cookie.
 */
export async function POST(request: NextRequest) {
  const token = cookies().get('jwt-token')?.value
  if (!token) {
    return NextResponse.json({ error: 'Не авторизован' }, { status: 401 })
  }

  // Минимальная проверка роли — payload JWT (base64url, без подписи).
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
    if (payload?.role !== 'admin' && payload?.role !== 'system') {
      return NextResponse.json({ error: 'Доступ только admin/system' }, { status: 403 })
    }
  } catch {
    return NextResponse.json({ error: 'Невалидный токен' }, { status: 401 })
  }

  try {
    const body = await request.json().catch(() => ({})) as { tags?: string[]; paths?: string[] }
    const tags = Array.isArray(body.tags) ? body.tags.filter(t => typeof t === 'string') : []
    const paths = Array.isArray(body.paths) ? body.paths.filter(p => typeof p === 'string') : []
    for (const t of tags) revalidateTag(t)
    for (const p of paths) revalidatePath(p)
    return NextResponse.json({ ok: true, revalidated: { tags, paths } })
  } catch (error) {
    console.error('Error revalidating cache:', error)
    return NextResponse.json({ error: 'Ошибка инвалидации' }, { status: 500 })
  }
}
