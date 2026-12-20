import { useEffect, useState } from 'react'
import { apiRequest } from '../../services/api'
import './DonationPhotos.css'

type PhotoResponse = {
  data: { photos: { url: string }[]; expiresIn: number }
}

type PhotoState = {
  urls: string[]
  error: boolean
}

export function DonationPhotos({ donationId, photoCount }: {
  donationId: string
  photoCount?: number
}) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<PhotoState | null>(null)
  const [broken, setBroken] = useState<string[]>([])

  useEffect(() => {
    if (photoCount === 0) return
    const controller = new AbortController()
    apiRequest<PhotoResponse>(`/donations/${encodeURIComponent(donationId)}/photos`, {
      signal: controller.signal,
      cache: 'no-store',
    }).then(
      (response) => {
        if (!controller.signal.aborted) setResult({
          urls: response.data.photos.map((photo) => photo.url),
          error: false,
        })
      },
      () => {
        if (!controller.signal.aborted) setResult({ urls: [], error: true })
      }
    )
    return () => controller.abort()
  }, [donationId, photoCount, attempt])

  // GSI list records may omit photoUrls altogether. Fetch by donation ID in that case.
  if (photoCount === 0 || (photoCount === undefined && result && !result.error && !result.urls.length)) return null

  function refresh() {
    setResult(null)
    setBroken([])
    setAttempt((value) => value + 1)
  }

  return (
    <section className="donation-photos" aria-label="Donation photographs">
      <strong>Donation photos</strong>
      {!result ? <small role="status">Loading photos…</small> : (
        <>
          {result.error || !result.urls.length ? (
            <small role="status">Photos are currently unavailable.</small>
          ) : (
            <div className="donation-photo-grid">
              {result.urls.map((url, index) => (
                broken.includes(url) ? (
                  <small key={index}>Photo {index + 1} could not load.</small>
                ) : (
                  <img key={index} src={url} alt={`Donation photo ${index + 1}`}
                    referrerPolicy="no-referrer"
                    onError={() => setBroken((current) => [...current, url])}
                  />
                )
              ))}
            </div>
          )}
          <button type="button" onClick={refresh}>Refresh photos</button>
        </>
      )}
    </section>
  )
}
