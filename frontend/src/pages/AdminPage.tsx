import { useCallback, useEffect, useState } from 'react'
import {
  Boxes,
  Check,
  ClipboardList,
  HeartHandshake,
  Mail,
  Truck,
  TriangleAlert,
  UserCheck,
  Users,
  Warehouse,
  X,
} from 'lucide-react'

import { useToast } from '../context/toast'
import {
  getAdminDashboard,
  listAdminPickupDiscrepancies,
  listCentres,
  listRegistrations,
  listUsers,
  reviewUser,
  type AdminDashboardData,
  type AdminCentre,
  type PickupTaskRecord,
} from '../services/authClient'
import { friendlyMessage } from '../services/errors'
import { ROLE_LABELS, type AccountStatus, type Role, type User } from '../types'
import { EmptyState, ErrorState, LoadingState } from '../components/common/States'
import MetricCard from '../components/dashboard/MetricCard'

const ASSIGNABLE: Role[] = ['DONOR', 'VOLUNTEER', 'CENTRE']

type RegistrationTab = Extract<AccountStatus, 'PENDING' | 'ACTIVE' | 'REJECTED'>

const TABS: { key: RegistrationTab; label: string }[] = [
  { key: 'PENDING', label: 'Waiting' },
  { key: 'ACTIVE', label: 'Approved' },
  { key: 'REJECTED', label: 'Rejected' },
]

const MONITORED_TASK_STATUSES = [
  'OPEN',
  'CLAIMED',
  'IN_PROGRESS',
  'PICKED_UP',
  'AWAITING_CENTRE_CONFIRMATION',
  'COMPLETED',
  'CANCELLED',
] as const

export default function AdminPage() {
  const [users, setUsers] = useState<User[] | null>(null)
  const [registrations, setRegistrations] = useState<User[]>([])
  const [centres, setCentres] = useState<AdminCentre[]>([])
  const [dashboard, setDashboard] = useState<AdminDashboardData | null>(null)
  const [pickupDiscrepancies, setPickupDiscrepancies] = useState<PickupTaskRecord[]>([])
  const [error, setError] = useState('')
  const [tab, setTab] = useState<RegistrationTab>('PENDING')

  const load = useCallback(() => {
    Promise.all([
      listUsers(),
      listRegistrations('PENDING'),
      listCentres(),
      getAdminDashboard(),
      listAdminPickupDiscrepancies(),
    ])
      .then(([userList, registrationList, centreList, dashboardData, discrepancies]) => {
        setUsers(userList)
        setRegistrations(registrationList)
        setCentres(centreList)
        setDashboard(dashboardData)
        setPickupDiscrepancies(discrepancies)
        setError('')
      })
      .catch((err: unknown) => {
        setError(friendlyMessage(err))
      })
  }, [])

  useEffect(() => {
    load()
  }, [load])

  if (error) return <ErrorState message={error} onRetry={load} />
  if (!users || !dashboard) return <LoadingState label="Loading admin dashboard..." />

  const otherUsers = users.filter((user) => user.role !== 'ADMIN')
  const shown = tab === 'PENDING'
    ? registrations
    : otherUsers.filter((user) => user.status === tab)
  const counts = {
    PENDING: registrations.length,
    ACTIVE: otherUsers.filter((user) => user.status === 'ACTIVE').length,
    REJECTED: otherUsers.filter((user) => user.status === 'REJECTED').length,
  }

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">ADMIN DASHBOARD</p>
          <h1>Dashboard overview</h1>
          <p>Live statistics from the Blanket Run platform.</p>
        </div>
      </header>

      <section className="metrics-grid">
        <MetricCard
          label="Total users"
          value={dashboard.users.total ?? 0}
          note="All registered users"
          icon={Users}
        />
        <MetricCard
          label="Total donations"
          value={dashboard.donations.total ?? 0}
          note="All donation records"
          icon={HeartHandshake}
          tone="violet"
        />
        <MetricCard
          label="Total tasks"
          value={dashboard.tasks.total ?? 0}
          note="Pickup and delivery tasks"
          icon={Truck}
          tone="green"
        />
        <MetricCard
          label="Shelter requests"
          value={dashboard.shelterRequests.total ?? 0}
          note="All requests"
          icon={ClipboardList}
          tone="orange"
        />
        <MetricCard
          label="Active centres"
          value={dashboard.activeCentresOnFirstPage}
          note="Active centres on first page"
          icon={Warehouse}
        />
        <MetricCard
          label="Inventory items"
          value={dashboard.inventoryItemsOnFirstPage}
          note="Inventory records on first page"
          icon={Boxes}
          tone="violet"
        />
      </section>

      {dashboard.truncated && (
        <p className="muted small">
          Some statistics may be incomplete because the backend result was truncated.
        </p>
      )}

      <section className="card admin-task-monitor">
        <header className="card-header">
          <div>
            <h2>Pickup and delivery oversight</h2>
            <p className="muted">Live task counts and receipt issues requiring review.</p>
          </div>
        </header>
        <dl className="need-numbers admin-task-status-grid">
          {MONITORED_TASK_STATUSES.map((status) => (
            <div key={status}>
              <dt>{status.replaceAll('_', ' ')}</dt>
              <dd>{dashboard.tasks[status] ?? 0}</dd>
            </div>
          ))}
        </dl>

        <div className="admin-discrepancy-list">
          <h3><TriangleAlert size={18} /> Receipt discrepancies</h3>
          {pickupDiscrepancies.length === 0 ? (
            <p className="muted">There are no reported receipt discrepancies.</p>
          ) : (
            pickupDiscrepancies.map((task) => (
              <article className="admin-discrepancy-card" key={task.taskId}>
                <header className="card-header">
                  <div>
                    <strong>Donation {task.relatedRecordId}</strong>
                    <small>Task {task.taskId} · Centre {task.centreId}</small>
                  </div>
                  <span className={`status-badge status-${task.status.toLowerCase()}`}>
                    {task.status.replaceAll('_', ' ')}
                  </span>
                </header>
                <p>{task.discrepancy?.description}</p>
                <p className="muted">
                  Expected {task.discrepancy?.expectedQty}; received {task.discrepancy?.actualReceivedQty}
                  {' · '}Reported {task.discrepancy?.reportedAt
                    ? new Date(task.discrepancy.reportedAt).toLocaleString()
                    : '—'}
                </p>
                <p className="muted">
                  Volunteer {task.volunteerUserId ?? '—'}
                  {' · '}Reported by centre manager {task.discrepancy?.reportedByUserId ?? '—'}
                </p>
              </article>
            ))
          )}
        </div>
      </section>

      <header className="page-header">
        <div>
          <p className="eyebrow">ACCOUNT MANAGEMENT</p>
          <h2>Verify new members</h2>
          <p>Review registrations and approve or reject new accounts.</p>
        </div>
      </header>

      <div className="tabs" role="tablist" aria-label="Filter accounts">
        {TABS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            role="tab"
            aria-selected={tab === entry.key}
            className={tab === entry.key ? 'active' : ''}
            onClick={() => setTab(entry.key)}
          >
            {entry.label} <span>{counts[entry.key]}</span>
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <EmptyState
          title={tab === 'PENDING' ? 'All caught up' : 'Nobody here'}
          icon={<UserCheck size={24} />}
        >
          {tab === 'PENDING'
            ? 'No accounts are waiting for approval.'
            : 'No accounts in this list yet.'}
        </EmptyState>
      ) : (
        <div className="card-grid">
          {shown.map((user) => (
            <UserCard
              key={user.id}
              user={user}
              centres={centres}
              onDone={load}
            />
          ))}
        </div>
      )}
    </>
  )
}

