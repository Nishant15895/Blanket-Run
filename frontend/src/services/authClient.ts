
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
  role: Role
  status: AccountStatus
  centreId?: string | null
  organisationName?: string
}

interface ApiResponse<T> {
  data?: T
  user?: ApiUser
  message?: string
}

function normalizeUser(user: ApiUser): User {
  return {
    id: user.id ?? user.userId ?? '',
    email: user.email,
    name: user.name ?? user.fullName ?? '',
    role: user.role,
    status: user.status,
    centreId: user.centreId ?? null,
  }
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
      'Login succeeded but user information was not returned.'
    )
  }

  return normalizeUser(user)
}

export async function signUp(input: SignUpInput): Promise<User> {
  const result = await apiRequest<ApiResponse<{ user: ApiUser }>>(
    '/auth/register',
    {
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
    }
  )

  if (!result.data?.user) {
    throw new Error(
      result.message ||
        'Registration submitted, but user information was not returned.'
    )
  }

  return normalizeUser(result.data.user)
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

export async function listUsers(): Promise<User[]> {
  const result = await apiRequest<ApiResponse<{ items: ApiUser[] }>>(
    '/admin/users'
  )

  return (result.data?.items ?? []).map(normalizeUser)
}

export async function reviewUser(
  userId: string,
  status: Exclude<AccountStatus, 'PENDING'>,
  role?: Role,
  centreId?: string | null
): Promise<User> {
  const result = await apiRequest<ApiResponse<ApiUser>>(
    status === 'REJECTED'
      ? `/admin/users/${userId}/reject`
      : `/admin/users/${userId}/approve`,
    {
      method: 'PATCH',
      body: JSON.stringify(
        status === 'REJECTED'
          ? {}
          : {
              approvedRole: role,
              centreId: role === 'CENTRE' ? centreId : null,
            }
      ),
    }
  )

  if (!result.data) {
    throw new Error(
      'Account updated, but user information was not returned.'
    )
  }

  return normalizeUser(result.data)
}

export async function listCentres(): Promise<
  { id: string; name: string }[]
> {
  const result = await apiRequest<{
    data: {
      items: {
        centreId: string
        name: string
      }[]
    }
  }>('/admin/centres')

  return (result.data?.items ?? []).map((centre) => ({
    id: centre.centreId,
    name: centre.name,
  }))
}
