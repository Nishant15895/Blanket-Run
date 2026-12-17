// Mock auth with the same shape as `aws-amplify/auth` (signIn, signUp, signOut, getCurrentUser).
// When Cognito is connected, this file is rewritten to call Amplify Auth, and the role comes
// from the user's Cognito group instead of the signup form.
//
// The session lives in sessionStorage, which is per tab. That lets two tabs be signed in as
// two different volunteers, which is exactly what the race-condition demo needs.
import type { AccountStatus, Role, User } from '../types'
import { AppError } from './errors'
import { networkDelay, newId, readDb, transact } from './mock/db'
import type { StoredUser } from '../data/seed'

// Accounts + demo credentials (password demo1234) are seeded in data/seed.ts.
// Approval flow: signUp → status PENDING (no session) → admin calls reviewUser → APPROVED → signIn works.
const SESSION_KEY = 'blanket-run-session'

export interface SignUpInput {
  name: string
  email: string
  password: string
  role: Role
  shelterId: string | null
}

async function hashPassword(email: string, password: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${email}:${password}`)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Never let the password hash leave the "server". */
function toUser(stored: StoredUser): User {
  return { id: stored.id, email: stored.email, name: stored.name, role: stored.role, status: stored.status, shelterId: stored.shelterId }
}

function saveSession(userId: string | null) {
  try {
    if (userId) window.sessionStorage.setItem(SESSION_KEY, userId)
    else window.sessionStorage.removeItem(SESSION_KEY)
  } catch (error) {
    console.warn('Could not save the session. You may need to sign in again after a reload.', error)
  }
}

export async function signIn(email: string, password: string): Promise<User> {
  await networkDelay()
  const normalized = email.trim().toLowerCase()
  const stored = (await readDb()).users.find((user) => user.email === normalized)
  if (!stored || stored.passwordHash !== (await hashPassword(normalized, password))) {
    throw new AppError('AUTH', 'That email and password don’t match an account.')
  }
  if (stored.status === 'PENDING') throw new AppError('AUTH', 'Your account is waiting for an admin to approve it. Please check back soon.')
  if (stored.status === 'REJECTED') throw new AppError('AUTH', 'Your account request wasn’t approved. Contact the coordinator team if this is a mistake.')
  saveSession(stored.id)
  return toUser(stored)
}

export async function signUp(input: SignUpInput): Promise<User> {
  await networkDelay()
  const email = input.email.trim().toLowerCase()
  const name = input.name.trim()
  if (!name) throw new AppError('VALIDATION', 'Please enter your name.')
  if (input.password.length < 8) throw new AppError('VALIDATION', 'Use at least 8 characters for your password.')
  if (input.role === 'ADMIN') throw new AppError('VALIDATION', 'Admin accounts can’t be requested.')
  if (input.role === 'SHELTER_STAFF' && !input.shelterId) throw new AppError('VALIDATION', 'Choose the shelter you work at.')

  const passwordHash = await hashPassword(email, input.password)
  const stored = await transact((db) => {
    if (db.users.some((user) => user.email === email)) {
      throw new AppError('VALIDATION', 'An account with this email already exists. Try signing in.')
    }
    const user: StoredUser = {
      id: newId('u'),
      email,
      name,
      role: input.role,
      status: 'PENDING',
      shelterId: input.role === 'SHELTER_STAFF' ? input.shelterId : null,
      passwordHash,
    }
    db.users.push(user)
    return user
  })
  // No session: the account can't be used until an admin approves it (Cognito: AdminConfirmSignUp).
  return toUser(stored)
}

export async function signOut(): Promise<void> {
  saveSession(null)
}

export async function getCurrentUser(): Promise<User | null> {
  let userId: string | null = null
  try {
    userId = window.sessionStorage.getItem(SESSION_KEY)
  } catch {
    return null
  }
  if (!userId) return null
  const stored = (await readDb()).users.find((user) => user.id === userId)
  return stored?.status === 'APPROVED' ? toUser(stored) : null
}

// ---- Admin: verify new accounts (Amplify: admin-only custom mutations → Lambda calling Cognito
// AdminConfirmSignUp / AdminAddUserToGroup) ----

async function requireAdmin(): Promise<void> {
  const me = await getCurrentUser()
  if (me?.role !== 'ADMIN') throw new AppError('FORBIDDEN', 'Only admins can manage accounts.')
}

export async function listUsers(): Promise<User[]> {
  await networkDelay()
  await requireAdmin()
  return (await readDb()).users.map(toUser)
}

/** Approve (with the requested role, or a different one the admin picks) or reject an account. */
export async function reviewUser(userId: string, status: Exclude<AccountStatus, 'PENDING'>, role?: Role, shelterId?: string | null): Promise<User> {
  await networkDelay()
  await requireAdmin()
  return transact((db) => {
    const user = db.users.find((entry) => entry.id === userId)
    if (!user) throw new AppError('NOT_FOUND', 'That account no longer exists.')
    if (user.role === 'ADMIN') throw new AppError('FORBIDDEN', 'Admin accounts can’t be changed here.')
    const nextRole = role ?? user.role
    if (nextRole === 'ADMIN') throw new AppError('FORBIDDEN', 'Admin can’t be assigned here.')
    const nextShelter = nextRole === 'SHELTER_STAFF' ? (shelterId ?? user.shelterId) : null
    if (status === 'APPROVED' && nextRole === 'SHELTER_STAFF' && !nextShelter) throw new AppError('VALIDATION', 'Choose a shelter for shelter staff.')
    Object.assign(user, { status, role: nextRole, shelterId: nextShelter })
    return toUser(user)
  })
}

/** Public list of shelters for the signup form (no auth needed, like a public API key read). */
export async function listSheltersForSignup(): Promise<{ id: string; name: string }[]> {
  return (await readDb()).Shelter.map(({ id, name }) => ({ id, name }))
}
