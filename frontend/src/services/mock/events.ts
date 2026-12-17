// A tiny event bus that makes the mock behave like AppSync subscriptions.
// `emit` notifies listeners in this tab right away, then sends the same event to every
// other tab through BroadcastChannel. Their listeners fire too, so every screen stays live.
import type { ModelName, Models } from '../../types'

export interface ChangeEvent<K extends ModelName = ModelName> {
  model: K
  op: 'create' | 'update'
  item: Models[K]
}

type Message = { type: 'change'; event: ChangeEvent } | { type: 'reset' }
type ChangeListener = (event: ChangeEvent) => void
type ResetListener = () => void

const changeListeners = new Set<ChangeListener>()
const resetListeners = new Set<ResetListener>()
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('blanket-run-live') : null

function deliver(message: Message) {
  const run = (fn: () => void) => {
    try {
      fn()
    } catch (error) {
      console.error('A live-update listener failed.', error)
    }
  }
  if (message.type === 'change') changeListeners.forEach((listener) => run(() => listener(message.event)))
  else resetListeners.forEach((listener) => run(listener))
}

channel?.addEventListener('message', (message: MessageEvent<Message>) => deliver(message.data))

function send(message: Message) {
  deliver(message) // this tab
  channel?.postMessage(message) // every other tab
}

export function emit(event: ChangeEvent): void {
  send({ type: 'change', event })
}

export function emitReset(): void {
  send({ type: 'reset' })
}

export function onChange(listener: ChangeListener): () => void {
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}

export function onReset(listener: ResetListener): () => void {
  resetListeners.add(listener)
  return () => {
    resetListeners.delete(listener)
  }
}
