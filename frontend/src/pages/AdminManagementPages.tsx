import { DonationPhotos } from '../components/common/DonationPhotos'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { Search, UserCheck } from 'lucide-react'
import { useToast } from '../context/toast'
import {
  getAdminUserDetails,
  listAdminDonors,
  listAdminDonations,
  listCentres,
  listUsers,
  reactivateVolunteer,
  suspendVolunteer,
  assignAdminDonationPickupTask,
  updateAdminDonationStatus,
  updateCentreStatus,
  type AdminCentre,
  type AdminDonation,
  type AdminDonationStatus,
} from '../services/authClient'
import { friendlyMessage } from '../services/errors'
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from '../components/common/States'
import type { AccountStatus, Role, User } from '../types'

type ManagedRole = Extract<Role, 'VOLUNTEER' | 'DONOR' | 'CENTRE'>
type StatusFilter = 'ALL' | AccountStatus

const STATUS_FILTERS: { key: StatusFilter; label: string }[] = [
  { key: 'ALL', label: 'All' },
  { key: 'PENDING', label: 'Pending' },
  { key: 'ACTIVE', label: 'Approved' },
  { key: 'REJECTED', label: 'Rejected' },
  { key: 'SUSPENDED', label: 'Inactive' },
]

const PAGE_COPY: Record<ManagedRole, { title: string; description: string; nameLabel: string }> = {
  VOLUNTEER: {
    title: 'Volunteer Management',
    description: 'Search volunteer accounts, review their details, and manage access.',
    nameLabel: 'Volunteer name',
  },
  DONOR: {
    title: 'Donor Management',
    description: 'Search donor accounts and review their donation history.',
    nameLabel: 'Donor name',
  },
  CENTRE: {
    title: 'Centre Management',
    description: 'Manage centre organization accounts and see their assigned locations.',
    nameLabel: 'Organization',
  },
}

interface LoadedData {
  users: User[]
  centres: AdminCentre[]
}

export function VolunteerManagementPage() {
  return <AdminUserManagementPage role="VOLUNTEER" />
}

export function DonorManagementPage() {
  return <AdminUserManagementPage role="DONOR" />
}

export function CentreManagementPage() {
  return <AdminUserManagementPage role="CENTRE" />
}

type DonationFilter = 'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'PICKUP' | 'RECEIVED'

const DONATION_FILTERS: { key: DonationFilter; label: string }[] = [
  { key: 'ALL', label: 'All' },
  { key: 'PENDING', label: 'Pending' },
  { key: 'APPROVED', label: 'Approved' },
  { key: 'REJECTED', label: 'Rejected' },
  { key: 'PICKUP', label: 'Pickup' },
  { key: 'RECEIVED', label: 'Received' },
]

const DONATION_FILTER_STATUSES: Record<Exclude<DonationFilter, 'ALL'>, AdminDonationStatus[]> = {
  PENDING: ['PENDING'],
  APPROVED: ['APPROVED'],
  REJECTED: ['REJECTED'],
  PICKUP: ['PICKUP_ASSIGNED', 'PICKED_UP'],
  RECEIVED: ['RECEIVED'],
}

const DONATION_STATUS_LABELS: Record<AdminDonationStatus, string> = {
  PENDING: 'Pending review',
  APPROVED: 'Approved',
  PICKUP_ASSIGNED: 'Pickup assigned',
  PICKED_UP: 'Picked up',
  RECEIVED: 'Received',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
}

