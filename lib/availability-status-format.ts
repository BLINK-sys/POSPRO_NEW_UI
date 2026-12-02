/**
 * Форматирование текста шильдика статуса наличия.
 *
 * Обычный статус: возвращает `status_name`.
 * Статус с «Поступлением» (`is_arrival_status`): сервер считает срок
 * поставки N+T (services/availability.py) и отдаёт `delivery_total_days`
 * (или `delivery_known=false`, если срок поставщика неизвестен), а формат
 * берётся из `delivery_format`:
 *   range → «Под заказ, 8–11 дней» (от N+T до ⌈(N+T)×1,3⌉)
 *   date  → «Ожидается — 10.12.2026» (сегодня + N+T)
 * Дата считается на клиенте при рендере — «живая», не устаревает в кэше.
 *
 * Старые ответы без delivery_* (кэш/fallback /check) — прежнее поведение:
 * сегодня + arrival_days.
 */

interface ArrivalStatusFields {
  status_name: string
  is_arrival_status?: boolean | null
  arrival_days?: number | null
  delivery_format?: "range" | "date" | string | null
  delivery_known?: boolean | null
  delivery_total_days?: number | null
}

function pluralDays(n: number): string {
  const m100 = Math.abs(n) % 100
  if (m100 >= 11 && m100 <= 14) return "дней"
  const m10 = m100 % 10
  if (m10 === 1) return "день"
  if (m10 >= 2 && m10 <= 4) return "дня"
  return "дней"
}

function formatDate(base: Date, addDays: number): string {
  const target = new Date(base)
  target.setDate(target.getDate() + addDays)
  const dd = String(target.getDate()).padStart(2, "0")
  const mm = String(target.getMonth() + 1).padStart(2, "0")
  return `${dd}.${mm}.${target.getFullYear()}`
}

export function formatAvailabilityStatusLabel(status: ArrivalStatusFields, now: Date = new Date()): string {
  if (!status.is_arrival_status) return status.status_name

  // Новый формат: срок посчитан сервером
  if (status.delivery_known !== undefined && status.delivery_known !== null) {
    if (!status.delivery_known || status.delivery_total_days == null) {
      return `${status.status_name}, срок уточнит менеджер`
    }
    const total = status.delivery_total_days
    if (status.delivery_format === "date") {
      return `${status.status_name} — ${formatDate(now, total)}`
    }
    if (total <= 0) return status.status_name
    const hi = Math.ceil(total * 1.3)
    if (hi <= total) return `${status.status_name}, ${total} ${pluralDays(total)}`
    return `${status.status_name}, ${total}–${hi} ${pluralDays(hi)}`
  }

  // Старый формат (без серверного срока)
  const days = status.arrival_days
  if (days === null || days === undefined || days < 0) return status.status_name
  return `${status.status_name} - ${formatDate(now, days)}`
}
