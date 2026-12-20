
import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, CheckCircle2, ClipboardList, Hand, MapPin, Package, RefreshCw } from 'lucide-react'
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

interface TaskGoods {
  itemCategory?: string
  quantity?: number
  condition?: string
  description?: string
}

/** What the API sends volunteers: the goods plus where to collect and drop them. */
interface VolunteerTask {
  taskId: string
  taskType: TaskType
  status: TaskStatus
  quantity?: number
  goods?: TaskGoods
  pickupAddress?: unknown
  dropoffAddress?: unknown
  pickupName?: string
  dropoffName?: string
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
  message?: string
}

const TABS = [
  { key: 'available', label: 'Available tasks', endpoint: '/volunteer/tasks/available' },
  { key: 'assigned', label: 'My tasks', endpoint: '/volunteer/tasks/assigned' },
  { key: 'history', label: 'Completed', endpoint: '/volunteer/tasks/history' },
] as const

type TabKey = typeof TABS[number]['key']

async function fetchTasks(tab: TabKey) {
  const selected = TABS.find(item => item.key === tab)!
  const tasks: VolunteerTask[] = []
  const seenCursors = new Set<string>()
  let cursor: string | undefined

  do {
    const cursorQuery = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
    const result = await apiRequest<TaskListResponse>(`${selected.endpoint}${cursorQuery}`)
    if (!result.data || !Array.isArray(result.data.items)) {
      throw new Error(result.message || 'The task list response was invalid.')
    }

    tasks.push(...result.data.items)
    cursor = result.data.nextCursor ?? undefined
    if (cursor && seenCursors.has(cursor)) {
      throw new Error('The task list returned a repeated pagination cursor.')
    }
    if (cursor) seenCursors.add(cursor)
  } while (cursor)

  return [...new Map(tasks.map((task) => [task.taskId, task])).values()]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function locationLabel(value: string) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function locationValueText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) {
    return value.map(locationValueText).filter(Boolean).join(', ')
  }
  if (!isRecord(value)) return ''

  const addressLines = ['line1', 'line2']
    .map((field) => value[field])
    .filter((field): field is string => typeof field === 'string' && field.trim() !== '')
  const locality = ['city', 'region', 'postalCode', 'country']
    .map((field) => value[field])
    .filter((field): field is string => typeof field === 'string' && field.trim() !== '')
  if (addressLines.length || locality.length) {
    return [...addressLines, locality.join(', ')].filter(Boolean).join(', ')
  }

  return Object.entries(value)
    .map(([key, nestedValue]) => {
      const text = locationValueText(nestedValue)
      return text ? `${locationLabel(key)}: ${text}` : ''
    })
    .filter(Boolean)
    .join(' · ')
}

function taskLocations(locations?: Record<string, unknown>) {
  if (!locations) return []
  return Object.entries(locations)
    .map(([key, value]) => ({
      label: locationLabel(key),
      address: locationValueText(value),
    }))
    .filter((location) => location.address)
}

const GOODS_LABELS: Record<string, string> = {
  BLANKET: 'Blankets',
  JACKET: 'Jackets',
  SWEATER: 'Sweaters',
  OTHER_WINTER_ESSENTIALS: 'Other winter essentials',
}

function goodsName(goods?: TaskGoods) {
  if (!goods?.itemCategory) return 'Donated goods'
  return GOODS_LABELS[goods.itemCategory] ?? locationLabel(goods.itemCategory.toLowerCase())
}

function conditionText(condition: string) {
  return condition.charAt(0) + condition.slice(1).toLowerCase()
}

function taskStops(task: VolunteerTask) {
  const pickup = locationValueText(task.pickupAddress)
  const dropoff = locationValueText(task.dropoffAddress)
  if (pickup || dropoff) {
    return [
      { label: task.pickupName ? `Pick up from ${task.pickupName}` : 'Pickup address', address: pickup || 'Not provided' },
      { label: task.dropoffName ? `Drop off at ${task.dropoffName}` : 'Drop-off address', address: dropoff || 'Not provided' },
    ]
  }
  return taskLocations(task.locations)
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
          {tasks.map(task => {
            const locations = taskStops(task)
            const goodsQty = task.goods?.quantity ?? task.quantity
            return (
            <article className="card bundle-card" key={task.taskId}>
              <header className="card-header">
                <div>
                  <h2>{taskLabel(task.taskType)}</h2>
                  <p className="muted">Posted {new Date(task.createdAt).toLocaleDateString()}</p>
                </div>
                <span className={`status-badge status-${task.status.toLowerCase()}`}>
                  {task.status.replaceAll('_', ' ')}
                </span>
              </header>

              <div className="task-goods">
                <strong>
                  <Package size={17} aria-hidden="true" /> {goodsName(task.goods)}
                  {goodsQty !== undefined ? ` × ${goodsQty}` : ''}
                </strong>
                {task.goods?.condition && <p className="muted">Condition: {conditionText(task.goods.condition)}</p>}
                {task.goods?.description && <p>{task.goods.description}</p>}
              </div>

              {locations.length > 0 ? (
                <ul className="task-location-list">
                  {locations.map((location) => (
                    <li key={location.label}>
                      <MapPin size={18} aria-hidden="true" />
                      <span>
                        <strong>{location.label}</strong>
                        <small>{location.address}</small>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted task-location-empty">
                  <MapPin size={18} aria-hidden="true" /> Location details unavailable
                </p>
              )}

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
                && (task.status === 'CLAIMED' || task.status === 'IN_PROGRESS')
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

              {tab === 'assigned'
                && task.taskType === 'DONATION_PICKUP'
                && task.status === 'AWAITING_CENTRE_CONFIRMATION' && (
                <p className="need-hint">
                  Delivered. Awaiting centre confirmation; no further volunteer action is needed.
                </p>
              )}

            </article>
            )
          })}
        </div>
      )}
    </>
  )
}
