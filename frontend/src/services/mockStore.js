import { initialData } from '../data/seed'

const STORAGE_KEY = 'blanket-run-demo-data-v1'

export function loadDemoData() {
  const saved = window.localStorage.getItem(STORAGE_KEY)
  if (!saved) return structuredClone(initialData)

  try {
    const parsed = JSON.parse(saved)
    if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.donations)) {
      return { ...structuredClone(initialData), ...parsed }
    }
    console.warn('Saved demo data has an unexpected shape; starting from the sample data.')
  } catch (error) {
    console.warn('Saved demo data could not be read; starting from the sample data.', error)
  }
  return structuredClone(initialData)
}

export function saveDemoData(data) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
}
