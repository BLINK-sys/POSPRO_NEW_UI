"use client"

import { useState, useEffect, useCallback, useRef, useMemo } from "react"
import { useRouter, useSearchParams, usePathname } from "next/navigation"
import Image from "next/image"
import { type Product, type PaginatedProducts, deleteProduct, updateProduct } from "@/app/actions/products"
import type { Category } from "@/app/actions/categories"
import type { Brand, Status } from "@/app/actions/meta"
import type { Supplier } from "@/app/actions/suppliers"
import { API_BASE_URL } from "@/lib/api-address"
import { cn } from "@/lib/utils"
import { getSupplierNames } from "@/lib/product-helpers"
import { useAdminUI } from "@/context/admin-ui-context"

// Общие классы для фильтров: лёгкая тень, на hover больше тени, без чёрного
// фокус-кольца. Применяется ко всем SelectTrigger / Button / Input на этой
// странице, чтобы все элементы выглядели одинаково «объёмно».
const FILTER_CONTROL_CLASS =
  "shadow-[0_1px_3px_rgba(0,0,0,0.06)] hover:shadow-[0_4px_10px_rgba(0,0,0,0.10)] " +
  "transition-shadow focus:ring-0 focus:ring-offset-0 focus-visible:ring-0 " +
  "focus-visible:ring-offset-0 focus-visible:outline-none focus-visible:border-gray-300"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import AdminLoading from "@/components/admin-loading"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination"
import { MoreHorizontal, PlusCircle, Search, Filter, ChevronsUpDown, X, LayoutGrid, List, ExternalLink, FileText, Eye, EyeOff } from "lucide-react"
import { ProductEditDialog } from "./product-edit-dialog"
import { useAddToKP } from "@/hooks/use-add-to-kp"
import { useKP } from "@/context/kp-context"
import { DeleteConfirmationDialog } from "./delete-confirmation-dialog"
import { useToast } from "./ui/use-toast"
import { ParentCategoryDialog } from "./parent-category-dialog"
import { ProductStocksDialog } from "./product-stocks-dialog"
import { BrandSelectDialog } from "./brand-select-dialog"

interface ProductsTableProps {
  initialData: PaginatedProducts
  categories: Category[]
  brands: Brand[]
  statuses: Status[]
  suppliers: Supplier[]
}

// Подсказка на бейдже видимости: кем скрыт вручную / почему скрыт автоматикой
function visibilityTitle(product: Product): string {
  if (product.is_visible) return "Кликните чтобы скрыть товар"
  if (product.hidden_manually) {
    const who = product.hidden_by?.name ? `: ${product.hidden_by.name}` : ""
    const when = product.hidden_at ? `, ${new Date(product.hidden_at + (product.hidden_at.endsWith("Z") ? "" : "Z")).toLocaleString("ru-RU")}` : ""
    return `Скрыт работником${who}${when}. Кликните чтобы показать`
  }
  if (product.visibility_reason === "category") return "Скрыт: выключена категория. Кликните чтобы показать"
  if (product.visibility_reason === "suppliers") return "Скрыт автоматически: нет у поставщиков. Кликните чтобы показать"
  return "Кликните чтобы показать товар"
}

