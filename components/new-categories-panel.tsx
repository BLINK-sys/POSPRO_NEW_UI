"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  type Category,
  type NewCategory,
  acceptNewCategory,
  getNewCategories,
  mergeNewCategory,
} from "@/app/actions/categories"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useToast } from "@/hooks/use-toast"
import { Check, GitMerge, Loader2, Search } from "lucide-react"
import { cn } from "@/lib/utils"

/**
 * Таб «Новые категории»: категории, которые синхронизация поставщика
 * создала сама (их имени не нашлось ни в алиасах, ни среди наших
 * категорий). Создаются скрытыми — вместе с товарами. Менеджер решает:
 *  - слить в существующую (всю ветку или только этот узел) — создаётся
 *    алиас, следующая синхронизация сразу кладёт товары в выбранную;
 *  - принять как новую — категория включается.
 */
export function NewCategoriesPanel({
  allCategories,
  onChanged,
}: {
  allCategories: Category[]
  onChanged: () => void
}) {
  const [items, setItems] = useState<NewCategory[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [mergeFor, setMergeFor] = useState<NewCategory | null>(null)
  const { toast } = useToast()

  const load = useCallback(async () => {
    setLoading(true)
    setItems(await getNewCategories())
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  const afterChange = async () => {
    await load()
    onChanged()
  }

  const handleAccept = async (cat: NewCategory, withChildren: boolean) => {
    setBusyId(cat.id)
    const res = await acceptNewCategory(cat.id, withChildren)
    setBusyId(null)
    if (res.error) {
      toast({ variant: "destructive", title: "Ошибка", description: res.error })
      return
    }
    toast({ title: "Категория принята", description: res.message })
    afterChange()
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-10 text-sm text-gray-500">
        <Loader2 className="h-4 w-4 animate-spin mr-2" /> Загрузка…
      </div>
    )
  }

  if (items.length === 0) {
    return (
      <p className="text-center text-sm text-muted-foreground py-8">
        Новых категорий нет — все категории поставщиков разобраны.
      </p>
    )
  }

  const childrenCount = (id: number) => items.filter((c) => c.parent_id === id).length

  return (
    <div className="space-y-2">
      <p className="text-xs text-gray-500">
        Эти категории создала синхронизация поставщика — они и их товары скрыты с сайта,
        пока вы не разберёте их здесь.
      </p>
      {items.map((cat) => {
        const kids = childrenCount(cat.id)
        return (
          <div
            key={cat.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 px-3 py-2"
            style={{ marginLeft: cat.parent_is_new ? 24 : 0 }}
          >
            <div className="min-w-0">
              <div className="text-sm font-medium truncate">
                {cat.path.slice(0, -1).length > 0 && (
                  <span className="text-gray-400">{cat.path.slice(0, -1).join(" › ")} › </span>
                )}
                {cat.name}
              </div>
              <div className="text-xs text-gray-500">
                товаров: {cat.products_count}
                {kids > 0 && ` · подкатегорий: ${kids}`}
                {cat.sources.length > 0 &&
                  ` · из: ${Array.from(new Set(cat.sources.map((s) => s.source || "вручную"))).join(", ")}`}
              </div>
            </div>
            <div className="flex gap-2 shrink-0">
              <Button
                variant="outline"
                size="sm"
                disabled={busyId === cat.id}
                onClick={() => setMergeFor(cat)}
                className="rounded-lg"
              >
                <GitMerge className="h-4 w-4 mr-1" /> Слить в…
              </Button>
              <Button
                size="sm"
                disabled={busyId === cat.id}
                onClick={() => handleAccept(cat, true)}
                className="rounded-lg bg-brand-yellow text-black hover:bg-yellow-500"
                title={kids > 0 ? "Принять вместе с подкатегориями и включить" : "Принять и включить"}
              >
                {busyId === cat.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4 mr-1" />}
                Принять
              </Button>
            </div>
          </div>
        )
      })}

      {mergeFor && (
        <MergeDialog
          source={mergeFor}
          hasChildren={childrenCount(mergeFor.id) > 0}
          allCategories={allCategories}
          onClose={() => setMergeFor(null)}
          onDone={() => { setMergeFor(null); afterChange() }}
        />
      )}
    </div>
  )
}

function MergeDialog({
  source,
  hasChildren,
  allCategories,
  onClose,
  onDone,
}: {
  source: NewCategory
  hasChildren: boolean
  allCategories: Category[]
  onClose: () => void
  onDone: () => void
}) {
  const [query, setQuery] = useState("")
  const [targetId, setTargetId] = useState<number | null>(null)
  const [withChildren, setWithChildren] = useState(true)
  const [saving, setSaving] = useState(false)
  const { toast } = useToast()

  // Плоский список существующих (не новых) категорий с путём
  const options = useMemo(() => {
    const byId = new Map(allCategories.map((c) => [c.id, c]))
    const pathOf = (c: Category) => {
      const names: string[] = []
      let cur: Category | undefined = c
      let guard = 0
      while (cur && guard++ < 64) {
        names.unshift(cur.name)
        cur = cur.parent_id ? byId.get(cur.parent_id) : undefined
      }
      return names.join(" › ")
    }
    return allCategories
      .filter((c) => !c.is_new && c.id !== source.id)
      .map((c) => ({ id: c.id, label: pathOf(c) }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru"))
  }, [allCategories, source.id])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options
    return list.slice(0, 80)
  }, [options, query])

  const submit = async () => {
    if (!targetId) return
    setSaving(true)
    const res = await mergeNewCategory(source.id, targetId, hasChildren ? withChildren : true)
    setSaving(false)
    if (res.error) {
      toast({ variant: "destructive", title: "Ошибка", description: res.error })
      return
    }
    toast({ title: "Категория слита", description: res.message })
    onDone()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-xl w-[95vw]">
        <DialogHeader>
          <DialogTitle>Слить «{source.name}»</DialogTitle>
          <DialogDescription>
            Товары переедут в выбранную категорию, а следующая синхронизация поставщика
            будет сразу класть их туда.
          </DialogDescription>
        </DialogHeader>

        {hasChildren && (
          <div className="flex items-center justify-between rounded-lg border bg-gray-50 p-3">
            <div>
              <Label htmlFor="withChildren">Вместе со всеми подкатегориями</Label>
              <p className="text-xs text-gray-500 mt-0.5">
                {withChildren
                  ? "Вся ветка вольётся в выбранную категорию"
                  : "Сливается только этот узел, подкатегории переедут под выбранную и останутся в «Новых»"}
              </p>
            </div>
            <Switch id="withChildren" checked={withChildren} onCheckedChange={setWithChildren} />
          </div>
        )}

        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Найти категорию…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-9"
            autoFocus
          />
        </div>
        <div className="max-h-72 overflow-y-auto rounded-lg border divide-y">
          {filtered.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => setTargetId(o.id)}
              className={cn(
                "w-full text-left px-3 py-2 text-sm hover:bg-gray-50",
                targetId === o.id && "bg-yellow-50 font-medium",
              )}
            >
              {o.label}
            </button>
          ))}
          {filtered.length === 0 && (
            <p className="px-3 py-4 text-sm text-gray-500">Ничего не найдено</p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} className="rounded-lg">Отмена</Button>
          <Button
            onClick={submit}
            disabled={!targetId || saving}
            className="rounded-lg bg-brand-yellow text-black hover:bg-yellow-500"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Слить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
