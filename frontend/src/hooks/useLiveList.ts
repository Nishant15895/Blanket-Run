// Load a model's list once, then keep it current from live change events (this tab or any other).
// This is the same pattern as Amplify's `observeQuery`: one list call, then subscription updates.
import { useCallback, useEffect, useState } from 'react'
import { dataClient } from '../services/dataClient'
import { friendlyMessage } from '../services/errors'
import type { ModelName, Models } from '../types'

export interface LiveList<T> {
  items: T[]
  loading: boolean
  error: string | null
  reload: () => void
}

/** Insert or replace by id, ignoring events older than what we already hold. */
function upsert<T extends { id: string; updatedAt: string }>(items: T[], incoming: T): T[] {
  const index = items.findIndex((item) => item.id === incoming.id)
  if (index < 0) return [...items, incoming]
  if (items[index].updatedAt > incoming.updatedAt) return items
  const next = items.slice()
  next[index] = incoming
  return next
}

/**
 * @param paused When true, live updates are ignored and the list stays as it is (the race demo's
 *               "freeze" switch). Turning it off fetches a fresh list.
 */
export function useLiveList<K extends ModelName>(model: K, { paused = false } = {}): LiveList<Models[K]> {
  const [items, setItems] = useState<Models[K][]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadCount, setReloadCount] = useState(0)
  const reload = useCallback(() => setReloadCount((count) => count + 1), [])

  useEffect(() => {
    if (paused) return
    let active = true
    const api = dataClient.models[model]

    api.list().then(
      (list) => {
        if (!active) return
        setItems(list)
        setError(null)
        setLoading(false)
      },
      (err: unknown) => {
        if (!active) return
        setError(friendlyMessage(err))
        setLoading(false)
      },
    )

    const subscription = api.subscribe({
      next: (item) => setItems((current) => upsert(current, item)),
      reset: reload,
    })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [model, paused, reloadCount, reload])

  return { items, loading, error, reload }
}

/** Combine several live lists into one loading / error state for a page. */
export function combineStatus(...lists: LiveList<unknown>[]): { loading: boolean; error: string | null; reload: () => void } {
  return {
    loading: lists.some((list) => list.loading),
    error: lists.find((list) => list.error)?.error ?? null,
    reload: () => lists.forEach((list) => list.reload()),
  }
}
