
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import * as authClient from '../services/authClient'
import type { User } from '../types'
import { AuthContext, type AuthState } from './auth'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    authClient.getCurrentUser()
      .then(setUser)
      .catch(() => setUser(null))
      .finally(() => setLoading(false))
  }, [])

  const value = useMemo<AuthState>(() => ({
    user,
    loading,

    async signIn(email, password) {
      const signedIn = await authClient.signIn(email, password)
      setUser(signedIn)
      return signedIn
    },

    async signUp(input) {
      await authClient.signUp(input)
    },

    async confirmSignUp(email, code) {
      await authClient.confirmSignUp(email, code)
    },

    async refreshUser() {
      const refreshed = await authClient.getCurrentUser()
      if (!refreshed) {
        throw new Error('Your centre profile was saved, but your session could not be refreshed.')
      }
      setUser(refreshed)
      return refreshed
    },

    async signOut() {
      await authClient.signOut()
      setUser(null)
    },
  }), [user, loading])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
