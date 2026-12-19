
import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, CheckCircle2, ClipboardList, Hand, MapPin, RefreshCw } from 'lucide-react'
import { apiRequest } from '../services/api'
import { useToast } from '../context/toast'

type TaskStatus =
  | 'OPEN'
  | 'CLAIMED'
  | 'IN_PROGRESS'
  | 'PICKED_UP'
  | 'AWAITING_CENTRE_CONFIRMATION'
  | 'COMPLETED'
  | 'CANCELLED'
type TaskType = 'DONATION_PICKUP' | 'DONATION_DELIVERY'

interface VolunteerTask {
  taskId: string
  taskType: TaskType
  relatedRecordId: string
  centreId: string
  status: TaskStatus
  volunteerUserId?: string
  quantity?: number
  locations?: Record<string, unknown>
  pickedUpAt?: string
  deliveredAt?: string
  receivedAt?: string
  createdAt: string
  updatedAt: string
}

interface TaskListResponse {
  data?: {
    items?: VolunteerTask[]
    nextCursor?: string | null
  }
}

const TABS = [
  { key: 'available', label: 'Available tasks', endpoint: '/volunteer/tasks/available' },
  { key: 'assigned', label: 'My tasks', endpoint: '/volunteer/tasks/assigned' },
  { key: 'history', label: 'Completed', endpoint: '/volunteer/tasks/history' },
] as const

type TabKey = typeof TABS[number]['key']

async function fetchTasks(tab: TabKey) {
  const selected = TABS.find(item => item.key === tab)!
  const result = await apiRequest<TaskListResponse>(selected.endpoint)
  return result.data?.items ?? []
}

function locationText(locations?: Record<string, unknown>) {
  if (!locations) return 'Location details unavailable'

  return Object.entries(locations)
    .map(([key, value]) => {
      const formatted = typeof value === 'object' && value !== null
        ? JSON.stringify(value)
        : String(value)
      return `${key}: ${formatted}`
    })
    .join(' · ')
}

function taskLabel(type: TaskType) {
  return type === 'DONATION_PICKUP' ? 'Donation pickup' : 'Donation delivery'
}

