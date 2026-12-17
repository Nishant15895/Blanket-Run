import { useEffect, useMemo, useState, type ReactNode } from 'react'
import * as authClient from '../services/authClient'
import type { User } from '../types'
import { AuthContext, type AuthState } from './auth'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

  // On first load, restore this tab's session (Amplify: getCurrentUser + fetchUserAttributes).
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
      // The new account is PENDING, so it doesn't sign in until an admin approves it.
      return authClient.signUp(input)
    },
    async signOut() {
      await authClient.signOut()
      setUser(null)
    },
  }), [user, loading])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
