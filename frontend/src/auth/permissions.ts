import {
  ClipboardList,
  HeartHandshake,
  LayoutDashboard,
  Package,
  Route,
  Users,
  Warehouse,
  type LucideIcon,
} from 'lucide-react'
import type { Role, User } from '../types'

export interface AppPage {
  path: string
  label: string
  icon: LucideIcon
  roles: Role[]
}

export const APP_PAGES: AppPage[] = [
  { path: '/admin', label: 'Admin Dashboard', icon: LayoutDashboard, roles: ['ADMIN'] },
  { path: '/admin/donations', label: 'Donation Management', icon: Package, roles: ['ADMIN'] },
  { path: '/admin/volunteers', label: 'Volunteer Management', icon: Users, roles: ['ADMIN'] },
  { path: '/admin/donors', label: 'Donor Management', icon: HeartHandshake, roles: ['ADMIN'] },
  { path: '/admin/centres', label: 'Centre Management', icon: Warehouse, roles: ['ADMIN'] },
  { path: '/admin/needs', label: 'Centre Needs', icon: ClipboardList, roles: ['ADMIN'] },
  { path: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: ['DONOR'] },
  { path: '/needs', label: 'Centre Needs', icon: HeartHandshake, roles: ['CENTRE'] },
  { path: '/centre/profile', label: 'Centre Profile', icon: Warehouse, roles: ['CENTRE'] },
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
