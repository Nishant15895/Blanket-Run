
import { useCallback, useEffect, useState } from 'react'
import { Check, Mail, UserCheck, X } from 'lucide-react'
import { useToast } from '../context/toast'
import { listCentres, listUsers, reviewUser } from '../services/authClient'
import { friendlyMessage } from '../services/errors'
import {
  ROLE_LABELS,
  type AccountStatus,
  type Role,
  type User,
} from '../types'
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from '../components/common/States'

const ASSIGNABLE: Role[] = ['DONOR', 'VOLUNTEER', 'CENTRE']

const TABS: { key: AccountStatus; label: string }[] = [
  { key: 'PENDING', label: 'Waiting' },
  { key: 'ACTIVE', label: 'Approved' },
  { key: 'REJECTED', label: 'Rejected' },
]

export default function AdminPage() {
  const [users, setUsers] = useState<User[] | null>(null)
  const [centres, setCentres] = useState<{ id: string; name: string }[]>([])
  const [error, setError] = useState('')
  const [tab, setTab] = useState<AccountStatus>('PENDING')

  const load = useCallback(() => {
    Promise.all([listUsers(), listCentres()])
      .then(([userList, centreList]) => {
        setUsers(userList)
        setCentres(centreList)
        setError('')
      })
      .catch((err: unknown) => setError(friendlyMessage(err)))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  if (error) return <ErrorState message={error} onRetry={load} />
  if (!users) return <LoadingState label="Loading accounts…" />

  const otherUsers = users.filter((user) => user.role !== 'ADMIN')
  const shown = otherUsers.filter((user) => user.status === tab)

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">ACCOUNTS</p>
          <h1>Verify new members</h1>
          <p>
            Review registrations and approve or reject new accounts.
          </p>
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
            {entry.label}{' '}
            <span>
              {otherUsers.filter((user) => user.status === entry.key).length}
            </span>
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
  centres: { id: string; name: string }[]
  onDone: () => void
}) {
  const toast = useToast()
  const [role, setRole] = useState<Role>(user.role)
  const [centreId, setCentreId] = useState(user.centreId ?? '')
  const [busy, setBusy] = useState(false)

  const centreName =
    centres.find((centre) => centre.id === user.centreId)?.name ??
    'Unknown centre'

  async function decide(status: 'ACTIVE' | 'REJECTED') {
    if (user.status !== 'PENDING') return

    if (status === 'ACTIVE' && role === 'CENTRE' && !centreId) {
      toast.show('error', 'Please select a centre before approving.')
      return
    }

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
        Role: <strong>{ROLE_LABELS[user.role]}</strong>
        {user.role === 'CENTRE' && user.centreId && (
          <> · {centreName}</>
        )}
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
                Assign centre
                <select
                  value={centreId}
                  disabled={busy}
                  onChange={(event) => setCentreId(event.target.value)}
                >
                  <option value="">Choose a centre</option>
                  {centres.map((centre) => (
                    <option key={centre.id} value={centre.id}>
                      {centre.name}
                    </option>
                  ))}
                </select>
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
