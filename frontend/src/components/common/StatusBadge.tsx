export default function StatusBadge({ status }: { status: string }) {
  const label = status.toLowerCase().replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
  return <span className={`status-badge status-${status.toLowerCase()}`}>{label}</span>
}
