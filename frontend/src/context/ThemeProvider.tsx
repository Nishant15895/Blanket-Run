import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ThemeContext, type Theme } from './theme'

// Keep this key in sync with the inline script in index.html, which applies the theme before
// React loads so the page never flashes the wrong colours.
const STORAGE_KEY = 'blanket-run-theme'
const DARK_QUERY = '(prefers-color-scheme: dark)'

function readSavedTheme(): Theme | null {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    return saved === 'light' || saved === 'dark' ? saved : null
  } catch {
    return null // storage blocked: just follow the system
  }
}

const systemTheme = (): Theme => (window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light')

export function ThemeProvider({ children }: { children: ReactNode }) {
  // An explicit choice wins. Without one, follow the operating system, live.
  const [saved, setSaved] = useState<Theme | null>(readSavedTheme)
  const [system, setSystem] = useState<Theme>(systemTheme)
  const theme = saved ?? system

  useEffect(() => {
    const query = window.matchMedia(DARK_QUERY)
    const update = (event: MediaQueryListEvent) => setSystem(event.matches ? 'dark' : 'light')
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
  }, [theme])

  const value = useMemo(() => ({
    theme,
    toggleTheme() {
      const next: Theme = theme === 'dark' ? 'light' : 'dark'
      setSaved(next)
      try {
        window.localStorage.setItem(STORAGE_KEY, next)
      } catch {
        // Storage blocked: the choice still applies for this visit.
      }
    },
  }), [theme])

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}
