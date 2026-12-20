
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { CheckCircle2, HandHeart, MapPin, RefreshCw } from 'lucide-react'
import { apiRequest } from '../services/api'
import { DonationPhotos } from '../components/common/DonationPhotos'
import {
  centreNeedAddressText,
  centreNeedCategoryLabel,
  listOpenCentreNeeds,
  type CentreNeed,
} from '../services/authClient'

type DonationStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'PICKUP_ASSIGNED'
  | 'PICKED_UP'
  | 'RECEIVED'
  | 'REJECTED'
  | 'CANCELLED'

type Donation = {
  donationId: string
  itemCategory: string
  quantity: number
  condition: string
  description?: string
  photoUrls?: string[]
  pickupAddress: string | {
    line1?: string
    city?: string
    region?: string
    postalCode?: string
    country?: string
  }
  preferredCentreId: string
  centreNeedId?: string
  status: DonationStatus
  createdAt: string
}

type Centre = {
  centreId: string
  name: string
}

type PageResponse<T> = {
  data?: {
    items?: T[]
    nextCursor?: string | null
  }
  message?: string
}

const categories = [
  { value: 'BLANKET', label: 'Blankets' },
  { value: 'JACKET', label: 'Jackets' },
  { value: 'SWEATER', label: 'Sweaters' },
  { value: 'OTHER_WINTER_ESSENTIALS', label: 'Other winter essentials' },
]

const conditions = ['NEW', 'GOOD', 'FAIR', 'POOR']
const MAX_IMAGE_COUNT = 10
const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

type SelectedImage = {
  file: File
  previewUrl: string
  progress: number
  status: 'ready' | 'requesting' | 'uploading' | 'uploaded' | 'failed'
  objectKey?: string
}

type DonationUploadResponse = {
  data?: {
    uploadUrl?: string
    objectKey?: string
    contentType?: string
    sizeBytes?: number
  }
  message?: string
}

const statusLabels: Record<DonationStatus, string> = {
  PENDING: 'Pending review',
  APPROVED: 'Approved',
  PICKUP_ASSIGNED: 'Pickup assigned',
  PICKED_UP: 'Picked up',
  RECEIVED: 'Received',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
}

const statusStyles: Record<DonationStatus, string> = {
  PENDING: 'pending',
  APPROVED: 'approved',
  PICKUP_ASSIGNED: 'pickup',
  PICKED_UP: 'pickup',
  RECEIVED: 'received',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
}

function addressText(address: Donation['pickupAddress']) {
  if (typeof address === 'string') return address

  return [
    address?.line1,
    address?.city,
    address?.region,
    address?.postalCode,
    address?.country,
  ].filter(Boolean).join(', ')
}

function formatDate(value: string) {
  return new Date(value).toLocaleDateString()
}

