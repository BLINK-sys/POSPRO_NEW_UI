"use server"

import { cookies } from "next/headers"
import { revalidateTag } from "next/cache"
import { API_BASE_URL } from "@/lib/api-address"

export interface Category {
  id: number
  name: string
  slug: string
  description: string | null
  image_url: string | null
  parent_id: number | null
  order: number
  show_in_menu?: boolean
  /** Создана синхронизацией поставщика и ещё не разобрана (таб «Новые категории») */
  is_new?: boolean
  /** Кол-во товаров непосредственно в этой категории (не рекурсивно).
      Заполняется в GET /categories/ для нужд админ-сортировки. */
  products_count?: number
  children?: Category[]
}

export interface CategoryActionState {
  error?: string
  success?: boolean
  message?: string
  category?: Category
}

const getToken = async () => {
  const cookieStore = await cookies()
  const token = cookieStore.get("jwt-token")?.value
  if (!token) throw new Error("Not authorized")
  return token
}

export async function getCategories(): Promise<Category[]> {
  try {
    const token = await getToken()
    const res = await fetch(`${API_BASE_URL}/categories/`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    })
    if (!res.ok) return []
    const categories: Category[] = await res.json()
    const map = new Map(categories.map((cat) => [cat.id, { ...cat, children: [] }]))
    const roots: Category[] = []
    for (const category of map.values()) {
      if (category.parent_id && map.has(category.parent_id)) {
        map.get(category.parent_id)!.children.push(category)
      } else {
        roots.push(category)
      }
    }
    for (const category of map.values()) {
      if (category.children.length > 0) {
        category.children.sort((a, b) => a.order - b.order)
      }
    }
    return roots.sort((a, b) => a.order - b.order)
  } catch (e) {
    console.error("Failed to fetch categories:", e)
    return []
  }
}

export async function getCategory(id: number): Promise<Category | null> {
  try {
    const token = await getToken()
    const res = await fetch(`${API_BASE_URL}/categories/${id}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    })
    if (!res.ok) return null
    return await res.json()
  } catch (e) {
    console.error("Failed to fetch category:", e)
    return null
  }
}

// Сохраняет только текстовые данные. Для создания может принять и файл.
export async function saveCategory(formData: FormData): Promise<CategoryActionState> {
  const token = await getToken()
  const id = formData.get("id") as string | null

  const method = id ? "PUT" : "POST"
  const url = id ? `${API_BASE_URL}/categories/${id}` : `${API_BASE_URL}/categories/with-image`

  let body: BodyInit
  const headers: HeadersInit = { Authorization: `Bearer ${token}` }

  if (method === "PUT") {
    headers["Content-Type"] = "application/json"
    const parentIdValue = formData.get("parent_id") as string
    const showInMenuValue = formData.get("show_in_menu") as string
    const payload = {
      name: formData.get("name"),
      slug: formData.get("slug"),
      description: formData.get("description"),
      parent_id: parentIdValue === "0" ? null : Number(parentIdValue),
      show_in_menu: showInMenuValue === "true",
    }
    body = JSON.stringify(payload)
  } else {
    // Для POST (создание) нужно исправить parent_id перед отправкой
    const parentIdValue = formData.get("parent_id") as string
    if (parentIdValue === "0") {
      formData.delete("parent_id")
      formData.append("parent_id", "")
    }
    body = formData
  }

  try {
    const res = await fetch(url, { method, headers, body })
    const result = await res.json()
    if (!res.ok) {
      return { error: result.message || "Ошибка сохранения категории" }
    }
    revalidateTag('categories')
    revalidateTag('homepage')
    return { success: true, message: "Данные категории сохранены.", category: result }
  } catch (e) {
    return { error: "Ошибка сети." }
  }
}

export async function uploadCategoryImage(categoryId: number, formData: FormData): Promise<CategoryActionState> {
  const token = getToken()
  try {
    const res = await fetch(`${API_BASE_URL}/upload/category/${categoryId}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    })
    const result = await res.json()
    if (!res.ok) return { error: result.message || "Ошибка загрузки изображения" }
    revalidateTag('categories')
    revalidateTag('homepage')
    return { success: true, message: "Изображение загружено." }
  } catch (e) {
    return { error: "Ошибка сети при загрузке изображения." }
  }
}