export function DonationManagementPage() {
  const toast = useToast()
  const [donations, setDonations] = useState<AdminDonation[] | null>(null)
  const [donors, setDonors] = useState<User[]>([])
  const [centres, setCentres] = useState<AdminCentre[]>([])
  const [filter, setFilter] = useState<DonationFilter>('ALL')
  const [error, setError] = useState('')
  const [retryCount, setRetryCount] = useState(0)
  const [busyDonationId, setBusyDonationId] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    Promise.all([listAdminDonations(), listAdminDonors(), listCentres()]).then(
      ([loadedDonations, loadedDonors, loadedCentres]) => {
        if (!active) return
        setDonations(loadedDonations)
        setDonors(loadedDonors)
        setCentres(loadedCentres)
        setError('')
      },
      (loadError: unknown) => {
        if (active) setError(friendlyMessage(loadError))
      }
    )

    return () => {
      active = false
    }
  }, [retryCount])

  const visibleDonations = useMemo(() => {
    if (!donations || filter === 'ALL') return donations ?? []
    const statuses = DONATION_FILTER_STATUSES[filter]
    return donations.filter((donation) => statuses.includes(donation.status))
  }, [donations, filter])

  const donorById = useMemo(
    () => new Map(donors.map((donor) => [donor.id, donor])),
    [donors]
  )
  const centreById = useMemo(
    () => new Map(centres.map((centre) => [centre.id, centre])),
    [centres]
  )

  async function reviewDonation(
    donation: AdminDonation,
    status: 'APPROVED' | 'REJECTED'
  ) {
    setBusyDonationId(donation.donationId)
    try {
      const updated = await updateAdminDonationStatus(donation.donationId, status)
      const expectedStatus = status === 'APPROVED' ? 'PICKUP_ASSIGNED' : 'REJECTED'
      if (updated.status !== expectedStatus) {
        throw new Error('The donation status was not updated.')
      }
      setDonations((current) => current?.map((item) =>
        item.donationId === updated.donationId ? updated : item
      ) ?? null)
      toast.show(
        'success',
        status === 'APPROVED'
          ? 'Donation approved and pickup task made available to volunteers.'
          : 'Donation rejected.'
      )
    } catch (actionError) {
      toast.show('error', friendlyMessage(actionError))
    } finally {
      setBusyDonationId(null)
    }
  }

  async function makePickupAvailable(donation: AdminDonation) {
    if (!donation.preferredCentreId) {
      toast.show('error', 'This donation has no collection centre assigned.')
      return
    }

    setBusyDonationId(donation.donationId)
    try {
      const centre = centreById.get(donation.preferredCentreId)
      const result = await assignAdminDonationPickupTask(donation.donationId, {
        ...(donation.pickupAddress ? { pickup: donation.pickupAddress } : {}),
        dropoff: centre?.address ?? donation.preferredCentreId,
      })
      if (result.donation.status !== 'PICKUP_ASSIGNED' || result.task.status !== 'OPEN') {
        throw new Error('The pickup task was not made available.')
      }
      setDonations((current) => current?.map((item) =>
        item.donationId === result.donation.donationId ? result.donation : item
      ) ?? null)
      toast.show('success', 'Pickup task created and made available to volunteers.')
    } catch (actionError) {
      toast.show('error', friendlyMessage(actionError))
    } finally {
      setBusyDonationId(null)
    }
  }

  function retry() {
    setError('')
    setRetryCount((count) => count + 1)
  }

  if (error && donations === null) return <ErrorState message={error} onRetry={retry} />
  if (donations === null) return <LoadingState label="Loading donation management…" />

  function donationCount(records: AdminDonation[], filterKey: DonationFilter) {
    if (filterKey === 'ALL') return records.length
    const statuses = DONATION_FILTER_STATUSES[filterKey]
    return records.filter((donation) => statuses.includes(donation.status)).length
  }

  return (
    <>
      <style>{`
        .donation-management { display:flex; flex-direction:column; gap:20px; }
        .donation-table-wrap { overflow-x:auto; border:1px solid var(--border); border-radius:12px; background:var(--surface); }
        .donation-table { width:100%; min-width:1120px; border-collapse:collapse; text-align:left; }
        .donation-table th, .donation-table td { padding:13px 15px; border-bottom:1px solid var(--border); vertical-align:top; }
        .donation-table th { color:var(--text-muted); font-size:13px; font-weight:700; }
        .donation-table tr:last-child td { border-bottom:0; }
        .donation-cell-details { display:block; margin-top:4px; color:var(--text-muted); font-size:13px; }
        .donation-status { display:inline-flex; align-items:center; padding:4px 10px; border-radius:999px; font-size:13px; font-weight:700; white-space:nowrap; }
        .donation-status-pending { background:var(--warning-bg); color:var(--warning); }
        .donation-status-approved, .donation-status-pickup { background:var(--info-bg); color:var(--info); }
        .donation-status-received { background:var(--success-bg); color:var(--success); }
        .donation-status-rejected, .donation-status-cancelled { background:var(--danger-bg); color:var(--danger); }
        .donation-review-actions { display:flex; flex-wrap:wrap; gap:8px; }
        .donation-review-actions .reject { border-color:var(--danger); color:var(--danger); }
      `}</style>

      <div className="donation-management">
        <header className="page-header">
          <div>
            <p className="eyebrow">DONATION MANAGEMENT</p>
            <h1>Donation Management</h1>
            <p>Review donor-submitted donations and manage their approval status.</p>
          </div>
        </header>

        <div className="tabs" role="tablist" aria-label="Filter donations by status">
          {DONATION_FILTERS.map((entry) => (
            <button
              key={entry.key}
              type="button"
              role="tab"
              aria-selected={filter === entry.key}
              className={filter === entry.key ? 'active' : ''}
              onClick={() => setFilter(entry.key)}
            >
              {entry.label} <span>{donationCount(donations, entry.key)}</span>
            </button>
          ))}
        </div>

        {visibleDonations.length === 0 ? (
          <EmptyState
            title={donations.length === 0 ? 'No donations submitted' : 'No donations in this status'}
          >
            Donor submissions from the backend will appear here.
          </EmptyState>
        ) : (
          <div className="donation-table-wrap">
            <table className="donation-table">
              <thead>
                <tr>
                  <th scope="col">Donation</th>
                  <th scope="col">Donor</th>
                  <th scope="col">Item</th>
                  <th scope="col">Quantity</th>
                  <th scope="col">Condition</th>
                  <th scope="col">Collection centre</th>
                  <th scope="col">Pickup address</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleDonations.map((donation) => {
                  const donor = donorById.get(donation.donorUserId)
                  const centre = donation.preferredCentreId
                    ? centreById.get(donation.preferredCentreId)
                    : undefined
                  const statusStyle = donation.status === 'PENDING'
                    ? 'pending'
                    : donation.status === 'APPROVED'
                      ? 'approved'
                      : ['PICKUP_ASSIGNED', 'PICKED_UP'].includes(donation.status)
                        ? 'pickup'
                        : donation.status === 'RECEIVED'
                          ? 'received'
                          : donation.status === 'REJECTED'
                            ? 'rejected'
                            : 'cancelled'

                  return (
                    <tr key={donation.donationId}>
                      <td>
                        <strong>{donation.donationId}</strong>
                        <span className="donation-cell-details">{dateLabel(donation.createdAt)}</span>
                      </td>
                      <td>
                        <strong>{donor?.name || 'Donor account unavailable'}</strong>
                        <span className="donation-cell-details">{donor?.email ?? donation.donorUserId}</span>
                      </td>
                      <td>
                        {donation.itemCategory.replaceAll('_', ' ')}
                        {donation.description && (
                          <span className="donation-cell-details">{donation.description}</span>
                        )}
                        <DonationPhotos donationId={donation.donationId} photoCount={donation.photoUrls?.length} />
                      </td>
                      <td>{donation.quantity}</td>
                      <td>{donation.condition || '—'}</td>
                      <td>{centre?.name ?? donation.preferredCentreId ?? '—'}</td>
                      <td>{addressLabel(donation.pickupAddress)}</td>
                      <td>
                        <span className={`donation-status donation-status-${statusStyle}`}>
                          {DONATION_STATUS_LABELS[donation.status]}
                        </span>
                      </td>
                      <td>
                        {donation.status === 'PENDING' ? (
                          <div className="donation-review-actions">
                            <button
                              className="btn btn-primary"
                              type="button"
                              disabled={busyDonationId !== null}
                              onClick={() => void reviewDonation(donation, 'APPROVED')}
                            >
                              {busyDonationId === donation.donationId ? 'Updating…' : 'Approve'}
                            </button>
                            <button
                              className="btn btn-secondary reject"
                              type="button"
                              disabled={busyDonationId !== null}
                              onClick={() => void reviewDonation(donation, 'REJECTED')}
                            >
                              {busyDonationId === donation.donationId ? 'Updating…' : 'Reject'}
                            </button>
                          </div>
                        ) : donation.status === 'APPROVED' ? (
                          <button
                            className="btn btn-primary"
                            type="button"
                            disabled={busyDonationId !== null}
                            onClick={() => void makePickupAvailable(donation)}
                          >
                            {busyDonationId === donation.donationId
                              ? 'Creating…'
                              : 'Create pickup task'}
                          </button>
                        ) : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}

function AdminUserManagementPage({ role }: { role: ManagedRole }) {
  const toast = useToast()
  const [data, setData] = useState<LoadedData | null>(null)
  const [error, setError] = useState('')
  const [retryCount, setRetryCount] = useState(0)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('ALL')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [details, setDetails] = useState<Record<string, User>>({})
  const [detailsLoadingId, setDetailsLoadingId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [centreBusyId, setCentreBusyId] = useState<string | null>(null)
  const [donations, setDonations] = useState<AdminDonation[] | null>(null)
  const [donationsLoadingId, setDonationsLoadingId] = useState<string | null>(null)
  const [donationsError, setDonationsError] = useState('')
  const copy = PAGE_COPY[role]

  useEffect(() => {
    let active = true
    const request = role === 'CENTRE'
      ? Promise.all([listUsers(), listCentres()]).then(([users, centres]) => ({
          users,
          centres,
        }))
      : listUsers().then((users) => ({ users, centres: [] }))

    request.then(
      (result) => {
        if (!active) return
        setData({
          users: result.users.filter((user) => user.role === role),
          centres: result.centres,
        })
        setError('')
      },
      (loadError: unknown) => {
        if (active) setError(friendlyMessage(loadError))
      }
    )

    return () => {
      active = false
    }
  }, [role, retryCount])

  const visibleUsers = useMemo(() => {
    if (!data) return []
    const query = search.trim().toLowerCase()

    return data.users.filter((user) => {
      const matchesStatus = filter === 'ALL' || user.status === filter
      const matchesSearch = !query || [
        user.name,
        user.email,
        ...(role === 'CENTRE' ? [user.organisationName ?? ''] : []),
      ].some((value) => value.toLowerCase().includes(query))
      return matchesStatus && matchesSearch
    })
  }, [data, filter, role, search])

  const centreById = useMemo(
    () => new Map((data?.centres ?? []).map((centre) => [centre.id, centre])),
    [data?.centres]
  )

  function retry() {
    setError('')
    setRetryCount((count) => count + 1)
  }

  async function loadDonationHistory(userId: string) {
    setDonationsLoadingId(userId)
    setDonationsError('')
    try {
      setDonations(await listAdminDonations())
    } catch (loadError) {
      setDonationsError(friendlyMessage(loadError))
    } finally {
      setDonationsLoadingId(null)
    }
  }

  async function toggleDetails(user: User) {
    if (expandedId === user.id) {
      setExpandedId(null)
      return
    }

    setExpandedId(user.id)
    if (!details[user.id]) {
      setDetailsLoadingId(user.id)
      try {
        const detail = await getAdminUserDetails(user.id)
        setDetails((current) => ({ ...current, [user.id]: detail }))
      } catch (detailError) {
        setExpandedId(null)
        toast.show('error', friendlyMessage(detailError))
        setDetailsLoadingId(null)
        return
      }
      setDetailsLoadingId(null)
    }

    if (role === 'DONOR' && donations === null && donationsLoadingId === null) {
      await loadDonationHistory(user.id)
    }
  }

  async function updateVolunteerStatus(user: User) {
    const deactivating = user.status === 'ACTIVE'
    if (deactivating && !window.confirm(
      `Deactivate ${user.name}? They will lose access to volunteer activities. Their history will be preserved.`
    )) {
      return
    }

    setBusyId(user.id)
    try {
      const updated = deactivating
        ? await suspendVolunteer(user.id)
        : await reactivateVolunteer(user.id)
      const expectedStatus = deactivating ? 'SUSPENDED' : 'ACTIVE'
      if (updated.status !== expectedStatus) {
        throw new Error('The volunteer account status was not updated.')
      }

      setData((current) => current && ({
        ...current,
        users: current.users.map((currentUser) =>
          currentUser.id === updated.id ? updated : currentUser
        ),
      }))
      toast.show(
        'success',
        deactivating
          ? `${user.name} deactivated.`
          : `${user.name} reactivated.`
      )
    } catch (actionError) {
      toast.show('error', friendlyMessage(actionError))
    } finally {
      setBusyId(null)
    }
  }

  async function updateLocationStatus(centre: AdminCentre) {
    const nextStatus = centre.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE'
    if (nextStatus === 'INACTIVE' && !window.confirm(
      `Deactivate ${centre.name}? It will no longer appear in the donor centre list.`
    )) {
      return
    }

    setCentreBusyId(centre.id)
    try {
      const updated = await updateCentreStatus(centre.id, nextStatus)
      setData((current) => current && ({
        ...current,
        centres: current.centres.map((location) =>
          location.id === updated.id ? updated : location
        ),
      }))
      toast.show(
        'success',
        nextStatus === 'ACTIVE'
          ? `${centre.name} activated.`
          : `${centre.name} deactivated.`
      )
    } catch (actionError) {
      toast.show('error', friendlyMessage(actionError))
    } finally {
      setCentreBusyId(null)
    }
  }

  if (error && !data) return <ErrorState message={error} onRetry={retry} />
  if (!data) return <LoadingState label={`Loading ${copy.title.toLowerCase()}…`} />

  const isCentrePage = role === 'CENTRE'

  return (
    <>
      <style>{`
        .admin-management { display:flex; flex-direction:column; gap:20px; }
        .management-controls { display:grid; gap:14px; }
        .management-search { display:flex; align-items:center; gap:10px; max-width:440px; padding:0 12px; border:1px solid var(--border); border-radius:8px; background:var(--surface); color:var(--text-muted); }
        .management-search input { width:100%; min-height:42px; border:0; outline:0; background:transparent; color:var(--text); font:inherit; }
        .management-table-wrap { overflow-x:auto; border:1px solid var(--border); border-radius:12px; background:var(--surface); }
        .management-table { width:100%; min-width:760px; border-collapse:collapse; text-align:left; }
        .management-table th, .management-table td { padding:13px 15px; border-bottom:1px solid var(--border); vertical-align:top; }
        .management-table th { color:var(--text-muted); font-size:13px; font-weight:700; }
        .management-table tr:last-child td { border-bottom:0; }
        .management-table .detail-row { background:var(--surface-2); }
        .management-detail-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px 24px; }
        .management-actions { display:flex; flex-wrap:wrap; gap:8px; }
        .management-locations { margin-top:28px; }
        @media(max-width:600px) { .management-detail-grid { grid-template-columns:1fr; } }
      `}</style>

      <div className="admin-management">
        <header className="page-header">
          <div>
            <p className="eyebrow">{copy.title.toUpperCase()}</p>
            <h1>{copy.title}</h1>
            <p>{copy.description}</p>
          </div>
        </header>

        {error && <div className="banner banner-warning" role="alert">{error}</div>}

        <div className="management-controls">
          <label className="management-search">
            <Search size={18} aria-hidden="true" />
            <span className="sr-only">
              Search {role === 'CENTRE' ? 'organization, user name, or email' : 'name or email'}
            </span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={
                role === 'CENTRE'
                  ? 'Search organization, user name, or email'
                  : `Search ${role.toLowerCase()} name or email`
              }
            />
          </label>

          <div className="tabs" role="tablist" aria-label={`Filter ${copy.title.toLowerCase()}`}>
            {STATUS_FILTERS.map((entry) => {
              const count = entry.key === 'ALL'
                ? data.users.length
                : data.users.filter((user) => user.status === entry.key).length
              return (
                <button
                  key={entry.key}
                  type="button"
                  role="tab"
                  aria-selected={filter === entry.key}
                  className={filter === entry.key ? 'active' : ''}
                  onClick={() => setFilter(entry.key)}
                >
                  {entry.label} <span>{count}</span>
                </button>
              )
            })}
          </div>
        </div>

        {visibleUsers.length === 0 ? (
          <EmptyState
            title={data.users.length === 0
              ? `No ${role === 'CENTRE' ? 'centre accounts' : `${role.toLowerCase()}s`} registered`
              : 'No matching accounts'}
            icon={<UserCheck size={24} />}
          >
            {data.users.length === 0
              ? 'Accounts from the backend will appear here when registered.'
              : 'Try another search term or account status.'}
          </EmptyState>
        ) : (
          <div className="management-table-wrap">
            <table className="management-table">
              <thead>
                <tr>
                  <th scope="col">{copy.nameLabel}</th>
                  {isCentrePage && <th scope="col">User name</th>}
                  <th scope="col">Email</th>
                  <th scope="col">Account status</th>
                  {isCentrePage && <th scope="col">Assigned centre</th>}
                  {role === 'DONOR' && <th scope="col">Donations</th>}
                  <th scope="col">Registration date</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleUsers.map((user) => {
                  const detail = details[user.id]
                  const expanded = expandedId === user.id
                  const assignedCentre = user.centreId
                    ? centreById.get(user.centreId)
                    : undefined
                  const donationCount = donations?.filter(
                    (donation) => donation.donorUserId === user.id
                  ).length
                  const donationDisplay = donationCount ?? (
                    expanded && donationsLoadingId === user.id
                      ? 'Loading…'
                      : 'Open details'
                  )

                  return (
                    <Fragment key={user.id}>
                      <tr>
                        <td><strong>{isCentrePage ? user.organisationName || 'Unnamed organization' : user.name}</strong></td>
                        {isCentrePage && <td>{user.name}</td>}
                        <td>{user.email}</td>
                        <td><StatusPill status={user.status} /></td>
                        {isCentrePage && (
                          <td>
                            {user.centreId
                              ? `${assignedCentre?.name ?? 'Centre'} · ${user.centreId}`
                              : 'Not assigned'}
                          </td>
                        )}
                        {role === 'DONOR' && (
                          <td>{donationDisplay}</td>
                        )}
                        <td>{dateLabel(detail?.createdAt ?? user.createdAt)}</td>
                        <td>
                          <div className="management-actions">
                            <button
                              className="btn btn-secondary"
                              type="button"
                              aria-expanded={expanded}
                              onClick={() => void toggleDetails(user)}
                            >
                              {detailsLoadingId === user.id
                                ? 'Loading…'
                                : expanded ? 'Hide details' : 'View details'}
                            </button>
                            {role === 'VOLUNTEER' && user.status === 'ACTIVE' && (
                              <button
                                className="btn btn-secondary"
                                type="button"
                                disabled={busyId !== null}
                                onClick={() => void updateVolunteerStatus(user)}
                              >
                                {busyId === user.id ? 'Updating…' : 'Deactivate Volunteer'}
                              </button>
                            )}
                            {role === 'VOLUNTEER' && user.status === 'SUSPENDED' && (
                              <button
                                className="btn btn-primary"
                                type="button"
                                disabled={busyId !== null}
                                onClick={() => void updateVolunteerStatus(user)}
                              >
                                {busyId === user.id ? 'Updating…' : 'Reactivate Volunteer'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="detail-row">
                          <td colSpan={isCentrePage ? 7 : role === 'DONOR' ? 6 : 5}>
                            {detail ? (
                              <div className="management-detail-grid">
                                <p><strong>User ID:</strong> {detail.id}</p>
                                <p><strong>Phone:</strong> {detail.phone || 'Not provided'}</p>
                                <p><strong>Address:</strong> {addressLabel(detail.address)}</p>
                                <p><strong>Registered:</strong> {dateLabel(detail.createdAt)}</p>
                                {role === 'CENTRE' && (
                                  <p><strong>Organization:</strong> {detail.organisationName || 'Not provided'}</p>
                                )}
                                {role === 'CENTRE' && detail.centreId && (
                                  <p>
                                    <strong>Assigned location:</strong>{' '}
                                    {assignedCentre?.name ?? 'Location record not found'}
                                    {' · '}{detail.centreId}
                                    {assignedCentre?.status ? ` (${assignedCentre.status})` : ''}
                                  </p>
                                )}
                                {role === 'DONOR' && (
                                  <div className="donor-history">
                                    <h3>Donation history</h3>
                                    {donationsLoadingId === user.id && (
                                      <LoadingState label="Loading donation history…" />
                                    )}
                                    {donationsError && (
                                      <ErrorState
                                        message={donationsError}
                                        onRetry={() => void loadDonationHistory(user.id)}
                                      />
                                    )}
                                    {donations && (
                                      donations.filter((donation) => donation.donorUserId === user.id).length === 0
                                        ? <p className="muted">No donations found for this donor.</p>
                                        : <ul>
                                            {donations
                                              .filter((donation) => donation.donorUserId === user.id)
                                              .map((donation) => (
                                                <li key={donation.donationId}>
                                                  {donation.itemCategory.replace(/_/g, ' ')} · Qty {donation.quantity}
                                                  {' · '}{donation.status}
                                                  {' · '}{dateLabel(donation.createdAt)}
                                                </li>
                                              ))}
                                          </ul>
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <p className="muted">Loading account details…</p>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {isCentrePage && (
          <section className="management-locations">
            <header className="page-header">
              <div>
                <p className="eyebrow">LOCATION RECORDS</p>
                <h2>Collection centre locations</h2>
                <p>These location records are separate from CENTRE user accounts.</p>
              </div>
            </header>
            {data.centres.length === 0 ? (
              <EmptyState title="No collection centre locations" />
            ) : (
              <div className="management-table-wrap">
                <table className="management-table">
                  <thead>
                    <tr>
                      <th scope="col">Centre name</th>
                      <th scope="col">Centre ID</th>
                      <th scope="col">Owner</th>
                      <th scope="col">Status</th>
                      <th scope="col">Address</th>
                      <th scope="col">Created</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.centres.map((centre) => (
                      <tr key={centre.id}>
                        <td>{centre.name}</td>
                        <td>{centre.id}</td>
                        <td>
                          {centre.managerUserId
                            ? data.users.find((account) => account.id === centre.managerUserId)?.name
                              || centre.managerUserId
                            : '—'}
                        </td>
                        <td>{centre.status}</td>
                        <td>{addressLabel(centre.address)}</td>
                        <td>{dateLabel(centre.createdAt)}</td>
                        <td>
                          <button
                            className={centre.status === 'ACTIVE' ? 'btn btn-secondary' : 'btn btn-primary'}
                            type="button"
                            disabled={centreBusyId !== null}
                            onClick={() => void updateLocationStatus(centre)}
                          >
                            {centreBusyId === centre.id
                              ? 'Updating…'
                              : centre.status === 'ACTIVE'
                                ? 'Deactivate'
                                : 'Activate'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </div>
    </>
  )
}

function StatusPill({ status }: { status: AccountStatus }) {
  const label = status === 'ACTIVE'
    ? 'Approved'
    : status === 'SUSPENDED'
      ? 'Inactive'
      : status === 'REJECTED'
        ? 'Rejected'
        : 'Pending'
  const className = status === 'ACTIVE'
    ? 'pill pill-success'
    : status === 'PENDING'
      ? 'pill pill-warning'
      : 'pill'
  return <span className={className}>{label}</span>
}

function dateLabel(value?: string) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString()
}

function addressLabel(address: User['address']) {
  if (!address) return 'Not provided'
  if (typeof address === 'string') return address
  return [
    address.line1,
    address.city,
    address.region,
    address.postalCode,
    address.country,
  ].filter(Boolean).join(', ') || 'Not provided'
}
