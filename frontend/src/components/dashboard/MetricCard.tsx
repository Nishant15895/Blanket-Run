import type { LucideIcon } from 'lucide-react'

interface MetricCardProps {
  label: string
  value: string | number
  note: string
  icon: LucideIcon
  tone?: 'blue' | 'orange' | 'green' | 'violet'
}

export default function MetricCard({ label, value, note, icon: Icon, tone = 'blue' }: MetricCardProps) {
  return <article className={`metric-card metric-${tone}`}><div className="metric-top"><span>{label}</span><span className="metric-icon"><Icon size={20} /></span></div><strong>{value}</strong><div className="metric-note"><span>{note}</span></div></article>
}