function UserCard({
  user,
  centres,
  onDone,
}: {
  user: User
  centres: AdminCentre[]
  onDone: () => void
}) {
  const toast = useToast()
  const [role, setRole] = useState<Role>(user.role)
  const [centreId, setCentreId] = useState(user.centreId ?? '')
  const [busy, setBusy] = useState(false)

  const centreName =
    centres.find((centre) => centre.id === user.centreId)?.name ??
    'Unknown centre'
  const availableCentres = centres.filter((centre) => centre.status === 'ACTIVE')

  async function decide(status: 'ACTIVE' | 'REJECTED') {
    if (user.status !== 'PENDING') return

    setBusy(true)
    try {
      await reviewUser(
        user.id,
        status,
        role,
        role === 'CENTRE' ? centreId : null
      )
      toast.show(
        'success',
        status === 'ACTIVE'
          ? `${user.name} approved as ${ROLE_LABELS[role]}.`
          : `${user.name}'s registration rejected.`
      )
      onDone()
    } catch (err) {
      toast.show('error', friendlyMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="card">
      <header className="card-header">
        <div>
          <h2>{user.name}</h2>
          <p className="muted">
            <Mail size={16} /> {user.email}
          </p>
        </div>
        <span
          className={
            user.status === 'ACTIVE'
              ? 'pill pill-success'
              : user.status === 'PENDING'
                ? 'pill pill-warning'
                : 'pill'
          }
        >
          {user.status === 'PENDING'
            ? 'Waiting'
            : user.status === 'ACTIVE'
              ? 'Approved'
              : 'Rejected'}
        </span>
      </header>

      <p className="muted">
        Requested role: <strong>{ROLE_LABELS[user.role]}</strong>
        {user.role === 'CENTRE' && user.centreId && <> · {centreName}</>}
      </p>

      {user.status === 'PENDING' ? (
        <>
          <div className="form">
            <label>
              Assign role
              <select
                value={role}
                disabled={busy}
                onChange={(event) => setRole(event.target.value as Role)}
              >
                {ASSIGNABLE.map((option) => (
                  <option key={option} value={option}>
                    {ROLE_LABELS[option]}
                  </option>
                ))}
              </select>
            </label>

            {role === 'CENTRE' && (
              <label>
                Assign existing centre (optional)
                <select
                  value={centreId}
                  disabled={busy}
                  onChange={(event) => setCentreId(event.target.value)}
                >
                  <option value="">No centre assigned yet</option>
                  {availableCentres.map((centre) => (
                    <option key={centre.id} value={centre.id}>
                      {centre.name}
                    </option>
                  ))}
                </select>
                {availableCentres.length === 0 && (
                  <span className="muted small">
                    Approve without an assignment. The owner can submit a physical centre profile afterward.
                  </span>
                )}
              </label>
            )}
          </div>

          <div className="button-row">
            <button
              className="btn btn-primary"
              type="button"
              disabled={busy}
              onClick={() => void decide('ACTIVE')}
            >
              <Check size={18} />
              Approve
            </button>
            <button
              className="btn btn-secondary"
              type="button"
              disabled={busy}
              onClick={() => void decide('REJECTED')}
            >
              <X size={18} />
              Reject
            </button>
          </div>
        </>
      ) : (
        <p className="muted">
          {user.status === 'ACTIVE'
            ? 'This account has been approved.'
            : 'This registration has been rejected.'}
        </p>
      )}
    </article>
  )
}
