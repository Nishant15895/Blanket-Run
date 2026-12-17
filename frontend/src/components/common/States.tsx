import type { ReactNode } from 'react'
import { AlertTriangle, Inbox, RotateCw } from 'lucide-react'

export function LoadingState({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="state-panel" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <p>{label}</p>
    </div>
  )
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="state-panel state-error" role="alert">
      <span className="state-icon"><AlertTriangle size={24} /></span>
      <strong>We couldn’t load this.</strong>
      <p>{message}</p>
      {onRetry && <button className="btn btn-secondary" type="button" onClick={onRetry}><RotateCw size={18} /> Try again</button>}
    </div>
  )
}

export function EmptyState({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="state-panel">
      <span className="state-icon">{icon ?? <Inbox size={24} />}</span>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
    </div>
  )
}
