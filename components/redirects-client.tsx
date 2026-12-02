"use client"

/**
 * Админка редиректов 301/302 (бэк: routes/redirects.py, services/redirects.py).
 *
 * Две вкладки:
 * - «Таблица» — явные редиректы url_redirect (Битрикс, слияния/удаления
 *   категорий, новое дерево, ручные): поиск, фильтр по причине, добавление,
 *   удаление, счётчик переходов.
 * - «Автоматические» — вычисляются на лету из скрытых товаров и выключенных
 *   категорий, только просмотр.
 * Сверху — «Проверить адрес»: что получит гость по ссылке.
 */
import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { ArrowLeft, ArrowRight, Loader2, Plus, Search, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { useToast } from "@/hooks/use-toast"
import { crmDelete, crmGet, crmPost } from "@/lib/crm-fetch"

interface RedirectRow {
  id: number
  source: string
  target: string
  code: number
  reason: string
  note: string | null
  created_at: string | null
  hits: number
  last_hit_at: string | null
}

interface ComputedRow {
  source: string
  target: string
  code: number
  kind: "p" | "c"
}

const REASON_LABEL: Record<string, string> = {
  bitrix: "Старый сайт (Битрикс)",
  category_merge: "Слияние категорий",
  category_delete: "Удаление категории",
  new_tree: "Новое дерево",
  manual: "Вручную",
}

const PER_PAGE = 50

function CodeBadge({ code }: { code: number }) {
  return code === 301 ? (
    <Badge className="bg-green-100 text-green-800 hover:bg-green-100">301 навсегда</Badge>
  ) : (
    <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">302 временно</Badge>
  )
}

function fmtDate(s: string | null) {
  if (!s) return "—"
  try {
    return new Date(s).toLocaleDateString("ru-RU")
  } catch {
    return s
  }
}

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / PER_PAGE))
  if (pages <= 1) return null
  return (
    <div className="flex items-center justify-end gap-2 text-sm text-gray-600">
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Назад</Button>
      <span>{page} / {pages}</span>
      <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Вперёд</Button>
    </div>
  )
}

