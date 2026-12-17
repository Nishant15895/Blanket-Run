import { useCallback, useEffect, useState } from 'react'
import { Check, Mail, UserCheck, X } from 'lucide-react'
import { useToast } from '../context/toast'
import { listSheltersForSignup, listUsers, reviewUser } from '../services/authClient'
import { friendlyMessage } from '../services/errors'
import { ROLE_LABELS, type AccountStatus, type Role, type User } from '../types'
import { EmptyState, ErrorState, LoadingState } from '../components/common/States'

const ASSIGNABLE: Role[] = ['VOLUNTEER', 'SHELTER_STAFF', 'COORDINATOR']
const TABS: { key: AccountStatus; label: string }[] = [
  { key: 'PENDING', label: 'Waiting' },
  { key: 'APPROVED', label: 'Approved' },
  { key: 'REJECTED', label: 'Rejected' },
]

/** Admin only: verify new accounts and give them the role they asked for (or another one). */
export default function AdminPage() {
  const [users, setUsers] = useState<User[] | null>(null)
  const [shelters, setShelters] = useState<{ id: string; name: string }[]>([])
  const [error, setError] = useState('')
  const [tab, setTab] = useState<AccountStatus>('PENDING')

  const load = useCallback(() => {
    Promise.all([listUsers(), listSheltersForSignup()])
      .then(([userList, shelterList]) => { setUsers(userList); setShelters(shelterList); setError('') })
      .catch((err: unknown) => setError(friendlyMessage(err)))
  }, [])

  useEffect(load, [load])

  if (error) return <ErrorState message={error} onRetry={load} />
  if (!users) return <LoadingState label="Loading accounts…" />

  const others = users.filter((user) => user.role !== 'ADMIN')
  const shown = others.filter((user) => user.status === tab)

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">ACCOUNTS</p>
          <h1>Verify new members</h1>
          <p>New sign-ups can’t use the app until you approve them. Check who they are, confirm or change the role they asked for, then approve.</p>
        </div>
      </header>

      <div className="tabs" role="tablist" aria-label="Filter accounts">
        {TABS.map((entry) => (
          <button key={entry.key} role="tab" aria-selected={tab === entry.key} className={tab === entry.key ? 'active' : ''} type="button" onClick={() => setTab(entry.key)}>
            {entry.label} <span>{others.filter((user) => user.status === entry.key).length}</span>
          </button>
        ))}
      </div>

      {shown.length === 0
        ? <EmptyState title={tab === 'PENDING' ? 'All caught up' : 'Nobody here'} icon={<UserCheck size={24} />}>{tab === 'PENDING' ? 'No accounts are waiting for approval.' : 'No accounts in this list yet.'}</EmptyState>
        : (
          <div className="card-grid">
            {shown.map((user) => <UserCard key={user.id} user={user} shelters={shelters} onDone={load} />)}
          </div>
        )}
    </>
  )
}

function UserCard({ user, shelters, onDone }: { user: User; shelters: { id: string; name: string }[]; onDone: () => void }) {
  const toast = useToast()
  const [role, setRole] = useState<Role>(user.role)
  const [shelterId, setShelterId] = useState(user.shelterId ?? '')
  const [busy, setBusy] = useState(false)
  const shelterName = (id: string | null) => shelters.find((shelter) => shelter.id === id)?.name ?? 'Unknown shelter'

  async function decide(status: 'APPROVED' | 'REJECTED') {
    setBusy(true)
    try {
      await reviewUser(user.id, status, role, role === 'SHELTER_STAFF' ? shelterId || null : null)
      toast.show('success', status === 'APPROVED' ? `${user.name} approved as ${ROLE_LABELS[role]}.` : `${user.name}’s request was rejected.`)
      onDone()
    } catch (error) {
      toast.show('error', friendlyMessage(error))
    }
    setBusy(false)
  }

  return (
    <article className="card">
      <header className="card-header">
        <div>
          <h2>{user.name}</h2>
          <p className="muted"><Mail size={16} /> {user.email}</p>
        </div>
        <span className={user.status === 'APPROVED' ? 'pill pill-success' : user.status === 'PENDING' ? 'pill pill-warning' : 'pill'}>
          {user.status === 'PENDING' ? 'Waiting' : user.status === 'APPROVED' ? 'Approved' : 'Rejected'}
        </span>
      </header>

      <p className="muted">
        {user.status === 'PENDING' ? 'Asked to join as' : 'Role'}: <strong>{ROLE_LABELS[user.role]}</strong>
        {user.role === 'SHELTER_STAFF' && <> at {shelterName(user.shelterId)}</>}
      </p>

      <div className="form">
        <label>Assign role
          <select value={role} disabled={busy} onChange={(event) => setRole(event.target.value as Role)}>
            {ASSIGNABLE.map((option) => <option key={option} value={option}>{ROLE_LABELS[option]}{option === user.role ? ' (requested)' : ''}</option>)}
          </select>
        </label>
        {role === 'SHELTER_STAFF' && (
          <label>Shelter
            <select value={shelterId} disabled={busy} onChange={(event) => setShelterId(event.target.value)}>
              <option value="" disabled>Choose a shelter</option>
              {shelters.map((shelter) => <option key={shelter.id} value={shelter.id}>{shelter.name}</option>)}
            </select>
          </label>
        )}
      </div>

      <div className="button-row">
        {user.status !== 'APPROVED' || role !== user.role || (role === 'SHELTER_STAFF' && shelterId !== user.shelterId)
          ? <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void decide('APPROVED')}><Check size={18} /> {user.status === 'APPROVED' ? 'Save role' : 'Approve'}</button>
          : null}
        {user.status !== 'REJECTED' && (
          <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void decide('REJECTED')}><X size={18} /> {user.status === 'APPROVED' ? 'Revoke' : 'Reject'}</button>
        )}
      </div>
    </article>
  )
}