export async function deleteCategoryImage(categoryId: number): Promise<CategoryActionState> {
  const token = getToken()
  try {
    const res = await fetch(`${API_BASE_URL}/upload/category/${categoryId}/image`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) {
      const err = await res.json()
      return { error: err.message || "Ошибка удаления изображения" }
    }
    revalidateTag('categories')
    revalidateTag('homepage')
    return { success: true, message: "Изображение удалено." }
  } catch (e) {
    return { error: "Ошибка сети при удалении изображения." }
  }
}

export async function setCategoryImageUrl(category: Category, imageUrl: string): Promise<CategoryActionState> {
  const token = getToken()
  try {
    const payload = {
      name: category.name,
      slug: category.slug,
      description: category.description,
      parent_id: category.parent_id,
      image_url: imageUrl,
    }

    const res = await fetch(`${API_BASE_URL}/categories/${category.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      const err = await res.json()
      return { error: err.message || "Ошибка установки URL изображения" }
    }
    revalidateTag('categories')
    revalidateTag('homepage')
    return { success: true, message: "URL изображения установлен." }
  } catch (e) {
    return { error: "Ошибка сети при установке URL." }
  }
}

export type CategorySortMode =
  | "alpha_asc"
  | "alpha_desc"
  | "products_desc"
  | "products_asc"
  | "children_desc"
  | "views_desc"
  | "views_asc"

/** Период, за который считается «посещаемость» (customer_activity).
 *  1m/6m/12m/all — те же ключи понимает бэк. */
export type CategoryViewsPeriod = "1m" | "6m" | "12m" | "all"

export async function applyCategorySort(
  mode: CategorySortMode,
  includeChildren: boolean,
  period?: CategoryViewsPeriod,
): Promise<CategoryActionState> {
  const token = await getToken()
  try {
    const res = await fetch(`${API_BASE_URL}/categories/apply-sort`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ mode, include_children: includeChildren, period: period ?? "1m" }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      return { error: err.error || err.message || "Ошибка сортировки" }
    }
    const data = await res.json()
    revalidateTag('categories')
    revalidateTag('homepage')
    return { success: true, message: `Порядок применён (${data.updated} категорий обновлено).` }
  } catch (e) {
    return { error: "Ошибка сети." }
  }
}

/** Карта {category_id: count_views} за период. Используется в превью
 *  сортировки по посещаемости; тот же эндпоинт читает apply-sort на бэке. */
export async function getCategoryViewsMap(
  period: CategoryViewsPeriod,
): Promise<{ counts: Record<number, number>; error?: string }> {
  try {
    const token = await getToken()
    const res = await fetch(
      `${API_BASE_URL}/api/admin/customer-activity/category-views-map?period=${encodeURIComponent(period)}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      },
    )
    if (!res.ok) {
      return { counts: {}, error: `HTTP ${res.status}` }
    }
    const data = await res.json()
    return { counts: (data?.counts as Record<number, number>) || {} }
  } catch (e) {
    return { counts: {}, error: "Ошибка сети." }
  }
}