export default function PickupBoardPage() {
  const toast = useToast()
  const [tab, setTab] = useState<TabKey>('available')
  const [tasks, setTasks] = useState<VolunteerTask[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  const loadTasks = useCallback(async () => {
    try {
      setTasks(await fetchTasks(tab))
      setError('')
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to load tasks'
      setError(message)
      setTasks([])
    } finally {
      setLoading(false)
    }
  }, [tab])

  function refreshTasks() {
    setLoading(true)
    setError('')
    void loadTasks()
  }

  useEffect(() => {
    let active = true
    fetchTasks(tab).then(
      (result) => {
        if (active) {
          setTasks(result)
          setError('')
        }
      },
      (err: unknown) => {
        if (!active) return
        const message = err instanceof Error ? err.message : 'Unable to load tasks'
        setError(message)
        setTasks([])
      }
    ).finally(() => {
      if (active) setLoading(false)
    })

    return () => {
      active = false
    }
  }, [tab])

  async function claimTask(task: VolunteerTask) {
    setBusyId(task.taskId)
    try {
      await apiRequest(`/volunteer/tasks/${encodeURIComponent(task.taskId)}/claim`, {
        method: 'POST',
      })
      toast.show('success', 'Task claimed successfully.')
      setLoading(true)
      setError('')
      setTab('assigned')
    } catch (err) {
      toast.show('error', err instanceof Error ? err.message : 'Unable to claim task')
      setLoading(true)
      setError('')
      await loadTasks()
    } finally {
      setBusyId(null)
    }
  }

  async function updateTask(
    task: VolunteerTask,
    status: 'IN_PROGRESS' | 'PICKED_UP' | 'AWAITING_CENTRE_CONFIRMATION' | 'COMPLETED'
  ) {
    setBusyId(task.taskId)
    try {
      await apiRequest(`/volunteer/tasks/${encodeURIComponent(task.taskId)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      })
      const message = {
        IN_PROGRESS: 'Delivery task started.',
        PICKED_UP: 'Donation pickup confirmed.',
        AWAITING_CENTRE_CONFIRMATION: 'Donation delivered; the centre was notified.',
        COMPLETED: 'Delivery task completed.',
      }[status]
      toast.show('success', message)
      setLoading(true)
      setError('')
      await loadTasks()
    } catch (err) {
      toast.show('error', err instanceof Error ? err.message : 'Unable to update task')
      setLoading(true)
      setError('')
      await loadTasks()
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">VOLUNTEER WORKSPACE</p>
          <h1>Pickup and delivery tasks</h1>
          <p>Find available tasks, manage your assignments and track completed work.</p>
        </div>
        <button className="btn btn-secondary" type="button" onClick={refreshTasks} disabled={loading}>
          <RefreshCw size={16} /> Refresh
        </button>
      </header>

      <div className="tabs" role="tablist" aria-label="Volunteer tasks">
        {TABS.map(item => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            className={tab === item.key ? 'active' : ''}
            onClick={() => {
              if (tab === item.key) return
              setLoading(true)
              setError('')
              setTab(item.key)
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="muted">Loading tasks...</p>
      ) : error ? (
        <section className="card">
          <p>{error}</p>
          <button className="btn btn-primary" type="button" onClick={refreshTasks}>
            Try again
          </button>
        </section>
      ) : tasks.length === 0 ? (
        <section className="card">
          <ClipboardList size={28} />
          <h2>No tasks found</h2>
          <p className="muted">
            {tab === 'available'
              ? 'There are currently no open volunteer tasks.'
              : tab === 'assigned'
                ? 'You do not have any assigned tasks.'
                : 'Your completed tasks will appear here.'}
          </p>
        </section>
      ) : (
        <div className="card-grid">
          {tasks.map(task => (
            <article className="card bundle-card" key={task.taskId}>
              <header className="card-header">
                <div>
                  <h2>{taskLabel(task.taskType)}</h2>
                  <p className="muted">Task ID: {task.taskId}</p>
                </div>
                <span className={`status-badge status-${task.status.toLowerCase()}`}>
                  {task.status.replaceAll('_', ' ')}
                </span>
              </header>

              <p>
                <strong>Quantity:</strong> {task.quantity ?? 'Not specified'}
              </p>
              <p>
                <strong>Centre ID:</strong> {task.centreId}
              </p>
              <p>
                <strong>Related record:</strong> {task.relatedRecordId}
              </p>

              <div className="route-line">
                <MapPin size={18} />
                <span>{locationText(task.locations)}</span>
              </div>

              {tab === 'available' && task.status === 'OPEN' && (
                <button
                  className="btn btn-primary btn-block"
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void claimTask(task)}
                >
                  <Hand size={18} />
                  {busyId === task.taskId ? 'Claiming...' : 'Claim task'}
                </button>
              )}

              {tab === 'assigned'
                && task.status === 'CLAIMED'
                && task.taskType === 'DONATION_PICKUP' && (
                <button
                  className="btn btn-primary btn-block"
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void updateTask(task, 'PICKED_UP')}
                >
                  <CheckCircle2 size={18} />
                  {busyId === task.taskId ? 'Updating...' : 'Confirm Pickup'}
                </button>
              )}

              {tab === 'assigned'
                && task.status === 'PICKED_UP'
                && task.taskType === 'DONATION_PICKUP' && (
                <button
                  className="btn btn-primary btn-block"
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void updateTask(task, 'AWAITING_CENTRE_CONFIRMATION')}
                >
                  <ArrowRight size={18} />
                  {busyId === task.taskId ? 'Updating...' : 'Mark as Delivered'}
                </button>
              )}

              {tab === 'assigned'
                && task.status === 'CLAIMED'
                && task.taskType === 'DONATION_DELIVERY' && (
                <button
                  className="btn btn-primary btn-block"
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void updateTask(task, 'IN_PROGRESS')}
                >
                  {busyId === task.taskId ? 'Updating...' : 'Start task'}
                </button>
              )}

              {tab === 'assigned'
                && task.status === 'IN_PROGRESS'
                && task.taskType === 'DONATION_DELIVERY' && (
                <button
                  className="btn btn-primary btn-block"
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void updateTask(task, 'COMPLETED')}
                >
                  <ArrowRight size={18} />
                  {busyId === task.taskId ? 'Updating...' : 'Mark as Delivered'}
                </button>
              )}

              {tab === 'assigned' && task.status === 'AWAITING_CENTRE_CONFIRMATION' && (
                <p className="need-hint">
                  Delivered. Awaiting centre confirmation; no further volunteer action is needed.
                </p>
              )}
            </article>
          ))}
        </div>
      )}
    </>
  )
}
