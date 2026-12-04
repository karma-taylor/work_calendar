export const PROJECTS_STORAGE_KEY = 'work-calendar-projects-v1'
export const STAFF_CACHE_KEY = 'work-calendar-staff-cache-v4'

export function readStaffCache() {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(STAFF_CACHE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw)
    if (!data || !Array.isArray(data.managers) || !Array.isArray(data.workers)) return null
    return {
      managers: data.managers,
      workers: data.workers,
      staffFileName: typeof data.staffFileName === 'string' ? data.staffFileName : '',
      lockIntent: Boolean(data.lockIntent),
    }
  } catch {
    return null
  }
}

const STAFF_DB_NAME = 'work-calendar-db-v1'
const STAFF_STORE = 'meta'
const STAFF_HANDLE_KEY = 'staff-excel-handle'

const openStaffDB = () => new Promise((resolve, reject) => {
  const request = indexedDB.open(STAFF_DB_NAME, 1)
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains(STAFF_STORE)) request.result.createObjectStore(STAFF_STORE)
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

export async function idbGetStaffHandle() {
  const db = await openStaffDB()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STAFF_STORE, 'readonly')
    const request = transaction.objectStore(STAFF_STORE).get(STAFF_HANDLE_KEY)
    request.onsuccess = () => resolve(request.result ?? null)
    request.onerror = () => reject(request.error)
  })
}

export async function idbSetStaffHandle(handle) {
  const db = await openStaffDB()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STAFF_STORE, 'readwrite')
    transaction.objectStore(STAFF_STORE).put(handle, STAFF_HANDLE_KEY)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
  })
}

export async function idbClearStaffHandle() {
  const db = await openStaffDB()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STAFF_STORE, 'readwrite')
    transaction.objectStore(STAFF_STORE).delete(STAFF_HANDLE_KEY)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
  })
}
