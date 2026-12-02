import { EyeOff } from "lucide-react"
import { cn } from "@/lib/utils"

/**
 * Бейджик «СКРЫТ» — видят только сотрудники (гостям скрытое вообще не
 * приходит с бэка). Ставится на товар/категорию, которые скрыты с сайта:
 * вручную, выключенной категорией или автоматикой поставщиков.
 */
export function HiddenBadge({ className, title }: { className?: string; title?: string }) {
  return (
    <span
      title={title || "Скрыто с сайта — гости этого не видят"}
      className={cn(
        "inline-flex items-center gap-1 rounded-full bg-gray-800 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white",
        className,
      )}
    >
      <EyeOff className="h-3 w-3" />
      Скрыт
    </span>
  )
}
