// Every role rule in the UI lives here, so the navbar, the route guard and the buttons agree.
// These are UX rules only. The data layer (and later AppSync auth rules + Lambdas) enforces them too.
import { LayoutDashboard, HeartHandshake, ClipboardList, Route, UserCheck, type LucideIcon } from 'lucide-react'
import type { Role, User } from '../types'

export interface AppPage {
  path: string
  label: string
  icon: LucideIcon
  roles: Role[]
}

const ALL: Role[] = ['ADMIN', 'COORDINATOR', 'VOLUNTEER', 'SHELTER_STAFF']

export const APP_PAGES: AppPage[] = [
  { path: '/admin', label: 'Accounts', icon: UserCheck, roles: ['ADMIN'] },
  { path: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: ALL },
  { path: '/needs', label: 'Shelter Needs', icon: HeartHandshake, roles: ALL },
  { path: '/board', label: 'Pickup Board', icon: ClipboardList, roles: ['COORDINATOR', 'VOLUNTEER'] },
  { path: '/route', label: 'My Route', icon: Route, roles: ['COORDINATOR', 'VOLUNTEER'] },
]

export function pagesFor(role: Role): AppPage[] {
  return APP_PAGES.filter((page) => page.roles.includes(role))
}

/** Where each role lands after signing in. */
export function homePathFor(role: Role): string {
  if (role === 'VOLUNTEER') return '/board'
  if (role === 'SHELTER_STAFF') return '/needs'
  if (role === 'ADMIN') return '/admin'
  return '/dashboard'
}

export const can = {
  manageAccounts: (user: User) => user.role === 'ADMIN',
  manageInventory: (user: User) => user.role === 'COORDINATOR',
  claimBundles: (user: User) => user.role === 'VOLUNTEER',
  editNeedsOf: (user: User, shelterId: string) => user.role === 'SHELTER_STAFF' && user.shelterId === shelterId,
}
