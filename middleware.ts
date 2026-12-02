import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || "https://pospro-new-server.onrender.com"

// Декодирует exp claim JWT без проверки подписи — только для определения
// «протух / не протух» на фронте. Edge runtime: используем atob, не Buffer.
function isJwtExpired(token: string, skewSec = 10): boolean {
  try {
    const payloadPart = token.split(".")[1]
    if (!payloadPart) return true
    const base64 = payloadPart.replace(/-/g, "+").replace(/_/g, "/")
    const padded = base64 + "===".slice((base64.length + 3) % 4)
    const payload = JSON.parse(atob(padded))
    if (typeof payload.exp !== "number") return true
    const nowSec = Math.floor(Date.now() / 1000)
    return payload.exp - skewSec <= nowSec
  } catch {
    return true
  }
}

const COOKIE_OPTS_HTTP = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
}

const COOKIE_OPTS_CLIENT = {
  httpOnly: false,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
}

const ACCESS_MAX_AGE = 60 * 60 * 24 * 7   // 7 дней (cookie-уровень; JWT exp 30 мин)
const REFRESH_MAX_AGE = 60 * 60 * 24 * 30 // 30 дней

// Bot UA-pattern. Покрывает основные краулеры: Googlebot, Bingbot, Yandex,
// PetalBot, Ahrefs, Amazonbot, CCBot, GPTBot и общие токены вроде "bot",
// "crawl", "spider". Не идеален, но в обычных пределах — этого достаточно,
// чтобы отсечь 70%+ автоматического трафика.
const BOT_UA_PATTERN = /bot|crawl|spider|slurp|googlebot|petalbot|ahrefs|yandex|baidu|bingbot|duckduckbot|amazonbot|ccbot|gptbot|claudebot|facebookexternalhit|twitterbot|linkedinbot|telegrambot|discordbot|whatsapp|semrush|mj12bot/i

// ── Редиректы 301/302 (SEO: стоп-лист, новое дерево, старый Битрикс) ─────
// Карта собирается на бэке (services/redirects.py): таблица url_redirect +
// скрытые товары (301 «навсегда» / 302 «временно» → категория) + выключенные
// категории (302 → включённый предок). Держим её в памяти процесса и
// обновляем раз в 5 минут в фоне — обычные страницы не ждут бэк.
type RedirectEntry = [string, number, string] // [target, code, kind t|p|c]
const REDIRECT_TTL_MS = 5 * 60 * 1000
const redirectState: {
  map: Map<string, RedirectEntry> | null
  at: number
  loading: Promise<void> | null
  hits: Map<string, number>
} = { map: null, at: 0, loading: null, hits: new Map() }

