
const FALLBACK_API_BASE_URL = 'https://yhph8cbuwd.execute-api.ap-southeast-2.amazonaws.com'
const configuredApiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim()
const API_BASE_URL =
  (configuredApiBaseUrl || FALLBACK_API_BASE_URL).replace(/\/+$/, '') ||
  FALLBACK_API_BASE_URL

export async function apiRequest<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    ...options,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
  })

  const result = await response.json().catch(() => ({}))

  if (!response.ok) {
    throw new Error(result.message || 'Something went wrong')
  }

  return result as T
}