export function RedirectsClient() {
  const { toast } = useToast()

  // ── таблица ──
  const [rows, setRows] = useState<RedirectRow[]>([])
  const [total, setTotal] = useState(0)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [page, setPage] = useState(1)
  const [q, setQ] = useState("")
  const [reason, setReason] = useState("all")
  const [loading, setLoading] = useState(false)

  // ── вычисляемые ──
  const [cRows, setCRows] = useState<ComputedRow[]>([])
  const [cTotal, setCTotal] = useState(0)
  const [cPage, setCPage] = useState(1)
  const [cQ, setCQ] = useState("")
  const [cKind, setCKind] = useState("all")
  const [cCode, setCCode] = useState("all")
  const [summary, setSummary] = useState<{ products_301: number; products_302: number; categories: number } | null>(null)
  const [cLoading, setCLoading] = useState(false)

  // ── диалоги ──
  const [addOpen, setAddOpen] = useState(false)
  const [form, setForm] = useState({ source: "", target: "", code: "301", note: "" })
  const [saving, setSaving] = useState(false)
  const [toDelete, setToDelete] = useState<RedirectRow | null>(null)

  // ── проверка адреса ──
  const [checkPath, setCheckPath] = useState("")
  const [checkResult, setCheckResult] = useState<string | null>(null)

  const loadTable = useCallback(async () => {
    setLoading(true)
    try {
      const sp = new URLSearchParams({ page: String(page), per_page: String(PER_PAGE) })
      if (q.trim()) sp.set("q", q.trim())
      if (reason !== "all") sp.set("reason", reason)
      const data = await crmGet(`/api/admin/redirects?${sp}`)
      setRows(data.items || [])
      setTotal(data.total || 0)
      setCounts(data.reason_counts || {})
    } catch (e: any) {
      toast({ title: "Ошибка загрузки", description: e.message, variant: "destructive" })
    } finally {
      setLoading(false)
    }
  }, [page, q, reason, toast])

  const loadComputed = useCallback(async () => {
    setCLoading(true)
    try {
      const sp = new URLSearchParams({ page: String(cPage), per_page: String(PER_PAGE) })
      if (cQ.trim()) sp.set("q", cQ.trim())
      if (cKind !== "all") sp.set("kind", cKind)
      if (cCode !== "all") sp.set("code", cCode)
      const data = await crmGet(`/api/admin/redirects/computed?${sp}`)
      setCRows(data.items || [])
      setCTotal(data.total || 0)
      setSummary(data.summary || null)
    } catch (e: any) {
      toast({ title: "Ошибка загрузки", description: e.message, variant: "destructive" })
    } finally {
      setCLoading(false)
    }
  }, [cPage, cQ, cKind, cCode, toast])

  useEffect(() => { loadTable() }, [loadTable])
  useEffect(() => { loadComputed() }, [loadComputed])

  const save = async () => {
    setSaving(true)
    try {
      await crmPost("/api/admin/redirects", {
        source: form.source, target: form.target, code: Number(form.code), note: form.note,
      })
      toast({ title: "Редирект сохранён" })
      setAddOpen(false)
      setForm({ source: "", target: "", code: "301", note: "" })
      loadTable()
    } catch (e: any) {
      toast({ title: "Не сохранено", description: e.message, variant: "destructive" })
    } finally {
      setSaving(false)
    }
  }

  const doDelete = async () => {
    if (!toDelete) return
    try {
      await crmDelete(`/api/admin/redirects/${toDelete.id}`)
      toast({ title: "Редирект удалён" })
      setToDelete(null)
      loadTable()
    } catch (e: any) {
      toast({ title: "Не удалено", description: e.message, variant: "destructive" })
    }
  }

  const runCheck = async () => {
    if (!checkPath.trim()) return
    try {
      const data = await crmGet(`/api/admin/redirects/check?path=${encodeURIComponent(checkPath.trim())}`)
      if (!data.redirect) setCheckResult(`${data.path} — редиректа нет, страница открывается как есть`)
      else {
        const kind = data.redirect.kind === "t" ? "таблица" : data.redirect.kind === "p" ? "скрытый товар" : "выключенная категория"
        setCheckResult(`${data.path} → ${data.redirect.target} (${data.redirect.code}, ${kind})`)
      }
    } catch (e: any) {
      setCheckResult(`Ошибка: ${e.message}`)
    }
  }

  const tableTotal = Object.values(counts).reduce((a, b) => a + b, 0)

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Button variant="outline" size="sm" asChild>
          <Link href="/admin/catalog/categories">
            <ArrowLeft className="h-4 w-4 mr-2" />
            К категориям
          </Link>
        </Button>
        <h1 className="text-xl font-bold">Редиректы</h1>
        {(loading || cLoading) && <Loader2 className="h-4 w-4 animate-spin text-gray-400" />}
      </div>

      <p className="text-sm text-gray-600 max-w-3xl">
        Куда уводить посетителя со старых и скрытых адресов. <b>301</b> — навсегда (поисковик заменит
        адрес), <b>302</b> — временно (товар может вернуться). Сотрудники скрытые товары и категории
        открывают как есть, с бейджем «СКРЫТ». Изменения доходят до сайта в течение ~5 минут.
      </p>

      <div className="flex flex-wrap items-center gap-2 max-w-3xl">
        <Input
          value={checkPath}
          onChange={(e) => setCheckPath(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && runCheck()}
          placeholder="Проверить адрес: /product/... или https://pospro.kz/..."
          className="flex-1 min-w-[260px]"
        />
        <Button variant="outline" onClick={runCheck}>
          <Search className="h-4 w-4 mr-2" />
          Проверить
        </Button>
        {checkResult && <div className="w-full text-sm text-gray-700 break-all">{checkResult}</div>}
      </div>

      <Tabs defaultValue="table" className="w-full">
        <TabsList>
          <TabsTrigger value="table">Таблица ({tableTotal})</TabsTrigger>
          <TabsTrigger value="computed">
            Автоматические ({summary ? summary.products_301 + summary.products_302 + summary.categories : "…"})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="table" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={q}
              onChange={(e) => { setQ(e.target.value); setPage(1) }}
              placeholder="Поиск по адресу"
              className="w-72"
            />
            <Select value={reason} onValueChange={(v) => { setReason(v); setPage(1) }}>
              <SelectTrigger className="w-64"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Все причины</SelectItem>
                {Object.entries(REASON_LABEL).map(([k, label]) => (
                  <SelectItem key={k} value={k}>{label} ({counts[k] || 0})</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex-1" />
            <Button
              onClick={() => setAddOpen(true)}
              className="bg-brand-yellow text-black hover:bg-yellow-500"
            >
              <Plus className="h-4 w-4 mr-2" />
              Добавить
            </Button>
          </div>

          <div className="border rounded-lg divide-y bg-white">
            {rows.length === 0 && !loading && (
              <div className="p-6 text-center text-sm text-gray-500">Нет редиректов</div>
            )}
            {rows.map((r) => (
              <div key={r.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="truncate font-mono text-xs" title={r.source}>{r.source}</span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-gray-400" />
                    <span className="truncate font-mono text-xs text-gray-700" title={r.target}>{r.target}</span>
                  </div>
                  <div className="text-xs text-gray-500 mt-0.5">
                    {REASON_LABEL[r.reason] || r.reason} · {fmtDate(r.created_at)}
                    {r.note ? ` · ${r.note}` : ""}
                  </div>
                </div>
                <CodeBadge code={r.code} />
                <div className="w-28 text-right text-xs text-gray-600" title={r.last_hit_at ? `последний: ${fmtDate(r.last_hit_at)}` : ""}>
                  переходов: {r.hits}
                </div>
                <Button variant="ghost" size="icon" onClick={() => setToDelete(r)} title="Удалить">
                  <Trash2 className="h-4 w-4 text-red-500" />
                </Button>
              </div>
            ))}
          </div>
          <Pager page={page} total={total} onPage={setPage} />
        </TabsContent>

        <TabsContent value="computed" className="space-y-3">
          {summary && (
            <div className="flex flex-wrap gap-2 text-sm">
              <Badge variant="outline">Товары навсегда (301): {summary.products_301}</Badge>
              <Badge variant="outline">Товары временно (302): {summary.products_302}</Badge>
              <Badge variant="outline">Выключенные категории (302): {summary.categories}</Badge>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={cQ}
              onChange={(e) => { setCQ(e.target.value); setCPage(1) }}
              placeholder="Поиск по адресу"
              className="w-72"
            />
            <Select value={cKind} onValueChange={(v) => { setCKind(v); setCPage(1) }}>
              <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Товары и категории</SelectItem>
                <SelectItem value="p">Скрытые товары</SelectItem>
                <SelectItem value="c">Выключенные категории</SelectItem>
              </SelectContent>
            </Select>
            <Select value={cCode} onValueChange={(v) => { setCCode(v); setCPage(1) }}>
              <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">301 и 302</SelectItem>
                <SelectItem value="301">Только 301</SelectItem>
                <SelectItem value="302">Только 302</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <p className="text-xs text-gray-500">
            Считаются автоматически: товар снят навсегда (у всех поставщиков — автомастерские или
            запчасти) → 301, иначе 302. Чтобы убрать редирект — откройте товар или включите категорию.
          </p>
          <div className="border rounded-lg divide-y bg-white">
            {cRows.length === 0 && !cLoading && (
              <div className="p-6 text-center text-sm text-gray-500">Нет автоматических редиректов</div>
            )}
            {cRows.map((r) => (
              <div key={r.source} className="flex items-center gap-3 px-3 py-2 text-sm">
                <div className="flex-1 min-w-0 flex items-center gap-2">
                  <span className="truncate font-mono text-xs" title={r.source}>{r.source}</span>
                  <ArrowRight className="h-3 w-3 shrink-0 text-gray-400" />
                  <span className="truncate font-mono text-xs text-gray-700" title={r.target}>{r.target}</span>
                </div>
                <span className="text-xs text-gray-500 w-24 text-right">{r.kind === "p" ? "товар" : "категория"}</span>
                <CodeBadge code={r.code} />
              </div>
            ))}
          </div>
          <Pager page={cPage} total={cTotal} onPage={setCPage} />
        </TabsContent>
      </Tabs>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Добавить редирект</DialogTitle>
            <DialogDescription>
              Адреса — без домена или с ним, слэш в конце добавится сам. Если на старый адрес
              уже вели другие редиректы, они будут перенаправлены сразу на новый.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              value={form.source}
              onChange={(e) => setForm({ ...form, source: e.target.value })}
              placeholder="Откуда: /category/old-slug/"
            />
            <Input
              value={form.target}
              onChange={(e) => setForm({ ...form, target: e.target.value })}
              placeholder="Куда: /category/new-slug/ или /"
            />
            <Select value={form.code} onValueChange={(v) => setForm({ ...form, code: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="301">301 — навсегда</SelectItem>
                <SelectItem value="302">302 — временно</SelectItem>
              </SelectContent>
            </Select>
            <Input
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
              placeholder="Комментарий (необязательно)"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOpen(false)}>Отмена</Button>
            <Button
              onClick={save}
              disabled={saving || !form.source.trim() || !form.target.trim()}
              className="bg-brand-yellow text-black hover:bg-yellow-500"
            >
              {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Сохранить
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!toDelete} onOpenChange={(o) => !o && setToDelete(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Удалить редирект?</DialogTitle>
            <DialogDescription className="break-all">
              {toDelete?.source} → {toDelete?.target}. Старый адрес начнёт отдавать 404
              (или откроется страница, если она есть).
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setToDelete(null)}>Отмена</Button>
            <Button variant="destructive" onClick={doDelete}>Удалить</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
