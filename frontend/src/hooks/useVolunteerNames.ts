import { useEffect, useState } from 'react'
import { dataClient } from '../services/dataClient'

/** userId → display name, for "Claimed by …" labels. Refreshes when a new claimer appears. */
export function useVolunteerNames(userIds: (string | null)[]): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({})
  const missingKey = userIds.filter((id): id is string => id !== null && !(id in names)).sort().join(',')

  useEffect(() => {
    if (!missingKey) return
    let active = true
    dataClient.demo.volunteerNames().then(
      (loaded) => { if (active) setNames(loaded) },
      () => { /* names are cosmetic; fall back to "another volunteer" */ },
    )
    return () => { active = false }
  }, [missingKey])

  return names
}
