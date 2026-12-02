/** @type {import('next').NextConfig} */
const nextConfig = {
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  trailingSlash: true,
  experimental: {
    serverActions: {
      bodySizeLimit: '500mb',
    },
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '8e191e4bcc63.ngrok-free.app',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'a4550e922a9f.ngrok-free.app',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'hebbkx1anhila5yf.public.blob.vercel-storage.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: '*.onrender.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'pospro.kz',
        port: '',
        pathname: '/**',
      },
    ],
    unoptimized: true,
    dangerouslyAllowSVG: true,
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
  },
  // Редиректы старых адресов Битрикса (4085 шт.) переехали в БД — таблица
  // url_redirect, reason='bitrix'. Отдаёт их middleware.ts по карте
  // /api/public/redirect-map вместе с редиректами скрытых товаров и
  // категорий (цепочки склеиваются в один прыжок). Управление —
  // /admin/catalog/redirects.
  // Security headers — минимум по аудиту: HSTS, запрет чужих iframe
  // и запрет MIME-sniffing. Применяем ко всем путям.
  // HSTS 1 год + subdomains — у нас уже давно только https, downgrade
  // не планируется. SAMEORIGIN — мы pospro.kz в чужой iframe не вставляем
  // (все наши <iframe> указывают на внешние сервисы, не наоборот),
  // PosProDesk и превью медиа живут в нашем же origin.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
        ],
      },
      // llms.txt — подсказка для ChatGPT/Perplexity/Claude и других LLM.
      // Явный text/plain с UTF-8, чтобы кириллица читалась без сюрпризов,
      // и Cache-Control с короткой свежестью (обновляем вручную по правкам
      // от аудитора) + долгий stale-while-revalidate для CDN.
      {
        source: '/llms.txt',
        headers: [
          { key: 'Content-Type', value: 'text/plain; charset=utf-8' },
          { key: 'Cache-Control', value: 'public, max-age=300, stale-while-revalidate=86400' },
        ],
      },
    ]
  },
}

export default nextConfig
