
import type { AccountStatus, Role, User } from '../types'
import { apiRequest } from './api'

export interface SignUpInput {
  name: string
  email: string
  password: string
  phone: string
  address: string
  role: Exclude<Role, 'ADMIN'>
  organisationName?: string
}

interface ApiUser {
  id?: string
  userId?: string
  email: string
  name?: string
  fullName?: string
  role?: Role
  requestedRole?: Role
  approvedRole?: Role
  status?: AccountStatus
  accountStatus?: AccountStatus
  centreId?: string | null
  organisationName?: string
  createdAt?: string
  phone?: string
  address?: User['address']
  roleCreatedAt?: string
}

interface ApiResponse<T> {
  data?: T
  user?: ApiUser
  message?: string
}

const ROLES: Role[] = ['ADMIN', 'DONOR', 'VOLUNTEER', 'CENTRE']
const ACCOUNT_STATUSES: AccountStatus[] = [
  'PENDING',
  'ACTIVE',
  'REJECTED',
  'SUSPENDED',
]

function isRole(value: string | undefined): value is Role {
  return value !== undefined && ROLES.includes(value as Role)
}

function normalizeUser(user: ApiUser): User {
  const indexedRole = user.roleCreatedAt?.split('#')[0]
  const role =
    user.approvedRole ??
    user.role ??
    user.requestedRole ??
    (isRole(indexedRole) ? indexedRole : undefined)
  const status = user.accountStatus ?? user.status
  const id = user.id ?? user.userId

  if (!id || !user.email || !role || !isRole(role)) {
    throw new Error('The user record is missing its ID, email, or supported role.')
  }
  if (!status || !ACCOUNT_STATUSES.includes(status)) {
    throw new Error('The user record is missing a supported account status.')
  }

  return {
    id,
    email: user.email,
    name: user.name ?? user.fullName ?? '',
    role,
    status,
    centreId: user.centreId ?? null,
    organisationName: user.organisationName,
    createdAt: user.createdAt ?? user.roleCreatedAt?.split('#')[1],
    phone: user.phone,
    address: user.address,
  }
}

async function listAllPages<T>(endpoint: string): Promise<T[]> {
  const items: T[] = []
  const seenCursors = new Set<string>()
  let cursor: string | undefined

  do {
    const separator = endpoint.includes('?') ? '&' : '?'
    const pageEndpoint = cursor
      ? `${endpoint}${separator}cursor=${encodeURIComponent(cursor)}`
      : endpoint
    const result = await apiRequest<ApiResponse<{
      items: T[]
      nextCursor?: string | null
    }>>(pageEndpoint)
    const page = result.data

    if (!page || !Array.isArray(page.items)) {
      throw new Error(result.message || 'The API did not return a valid list.')
    }

    items.push(...page.items)
    cursor = page.nextCursor ?? undefined
    if (cursor && seenCursors.has(cursor)) {
      throw new Error('The API returned a repeated pagination cursor.')
    }
    if (cursor) seenCursors.add(cursor)
  } while (cursor)

  return items
}

export async function signIn(
  email: string,
  password: string
): Promise<User> {
  const result = await apiRequest<ApiResponse<{ user: ApiUser }>>(
    '/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }
  )

  const user = result.user ?? result.data?.user

  if (!user) {
    throw new Error(
      result.message || 'Login succeeded but user information was not returned.'
    )
  }

  return normalizeUser(user)
}

// Register user and trigger Cognito email verification.
export async function signUp(input: SignUpInput): Promise<void> {
  const result = await apiRequest<
    ApiResponse<{
      email?: string
      emailConfirmationRequired?: boolean
      passwordSetupRequired?: boolean
    }>
  >('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: input.email,
      password: input.password,
      fullName: input.name,
      phone: input.phone,
      address: input.address,
      requestedRole: input.role,
      organisationName: input.organisationName,
    }),
  })

  if (!result.data?.emailConfirmationRequired) {
    throw new Error(
      result.message || 'Registration did not initiate email verification.'
    )
  }
}

// Confirm OTP and create the pending registration.
export async function confirmSignUp(
  email: string,
  code: string
): Promise<void> {
  const result = await apiRequest<ApiResponse<{
    user?: ApiUser
    passwordSetupRequired?: boolean
  }>>(
    '/auth/confirm-registration',
    {
      method: 'POST',
      body: JSON.stringify({
        email,
        code,
      }),
    }
  )

  if (!result.data?.user) {
    throw new Error(
      result.message || 'Email verification could not be completed.'
    )
  }
}

export async function signOut(): Promise<void> {
  await apiRequest('/auth/logout', {
    method: 'POST',
  })
}