export async function reorderCategories(orders: { id: number; order: number }[]): Promise<CategoryActionState> {
  const token = getToken()
  try {
    const res = await fetch(`${API_BASE_URL}/categories/reorder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(orders),
    })
    if (!res.ok) {
      const err = await res.json()
      return { error: err.message || "Ошибка изменения порядка" }
    }
    revalidateTag('categories')
    revalidateTag('homepage')
    return { success: true, message: "Порядок сохранен." }
  } catch (e) {
    return { error: "Ошибка сети." }
  }
}

export async function deleteCategory(id: number): Promise<CategoryActionState> {
  const token = getToken()
  try {
    const res = await fetch(`${API_BASE_URL}/categories/${id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
      return { error: err.error || err.message || "Ошибка удаления категории" }
    }
    const data = await res.json().catch(() => ({}))
    revalidateTag('categories')
    revalidateTag('homepage')
    return { success: true, message: data.message || "Категория удалена." }
  } catch (e) {
    console.error("Error deleting category:", e)
    return { error: e instanceof Error ? e.message : "Ошибка сети." }
  }
}

export async function updateCategoryShowInMenu(
  categoryId: number,
  showInMenu: boolean,
): Promise<CategoryActionState> {
  const token = await getToken()
  try {
    // Получаем текущую категорию для сохранения всех полей
    const categoryRes = await fetch(`${API_BASE_URL}/categories/${categoryId}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    })
    
    if (!categoryRes.ok) {
      return { error: "Не удалось получить данные категории" }
    }

    const category = await categoryRes.json()
    
    // Обновляем только show_in_menu, сохраняя остальные поля
    const payload = {
      name: category.name,
      slug: category.slug,
      description: category.description || null,
      parent_id: category.parent_id,
      image_url: category.image_url || null,
      show_in_menu: showInMenu,
    }

    const res = await fetch(`${API_BASE_URL}/categories/${categoryId}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    })

    if (!res.ok) {
      const err = await res.json()
      return { error: err.message || "Ошибка обновления статуса отображения в меню" }
    }

    revalidateTag('categories')
    revalidateTag('homepage')

    // PUT endpoint возвращает обновленную категорию
    const updatedCategory = await res.json()

    // Получаем обновленный список категорий, чтобы проверить дочерние
    const allCategoriesRes = await fetch(`${API_BASE_URL}/categories/`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    })
    
    // Выключатель рекурсивный: подкатегории и товары следуют за категорией
    let message = showInMenu
      ? "Категория включена вместе с товарами"
      : "Категория выключена: её товары скрыты с сайта"

    if (allCategoriesRes.ok) {
      const allCategories: Category[] = await allCategoriesRes.json()
      const totalChildren = get_all_children_count(allCategories, categoryId)
      if (totalChildren > 0) {
        message = showInMenu
          ? `Категория и ${totalChildren} подкатегорий включены вместе с товарами`
          : `Категория и ${totalChildren} подкатегорий выключены: их товары скрыты с сайта`
      }
    }
    
    return {
      success: true,
      message,
      category: updatedCategory,
    }
  } catch (e) {
    return { error: "Ошибка сети." }
  }
}

function get_all_children_count(categories: Category[], parentId: number): number {
  const directChildren = categories.filter(c => c.parent_id === parentId)
  let count = directChildren.length
  for (const child of directChildren) {
    count += get_all_children_count(categories, child.id)
  }
  return count
}


// ============ Новые категории от синхронизации ============

export interface NewCategory {
  id: number
  name: string
  slug: string
  parent_id: number | null
  parent_is_new: boolean
  path: string[]
  products_count: number
  sources: { source: string | null; name: string }[]
}

export async function getNewCategories(): Promise<NewCategory[]> {
  try {
    const token = await getToken()
    const res = await fetch(`${API_BASE_URL}/api/admin/categories/new`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    })
    if (!res.ok) return []
    const data = await res.json()
    return data.categories || []
  } catch (e) {
    console.error("Failed to fetch new categories:", e)
    return []
  }
}

/** Слить новую категорию в существующую (всю ветку или только узел) */
export async function mergeNewCategory(
  categoryId: number,
  targetId: number,
  withChildren: boolean,
): Promise<CategoryActionState> {
  try {
    const token = await getToken()
    const res = await fetch(`${API_BASE_URL}/api/admin/categories/${categoryId}/merge-into`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ target_id: targetId, with_children: withChildren }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { error: data.error || "Ошибка слияния категории" }
    revalidateTag("categories")
    revalidateTag("homepage")
    return { success: true, message: `Перенесено товаров: ${data.products_moved ?? 0}` }
  } catch (e) {
    return { error: "Ошибка сети." }
  }
}

/** Принять новую категорию как есть (снять метку «новая» и включить) */
export async function acceptNewCategory(
  categoryId: number,
  withChildren: boolean,
): Promise<CategoryActionState> {
  try {
    const token = await getToken()
    const res = await fetch(`${API_BASE_URL}/api/admin/categories/${categoryId}/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ with_children: withChildren, enable: true }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { error: data.error || "Ошибка принятия категории" }
    revalidateTag("categories")
    revalidateTag("homepage")
    return { success: true, message: `Принято категорий: ${data.accepted ?? 1}` }
  } catch (e) {
    return { error: "Ошибка сети." }
  }
}