function formatFileSize(sizeBytes: number) {
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`
}

function uploadFileToS3(
  uploadUrl: string,
  file: File,
  onProgress: (progress: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('PUT', uploadUrl)
    request.withCredentials = false
    request.setRequestHeader('Content-Type', file.type)
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100))
      }
    })
    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300) {
        resolve()
      } else {
        reject(new Error(`Storage returned HTTP ${request.status}.`))
      }
    })
    request.addEventListener('error', () => {
      reject(new Error('Could not reach image storage. Check the connection and storage CORS settings.'))
    })
    request.addEventListener('abort', () => {
      reject(new Error('The image upload was interrupted.'))
    })
    request.addEventListener('timeout', () => {
      reject(new Error('The image upload timed out.'))
    })
    request.timeout = 120_000
    request.send(file)
  })
}

export default function DashboardPage() {
  const [donations, setDonations] = useState<Donation[]>([])
  const [centres, setCentres] = useState<Centre[]>([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [showForm, setShowForm] = useState(false)

  const [itemCategory, setItemCategory] = useState('BLANKET')
  const [quantity, setQuantity] = useState('1')
  const [condition, setCondition] = useState('GOOD')
  const [preferredCentreId, setPreferredCentreId] = useState('')
  const [pickupAddress, setPickupAddress] = useState('')
  const [description, setDescription] = useState('')
  const [selectedImages, setSelectedImages] = useState<SelectedImage[]>([])
  const previewUrls = useRef(new Set<string>())
  const formRef = useRef<HTMLElement | null>(null)
  const [needs, setNeeds] = useState<CentreNeed[]>([])
  const [needsLoading, setNeedsLoading] = useState(true)
  const [needsError, setNeedsError] = useState('')
  const [selectedNeed, setSelectedNeed] = useState<CentreNeed | null>(null)
  const [tab, setTab] = useState<'donations' | 'requests'>('donations')

  async function loadNeeds() {
    setNeedsLoading(true)
    try {
      setNeeds(await listOpenCentreNeeds())
      setNeedsError('')
    } catch (err) {
      setNeedsError(err instanceof Error ? err.message : 'Unable to load centre requests.')
    } finally {
      setNeedsLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    listOpenCentreNeeds().then(
      (items) => {
        if (!active) return
        setNeeds(items)
        setNeedsError('')
      },
      (err: unknown) => {
        if (active) setNeedsError(err instanceof Error ? err.message : 'Unable to load centre requests.')
      }
    ).finally(() => {
      if (active) setNeedsLoading(false)
    })
    return () => {
      active = false
    }
  }, [])

  function donateToNeed(need: CentreNeed) {
    setTab('donations')
    setSelectedNeed(need)
    setItemCategory(need.itemCategory)
    setPreferredCentreId(need.centreId)
    setQuantity(String(Math.min(need.remainingQty, Math.max(1, Number(quantity) || 1))))
    setMessage('')
    setError('')
    setShowForm(true)
    window.requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  function clearSelectedNeed() {
    setSelectedNeed(null)
  }

  // The donor may change the centre or item at any time; the donation then stops counting toward the request.
  function changeCategory(value: string) {
    setItemCategory(value)
    if (selectedNeed && value !== selectedNeed.itemCategory) setSelectedNeed(null)
  }

  function changeCentre(value: string) {
    setPreferredCentreId(value)
    if (selectedNeed && value !== selectedNeed.centreId) setSelectedNeed(null)
  }

  useEffect(() => () => {
    previewUrls.current.forEach((url) => URL.revokeObjectURL(url))
    previewUrls.current.clear()
  }, [])

  async function fetchDashboard() {
    const [donationResult, centreResult] = await Promise.all([
      apiRequest<PageResponse<Donation>>('/donations'),
      apiRequest<PageResponse<Centre>>('/centres'),
    ])

    return {
      donations: donationResult.data?.items ?? [],
      centres: centreResult.data?.items ?? [],
    }
  }

  async function loadDashboard() {
    try {
      const result = await fetchDashboard()
      setDonations(result.donations)
      setCentres(result.centres)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    fetchDashboard().then(
      (result) => {
        if (!active) return
        setDonations(result.donations)
        setCentres(result.centres)
      },
      (err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load dashboard.')
        }
      }
    ).finally(() => {
      if (active) setLoading(false)
    })

    return () => {
      active = false
    }
  }, [])

  function refreshDashboard() {
    setLoading(true)
    setError('')
    void loadDashboard()
  }

  const stats = useMemo(() => ({
    total: donations.length,
    pending: donations.filter((d) => d.status === 'PENDING').length,
    approved: donations.filter((d) =>
      ['APPROVED', 'PICKUP_ASSIGNED'].includes(d.status)
    ).length,
    completed: donations.filter((d) => d.status === 'RECEIVED').length,
  }), [donations])

  function updateSelectedImage(previewUrl: string, changes: Partial<SelectedImage>) {
    setSelectedImages((current) => current.map((image) =>
      image.previewUrl === previewUrl ? { ...image, ...changes } : image
    ))
  }

  function handleImageSelection(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    if (files.length === 0) return

    const additions: SelectedImage[] = []
    const issues: string[] = []
    let remainingSlots = MAX_IMAGE_COUNT - selectedImages.length

    for (const file of files) {
      if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
        issues.push(`${file.name}: choose a JPEG, PNG, or WebP image.`)
      } else if (file.size < 1 || file.size > MAX_IMAGE_SIZE_BYTES) {
        issues.push(`${file.name}: image size must be no more than 10 MB.`)
      } else if (remainingSlots <= 0) {
        issues.push(`You can attach up to ${MAX_IMAGE_COUNT} images.`)
      } else {
        const previewUrl = URL.createObjectURL(file)
        previewUrls.current.add(previewUrl)
        additions.push({ file, previewUrl, progress: 0, status: 'ready' })
        remainingSlots -= 1
      }
    }

    if (additions.length > 0) {
      setSelectedImages((current) => [...current, ...additions])
    }
    setError(issues.join(' '))
    setMessage('')
  }

  function removeSelectedImage(previewUrl: string) {
    URL.revokeObjectURL(previewUrl)
    previewUrls.current.delete(previewUrl)
    setSelectedImages((current) => current.filter((image) => image.previewUrl !== previewUrl))
  }

  async function submitDonation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setMessage('')

    if (!preferredCentreId) {
      setError('Please select an active collection centre.')
      return
    }
    if (selectedNeed && Number(quantity) > selectedNeed.remainingQty) {
      setError(`This centre request only needs ${selectedNeed.remainingQty} more. Lower the quantity, or choose "Donate without this request" to give more.`)
      return
    }

    setSubmitting(true)

    try {
      const photoUrls: string[] = []
      for (const image of selectedImages) {
        if (image.objectKey) {
          photoUrls.push(image.objectKey)
          continue
        }

        updateSelectedImage(image.previewUrl, { status: 'requesting', progress: 0 })
        try {
          const result = await apiRequest<DonationUploadResponse>('/donations/uploads', {
            method: 'POST',
            body: JSON.stringify({
              contentType: image.file.type,
              sizeBytes: image.file.size,
            }),
          })
          const upload = result.data
          if (
            !upload
            || typeof upload.uploadUrl !== 'string'
            || typeof upload.objectKey !== 'string'
            || typeof upload.contentType !== 'string'
            || typeof upload.sizeBytes !== 'number'
          ) {
            throw new Error(result.message || 'The upload URL response was invalid.')
          }
          if (
            upload.contentType !== image.file.type
            || upload.sizeBytes !== image.file.size
            || !upload.objectKey.startsWith('donations/')
            || /^https?:\/\//i.test(upload.objectKey)
          ) {
            throw new Error('The upload details did not match the selected image.')
          }
          const uploadUrl = new URL(upload.uploadUrl)
          if (uploadUrl.protocol !== 'https:' && uploadUrl.protocol !== 'http:') {
            throw new Error('The upload URL used an unsupported protocol.')
          }

          updateSelectedImage(image.previewUrl, { status: 'uploading' })
          await uploadFileToS3(upload.uploadUrl, image.file, (progress) => {
            updateSelectedImage(image.previewUrl, { progress })
          })
          photoUrls.push(upload.objectKey)
          updateSelectedImage(image.previewUrl, {
            status: 'uploaded',
            progress: 100,
            objectKey: upload.objectKey,
          })
        } catch (uploadError) {
          updateSelectedImage(image.previewUrl, { status: 'failed' })
          const reason = uploadError instanceof Error
            ? uploadError.message
            : 'Unknown upload error.'
          throw new Error(`Could not upload "${image.file.name}". ${reason}`, {
            cause: uploadError,
          })
        }
      }

      await apiRequest('/donations', {
        method: 'POST',
        body: JSON.stringify({
          itemCategory,
          quantity: Number(quantity),
          condition,
          preferredCentreId,
          pickupAddress: pickupAddress.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(selectedNeed ? { centreNeedId: selectedNeed.needId } : {}),
          photoUrls,
        }),
      })

      setMessage(
        selectedNeed
          ? `Thank you! Your donation for ${selectedNeed.centreName ?? 'the centre'}'s request has been submitted.`
          : 'Your donation has been submitted successfully.'
      )
      setShowForm(false)
      setSelectedNeed(null)
      void loadNeeds()
      selectedImages.forEach((image) => {
        URL.revokeObjectURL(image.previewUrl)
        previewUrls.current.delete(image.previewUrl)
      })
      setSelectedImages([])
      setQuantity('1')
      setPickupAddress('')
      setDescription('')
      setLoading(true)
      await loadDashboard()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Donation submission failed.')
    } finally {
      setSubmitting(false)
    }
  }

  async function cancelDonation(donationId: string) {
    if (!window.confirm('Are you sure you want to cancel this donation?')) return

    setError('')
    setMessage('')

    try {
      await apiRequest(`/donations/${donationId}/cancel`, {
        method: 'PATCH',
      })

      setMessage('Donation cancelled successfully.')
      setLoading(true)
      await loadDashboard()
      void loadNeeds()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel donation.')
    }
  }

  const centreNames = useMemo(
    () => Object.fromEntries(centres.map((centre) => [centre.centreId, centre.name])),
    [centres]
  )

  return (
    <main className="donor-dashboard">
      <style>{`
        .donor-dashboard { width: 100%; }
        .donor-header { display:flex; justify-content:space-between; align-items:center; gap:16px; flex-wrap:wrap; margin-bottom:24px; }
        .donor-header h1 { margin:4px 0 8px; }
        .donor-eyebrow { font-size:12px; font-weight:700; letter-spacing:1.5px; opacity:.65; }
        .donor-stats { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:16px; margin-bottom:28px; }
        .donor-stat, .donor-panel, .donation-card { border:1px solid var(--border, #ddd); border-radius:14px; padding:18px; background:var(--surface, #fff); }
        .donor-stat span { display:block; font-size:13px; opacity:.7; }
        .donor-stat strong { display:block; font-size:28px; margin-top:8px; }
        .donor-panel { margin-bottom:24px; }
        .donor-form { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:16px; margin-top:18px; }
        .donor-field { display:flex; flex-direction:column; gap:7px; }
        .donor-field.full { grid-column:1/-1; }
        .donor-field label { font-size:13px; font-weight:600; }
        .donor-field input, .donor-field select, .donor-field textarea { width:100%; box-sizing:border-box; padding:11px 12px; border:1px solid var(--border, #ccc); border-radius:8px; background:var(--surface, #fff); color:inherit; font:inherit; }
        .donor-field textarea { min-height:85px; resize:vertical; }
        .donor-image-list { display:grid; grid-template-columns:repeat(auto-fit,minmax(230px,1fr)); gap:12px; margin-top:12px; }
        .donor-image-card { display:grid; grid-template-columns:76px minmax(0,1fr); align-items:center; gap:12px; padding:10px; border:1px solid var(--border); border-radius:10px; background:var(--surface-2); }
        .donor-image-preview { width:76px; height:76px; object-fit:cover; border-radius:7px; }
        .donor-image-details { min-width:0; display:grid; gap:5px; }
        .donor-image-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .donor-upload-progress { width:100%; }
        .donor-upload-progress progress { display:block; width:100%; height:8px; accent-color:var(--primary); }
        .donor-image-remove { justify-self:start; padding:0; border:0; background:transparent; color:var(--danger); font:inherit; font-size:13px; cursor:pointer; }
        .donor-image-remove:disabled { opacity:.55; cursor:not-allowed; }
        .donor-actions { display:flex; gap:10px; flex-wrap:wrap; margin-top:18px; }
        .donor-list { display:grid; gap:14px; }
        .donation-top { display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap; }
        .donation-meta { display:flex; gap:16px; flex-wrap:wrap; font-size:13px; opacity:.75; margin-top:12px; }
        .donor-status { display:inline-flex; align-items:center; padding:5px 10px; border:1px solid transparent; border-radius:20px; font-size:12px; font-weight:700; }
        .donor-dashboard .donor-status-pending { background-color:#5a3b0b; border-color:#95651a; color:#ffe0a3; opacity:1; }
        .donor-dashboard .donor-status-approved, .donor-dashboard .donor-status-pickup { background-color:#183a54; border-color:#315f80; color:#c4e6ff; opacity:1; }
        .donor-dashboard .donor-status-received { background-color:#173b2a; border-color:#2d7549; color:#b6efc8; opacity:1; }
        .donor-dashboard .donor-status-rejected, .donor-dashboard .donor-status-cancelled { background-color:#4a211d; border-color:#843c33; color:#ffc2b8; opacity:1; }
        .donor-message { display:flex; align-items:flex-start; gap:10px; padding:12px 14px; border:1px solid var(--border); border-radius:10px; margin:12px 0; background:var(--surface-2); color:var(--text); }
        .donor-success { border-color:var(--success); background:var(--success-bg); color:var(--success); }
        .donor-success svg { flex:0 0 auto; margin-top:1px; color:var(--success); }
        .donor-error { border-color:var(--danger); background:var(--danger-bg); color:var(--danger); }
        .donor-muted { opacity:.7; }
        .donor-needs { margin-bottom:28px; }
        .donor-need-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr)); gap:16px; }
        .donor-need-card { display:flex; flex-direction:column; gap:10px; }
        .donor-need-card.selected { border-color:var(--primary, var(--border)); box-shadow:0 0 0 2px var(--focus, transparent); }
        .donor-need-card .btn { margin-top:auto; min-height:44px; }
        .donor-need-count { display:inline-flex; align-items:center; padding:4px 10px; border-radius:999px; background:var(--warning-bg); color:var(--warning); font-size:13px; font-weight:700; white-space:nowrap; }
        .donor-need-description { margin:0; overflow-wrap:anywhere; }
        .donor-need-address { display:flex; align-items:flex-start; gap:6px; margin:0; overflow-wrap:anywhere; }
        .donor-need-address svg { flex:0 0 auto; margin-top:3px; }
        .donor-need-banner { align-items:center; flex-wrap:wrap; }
        .donor-need-banner span { flex:1 1 220px; }
        @media(max-width:760px) { .donor-stats { grid-template-columns:repeat(2,minmax(0,1fr)); } }
        @media(max-width:520px) { .donor-form { grid-template-columns:1fr; } .donor-field.full { grid-column:auto; } }
      `}</style>

      <header className="donor-header">
        <div>
          <p className="donor-eyebrow">DONOR DASHBOARD</p>
          <h1>Your Donations</h1>
          <p className="donor-muted">Make a difference by donating winter essentials.</p>
        </div>

        <button
          className="btn btn-primary"
          type="button"
          onClick={() => {
            const opening = !(showForm && tab === 'donations')
            setTab('donations')
            setShowForm(opening)
            setSelectedNeed(null)
            setMessage('')
            setError('')
          }}
        >
          {showForm && tab === 'donations' ? 'Close form' : '+ Donate items'}
        </button>
      </header>

      {error && <div className="donor-message donor-error">{error}</div>}
      {message && (
        <div className="donor-message donor-success" role="status" aria-live="polite">
          <CheckCircle2 size={18} aria-hidden="true" />
          <span>{message}</span>
        </div>
      )}

      <div className="tabs" role="tablist" aria-label="Donor sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'donations'}
          className={tab === 'donations' ? 'active' : ''}
          onClick={() => setTab('donations')}
        >
          My donations <span>{donations.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'requests'}
          className={tab === 'requests' ? 'active' : ''}
          onClick={() => {
            setTab('requests')
            void loadNeeds()
          }}
        >
          <HandHeart size={16} aria-hidden="true" /> Centre requests <span>{needs.length}</span>
        </button>
      </div>

      {tab === 'donations' && (
      <section className="donor-stats">
        <div className="donor-stat">
          <span>Total donations</span>
          <strong>{stats.total}</strong>
        </div>
        <div className="donor-stat">
          <span>Pending review</span>
          <strong>{stats.pending}</strong>
        </div>
        <div className="donor-stat">
          <span>Approved / pickup</span>
          <strong>{stats.approved}</strong>
        </div>
        <div className="donor-stat">
          <span>Received</span>
          <strong>{stats.completed}</strong>
        </div>
      </section>

      )}

      {tab === 'requests' && (
      <section className="donor-needs">
        <div className="donor-header">
          <div>
            <h2>Centre requests</h2>
            <p className="donor-muted">Collection centres have asked for these items. Pick a request to donate to that centre, or use Donate items to give to any centre you like.</p>
          </div>
          <button className="btn btn-secondary" type="button" onClick={() => void loadNeeds()} disabled={needsLoading}>
            <RefreshCw size={16} /> Refresh
          </button>
        </div>
        {needsLoading && needs.length === 0 ? (
          <div className="donor-panel">Loading centre requests...</div>
        ) : needsError && needs.length === 0 ? (
          <div className="donor-message donor-error">{needsError}</div>
        ) : needs.length === 0 ? (
          <div className="donor-panel">
            <h3>No open requests right now</h3>
            <p className="donor-muted">You can still donate to any centre with the Donate items button.</p>
          </div>
        ) : (
          <div className="donor-need-grid">
            {needs.map((need) => (
              <article
                className={`donation-card donor-need-card${selectedNeed?.needId === need.needId ? ' selected' : ''}`}
                key={need.needId}
              >
                <div className="donation-top">
                  <div>
                    <h3>{centreNeedCategoryLabel(need.itemCategory)}</h3>
                    <p className="donor-muted">{need.centreName ?? 'Collection centre'}</p>
                  </div>
                  <span className="donor-need-count">{need.remainingQty} needed</span>
                </div>
                {need.description && <p className="donor-need-description">{need.description}</p>}
                <div className="donation-meta">
                  <span>Requested: {need.requestedQty}</span>
                  <span>Promised by donors: {need.pledgedQty}</span>
                  <span>Posted: {formatDate(need.createdAt)}</span>
                </div>
                {need.centreAddress && (
                  <p className="donor-muted donor-need-address">
                    <MapPin size={15} aria-hidden="true" /> {centreNeedAddressText(need.centreAddress)}
                  </p>
                )}
                <button className="btn btn-primary" type="button" onClick={() => donateToNeed(need)}>
                  <HandHeart size={17} aria-hidden="true" /> Donate to this centre
                </button>
              </article>
            ))}
          </div>
        )}
      </section>
      )}

      {tab === 'donations' && showForm && (
        <section className="donor-panel" ref={formRef}>
          <h2>Submit a donation</h2>
          <p className="donor-muted">Enter the item and pickup details below.</p>
          {selectedNeed && (
            <div className="donor-message donor-need-banner" role="status">
              <HandHeart size={18} aria-hidden="true" />
              <span>
                Donating to <strong>{selectedNeed.centreName ?? 'this centre'}</strong>&apos;s request for{' '}
                {centreNeedCategoryLabel(selectedNeed.itemCategory).toLowerCase()} ({selectedNeed.remainingQty} still needed).
                You can still change the centre or item; the donation then won&apos;t count toward this request.
              </span>
              <button className="btn btn-secondary" type="button" onClick={clearSelectedNeed} disabled={submitting}>
                Donate without this request
              </button>
            </div>
          )}

          <form className="donor-form" onSubmit={submitDonation}>
            <div className="donor-field">
              <label htmlFor="itemCategory">Item category</label>
              <select
                id="itemCategory"
                value={itemCategory}
                onChange={(e) => changeCategory(e.target.value)}
                required
              >
                {categories.map((category) => (
                  <option key={category.value} value={category.value}>
                    {category.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="donor-field">
              <label htmlFor="quantity">Quantity</label>
              <input
                id="quantity"
                type="number"
                min="1"
                max={selectedNeed ? selectedNeed.remainingQty : undefined}
                step="1"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                required
              />
            </div>

            <div className="donor-field">
              <label htmlFor="condition">Item condition</label>
              <select
                id="condition"
                value={condition}
                onChange={(e) => setCondition(e.target.value)}
                required
              >
                {conditions.map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </div>

            <div className="donor-field">
              <label htmlFor="preferredCentre">Collection centre</label>
              <select
                id="preferredCentre"
                value={preferredCentreId}
                onChange={(e) => changeCentre(e.target.value)}
                required
              >
                <option value="">Choose a centre</option>
                {centres.map((centre) => (
                  <option key={centre.centreId} value={centre.centreId}>
                    {centre.name}
                  </option>
                ))}
              </select>
              {centres.length === 0 && (
                <small className="donor-muted">No active centres are currently available.</small>
              )}
            </div>

            <div className="donor-field full">
              <label htmlFor="pickupAddress">Pickup address</label>
              <textarea
                id="pickupAddress"
                value={pickupAddress}
                onChange={(e) => setPickupAddress(e.target.value)}
                placeholder="Enter your complete pickup address"
                required
              />
            </div>

            <div className="donor-field full">
              <label htmlFor="description">Description (optional)</label>
              <textarea
                id="description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Add any useful details about your donation"
              />
            </div>

            <div className="donor-field full">
              <label htmlFor="donationImages">Donation photos (optional)</label>
              <input
                id="donationImages"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                onChange={handleImageSelection}
                disabled={submitting || selectedImages.length >= MAX_IMAGE_COUNT}
              />
              <small className="donor-muted">
                JPEG, PNG, or WebP. Up to 10 MB each, with a maximum of 10 images.
              </small>
              {selectedImages.length > 0 && (
                <div className="donor-image-list">
                  {selectedImages.map((image) => (
                    <div className="donor-image-card" key={image.previewUrl}>
                      <img
                        className="donor-image-preview"
                        src={image.previewUrl}
                        alt={`Preview of ${image.file.name}`}
                      />
                      <div className="donor-image-details">
                        <strong className="donor-image-name" title={image.file.name}>
                          {image.file.name}
                        </strong>
                        <small className="donor-muted">{formatFileSize(image.file.size)}</small>
                        {image.status !== 'ready' && (
                          <div className="donor-upload-progress" aria-live="polite">
                            <progress
                              value={image.progress}
                              max={100}
                              aria-label={`Upload progress for ${image.file.name}`}
                            />
                            <small>
                              {image.status === 'requesting' && 'Preparing secure upload…'}
                              {image.status === 'uploading' && `Uploading… ${image.progress}%`}
                              {image.status === 'uploaded' && 'Upload complete'}
                              {image.status === 'failed' && 'Upload failed; retry submission'}
                            </small>
                          </div>
                        )}
                        <button
                          className="donor-image-remove"
                          type="button"
                          onClick={() => removeSelectedImage(image.previewUrl)}
                          disabled={submitting}
                        >
                          Remove image
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="donor-field full donor-actions">
              <button
                className="btn btn-primary"
                type="submit"
                disabled={submitting || centres.length === 0}
              >
                {submitting ? 'Submitting...' : 'Submit donation'}
              </button>
              <button
                className="btn btn-secondary"
                type="button"
                onClick={() => {
                  setShowForm(false)
                  setSelectedNeed(null)
                }}
                disabled={submitting}
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      {tab === 'donations' && (
      <section>
        <div className="donor-header">
          <div>
            <h2>Donation history</h2>
            <p className="donor-muted">Track the progress of your submitted donations.</p>
          </div>

          <button className="btn btn-secondary" type="button" onClick={refreshDashboard}>
            Refresh
          </button>
        </div>

        {loading ? (
          <div className="donor-panel">Loading your donations...</div>
        ) : donations.length === 0 ? (
          <div className="donor-panel">
            <h3>No donations yet</h3>
            <p className="donor-muted">Your submitted donations will appear here.</p>
          </div>
        ) : (
          <div className="donor-list">
            {donations.map((donation) => (
              <article className="donation-card" key={donation.donationId}>
                <div className="donation-top">
                  <div>
                    <h3>{donation.itemCategory.replaceAll('_', ' ')}</h3>
                    <p className="donor-muted">
                      Donation ID: {donation.donationId}
                    </p>
                  </div>
                  <span className={`donor-status donor-status-${statusStyles[donation.status]}`}>
                    {statusLabels[donation.status] ?? donation.status}
                  </span>
                </div>

                <div className="donation-meta">
                  <span>Quantity: {donation.quantity}</span>
                  <span>Condition: {donation.condition}</span>
                  <span>Centre: {centreNames[donation.preferredCentreId] ?? donation.preferredCentreId}</span>
                  {donation.centreNeedId && <span>For a centre request</span>}
                  <span>Date: {formatDate(donation.createdAt)}</span>
                </div>

                {donation.description && (
                  <p>{donation.description}</p>
                )}

                <p className="donor-muted">
                  Pickup address: {addressText(donation.pickupAddress)}
                </p>

                <DonationPhotos donationId={donation.donationId} photoCount={donation.photoUrls?.length} />

                {['PENDING', 'APPROVED'].includes(donation.status) && (
                  <div className="donor-actions">
                    <button
                      className="btn btn-secondary"
                      type="button"
                      onClick={() => void cancelDonation(donation.donationId)}
                    >
                      Cancel donation
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>
      )}
    </main>
  )
}
