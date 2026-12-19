
import { createContext, useContext } from 'react'
import type { User } from '../types'
import type { SignUpInput } from '../services/authClient'

export interface AuthState {
  user: User | null
  loading: boolean
  signIn: (email: string, password: string) => Promise<User>
  signUp: (input: SignUpInput) => Promise<void>
  confirmSignUp: (email: string, code: string) => Promise<void>
  refreshUser: () => Promise<User>
  signOut: () => Promise<void>
}

export const AuthContext = createContext<AuthState | null>(null)

export function useAuth(): AuthState {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>.')
  return context
}

export function useUser(): User {
  const { user } = useAuth()
  if (!user) throw new Error('useUser must be used on a signed-in page.')
  return user
}