async function loadRedirectMap(): Promise<void> {
  // Счётчики переходов по табличным редиректам — пачкой вместе с обновлением
  if (redirectState.hits.size > 0) {
    const hits = Object.fromEntries(redirectState.hits)
    redirectState.hits = new Map()
    fetch(`${API_BASE_URL}/api/public/redirect-hits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hits }),
      cache: 'no-store',
    }).catch(() => {})
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 8000)
  try {
    const res = await fetch(`${API_BASE_URL}/api/public/redirect-map`, {
      cache: 'no-store',
      signal: ctrl.signal,
    })
    if (res.ok) {
      const data = await res.json()
      const items = (data?.items || {}) as Record<string, RedirectEntry>
      redirectState.map = new Map(Object.entries(items))
      redirectState.at = Date.now()
    }
  } catch {
    // бэк недоступен — остаёмся со старой картой
  } finally {
    clearTimeout(timer)
  }
}

async function getRedirectMap(): Promise<Map<string, RedirectEntry> | null> {
  const stale = Date.now() - redirectState.at > REDIRECT_TTL_MS
  if (stale && !redirectState.loading) {
    redirectState.loading = loadRedirectMap().finally(() => { redirectState.loading = null })
  }
  // Первый запрос после старта ждёт карту (не дольше 2.5 с), дальше — фон
  if (!redirectState.map && redirectState.loading) {
    await Promise.race([redirectState.loading, new Promise((r) => setTimeout(r, 2500))])
  }
  return redirectState.map
}

// Роль из JWT без проверки подписи — только чтобы не уводить сотрудников
// со скрытых страниц (они видят их с бейджем «СКРЫТ»). Подделка cookie
// ничего не даст: бэк сам проверяет JWT и гостю скрытое не отдаёт.
function isStaffRequest(request: NextRequest): boolean {
  const token = request.cookies.get('jwt-token')?.value || request.cookies.get('jwt-token-client')?.value
  if (!token) return false
  try {
    const part = token.split('.')[1]
    if (!part) return false
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const payload = JSON.parse(atob(base64 + '==='.slice((base64.length + 3) % 4)))
    return payload?.role === 'admin' || payload?.role === 'system'
  } catch {
    return false
  }
}

export async function middleware(request: NextRequest) {
  // Внешний try/catch — defense-in-depth. Любая ошибка middleware = страница
  // отдаётся без авто-рефреша/трекинга, но не падает 500. Лучше тихая
  // деградация чем crash-loop под нагрузкой ботов.
  try {
    const pathname = request.nextUrl.pathname

    // ── Канонический домен (SEO П.1) ───────────────────────────────────
    // На Render фронт живёт на pospro-new-ui.onrender.com (технический
    // адрес). Поисковики видели сайт на двух хостах с одинаковым
    // контентом → каннибализм в выдаче. Отдаём 301 на pospro.kz с
    // тем же путём и query. Делаем ДО всего остального, чтобы редирект
    // работал и для ботов, и для статики, и для любых API-ссылок с
    // онрендер-хоста.
    const host = request.headers.get('host') || ''
    if (host.includes('onrender.com')) {
      const url = request.nextUrl.clone()
      url.protocol = 'https:'
      url.host = 'pospro.kz'
      url.port = ''
      return NextResponse.redirect(url, 301)
    }

    // ── Редиректы по карте (и для ботов — им они важнее всего) ─────────
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      !pathname.startsWith('/api') &&
      !pathname.startsWith('/_next') &&
      !pathname.startsWith('/admin') &&
      !pathname.startsWith('/auth') &&
      !pathname.includes('.')
    ) {
      const map = await getRedirectMap()
      if (map && map.size > 0) {
        const key = pathname.endsWith('/') ? pathname : `${pathname}/`
        const hit = map.get(key)
        // Табличные (старый адрес → новый) — для всех; скрытые товары и
        // выключенные категории сотрудник открывает как есть.
        if (hit && (hit[2] === 't' || !isStaffRequest(request))) {
          const [target, code, kind] = hit
          if (kind === 't') redirectState.hits.set(key, (redirectState.hits.get(key) || 0) + 1)
          const url = request.nextUrl.clone()
          url.pathname = target
          return NextResponse.redirect(url, code === 302 ? 302 : 301)
        }
      }
    }

    // ── Техническое обслуживание ───────────────────────────────────────
    // Owner нажал «Выключить магазин» → ВСЕ кроме owner видят страницу-
    // заглушку на любом URL, включая админку. Менеджеры/админы в это
    // время не могут ничего делать — именно так и задумано.
    //
    // Из блокировки исключаем только то, без чего owner не сможет сам
    // вернуться:
    //   - /auth/*         — страница логина
    //   - /api/*          — чтобы POST /auth/login работал, чтобы фронт
    //                       мог прочитать /api/public/maintenance-status,
    //                       и чтобы /admin/shop-control смог включить
    //                       магазин обратно (все API-запросы — через
    //                       Next-прокси в этом же пути)
    //   - /_next/*        — статика Next (CSS/JS) для /auth и заглушки
    //   - /maintenance    — сама заглушка
    //   - пути с точкой   — любые файлы (favicon, картинки)
    const isExemptPath =
      pathname.startsWith('/auth') ||
      pathname.startsWith('/api') ||
      pathname.startsWith('/_next') ||
      pathname === '/maintenance' ||
      pathname.startsWith('/maintenance/') ||
      pathname.includes('.')
    if (!isExemptPath) {
      // 1) быстро читаем статус из публичной ручки с коротким ISR
      let maintenanceEnabled = false
      try {
        const res = await fetch(
          `${API_BASE_URL}/api/public/maintenance-status`,
          { next: { revalidate: 20 } },
        )
        if (res.ok) {
          const data = await res.json()
          maintenanceEnabled = Boolean(data?.enabled)
        }
      } catch {
        // если бэк недоступен — не блокируем сайт
      }
      if (maintenanceEnabled) {
        // 2) owner получает нормальную страницу
        let viewerIsOwner = false
        try {
          const raw = request.cookies.get('user-data')?.value
          if (raw) {
            const parsed = JSON.parse(raw)
            viewerIsOwner = Boolean(parsed?.is_owner)
          }
        } catch { /* не owner */ }
        if (!viewerIsOwner) {
          const url = request.nextUrl.clone()
          url.pathname = '/maintenance'
          url.search = ''
          // Прокидываем флаг в request headers — root-layout его читает
          // через `headers()` и отключает ConditionalLayout (чтобы не
          // показать Header/Footer поверх заглушки). pathname после
          // rewrite остаётся исходным, поэтому через usePathname()
          // определить maintenance-страницу нельзя.
          const requestHeaders = new Headers(request.headers)
          requestHeaders.set('x-maintenance', '1')
          return NextResponse.rewrite(url, {
            request: { headers: requestHeaders },
            status: 503,
            headers: { 'Retry-After': '3600' },
          })
        }
      }
    }

    // Только страницы, не API/статика — статика тоже триггерит middleware
    // если попадает в matcher; точечно фильтруем.
    if (
      pathname.startsWith('/api') ||
      pathname.startsWith('/_next') ||
      pathname.includes('.')
    ) {
      return NextResponse.next()
    }

    // ── Bot-фильтр ──────────────────────────────────────────────────────
    // Боты не логинятся — refresh-логика им не нужна. И трекать их в
    // site_visitors смысла нет, дашборд их всё равно фильтрует. Сразу
    // отдаём страницу без побочных HTTP-вызовов в Flask.
    const ua = request.headers.get('user-agent') || ''
    if (BOT_UA_PATTERN.test(ua)) {
      return NextResponse.next()
    }

    // ── Авто-рефреш access-токена ────────────────────────────────────────
    // Срабатывает ТОЛЬКО если у клиента есть refresh-cookie (т.е. он
    // когда-то логинился). Боты без cookies сюда не заходят — для них
    // middleware = только трекинг визита.
    const accessToken = request.cookies.get('jwt-token')?.value
    const refreshToken = request.cookies.get('jwt-refresh-token')?.value

    let refreshResult: 'ok' | 'dead' | null = null
    let newAccess: string | null = null
    let newRefresh: string | null = null

    if (refreshToken && (!accessToken || isJwtExpired(accessToken))) {
      try {
        // 5-секундный таймаут на refresh: на free Render бэк может уйти
        // в cold start на 30+ секунд. Без таймаута middleware зависает,
        // запросы копятся, потенциально OOM.
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 5000)
        let res: Response | null = null
        try {
          res = await fetch(`${API_BASE_URL}/auth/refresh`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${refreshToken}` },
            signal: ctrl.signal,
          })
        } finally {
          clearTimeout(timer)
        }
        if (res && res.ok) {
          const data = await res.json()
          if (data.token) {
            newAccess = data.token as string
            newRefresh = (data.refresh_token as string) || null
            refreshResult = 'ok'
            request.cookies.set('jwt-token', newAccess)
            request.cookies.set('jwt-token-client', newAccess)
            if (newRefresh) request.cookies.set('jwt-refresh-token', newRefresh)
          }
        } else if (res && (res.status === 401 || res.status === 403)) {
          refreshResult = 'dead'
          request.cookies.delete('jwt-token')
          request.cookies.delete('jwt-token-client')
          request.cookies.delete('jwt-refresh-token')
          request.cookies.delete('user-data')
        }
      } catch {
        // Network/timeout/abort — пропускаем, попробуем на следующем
      }
    }

    const response = NextResponse.next({
      request: { headers: request.headers },
    })

    if (refreshResult === 'ok' && newAccess) {
      response.cookies.set('jwt-token', newAccess, { ...COOKIE_OPTS_HTTP, maxAge: ACCESS_MAX_AGE })
      response.cookies.set('jwt-token-client', newAccess, { ...COOKIE_OPTS_CLIENT, maxAge: ACCESS_MAX_AGE })
      if (newRefresh) {
        response.cookies.set('jwt-refresh-token', newRefresh, { ...COOKIE_OPTS_HTTP, maxAge: REFRESH_MAX_AGE })
      }
    } else if (refreshResult === 'dead') {
      response.cookies.delete('jwt-token')
      response.cookies.delete('jwt-token-client')
      response.cookies.delete('jwt-refresh-token')
      response.cookies.delete('user-data')
    }

    // ── Трекинг визитов (как было) ───────────────────────────────────────
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      || request.headers.get('x-real-ip')
      || 'unknown'
    const userAgent = request.headers.get('user-agent') || ''
    fetch(`${API_BASE_URL}/api/track-visit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, user_agent: userAgent }),
    }).catch(() => {})

    return response
  } catch {
    // Что-то совсем неожиданное — отдаём страницу как есть
    return NextResponse.next()
  }
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