export function ProductsTable({
  initialData,
  categories,
  brands,
  statuses,
  suppliers,
}: ProductsTableProps) {
  const { isSidebarCollapsed } = useAdminUI()
  const searchParams = useSearchParams()
  const pathname = usePathname()

  // Restore search/filter state. URL has priority (so deep links / refresh
  // work). When URL is empty (e.g. user came back via router.push from the
  // edit page), fall back to sessionStorage which we keep in sync below.
  const STORAGE_KEY = "admin-products-filters"
  const stored = (() => {
    if (typeof window === "undefined") return null
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY)
      return raw ? JSON.parse(raw) as Record<string, string> : null
    } catch {
      return null
    }
  })()
  const urlHasAnyFilter = ["q", "cat", "status", "brand", "supplier", "vis", "qty", "price", "page", "pp"]
    .some((k) => searchParams.get(k))
  const pickInitial = (urlKey: string, storeKey: string, fallback: string): string => {
    const fromUrl = searchParams.get(urlKey)
    if (fromUrl !== null) return fromUrl
    if (!urlHasAnyFilter && stored && stored[storeKey] !== undefined) return stored[storeKey]
    return fallback
  }

  const initialSearchQuery = pickInitial("q", "q", "")
  const initialCategory = pickInitial("cat", "cat", "all")
  const initialStatus = pickInitial("status", "status", "all")
  const initialBrand = pickInitial("brand", "brand", "all")
  const initialSupplier = pickInitial("supplier", "supplier", "all")
  const initialVisibility = pickInitial("vis", "vis", "all")
  const initialQuantity = pickInitial("qty", "qty", "all")
  const initialPrice = pickInitial("price", "price", "all")
  const initialPageFromUrl = Number(pickInitial("page", "page", "0")) || 0
  const initialPerPageFromUrl = Number(pickInitial("pp", "pp", "0")) || 0

  const [products, setProducts] = useState<Product[]>(initialData.products)
  const [currentPage, setCurrentPage] = useState(initialPageFromUrl || initialData.page || 1)
  const [itemsPerPage, setItemsPerPage] = useState(initialPerPageFromUrl || initialData.per_page || 25)
  const [totalPages, setTotalPages] = useState(initialData.total_pages ?? 1)
  const [totalCount, setTotalCount] = useState(initialData.total_count ?? initialData.products.length)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [deletingProduct, setDeletingProduct] = useState<Product | null>(null)

  // Фильтры
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery)
  // Debounced версия — попадает в loadProducts через useCallback dep.
  // Изменение `searchQuery` (на каждый символ) только перезапускает таймер,
  // запрос летит после 300ms тишины. Дешевле для бэка и плавнее в UI.
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(initialSearchQuery)
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearchQuery(searchQuery), 300)
    return () => clearTimeout(t)
  }, [searchQuery])
  const [categoryFilter, setCategoryFilter] = useState(initialCategory)
  const [statusFilter, setStatusFilter] = useState(initialStatus)
  const [brandFilter, setBrandFilter] = useState(initialBrand)
  const [supplierFilter, setSupplierFilter] = useState(initialSupplier)
  const [visibilityFilter, setVisibilityFilter] = useState(initialVisibility)
  const [quantityFilter, setQuantityFilter] = useState(initialQuantity)
  const [priceFilter, setPriceFilter] = useState(initialPrice)
  const [isCategoryDialogOpen, setIsCategoryDialogOpen] = useState(false)
  const [isBrandDialogOpen, setIsBrandDialogOpen] = useState(false)
  const [stocksProduct, setStocksProduct] = useState<{ id: number; name: string } | null>(null)

  // Пагинация
  const [customItemsPerPage, setCustomItemsPerPage] = useState("")
  const [isCustomItemsPerPage, setIsCustomItemsPerPage] = useState(false)
  const requestIdRef = useRef(0)

  // Режим отображения товаров: классическая таблица или плитка карточек.
  // Сохраняется в localStorage, чтобы пользователь не выбирал заново при возврате.
  const [viewMode, setViewMode] = useState<"table" | "cards">(() => {
    if (typeof window === "undefined") return "table"
    const saved = window.localStorage.getItem("admin-products-view-mode")
    return saved === "cards" ? "cards" : "table"
  })

  useEffect(() => {
    if (typeof window === "undefined") return
    window.localStorage.setItem("admin-products-view-mode", viewMode)
  }, [viewMode])

  const { toast } = useToast()
  const router = useRouter()

  const findCategoryNameById = useCallback(
    (id: number): string | null => {
      const stack = [...categories]
      while (stack.length > 0) {
        const category = stack.pop()!
        if (category.id === id) {
          return category.name
        }
        if (category.children && category.children.length > 0) {
          stack.push(...category.children)
        }
      }
      return null
    },
    [categories]
  )

  const categoryFilterLabel = useMemo(() => {
    if (categoryFilter === "all") {
      return "Все категории"
    }
    if (categoryFilter === "no-category") {
      return "Без категории"
    }
    const numericId = Number(categoryFilter)
    if (Number.isNaN(numericId)) {
      return "Категория"
    }
    return findCategoryNameById(numericId) ?? "Категория"
  }, [categoryFilter, findCategoryNameById])

  const selectedCategoryIdForDialog = useMemo<number | null>(() => {
    if (categoryFilter === "all") {
      return -1
    }
    if (categoryFilter === "no-category") {
      return null
    }
    const numericId = Number(categoryFilter)
    return Number.isNaN(numericId) ? -1 : numericId
  }, [categoryFilter])

  const brandFilterLabel = useMemo(() => {
    if (brandFilter === "all") return "Все бренды"
    if (brandFilter === "no-brand") return "Без бренда"
    const numericId = Number(brandFilter)
    if (Number.isNaN(numericId)) return "Бренд"
    return brands.find((b) => b.id === numericId)?.name ?? "Бренд"
  }, [brandFilter, brands])

  const selectedBrandIdForDialog = useMemo<number | null>(() => {
    if (brandFilter === "all" || brandFilter === "no-brand") return null
    const numericId = Number(brandFilter)
    return Number.isNaN(numericId) ? null : numericId
  }, [brandFilter])

  const handleBrandDialogSelect = (selectedId: number | null) => {
    setBrandFilter(selectedId === null ? "no-brand" : String(selectedId))
  }

  const handleCategoryDialogSelect = (selectedId: number | null) => {
    if (selectedId === -1) {
      setCategoryFilter("all")
    } else if (selectedId === null) {
      setCategoryFilter("no-category")
    } else {
      setCategoryFilter(String(selectedId))
    }
  }

  const handleCategoryFilterReset = () => {
    setCategoryFilter("all")
  }

  const hasActiveFilters =
    searchQuery.trim() !== "" ||
    categoryFilter !== "all" ||
    statusFilter !== "all" ||
    brandFilter !== "all" ||
    supplierFilter !== "all" ||
    visibilityFilter !== "all" ||
    quantityFilter !== "all" ||
    priceFilter !== "all"

  const handleResetAllFilters = () => {
    setSearchQuery("")
    setCategoryFilter("all")
    setStatusFilter("all")
    setBrandFilter("all")
    setSupplierFilter("all")
    setVisibilityFilter("all")
    setQuantityFilter("all")
    setPriceFilter("all")
  }

  // Проверяем обновленный товар из sessionStorage при загрузке компонента
  useEffect(() => {
    const updatedProductData = sessionStorage.getItem("updatedProduct")
    if (updatedProductData) {
      try {
        const updatedProduct = JSON.parse(updatedProductData)
        // Обновляем товар в allProducts через setState
        sessionStorage.removeItem("updatedProduct")
        toast({ title: "Товар обновлен", description: "Данные товара успешно обновлены" })
      } catch (error) {
        console.error("Error parsing updated product data:", error)
      }
    }
  }, [toast])

  // AbortController текущего запроса — каждый новый search прерывает
  // предыдущий на сетевом уровне (не дожидаясь ответа). `requestIdRef`
  // оставляем как safety-belt: даже если abort не сработал, устаревший
  // ответ всё равно не перезатрёт состояние.
  const loadAbortRef = useRef<AbortController | null>(null)
  const loadProducts = useCallback(
    async (pageToLoad: number, perPageValue: number) => {
      const requestId = ++requestIdRef.current
      loadAbortRef.current?.abort()
      const ac = new AbortController()
      loadAbortRef.current = ac
      setIsLoading(true)
      try {
        const params = new URLSearchParams()
        params.set("page", String(pageToLoad))
        params.set("per_page", String(perPageValue))

        if (debouncedSearchQuery.trim()) {
          params.set("search", debouncedSearchQuery.trim())
        }
        if (categoryFilter !== "all") {
          params.set("category_id", categoryFilter)
        }
        if (statusFilter !== "all") {
          params.set("status", statusFilter)
        }
        if (brandFilter !== "all") {
          params.set("brand", brandFilter)
        }
        if (supplierFilter !== "all") {
          params.set("supplier", supplierFilter)
        }
        if (visibilityFilter !== "all") {
          params.set("visibility", visibilityFilter)
        }
        if (quantityFilter !== "all") {
          params.set("quantity", quantityFilter)
        }
        if (priceFilter !== "all") {
          params.set("price", priceFilter)
        }

        const response = await fetch(`/api/admin/products?${params.toString()}`, {
          method: "GET",
          credentials: "include",
          cache: "no-store",
          signal: ac.signal,
        })

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}))
          throw new Error(errorData.message || `HTTP error! status: ${response.status}`)
        }

        const data = await response.json()
        if (requestIdRef.current === requestId) {
          setProducts(data.products ?? [])
          setCurrentPage(data.page ?? pageToLoad)
          setTotalPages(data.total_pages ?? 1)
          setTotalCount(data.total_count ?? (data.products?.length ?? 0))
          if (typeof data.per_page === "number" && data.per_page !== itemsPerPage) {
            setItemsPerPage(data.per_page)
          }
          setError(null)
        }
      } catch (err: any) {
        // AbortError игнорируем — это мы сами отменили предыдущий запрос.
        if (err?.name === "AbortError") return
        console.error("Error loading products:", err)
        if (requestIdRef.current === requestId) {
          const message =
            err instanceof Error ? err.message : "Не удалось загрузить товары"
          setError(message)
          toast({ variant: "destructive", title: "Ошибка", description: message })
        }
      } finally {
        if (requestIdRef.current === requestId) {
          setIsLoading(false)
        }
      }
    },
    [
      debouncedSearchQuery,
      categoryFilter,
      statusFilter,
      brandFilter,
      supplierFilter,
      visibilityFilter,
      quantityFilter,
      priceFilter,
      itemsPerPage,
      toast,
    ]
  )

  const startIndex = (currentPage - 1) * itemsPerPage
  const endIndex = Math.min(startIndex + products.length, totalCount)

  // Initial load: respect the page from URL/sessionStorage (don't reset to 1).
  // After the first render, this effect watches loadProducts (which itself
  // depends on filters) and itemsPerPage — both filter changes and per-page
  // changes should send us back to page 1, but the very first run shouldn't.
  const isInitialLoad = useRef(true)
  useEffect(() => {
    if (isInitialLoad.current) {
      isInitialLoad.current = false
      const startPage = currentPage > 0 ? currentPage : 1
      loadProducts(startPage, itemsPerPage)
      return
    }
    setCurrentPage(1)
    loadProducts(1, itemsPerPage)
  }, [loadProducts, itemsPerPage]) // eslint-disable-line react-hooks/exhaustive-deps

  // Persist search/filters/page to BOTH the URL (for share/refresh) and
  // sessionStorage (so a router.push back from the edit page can restore us
  // even though that push lands on a clean URL).
  useEffect(() => {
    const sp = new URLSearchParams()
    if (searchQuery.trim()) sp.set("q", searchQuery.trim())
    if (categoryFilter !== "all") sp.set("cat", categoryFilter)
    if (statusFilter !== "all") sp.set("status", statusFilter)
    if (brandFilter !== "all") sp.set("brand", brandFilter)
    if (supplierFilter !== "all") sp.set("supplier", supplierFilter)
    if (visibilityFilter !== "all") sp.set("vis", visibilityFilter)
    if (quantityFilter !== "all") sp.set("qty", quantityFilter)
    if (priceFilter !== "all") sp.set("price", priceFilter)
    if (currentPage > 1) sp.set("page", String(currentPage))
    if (itemsPerPage !== 25) sp.set("pp", String(itemsPerPage))
    const qs = sp.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })

    try {
      const snapshot: Record<string, string> = {}
      if (searchQuery.trim()) snapshot.q = searchQuery.trim()
      if (categoryFilter !== "all") snapshot.cat = categoryFilter
      if (statusFilter !== "all") snapshot.status = statusFilter
      if (brandFilter !== "all") snapshot.brand = brandFilter
      if (supplierFilter !== "all") snapshot.supplier = supplierFilter
      if (visibilityFilter !== "all") snapshot.vis = visibilityFilter
      if (quantityFilter !== "all") snapshot.qty = quantityFilter
      if (priceFilter !== "all") snapshot.price = priceFilter
      if (currentPage > 1) snapshot.page = String(currentPage)
      if (itemsPerPage !== 25) snapshot.pp = String(itemsPerPage)
      if (Object.keys(snapshot).length > 0) {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
      } else {
        sessionStorage.removeItem(STORAGE_KEY)
      }
    } catch {/* ignore quota / private mode */}
  }, [searchQuery, categoryFilter, statusFilter, brandFilter, supplierFilter, visibilityFilter, quantityFilter, priceFilter, currentPage, itemsPerPage, pathname, router])

  const getImageUrl = (url: string | null | undefined) => {
    if (!url) return "/placeholder.svg?width=40&height=40"
    if (url.startsWith("http")) return url
    return `${API_BASE_URL}${url}`
  }


  const handleDelete = async () => {
    if (!deletingProduct) return
    try {
      await deleteProduct(deletingProduct.id)
      toast({ title: "Успех!", description: "Товар удалён" })
      await loadProducts(currentPage, itemsPerPage)
    } catch (err) {
      const message = err instanceof Error ? err.message : "Не удалось удалить товар"
      toast({ variant: "destructive", title: "Ошибка", description: message })
    } finally {
      setDeletingProduct(null)
    }
  }

  const handleProductUpdate = useCallback(() => {
    loadProducts(currentPage, itemsPerPage)
  }, [loadProducts, currentPage, itemsPerPage])

  const handleEditProduct = (product: Product) => {
    router.push(`/admin/catalog/products/${product.slug}/edit`)
  }

  // Переключение видимости товара прямо из таблицы/карточки. Оптимистично
  // меняем state одним setState (без отдельного «loading»-флага — иначе
  // получаем три ререндера на клик и кнопка «дёргается» из-за transition-colors).
  // Защита от двойного клика — через ref-набор «летящих сейчас» id; ref
  // не вызывает ререндер.
  const togglingRef = useRef<Set<number>>(new Set())
  const handleToggleVisibility = useCallback(async (product: Product) => {
    if (togglingRef.current.has(product.id)) return
    togglingRef.current.add(product.id)
    const next = !product.is_visible
    setProducts(prev => prev.map(p => p.id === product.id ? { ...p, is_visible: next } : p))
    try {
      const res = await updateProduct(product.id, { is_visible: next })
      if (res.success && res.product) {
        const srv = res.product as Partial<Product>
        setProducts(prev => prev.map(p => p.id === product.id ? {
          ...p,
          is_visible: srv.is_visible ?? next,
          hidden_manually: srv.hidden_manually,
          hidden_by: srv.hidden_by,
          hidden_at: srv.hidden_at,
          visibility_reason: srv.visibility_reason,
        } : p))
        if (next && srv.is_visible === false) {
          toast({
            title: "Товар остался скрыт",
            description: srv.visibility_reason === "category"
              ? "Выключена его категория (или родительская) — включите категорию."
              : "Нет ни одного поставщика, у которого товар сейчас есть.",
          })
        }
      }
      if (!res.success) {
        // Откат при ошибке — второй setState, но только в exceptional path.
        setProducts(prev => prev.map(p => p.id === product.id ? { ...p, is_visible: product.is_visible } : p))
        toast({
          title: "Не удалось переключить видимость",
          description: res.error || "Попробуйте ещё раз",
          variant: "destructive",
        })
      }
    } catch (err) {
      setProducts(prev => prev.map(p => p.id === product.id ? { ...p, is_visible: product.is_visible } : p))
      toast({
        title: "Ошибка сети",
        description: "Не удалось переключить видимость",
        variant: "destructive",
      })
    } finally {
      togglingRef.current.delete(product.id)
    }
  }, [toast])

  // Добавить в КП прямо из админ-таблицы. Отдельный пункт в dropdown'е
  // действий — менеджеру удобно прямо при поиске накидать товары и
  // потом перейти в /kp где они уже будут.
  const addToKP = useAddToKP()
  const { kpItems } = useKP()
  // Открывает модалку выбора поставщика; собственно добавление +
  // toast «Добавлено в КП» происходит в KPProvider после Ok в модалке.
  const handleAddToKP = useCallback((product: Product) => {
    addToKP({
      id: product.id,
      name: product.name,
      slug: product.slug,
      price: product.price || 0,
      wholesale_price: product.wholesale_price ?? null,
      image_url: product.image,
      description: product.description,
      article: product.article,
      brand_name: product.brand_info?.name,
      supplier_name: product.supplier?.name || product.supplier_name || null,
      characteristics: product.characteristics?.map(c => ({ key: c.key, value: c.value })),
    })
  }, [addToKP])

  // Сколько штук этого товара уже в КП (для бейджа на строке/карточке).
  const getKpCount = useCallback((productId: number) => {
    return kpItems
      .filter(item => item.id === productId)
      .reduce((sum, item) => sum + (item.quantity || 0), 0)
  }, [kpItems])

  const handleItemsPerPageChange = (value: string) => {
    if (value === "custom") {
      setIsCustomItemsPerPage(true)
      return
    }
    setIsCustomItemsPerPage(false)
    const numericValue = Number(value)
    setItemsPerPage(numericValue)
    setCustomItemsPerPage("")
    setCurrentPage(1)
  }

  const handleCustomItemsPerPageSubmit = () => {
    const customValue = Number(customItemsPerPage)
    if (customValue > 0 && customValue <= 1000) {
      setItemsPerPage(customValue)
      setIsCustomItemsPerPage(false)
      setCurrentPage(1)
    } else {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Введите число от 1 до 1000",
      })
    }
  }

  // Компонент фильтров
  const FiltersComponent = () => (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
      <div className="flex flex-col gap-2">
        <Button
          variant="outline"
          className={cn("w-full justify-between", FILTER_CONTROL_CLASS)}
          onClick={() => setIsCategoryDialogOpen(true)}
        >
          <span className="truncate text-left">{categoryFilterLabel}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 opacity-50" />
        </Button>
        {categoryFilter !== "all" && (
          <Button
            variant="ghost"
            size="sm"
            className="justify-start px-2 text-muted-foreground"
            onClick={handleCategoryFilterReset}
          >
            Сбросить
          </Button>
        )}
      </div>

      <Select value={statusFilter} onValueChange={setStatusFilter}>
        <SelectTrigger className={FILTER_CONTROL_CLASS}>
          <SelectValue placeholder="Статус" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Все статусы</SelectItem>
          <SelectItem value="no-status">Без статуса</SelectItem>
          {statuses.map((status) => (
            <SelectItem key={status.id} value={String(status.id)}>
              {status.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Button
        variant="outline"
        className={cn("w-full justify-between font-normal", FILTER_CONTROL_CLASS)}
        onClick={() => setIsBrandDialogOpen(true)}
      >
        <span className="truncate text-left">{brandFilterLabel}</span>
        <ChevronsUpDown className="ml-2 h-4 w-4 opacity-50" />
      </Button>

      <Select value={supplierFilter} onValueChange={setSupplierFilter}>
        <SelectTrigger className={FILTER_CONTROL_CLASS}>
          <SelectValue placeholder="Поставщик" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Все поставщики</SelectItem>
          <SelectItem value="no-supplier">Без поставщика</SelectItem>
          {suppliers.map((supplier) => (
            <SelectItem key={supplier.id} value={String(supplier.id)}>
              {supplier.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select value={visibilityFilter} onValueChange={setVisibilityFilter}>
        <SelectTrigger className={FILTER_CONTROL_CLASS}>
          <SelectValue placeholder="Видимость" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Любая видимость</SelectItem>
          <SelectItem value="true">Виден</SelectItem>
          <SelectItem value="false">Скрыт</SelectItem>
          <SelectItem value="manual">Скрыт работником</SelectItem>
        </SelectContent>
      </Select>

      <Select value={quantityFilter} onValueChange={setQuantityFilter}>
        <SelectTrigger className={FILTER_CONTROL_CLASS}>
          <SelectValue placeholder="Наличие" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Любое наличие</SelectItem>
          <SelectItem value="true">В наличии</SelectItem>
          <SelectItem value="false">Нет в наличии</SelectItem>
        </SelectContent>
      </Select>

      <Select value={priceFilter} onValueChange={setPriceFilter}>
        <SelectTrigger className={FILTER_CONTROL_CLASS}>
          <SelectValue placeholder="Цена" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Все цены</SelectItem>
          <SelectItem value="gt0">Больше 0</SelectItem>
          <SelectItem value="eq0">Только 0</SelectItem>
        </SelectContent>
      </Select>

      {hasActiveFilters && (
        <Button
          variant="outline"
          onClick={handleResetAllFilters}
          className={cn("text-muted-foreground", FILTER_CONTROL_CLASS)}
          title="Сбросить все фильтры"
        >
          <X className="mr-2 h-4 w-4" />
          Сбросить фильтры
        </Button>
      )}
    </div>
  )

  const emptyMessage = error
    ? error
    : searchQuery ||
      categoryFilter !== "all" ||
      statusFilter !== "all" ||
      brandFilter !== "all" ||
      supplierFilter !== "all" ||
      visibilityFilter !== "all" ||
      quantityFilter !== "all"
      ? "Товары не найдены по заданным фильтрам."
      : "Товары не найдены."

  // Единый рендер таблицы товаров с белым фоном, мягкой тенью, hover-подсветкой
  // строк и закруглёнными углами. Используется в обоих макетах (sidebar и
  // обычном), чтобы не дублировать код.
  const ProductsTableView = () => (
    <div className="rounded-xl border border-gray-200 bg-white shadow-[0_2px_6px_rgba(0,0,0,0.06)] overflow-hidden">
      <Table>
        <TableHeader>
          <TableRow className="bg-gray-50 hover:bg-gray-50 border-b border-gray-200">
            <TableHead className="w-[60px] text-gray-700 font-medium">Изоб.</TableHead>
            <TableHead className="text-gray-700 font-medium">Название</TableHead>
            <TableHead className="w-[170px] text-gray-700 font-medium">КП</TableHead>
            <TableHead className="text-gray-700 font-medium">Цена</TableHead>
            <TableHead className="text-gray-700 font-medium">Кол-во</TableHead>
            <TableHead className="text-gray-700 font-medium">Поставщики</TableHead>
            <TableHead className="text-gray-700 font-medium">Видимость</TableHead>
            <TableHead className="text-gray-700 font-medium">Бренд</TableHead>
            <TableHead className="w-[100px] text-gray-700 font-medium">На сайте</TableHead>
            <TableHead className="w-[60px]">
              <span className="sr-only">Действия</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {products.length > 0 ? (
            products.map((product) => (
              <TableRow
                key={product.id}
                className="border-b border-gray-100 last:border-0 hover:bg-yellow-50/40 transition-colors"
              >
                <TableCell>
                  <Image
                    src={getImageUrl(product.image) || "/placeholder.svg"}
                    alt={product.name}
                    width={40}
                    height={40}
                    className="rounded-md object-cover ring-1 ring-gray-200"
                    unoptimized
                  />
                </TableCell>
                <TableCell className="font-medium text-gray-900">{product.name}</TableCell>
                <TableCell>
                  <Button
                    variant="outline"
                    size="sm"
                    className="relative h-7 px-3 text-xs rounded-full border-brand-yellow text-black hover:bg-brand-yellow/10 shadow-[0_1px_3px_rgba(0,0,0,0.06)] hover:shadow-[0_4px_10px_rgba(0,0,0,0.10)] transition-shadow"
                    onClick={() => handleAddToKP(product)}
                  >
                    <FileText className="h-3.5 w-3.5 mr-1.5" />
                    Добавить в КП
                    {getKpCount(product.id) > 0 && (
                      <span className="absolute -top-1.5 -right-1.5 inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-brand-yellow text-black text-[11px] font-bold border-2 border-white shadow pointer-events-none">
                        {getKpCount(product.id) > 99 ? '99+' : getKpCount(product.id)}
                      </span>
                    )}
                  </Button>
                </TableCell>
                <TableCell className="text-gray-800">
                  {product.price.toLocaleString("ru-RU")} ₸
                  {product.winning_warehouse?.name && (
                    <span className="text-xs text-gray-500 ml-1">({product.winning_warehouse.name})</span>
                  )}
                </TableCell>
                <TableCell>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-3 text-xs rounded-full shadow-[0_1px_3px_rgba(0,0,0,0.06)] hover:shadow-[0_4px_10px_rgba(0,0,0,0.10)] transition-shadow"
                    onClick={() => setStocksProduct({ id: product.id, name: product.name })}
                  >
                    Остатки на складах
                  </Button>
                </TableCell>
                <TableCell>
                  {(() => {
                    const names = getSupplierNames(product as any)
                    if (names.length === 0) {
                      return <span className="text-xs text-gray-400">—</span>
                    }
                    return (
                      <div className="flex flex-col gap-0.5">
                        {names.map((n) => (
                          <span key={n} className="text-xs text-gray-700">{n}</span>
                        ))}
                      </div>
                    )
                  })()}
                </TableCell>
                <TableCell>
                  <button
                    type="button"
                    onClick={() => handleToggleVisibility(product)}
                    title={visibilityTitle(product)}
                    className={cn(
                      "inline-flex items-center justify-center gap-1 w-[78px] px-2 py-0.5 rounded-full text-xs font-medium border",
                      product.is_visible
                        ? "bg-green-50 text-green-700 border-green-200 hover:bg-green-100"
                        : product.hidden_manually
                          ? "bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100"
                          : "bg-gray-100 text-gray-600 border-gray-200 hover:bg-gray-200",
                    )}
                  >
                    {product.is_visible
                      ? <Eye className="h-3 w-3 shrink-0" />
                      : <EyeOff className="h-3 w-3 shrink-0" />}
                    <span>{product.is_visible ? "Виден" : "Скрыт"}</span>
                  </button>
                </TableCell>
                <TableCell className="text-gray-700">
                  {product.brand_info?.name || <span className="text-gray-400">Без бренда</span>}
                </TableCell>
                <TableCell>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 rounded-full hover:bg-brand-yellow/20"
                    title="Открыть на сайте"
                    onClick={() => {
                      if (product.slug) {
                        window.open(`/product/${product.slug}`, '_blank', 'noopener,noreferrer')
                      }
                    }}
                    disabled={!product.slug}
                  >
                    <ExternalLink className="h-4 w-4" />
                  </Button>
                </TableCell>
                <TableCell>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        aria-haspopup="true"
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 rounded-full hover:bg-gray-100"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                        <span className="sr-only">Меню</span>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuLabel>Действия</DropdownMenuLabel>
                      <DropdownMenuItem onClick={() => handleEditProduct(product)}>
                        Редактировать
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => setDeletingProduct(product)} className="text-red-600">
                        Удалить
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            ))
          ) : (
            <TableRow>
              <TableCell colSpan={10} className="h-24 text-center text-gray-500">
                {emptyMessage}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  )

  // Сетка карточек для альтернативного представления списка товаров.
  // Карточки квадратные, с обложкой сверху и сводкой по товару снизу.
  const ProductsCardsView = () => {
    if (products.length === 0) {
      return (
        <div className="rounded-xl border border-gray-200 bg-white shadow-[0_2px_6px_rgba(0,0,0,0.06)] py-12 text-center text-gray-500">
          {emptyMessage}
        </div>
      )
    }
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4">
        {products.map((product) => {
          const supplierNames = getSupplierNames(product as any)
          return (
            <div
              key={product.id}
              className="group relative rounded-xl border border-gray-200 bg-white shadow-[0_2px_6px_rgba(0,0,0,0.06)] hover:shadow-[0_8px_20px_rgba(0,0,0,0.10)] hover:-translate-y-0.5 transition-all overflow-hidden flex flex-col"
            >
              <div className="relative aspect-square bg-gray-50 border-b border-gray-100">
                <Image
                  src={getImageUrl(product.image) || "/placeholder.svg"}
                  alt={product.name}
                  fill
                  className="object-contain p-3"
                  unoptimized
                />
                <div className="absolute top-2 right-2">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 rounded-full bg-white/90 hover:bg-white shadow-[0_2px_6px_rgba(0,0,0,0.10)]"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuLabel>Действия</DropdownMenuLabel>
                      <DropdownMenuItem onClick={() => handleEditProduct(product)}>
                        Редактировать
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => setDeletingProduct(product)} className="text-red-600">
                        Удалить
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                <div className="absolute top-2 left-2">
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); handleToggleVisibility(product) }}
                    title={visibilityTitle(product)}
                    className={cn(
                      "inline-flex items-center justify-center gap-1 w-[72px] px-2 py-0.5 rounded-full text-[10px] font-medium border [box-shadow:0_1px_3px_rgba(0,0,0,0.08)]",
                      product.is_visible
                        ? "bg-green-50 text-green-700 border-green-200 hover:bg-green-100"
                        : product.hidden_manually
                          ? "bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100"
                          : "bg-gray-100 text-gray-600 border-gray-200 hover:bg-gray-200",
                    )}
                  >
                    {product.is_visible
                      ? <Eye className="h-3 w-3 shrink-0" />
                      : <EyeOff className="h-3 w-3 shrink-0" />}
                    <span>{product.is_visible ? "Виден" : "Скрыт"}</span>
                  </button>
                </div>
              </div>
              <div className="flex flex-col flex-1 p-3 gap-2">
                <h4
                  className="text-sm font-medium text-gray-900 line-clamp-2 leading-snug min-h-[2.5rem]"
                  title={product.name}
                >
                  {product.name}
                </h4>
                <div className="flex items-baseline gap-2 flex-wrap">
                  <span className="text-base font-semibold text-gray-900">
                    {product.price.toLocaleString("ru-RU")} ₸
                  </span>
                  {product.winning_warehouse?.name && (
                    <span className="text-[11px] text-gray-500">({product.winning_warehouse.name})</span>
                  )}
                </div>
                <div className="text-xs text-gray-500 space-y-0.5">
                  <div className="truncate">
                    Бренд: <span className="text-gray-700">{product.brand_info?.name || "—"}</span>
                  </div>
                  {supplierNames.length > 0 && (
                    <div className="truncate">
                      Поставщик: <span className="text-gray-700">{supplierNames.join(", ")}</span>
                    </div>
                  )}
                </div>
                <div className="mt-auto flex flex-col gap-2 pt-2">
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="flex-1 h-8 text-xs rounded-full shadow-[0_1px_3px_rgba(0,0,0,0.06)] hover:shadow-[0_4px_10px_rgba(0,0,0,0.10)] transition-shadow"
                      onClick={() => setStocksProduct({ id: product.id, name: product.name })}
                    >
                      Остатки
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 rounded-full hover:bg-brand-yellow/20"
                      title="Открыть на сайте"
                      onClick={() => {
                        if (product.slug) {
                          window.open(`/product/${product.slug}`, '_blank', 'noopener,noreferrer')
                        }
                      }}
                      disabled={!product.slug}
                    >
                      <ExternalLink className="h-4 w-4" />
                    </Button>
                  </div>
                  {/* Кнопка добавления в КП — отдельной строкой на всю ширину
                      под «Остатки», чтобы менеджеру не приходилось лезть в
                      выпадающее меню. Бейдж с количеством справа. */}
                  <Button
                    variant="outline"
                    size="sm"
                    className="relative w-full h-8 text-xs rounded-full border-brand-yellow text-black hover:bg-brand-yellow/10 shadow-[0_1px_3px_rgba(0,0,0,0.06)] hover:shadow-[0_4px_10px_rgba(0,0,0,0.10)] transition-shadow"
                    onClick={() => handleAddToKP(product)}
                  >
                    <FileText className="h-3.5 w-3.5 mr-1.5" />
                    Добавить в КП
                    {getKpCount(product.id) > 0 && (
                      <span className="absolute -top-1.5 -right-1.5 inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-brand-yellow text-black text-[11px] font-bold border-2 border-white shadow pointer-events-none">
                        {getKpCount(product.id) > 99 ? '99+' : getKpCount(product.id)}
                      </span>
                    )}
                  </Button>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  const ProductsView = () => (viewMode === "cards" ? <ProductsCardsView /> : <ProductsTableView />)

  // Унифицированная пагинация — общий блок для обоих макетов.
  const PaginationView = () =>
    totalPages > 1 ? (
      <div className="flex justify-center">
        <Pagination>
          <PaginationContent>
            <PaginationItem>
              <PaginationPrevious
                onClick={() => {
                  if (currentPage > 1 && !isLoading) {
                    loadProducts(currentPage - 1, itemsPerPage)
                  }
                }}
                className={currentPage === 1 ? "pointer-events-none opacity-50" : "cursor-pointer"}
              />
            </PaginationItem>

            {currentPage > 3 && (
              <>
                <PaginationItem>
                  <PaginationLink
                    onClick={() => {
                      if (!isLoading) loadProducts(1, itemsPerPage)
                    }}
                    className="cursor-pointer"
                  >
                    1
                  </PaginationLink>
                </PaginationItem>
                {currentPage > 4 && (
                  <PaginationItem>
                    <PaginationEllipsis />
                  </PaginationItem>
                )}
              </>
            )}

            {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
              const pageNum = Math.max(1, Math.min(totalPages - 4, currentPage - 2)) + i
              if (pageNum > totalPages) return null
              return (
                <PaginationItem key={pageNum}>
                  <PaginationLink
                    onClick={() => {
                      if (!isLoading) loadProducts(pageNum, itemsPerPage)
                    }}
                    isActive={pageNum === currentPage}
                    className={cn(
                      "cursor-pointer",
                      pageNum === currentPage &&
                        "bg-brand-yellow text-black border-brand-yellow hover:bg-yellow-500 shadow-[0_2px_6px_rgba(250,204,21,0.30)]"
                    )}
                  >
                    {pageNum}
                  </PaginationLink>
                </PaginationItem>
              )
            })}

            {currentPage < totalPages - 2 && (
              <>
                {currentPage < totalPages - 3 && (
                  <PaginationItem>
                    <PaginationEllipsis />
                  </PaginationItem>
                )}
                <PaginationItem>
                  <PaginationLink
                    onClick={() => {
                      if (!isLoading) loadProducts(totalPages, itemsPerPage)
                    }}
                    className="cursor-pointer"
                  >
                    {totalPages}
                  </PaginationLink>
                </PaginationItem>
              </>
            )}

            <PaginationItem>
              <PaginationNext
                onClick={() => {
                  if (currentPage < totalPages && !isLoading) {
                    loadProducts(currentPage + 1, itemsPerPage)
                  }
                }}
                className={
                  currentPage === totalPages ? "pointer-events-none opacity-50" : "cursor-pointer"
                }
              />
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      </div>
    ) : null

  // Общий компактный переключатель таблица/карточки. Используется в обоих
  // макетах рядом с контролом «Показывать по».
  const ViewModeToggle = () => (
    <div className="inline-flex items-center rounded-full border border-gray-200 bg-white p-0.5 shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
      <button
        type="button"
        onClick={() => setViewMode("table")}
        className={cn(
          "inline-flex items-center gap-1.5 px-3 h-7 rounded-full text-xs font-medium transition-all",
          viewMode === "table"
            ? "bg-brand-yellow text-black shadow-[0_2px_6px_rgba(250,204,21,0.30)]"
            : "text-gray-600 hover:text-gray-900"
        )}
        title="Таблица"
      >
        <List className="h-3.5 w-3.5" />
        Таблица
      </button>
      <button
        type="button"
        onClick={() => setViewMode("cards")}
        className={cn(
          "inline-flex items-center gap-1.5 px-3 h-7 rounded-full text-xs font-medium transition-all",
          viewMode === "cards"
            ? "bg-brand-yellow text-black shadow-[0_2px_6px_rgba(250,204,21,0.30)]"
            : "text-gray-600 hover:text-gray-900"
        )}
        title="Карточки"
      >
        <LayoutGrid className="h-3.5 w-3.5" />
        Карточки
      </button>
    </div>
  )

  return (
    <div className="space-y-6">
      {/* Строка поиска - всегда отдельно */}
      <div className="flex flex-col sm:flex-row gap-4">
        <div className="relative flex-1">
          <Input
            type="search"
            placeholder="Поиск по названию товара..."
            className="w-full pl-10 focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:outline-none focus-visible:border-gray-300"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
        </div>
        <Button
          onClick={() => router.push("/admin/catalog/products/create")}
          className="w-full sm:w-auto rounded-lg bg-brand-yellow text-black hover:bg-yellow-500 shadow-[0_2px_6px_rgba(250,204,21,0.30)] hover:shadow-[0_6px_16px_rgba(250,204,21,0.40)] transition-shadow"
        >
          <PlusCircle className="mr-2 h-4 w-4" />
          Создать товар
        </Button>
      </div>

      {/* Фильтры - адаптивное расположение */}
      {isSidebarCollapsed ? (
        // Боковая панель закрыта - фильтры в карточке слева
        <div className="flex gap-6">
          <Card className="w-80 shrink-0">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm flex items-center gap-2">
                <Filter className="h-4 w-4" />
                Фильтры
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-3">
                <div className="space-y-2">
                  <Button
                    variant="outline"
                    className={cn("w-full justify-between", FILTER_CONTROL_CLASS)}
                    onClick={() => setIsCategoryDialogOpen(true)}
                  >
                    <span className="truncate text-left">{categoryFilterLabel}</span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 opacity-50" />
                  </Button>
                  {categoryFilter !== "all" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="w-full justify-start px-2 text-muted-foreground"
                      onClick={handleCategoryFilterReset}
                    >
                      Сбросить
                    </Button>
                  )}
                </div>

                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className={cn("w-full", FILTER_CONTROL_CLASS)}>
                    <SelectValue placeholder="Статус" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Все статусы</SelectItem>
                    <SelectItem value="no-status">Без статуса</SelectItem>
                    {statuses.map((status) => (
                      <SelectItem key={status.id} value={String(status.id)}>
                        {status.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Button
                  variant="outline"
                  className={cn("w-full justify-between font-normal", FILTER_CONTROL_CLASS)}
                  onClick={() => setIsBrandDialogOpen(true)}
                >
                  <span className="truncate text-left">{brandFilterLabel}</span>
                  <ChevronsUpDown className="ml-2 h-4 w-4 opacity-50" />
                </Button>

                <Select value={supplierFilter} onValueChange={setSupplierFilter}>
                  <SelectTrigger className={cn("w-full", FILTER_CONTROL_CLASS)}>
                    <SelectValue placeholder="Поставщик" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Все поставщики</SelectItem>
                    <SelectItem value="no-supplier">Без поставщика</SelectItem>
                    {suppliers.map((supplier) => (
                      <SelectItem key={supplier.id} value={String(supplier.id)}>
                        {supplier.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select value={visibilityFilter} onValueChange={setVisibilityFilter}>
                  <SelectTrigger className={cn("w-full", FILTER_CONTROL_CLASS)}>
                    <SelectValue placeholder="Видимость" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Любая видимость</SelectItem>
                    <SelectItem value="true">Виден</SelectItem>
                    <SelectItem value="false">Скрыт</SelectItem>
          <SelectItem value="manual">Скрыт работником</SelectItem>
                  </SelectContent>
                </Select>

                <Select value={quantityFilter} onValueChange={setQuantityFilter}>
                  <SelectTrigger className={cn("w-full", FILTER_CONTROL_CLASS)}>
                    <SelectValue placeholder="Наличие" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Любое наличие</SelectItem>
                    <SelectItem value="true">В наличии</SelectItem>
                    <SelectItem value="false">Нет в наличии</SelectItem>
                  </SelectContent>
                </Select>

                <Select value={priceFilter} onValueChange={setPriceFilter}>
                  <SelectTrigger className={cn("w-full", FILTER_CONTROL_CLASS)}>
                    <SelectValue placeholder="Цена" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Все цены</SelectItem>
                    <SelectItem value="gt0">Больше 0</SelectItem>
                    <SelectItem value="eq0">Только 0</SelectItem>
                  </SelectContent>
                </Select>

                {hasActiveFilters && (
                  <Button
                    variant="outline"
                    onClick={handleResetAllFilters}
                    className={cn("w-full text-muted-foreground", FILTER_CONTROL_CLASS)}
                  >
                    <X className="mr-2 h-4 w-4" />
                    Сбросить фильтры
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Контент таблицы */}
          <div className="flex-1 min-w-0 space-y-6">
            {/* Контроль количества товаров на странице */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
              <div className="flex items-center gap-2 text-sm text-gray-600">
                Показано {totalCount === 0 ? 0 : startIndex + 1}-{endIndex} из {totalCount} товаров
              </div>
              <div className="flex items-center gap-3 flex-wrap">
                <ViewModeToggle />
                <span className="text-sm text-gray-600">Показывать по:</span>
                <Select
                  value={isCustomItemsPerPage ? "custom" : String(itemsPerPage)}
                  onValueChange={handleItemsPerPageChange}
                >
                  <SelectTrigger className={cn("w-20", FILTER_CONTROL_CLASS)}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="10">10</SelectItem>
                    <SelectItem value="25">25</SelectItem>
                    <SelectItem value="50">50</SelectItem>
                    <SelectItem value="custom">Своё</SelectItem>
                  </SelectContent>
                </Select>
                {isCustomItemsPerPage && (
                  <div className="flex items-center gap-2">
                    <Input
                      type="number"
                      placeholder="Кол-во"
                      className={cn("w-20", FILTER_CONTROL_CLASS)}
                      value={customItemsPerPage}
                      onChange={(e) => setCustomItemsPerPage(e.target.value)}
                      min="1"
                      max="1000"
                    />
                    <Button
                      size="sm"
                      onClick={handleCustomItemsPerPageSubmit}
                      className={cn("bg-brand-yellow text-black hover:bg-yellow-500", FILTER_CONTROL_CLASS)}
                    >
                      OK
                    </Button>
                  </div>
                )}
              </div>
            </div>

            {isLoading && <AdminLoading text="Загрузка товаров..." />}

            <ProductsView />

            <PaginationView />
          </div>
        </div>
      ) : (
        // Боковая панель раскрыта - фильтры под поиском
        <div className="space-y-6">
          <div className="space-y-4">
            <h3 className="text-sm font-medium text-gray-700 flex items-center gap-2">
              <Filter className="h-4 w-4" />
              Фильтры
            </h3>
            <FiltersComponent />
          </div>

          {/* Контроль количества товаров на странице */}
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div className="flex items-center gap-2 text-sm text-gray-600">
              Показано {totalCount === 0 ? 0 : startIndex + 1}-{endIndex} из {totalCount} товаров
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <ViewModeToggle />
              <span className="text-sm text-gray-600">Показывать по:</span>
              <Select
                value={isCustomItemsPerPage ? "custom" : String(itemsPerPage)}
                onValueChange={handleItemsPerPageChange}
              >
                <SelectTrigger className={cn("w-20", FILTER_CONTROL_CLASS)}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="10">10</SelectItem>
                  <SelectItem value="25">25</SelectItem>
                  <SelectItem value="50">50</SelectItem>
                  <SelectItem value="custom">Своё</SelectItem>
                </SelectContent>
              </Select>
              {isCustomItemsPerPage && (
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    placeholder="Кол-во"
                    className={cn("w-20", FILTER_CONTROL_CLASS)}
                    value={customItemsPerPage}
                    onChange={(e) => setCustomItemsPerPage(e.target.value)}
                    min="1"
                    max="1000"
                  />
                  <Button
                    size="sm"
                    onClick={handleCustomItemsPerPageSubmit}
                    className={cn("bg-brand-yellow text-black hover:bg-yellow-500", FILTER_CONTROL_CLASS)}
                  >
                    OK
                  </Button>
                </div>
              )}
            </div>
          </div>

          {isLoading && (
            <div className="text-sm text-gray-500">Загрузка товаров...</div>
          )}

          <ProductsView />

          <PaginationView />
        </div>
      )}

      <ParentCategoryDialog
        open={isCategoryDialogOpen}
        onOpenChange={setIsCategoryDialogOpen}
        categories={categories}
        selectedCategoryId={selectedCategoryIdForDialog}
        onSelect={handleCategoryDialogSelect}
        title="Выберите категорию"
      />

      <BrandSelectDialog
        open={isBrandDialogOpen}
        onOpenChange={setIsBrandDialogOpen}
        brands={brands}
        selectedBrandId={selectedBrandIdForDialog}
        onSelect={handleBrandDialogSelect}
        title="Выберите бренд"
      />

      {isCreating && (
        <ProductEditDialog
          categories={categories}
          brands={brands}
          statuses={statuses}
          suppliers={suppliers}
          onClose={() => setIsCreating(false)}
          onUpdate={handleProductUpdate}
        />
      )}
      <DeleteConfirmationDialog
        open={!!deletingProduct}
        onOpenChange={(open) => !open && setDeletingProduct(null)}
        onConfirm={handleDelete}
        title={`Удалить товар "${deletingProduct?.name}"?`}
        description="Это действие нельзя будет отменить."
      />

      <ProductStocksDialog
        open={!!stocksProduct}
        onOpenChange={(open) => !open && setStocksProduct(null)}
        productId={stocksProduct?.id ?? null}
        productName={stocksProduct?.name ?? ""}
      />
    </div>
  )
}
