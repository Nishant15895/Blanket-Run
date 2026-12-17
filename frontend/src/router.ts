// A minimal hash router (#/board, #/route …) with no extra dependency.
// useSyncExternalStore re-renders every subscriber whenever the hash changes.
import { useSyncExternalStore } from 'react'

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

const getHash = () => window.location.hash

/** `#/` → { path: '/' }, `#/#how-it-works` → { path: '/', anchor: 'how-it-works' } */
export function useLocation(): { path: string; anchor: string } {
  const hash = useSyncExternalStore(subscribe, getHash)
  const raw = hash.slice(1) || '/'
  const anchorAt = raw.indexOf('#')
  return {
    path: (anchorAt >= 0 ? raw.slice(0, anchorAt) : raw) || '/',
    anchor: anchorAt >= 0 ? raw.slice(anchorAt + 1) : '',
  }
}

export function navigate(path: string, options: { replace?: boolean } = {}): void {
  if (options.replace) window.location.replace(`#${path}`)
  else window.location.hash = path
}
