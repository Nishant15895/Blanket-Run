import { LayoutDashboard, HeartHandshake, ClipboardList, Route, UserCheck, type LucideIcon } from 'lucide-react'
import type { Role, User } from '../types'

export interface AppPage {
  path: string
  label: string
  icon: LucideIcon
  roles: Role[]
}

const ALL: Role[] = ['ADMIN', 'DONOR', 'VOLUNTEER', 'CENTRE']

export const APP_PAGES: AppPage[] = [
  { path: '/admin', label: 'Accounts', icon: UserCheck, roles: ['ADMIN'] },
  { path: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: ALL },
  { path: '/needs', label: 'Centre Needs', icon: HeartHandshake, roles: ALL },
  { path: '/board', label: 'Pickup Board', icon: ClipboardList, roles: ['VOLUNTEER', 'CENTRE'] },
  { path: '/route', label: 'My Route', icon: Route, roles: ['VOLUNTEER'] },
]

export function pagesFor(role: Role): AppPage[] {
  return APP_PAGES.filter((page) => page.roles.includes(role))
}

export function homePathFor(role: Role): string {
  if (role === 'VOLUNTEER') return '/board'
  if (role === 'CENTRE') return '/needs'
  if (role === 'ADMIN') return '/admin'
  return '/dashboard'
}

export const can = {
  manageAccounts: (user: User) => user.role === 'ADMIN',
  manageInventory: (user: User) => user.role === 'CENTRE',
  claimBundles: (user: User) => user.role === 'VOLUNTEER',
  editNeedsOf: (user: User, centreId: string) => user.role === 'CENTRE' && user.centreId === centreId,
}
