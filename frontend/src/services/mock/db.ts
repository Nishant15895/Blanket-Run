// The mock "database server". Every browser tab shares it through IndexedDB, the way every
// client shares one DynamoDB table. Only the mock clients (authClient, dataClient) import this file.
//
// Why IndexedDB and not localStorage? Chrome gives each tab its own cached copy of localStorage
// and syncs writes between tabs asynchronously, so even under a lock, tab B can read a stale
// copy right after tab A writes. In our tests that lost ~10 of 600 updates, which would let two
// volunteers claim the same bundle. An IndexedDB readwrite transaction always reads the latest
// committed data, and transactions on the same store run one after another across all tabs,
// so a read-check-write inside one transaction is truly atomic.
import { createSeed, type DbState } from '../../data/seed'

const DB_NAME = 'blanket-run'
const STORE = 'state'
// Bump this (db-v4, …) whenever the seed or DbState shape changes: browsers holding an old key reseed
// from data/seed.ts, which also wipes accounts created via sign-up. Demo logins are listed in data/seed.ts.
const KEY = 'db-v3'

let connection: Promise<IDBDatabase> | null = null
let memoryFallback: DbState | null = null // used only if IndexedDB is unavailable

function open(): Promise<IDBDatabase> {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('The demo database is blocked by another tab. Close other tabs and reload.'))
  }).catch((error: unknown) => {
    connection = null
    throw error
  })
  return connection
}

function isValid(value: unknown): value is DbState {
  if (!value || typeof value !== 'object') return false
  const db = value as Record<string, unknown>
  return ['CollectionPoint', 'Bundle', 'Shelter', 'Need', 'Claim', 'users'].every((key) => Array.isArray(db[key]))
}

/**
 * Run `fn` as one atomic read-modify-write against the shared store: the mock's stand-in for a
 * DynamoDB conditional write / TransactWriteItems. `fn` must be synchronous. If it throws, the
 * transaction is aborted and nothing is written, just like a failed ConditionExpression.
 */
export async function transact<T>(fn: (db: DbState) => T): Promise<T> {
  let database: IDBDatabase
  try {
    database = await open()
  } catch (error) {
    console.warn('IndexedDB is unavailable. Demo data will only last for this tab.', error)
    memoryFallback ??= createSeed()
    const draft = structuredClone(memoryFallback)
    const result = fn(draft)
    memoryFallback = draft
    return result
  }

  return new Promise<T>((resolve, reject) => {
    const tx = database.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    let result: T
    let failure: unknown = null

    const read = store.get(KEY)
    read.onsuccess = () => {
      const state = isValid(read.result) ? read.result : createSeed()
      try {
        result = fn(state)
        store.put(state, KEY)
      } catch (error) {
        failure = error
        tx.abort()
      }
    }
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('The demo database transaction was aborted.'))
    tx.onerror = () => { if (!failure) failure = tx.error }
  })
}

/** A consistent snapshot of the whole store (seeding it on first use). */
export function readDb(): Promise<DbState> {
  return transact((db) => structuredClone(db))
}

export async function resetDb(): Promise<void> {
  await transact((db) => {
    Object.assign(db, createSeed())
  })
}

export function newId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`
}

export function now(): string {
  return new Date().toISOString()
}

/** Simulated network latency, so loading states and real races are visible. */
export function networkDelay(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 150 + Math.random() * 350))
}