export async function getCurrentUser(): Promise<User | null> {
  try {
    const result = await apiRequest<ApiResponse<{ user: ApiUser }>>(
      '/auth/me'
    )

    const user = result.user ?? result.data?.user

    return user ? normalizeUser(user) : null
  } catch {
    return null
  }
}

// The unfiltered admin users route paginates across every account status.
export async function listUsers(): Promise<User[]> {
  return (await listAllPages<ApiUser>('/admin/users')).map(normalizeUser)
}

export async function listAdminDonors(): Promise<User[]> {
  return (await listAllPages<ApiUser>('/admin/users?role=DONOR')).map(normalizeUser)
}

export async function getAdminUserDetails(userId: string): Promise<User> {
  const result = await apiRequest<ApiResponse<ApiUser>>(
    `/admin/users/${encodeURIComponent(userId)}`
  )

  if (!result.data) {
    throw new Error(result.message || 'Account details were not returned.')
  }

  return normalizeUser(result.data)
}

async function updateVolunteerAccount(
  userId: string,
  action: 'suspend' | 'reactivate'
): Promise<User> {
  const result = await apiRequest<ApiResponse<ApiUser>>(
    `/admin/users/${encodeURIComponent(userId)}/${action}`,
    { method: 'PATCH' }
  )

  if (!result.data) {
    throw new Error(result.message || 'The volunteer account was not updated.')
  }

  return normalizeUser(result.data)
}

export function suspendVolunteer(userId: string): Promise<User> {
  return updateVolunteerAccount(userId, 'suspend')
}

export function reactivateVolunteer(userId: string): Promise<User> {
  return updateVolunteerAccount(userId, 'reactivate')
}

export type AdminDonationStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'PICKUP_ASSIGNED'
  | 'PICKED_UP'
  | 'RECEIVED'
  | 'REJECTED'
  | 'CANCELLED'

export interface AdminDonation {
  donationId: string
  donorUserId: string
  itemCategory: string
  quantity: number
  condition?: string
  description?: string
  pickupAddress?: User['address']
  preferredCentreId?: string
  status: AdminDonationStatus
  createdAt: string
}

export function listAdminDonations(): Promise<AdminDonation[]> {
  return listAllPages<AdminDonation>('/admin/donations')
}

export interface AdminPickupTaskAssignment {
  donation: AdminDonation
  task: {
    taskId: string
    status: 'OPEN'
  }
}

export async function assignAdminDonationPickupTask(
  donationId: string,
  locations: Record<string, unknown>
): Promise<AdminPickupTaskAssignment> {
  const result = await apiRequest<ApiResponse<AdminPickupTaskAssignment>>(
    `/admin/donations/${encodeURIComponent(donationId)}/pickup-task`,
    {
      method: 'POST',
      body: JSON.stringify({ locations }),
    }
  )

  if (!result.data) {
    throw new Error(result.message || 'The pickup task was not created.')
  }

  return result.data
}

