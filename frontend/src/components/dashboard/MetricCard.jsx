import { ArrowUpRight } from 'lucide-react'

export default function MetricCard({ label, value, note, icon: Icon, tone = 'blue' }) {
  return <article className={`metric-card metric-${tone}`}><div className="metric-top"><span>{label}</span><span className="metric-icon"><Icon size={18} /></span></div><strong>{value}</strong><div className="metric-note"><span>{note}</span><ArrowUpRight size={13} /></div></article>
}