export async function updateAdminDonationStatus(
  donationId: string,
  status: 'APPROVED' | 'REJECTED'
): Promise<AdminDonation> {
  const result = await apiRequest<ApiResponse<AdminDonation>>(
    `/admin/donations/${encodeURIComponent(donationId)}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }
  )

  if (!result.data) {
    throw new Error(result.message || 'The donation status was not updated.')
  }

  return result.data
}

// Fetch registration requests specifically for the Waiting tab.
export async function listRegistrations(
  status: AccountStatus = 'PENDING'
): Promise<User[]> {
  return (
    await listAllPages<ApiUser>(
      `/admin/registrations?status=${encodeURIComponent(status)}`
    )
  ).map(normalizeUser)
}

// Approve or reject a registration.
export async function reviewUser(
  userId: string,
  status: Exclude<AccountStatus, 'PENDING' | 'SUSPENDED'>,
  role?: Role,
  centreId?: string | null
): Promise<User> {
  const body =
    status === 'REJECTED'
      ? {}
      : {
          approvedRole: role,
          ...(role === 'CENTRE' && centreId
            ? { centreId }
            : {}),
        }

  const result = await apiRequest<ApiResponse<ApiUser>>(
    status === 'REJECTED'
      ? `/admin/users/${userId}/reject`
      : `/admin/users/${userId}/approve`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    }
  )

  if (!result.data) {
    throw new Error(
      'Account updated, but user information was not returned.'
    )
  }

  return normalizeUser(result.data)
}

export interface AdminCentre {
  id: string
  name: string
  status: 'ACTIVE' | 'INACTIVE'
  address?: User['address']
  managerUserId?: string
  contact?: string | Record<string, string>
  createdAt?: string
}

export interface CentreAddress {
  line1: string
  city: string
  region: string
  postalCode: string
  country: string
}

export interface CentreContact {
  name: string
  phone: string
  email: string
}

export interface CentreProfile {
  centreId: string
  name: string
  status: 'ACTIVE' | 'INACTIVE'
  managerUserId?: string
  address: CentreAddress
  contact: string | CentreContact
  latitude?: number
  longitude?: number
  createdAt: string
  updatedAt: string
}

export interface CreateCentreProfileInput {
  name: string
  address: CentreAddress
  contact: CentreContact
  latitude?: number
  longitude?: number
}

export async function listCentres(): Promise<AdminCentre[]> {
  const centres = await listAllPages<{
    centreId: string
    name: string
    status: 'ACTIVE' | 'INACTIVE'
    address?: User['address']
    managerUserId?: string
    contact?: string | Record<string, string>
    createdAt?: string
  }>('/admin/centres')

  return centres.map((centre) => ({
    id: centre.centreId,
    name: centre.name,
    status: centre.status,
    address: centre.address,
    managerUserId: centre.managerUserId,
    contact: centre.contact,
    createdAt: centre.createdAt,
  }))
}

export async function updateCentreStatus(
  centreId: string,
  status: AdminCentre['status']
): Promise<AdminCentre> {
  const result = await apiRequest<ApiResponse<{
    centreId: string
    name: string
    status: AdminCentre['status']
    address?: User['address']
    managerUserId?: string
    contact?: string | Record<string, string>
    createdAt?: string
  }>>(`/admin/centres/${encodeURIComponent(centreId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  })

  if (!result.data) {
    throw new Error('Centre status was updated, but centre information was not returned.')
  }

  return {
    id: result.data.centreId,
    name: result.data.name,
    status: result.data.status,
    address: result.data.address,
    managerUserId: result.data.managerUserId,
    contact: result.data.contact,
    createdAt: result.data.createdAt,
  }
}

export async function getCentreProfile(): Promise<CentreProfile | null> {
  const result = await apiRequest<ApiResponse<CentreProfile | null>>('/centre/profile')
  if (result.data === undefined) {
    throw new Error(result.message || 'The centre profile response was invalid.')
  }
  return result.data
}

export async function createCentreProfile(
  input: CreateCentreProfileInput
): Promise<CentreProfile> {
  const result = await apiRequest<ApiResponse<CentreProfile>>('/centre/profile', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  if (!result.data) {
    throw new Error(result.message || 'The centre profile was not returned.')
  }
  return result.data
}

export interface AdminDashboardData {
  users: Record<string, number>
  donations: Record<string, number>
  tasks: Record<string, number>
  shelterRequests: Record<string, number>
  activeCentresOnFirstPage: number
  inventoryItemsOnFirstPage: number
  truncated: boolean
}

export async function getAdminDashboard(): Promise<AdminDashboardData> {
  const result = await apiRequest<{ data: AdminDashboardData }>(
    '/admin/dashboard'
  )

  return result.data
}

export type ShelterRequestStatus =
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'PARTIALLY_APPROVED'
  | 'APPROVED'
  | 'ALLOCATED'
  | 'OUT_FOR_DELIVERY'
  | 'FULFILLED'
  | 'REJECTED'
  | 'CANCELLED'

export interface ShelterRequest {
  requestId: string
  shelterUserId: string
  shelterName: string
  itemCategory: string
  requestedQty: number
  approvedQty: number
  deliveredQty: number
  deliveryAddress: string | {
    line1: string
    city: string
    region: string
    postalCode: string
    country: string
  }
  status: ShelterRequestStatus
  createdAt: string
  updatedAt: string
}

async function listShelterRequests(endpoint: string): Promise<ShelterRequest[]> {
  return listAllPages<ShelterRequest>(endpoint)
}

export function listCentreRequests(): Promise<ShelterRequest[]> {
  return listShelterRequests('/centre/requests?status=SUBMITTED')
}

export function listMyShelterRequests(): Promise<ShelterRequest[]> {
  return listShelterRequests('/requests')
}

export function listAdminShelterRequests(): Promise<ShelterRequest[]> {
  return listShelterRequests('/admin/requests?status=SUBMITTED')
}

export async function createShelterRequest(input: {
  itemCategory: string
  requestedQty: number
  deliveryAddress: string
}): Promise<ShelterRequest> {
  const result = await apiRequest<ApiResponse<ShelterRequest>>('/requests', {
    method: 'POST',
    body: JSON.stringify(input),
  })

  if (!result.data) {
    throw new Error(result.message || 'The request was not returned.')
  }

  return result.data
}

export async function updateAdminShelterRequestStatus(
  requestId: string,
  status: 'UNDER_REVIEW' | 'REJECTED'
): Promise<ShelterRequest> {
  const result = await apiRequest<ApiResponse<ShelterRequest>>(
    `/admin/requests/${encodeURIComponent(requestId)}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }
  )

  if (!result.data) {
    throw new Error(result.message || 'The request status was not returned.')
  }

  return result.data
}
