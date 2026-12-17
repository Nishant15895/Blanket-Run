import { useState } from 'react'
import {
  Activity, ArrowDownToLine, ArrowLeft, ArrowRight, Bell, Boxes, Building2, Check, CheckCircle2,
  ChevronDown, ClipboardList, Clock3, Heart, House, LayoutDashboard, LogOut, MapPin, Menu,
  Package, Plus, ShieldCheck, Snowflake, Truck, UserCheck, Users, X,
} from 'lucide-react'
import { roleNames } from '../data/seed'
import { useApp } from '../context/useApp'
import StatusBadge from '../components/common/StatusBadge'
import SectionHeading from '../components/common/SectionHeading'
import MetricCard from '../components/dashboard/MetricCard'

const menuByRole = {
  ADMIN: [
    ['overview', 'Overview', LayoutDashboard], ['users', 'Users & approvals', UserCheck], ['donations', 'Donations', Package], ['centres', 'Collection centres', Building2], ['volunteers', 'Volunteers', Users], ['inventory', 'Inventory', Boxes], ['requests', 'Shelter requests', House], ['notifications', 'Notifications', Bell], ['activity', 'Activity log', Activity],
  ],
  DONOR: [['overview', 'Overview', LayoutDashboard], ['donations', 'My donations', Package], ['notifications', 'Notifications', Bell]],
  VOLUNTEER: [['overview', 'Overview', LayoutDashboard], ['available', 'Available tasks', ClipboardList], ['assigned', 'My tasks', Truck], ['history', 'Task history', CheckCircle2], ['notifications', 'Notifications', Bell]],
  CENTRE: [['overview', 'Overview', LayoutDashboard], ['incoming', 'Incoming donations', ArrowDownToLine], ['inventory', 'Inventory', Boxes], ['requests', 'Shelter requests', House], ['deliveries', 'Pickups & deliveries', Truck], ['history', 'Distribution history', CheckCircle2]],
}

const sectionTitles = {
  overview: 'Your community at a glance',
  users: 'People make the difference',
  donations: 'A little warmth, on its way',
  centres: 'Local hubs, real impact',
  volunteers: 'People moving warmth',
  inventory: 'Know what’s ready to share',
  requests: 'Where warmth is needed',
  activity: 'The little things adding up',
  notifications: 'A few things to know',
  available: 'Find a way to help today',
  assigned: 'Your next good thing',
  history: 'Look how far you’ve carried warmth',
  incoming: 'Every donation starts a journey',
  deliveries: 'Warmth, making its way',
}

function greeting(role) {
  if (role === 'ADMIN') return 'Good morning, team.'
  if (role === 'DONOR') return 'Your kindness is in motion.'
  if (role === 'VOLUNTEER') return 'Ready to make someone’s day?'
  if (role === 'CENTRE') return 'Your hub is keeping warmth moving.'
  return 'Your community is on the map.'
}

function AppLink({ children, onClick, className = '' }) {
  return <button className={`text-link ${className}`} onClick={onClick} type="button">{children}</button>
}

function MetricRow({ role, data }) {
  const pendingUsers = data.users.filter((user) => user.status === 'PENDING').length
  const approvedDonations = data.donations.filter((donation) => donation.status !== 'REJECTED').length
  const activeVolunteers = data.users.filter((user) => user.role === 'VOLUNTEER' && user.status === 'ACTIVE').length
  const totalStock = data.inventory.reduce((sum, item) => sum + item.quantity - item.reserved, 0)
  const completed = data.tasks.filter((task) => task.status === 'COMPLETED').length
  const donationsMine = data.donations.filter((item) => item.donorId === 'demo-donor' || item.donor === 'Aarav Mehta')
  const metrics = {
    ADMIN: [['Registered users', data.users.length + 1248, '+12 this month', Users, 'blue'], ['Needs review', pendingUsers, 'Ready for your review', Clock3, 'orange'], ['Donations', approvedDonations + 2840, '+8% this month', Heart, 'green'], ['Available inventory', `${(totalStock + 5270).toLocaleString()}`, 'Across all collection hubs', Boxes, 'violet'], ['Active volunteers', activeVolunteers + 86, 'Across Bengaluru', UserCheck, 'blue'], ['Deliveries completed', completed + 312, 'This winter', Truck, 'green']],
    DONOR: [['Essentials shared', donationsMine.reduce((sum, item) => sum + item.quantity, 0), 'Across your donations', Heart, 'orange'], ['Donations in motion', donationsMine.filter((item) => !['RECEIVED', 'REJECTED', 'CANCELLED'].includes(item.status)).length, 'We’ll keep you posted', Truck, 'blue'], ['People reached', 28, 'Through your generosity', Users, 'green']],
    VOLUNTEER: [['Open tasks', data.tasks.filter((task) => task.status === 'OPEN').length, 'Ready to be claimed', ClipboardList, 'orange'], ['Your active tasks', data.tasks.filter((task) => ['CLAIMED', 'IN_PROGRESS'].includes(task.status) && ['You', 'Priya Nair'].includes(task.volunteer)).length, 'You’re making it happen', Truck, 'blue'], ['Tasks completed', data.tasks.filter((task) => ['You', 'Priya Nair'].includes(task.volunteer) && task.status === 'COMPLETED').length, 'A little good goes far', CheckCircle2, 'green']],
    CENTRE: [['Incoming donations', data.donations.filter((item) => ['APPROVED', 'PICKUP_ASSIGNED', 'PICKED_UP'].includes(item.status)).length, 'On their way to the hub', ArrowDownToLine, 'blue'], ['Available items', totalStock, 'Ready for allocation', Boxes, 'green'], ['Requests to review', data.requests.filter((item) => ['SUBMITTED', 'UNDER_REVIEW'].includes(item.status)).length, 'From local organisations', House, 'orange']],
  }
  return <div className={`metrics-grid metrics-${role.toLowerCase()}`}>{metrics[role].map(([label, value, note, icon, tone]) => <MetricCard key={label} label={label} value={value} note={note} icon={icon} tone={tone} />)}</div>
}

function DonationTable({ donations, onStatus, showDonor = true, onReceive }) {
  return <div className="table-scroll"><table><thead><tr><th>Donation</th>{showDonor && <th>Donor</th>}<th>Quantity</th><th>Pickup / centre</th><th>Status</th><th>Action</th></tr></thead><tbody>
    {donations.length === 0 ? <tr><td colSpan={showDonor ? 6 : 5}><div className="empty-state"><Package size={23} /><strong>No donations just yet</strong><span>When someone shares a winter essential, it’ll show up here.</span></div></td></tr> : donations.map((donation) => <tr key={donation.id}><td><strong>{donation.category}</strong><small>{donation.id} · {donation.date}</small></td>{showDonor && <td>{donation.donor}</td>}<td>{donation.quantity} items</td><td>{donation.address || donation.centre}<small>{donation.centre}</small></td><td><StatusBadge status={donation.status} /></td><td><div className="table-actions">{onReceive && ['PICKED_UP', 'PICKUP_ASSIGNED'].includes(donation.status) && <button className="small-action" onClick={() => onReceive(donation)} type="button"><Check size={14} /> Receive</button>}{onStatus && donation.status === 'PENDING' && <><button className="small-action" onClick={() => onStatus(donation.id, 'APPROVED')} type="button">Approve</button><button className="small-action small-danger" onClick={() => { if (window.confirm(`Reject donation ${donation.id}?`)) onStatus(donation.id, 'REJECTED') }} type="button">Reject</button></>}{onStatus && donation.status !== 'PENDING' && donation.status !== 'REJECTED' && <select className="status-select" aria-label={`Update status for ${donation.id}`} value={donation.status} onChange={(event) => onStatus(donation.id, event.target.value)}><option value={donation.status}>Update status</option>{['APPROVED', 'PICKUP_ASSIGNED', 'PICKED_UP', 'RECEIVED', 'REJECTED', 'CANCELLED'].filter((status) => status !== donation.status).map((status) => <option value={status} key={status}>{status.toLowerCase().replaceAll('_', ' ')}</option>)}</select>}{!onReceive && !onStatus && <span className="table-muted">View updates</span>}</div></td></tr>)}
  </tbody></table></div>
}

function DonationForm({ onClose, onCreate }) {
  const [form, setForm] = useState({ category: 'Blankets', quantity: '1', condition: 'Gently used', address: '', centre: 'North Star Collection Hub', image: '' })
  const [error, setError] = useState('')
  function submit(event) {
    event.preventDefault()
    if (Number(form.quantity) < 1) { setError('Please enter at least one item.'); return }
    if (!form.address.trim()) { setError('Please add a pickup address.'); return }
    onCreate({ ...form, quantity: Number(form.quantity) })
    onClose()
  }
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="donation-modal-title"><button className="modal-close" type="button" aria-label="Close" onClick={onClose}><X size={18} /></button><span className="eyebrow">PASS IT ON</span><h2 id="donation-modal-title">Start a donation</h2><p className="section-description">A little warmth starts with you.</p>{error && <div className="form-message form-error">{error}</div>}<form onSubmit={submit} className="modal-form"><label>What are you sharing?<select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>{['Blankets', 'Jackets', 'Sweaters', 'Other winter essentials'].map((item) => <option key={item}>{item}</option>)}</select></label><div className="form-grid"><label>Quantity<input type="number" min="1" required value={form.quantity} onChange={(event) => setForm({ ...form, quantity: event.target.value })} /></label><label>Condition<select value={form.condition} onChange={(event) => setForm({ ...form, condition: event.target.value })}><option>New</option><option>Gently used</option></select></label></div><label>Pickup address<input required placeholder="Area, street, city" value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} /></label><label>Preferred collection centre<select value={form.centre} onChange={(event) => setForm({ ...form, centre: event.target.value })}><option>North Star Collection Hub</option><option>Care Collective</option></select></label><label className="upload-field">Donation image <input type="file" accept="image/*" onChange={(event) => setForm({ ...form, image: event.target.files?.[0]?.name || '' })} /><small>{form.image || 'Optional · images are not uploaded in preview mode'}</small></label><button className="button button-primary button-full" type="submit">Submit donation <ArrowRight size={15} /></button></form></section></div>
}

function UserApprovals({ users, onReview, onSuspend }) {
  const [filter, setFilter] = useState('PENDING')
  const filtered = users.filter((user) => filter === 'ALL' || user.status === filter)
  return <><div className="filter-tabs">{['PENDING', 'ACTIVE', 'REJECTED', 'ALL'].map((value) => <button className={filter === value ? 'active' : ''} key={value} type="button" onClick={() => setFilter(value)}>{value === 'ALL' ? 'All users' : value[0] + value.slice(1).toLowerCase()} <span>{users.filter((user) => value === 'ALL' || user.status === value).length}</span></button>)}</div><div className="table-scroll"><table><thead><tr><th>Applicant</th><th>Requested role</th><th>Organisation</th><th>Contact & details</th><th>Status</th><th>Review</th></tr></thead><tbody>{filtered.map((user) => <tr key={user.id}><td><strong>{user.name}</strong><small>Joined {user.joined}</small></td><td>{roleNames[user.role]}</td><td>{user.organisation || '—'}</td><td>{user.email}<small>{user.phone} · {user.address}</small>{user.details && <small>{user.details}</small>}</td><td><StatusBadge status={user.status} /></td><td><div className="table-actions">{user.status === 'PENDING' ? <><button className="small-action" type="button" onClick={() => onReview(user.id, 'ACTIVE')}>Approve</button><button className="small-action small-danger" type="button" onClick={() => onReview(user.id, 'REJECTED')}>Reject</button></> : user.role !== 'ADMIN' && <button className="small-action" type="button" onClick={() => onSuspend(user)}>{user.status === 'SUSPENDED' ? 'Reactivate' : 'Suspend'}</button>}</div></td></tr>)}</tbody></table></div></>
}

function InventoryTable({ inventory, onAdjust, compact = false }) {
  return <div className="table-scroll"><table><thead><tr><th>Winter essential</th><th>Collection hub</th><th>In stock</th><th>Reserved</th><th>Available</th>{onAdjust && <th>Update</th>}</tr></thead><tbody>{inventory.map((item, index) => <tr key={`${item.centre}-${item.category}-${index}`}><td><strong>{item.category}</strong></td><td>{item.centre}</td><td>{item.quantity}</td><td>{item.reserved}</td><td><strong>{Math.max(0, item.quantity - item.reserved)}</strong></td>{onAdjust && <td><div className="quantity-control"><button aria-label={`Decrease ${item.category}`} type="button" onClick={() => onAdjust(item.centre, item.category, -1)}>−</button><button aria-label={`Increase ${item.category}`} type="button" onClick={() => onAdjust(item.centre, item.category, 1)}>+</button></div></td>}</tr>)}</tbody></table>{compact && <p className="table-caption">Available = in stock minus reserved for approved requests.</p>}</div>
}

function TaskCards({ tasks, claim, update, mode }) {
  if (!tasks.length) return <div className="empty-panel"><span><CheckCircle2 size={24} /></span><strong>All caught up.</strong><p>There are no tasks in this view right now. Check back soon.</p></div>
  const myVolunteerNames = ['You', 'Priya Nair']
  return <div className="task-grid">{tasks.map((task) => {
    const isMine = myVolunteerNames.includes(task.volunteer)
    return <article className="task-card" key={task.id}>
      <div className="task-card-top"><span className={`task-type task-${task.type.toLowerCase()}`}>{task.type === 'Pickup' ? <ArrowDownToLine size={14} /> : <Truck size={14} />}{task.type}</span><StatusBadge status={task.status} /></div>
      <h3>{task.title}</h3><span className="task-id">{task.id} · {task.items}</span>
      <div className="task-location"><MapPin size={15} /><span>{task.location}<small>to {task.destination}</small></span></div>
      <div className="task-footer"><span><Clock3 size={14} /> {task.date}</span>
        {task.status === 'OPEN' && mode === 'volunteer' && <button className="small-action" type="button" onClick={() => claim(task.id)}>Claim task <ArrowRight size={13} /></button>}
        {task.status === 'CLAIMED' && mode === 'volunteer' && isMine && <button className="small-action" type="button" onClick={() => update(task.id, 'IN_PROGRESS')}>Start task</button>}
        {task.status === 'IN_PROGRESS' && mode === 'volunteer' && isMine && <button className="small-action" type="button" onClick={() => update(task.id, 'COMPLETED')}>Mark complete</button>}
        {task.status === 'CLAIMED' && mode === 'volunteer' && !isMine && <span className="claimed-note">Claimed by {task.volunteer}</span>}
      </div>
    </article>
  })}</div>
}

function RequestCards({ requests, onReview, onReserve, onDeliver }) {
  function partialApprove(request) {
    const raw = window.prompt(`Enter approved quantities in this order: ${request.items.map((item) => item.category).join(', ')}`, request.items.map((item) => item.quantity).join(', '))
    if (raw === null) return
    const quantities = raw.split(',').map((item) => Number(item.trim()))
    if (quantities.length !== request.items.length || quantities.some((quantity, index) => !Number.isInteger(quantity) || quantity < 0 || quantity > request.items[index].quantity) || !quantities.some((quantity) => quantity > 0)) {
      window.alert('Enter a whole number for each item, between zero and the requested quantity.')
      return
    }
    onReview(request.id, 'PARTIALLY_APPROVED', Object.fromEntries(request.items.map((item, index) => [item.category, quantities[index]])))
  }
  return <div className="request-list">{requests.length ? requests.map((request) => <article className="request-card" key={request.id}>
    <div className="request-card-main"><div className="request-title"><span className="request-icon"><House size={17} /></span><div><h3>{request.organisation}</h3><span>{request.id} · {request.date}</span></div></div><p><MapPin size={14} /> {request.location}</p><div className="request-tags">{request.items.map((item) => <span key={item.category}>{request.status === 'PARTIALLY_APPROVED' ? `${request.approvedItems?.[item.category] ?? 0}/${item.quantity} ${item.category}` : `${item.quantity} ${item.category}`}</span>)}</div></div>
    <div className="request-actions"><StatusBadge status={request.status} />{onReview && request.status === 'UNDER_REVIEW' && <><button className="small-action" type="button" onClick={() => onReview(request.id, 'APPROVED')}>Approve</button><button className="small-action small-outline" type="button" onClick={() => partialApprove(request)}>Partial</button></>}{onReserve && ['APPROVED', 'PARTIALLY_APPROVED'].includes(request.status) && <button className="small-action" type="button" onClick={() => onReserve(request.id)}>Reserve items</button>}{onDeliver && request.status === 'ALLOCATED' && <button className="small-action" type="button" onClick={() => onDeliver(request.id)}>Create delivery task</button>}</div>
  </article>) : <div className="empty-panel"><span><House size={24} /></span><strong>No requests to show.</strong><p>When an organisation submits a request, it will appear here.</p></div>}</div>
}

function Notifications({ items, onRead }) {
  return <div className="notifications-list">{items.map((item) => <article className={item.unread ? 'notification-row unread' : 'notification-row'} key={item.id}><span className="notification-icon"><Bell size={16} /></span><div><strong>{item.title}</strong><p>{item.detail}</p><small>{item.time}</small></div>{item.unread && <i aria-label="Unread" />}</article>)}{items.length === 0 && <div className="empty-panel"><span><Bell size={24} /></span><strong>You’re all caught up.</strong><p>New updates will find their way here.</p></div>}<button className="text-button notifications-read" type="button" onClick={onRead}>Mark all as read</button></div>
}

function CentreForm({ onClose, onCreate }) {
  const [form, setForm] = useState({ name: '', address: '', manager: '' })
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="centre-modal-title"><button className="modal-close" type="button" aria-label="Close" onClick={onClose}><X size={18} /></button><span className="eyebrow">GROW THE NETWORK</span><h2 id="centre-modal-title">Add a collection hub</h2><form className="modal-form" onSubmit={(event) => { event.preventDefault(); onCreate(form); onClose() }}><label>Centre name<input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label><label>Address<input required value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} /></label><label>Centre manager<input required value={form.manager} onChange={(event) => setForm({ ...form, manager: event.target.value })} /></label><button className="button button-primary button-full" type="submit">Add collection hub <Plus size={15} /></button></form></section></div>
}

function AdminContent({ section, data, actions }) {
  const [showCentreForm, setShowCentreForm] = useState(false)
  const pending = data.donations.filter((item) => item.status === 'PENDING')
  const activeVolunteers = data.users.filter((user) => user.role === 'VOLUNTEER' && user.status === 'ACTIVE')
  const showReceive = (donation) => {
    const raw = window.prompt(`How many ${donation.category.toLowerCase()} were received? (Expected: ${donation.quantity})`, String(donation.quantity))
    if (raw !== null && actions.confirmReceived(donation.id, Number(raw))) window.alert('Donation received and demo inventory updated.')
  }
  if (section === 'users') return <><SectionHeading title="Registration requests" description="Verify new community members before activation. In production, the backend enforces every approval." /><UserApprovals users={data.users} onReview={actions.reviewUser} onSuspend={(user) => { if (window.confirm(`${user.status === 'SUSPENDED' ? 'Reactivate' : 'Suspend'} ${user.name}?`)) actions.toggleSuspension(user.id) }} /></>
  if (section === 'donations') return <><SectionHeading title="All donations" description="Review new donations and follow them through to the collection hub." /><div className="dashboard-panel"><DonationTable donations={data.donations} onStatus={actions.setDonationStatus} onReceive={showReceive} /></div></>
  if (section === 'centres') return <><SectionHeading title="Collection centres" description="Keep the local network of collection hubs up to date." action={<button className="button button-primary button-small" type="button" onClick={() => setShowCentreForm(true)}><Plus size={15} /> Add centre</button>} /><div className="centre-grid">{data.centres.map((centre) => <article className="centre-card" key={centre.id}><div className="centre-card-top"><span className="centre-icon"><Building2 size={18} /></span><StatusBadge status={centre.active ? 'ACTIVE' : 'SUSPENDED'} /></div><h3>{centre.name}</h3><p><MapPin size={14} />{centre.address}</p><span className="centre-manager">Centre manager <strong>{centre.manager}</strong></span><button className="small-action small-outline" type="button" onClick={() => actions.toggleCentre(centre.id)}>{centre.active ? 'Deactivate centre' : 'Reactivate centre'}</button></article>)}</div>{showCentreForm && <CentreForm onClose={() => setShowCentreForm(false)} onCreate={actions.addCentre} />}</>
  if (section === 'volunteers') return <><SectionHeading title="Volunteer network" description="See who’s active and how they’re helping." /><div className="table-scroll"><table><thead><tr><th>Volunteer</th><th>Contact</th><th>Active tasks</th><th>Completed tasks</th><th>Member since</th><th>Status</th></tr></thead><tbody>{activeVolunteers.map((user) => <tr key={user.id}><td><strong>{user.name}</strong><small>{user.address}</small></td><td>{user.email}<small>{user.phone}</small></td><td>{data.tasks.filter((task) => task.volunteer === user.name && task.status !== 'COMPLETED').length}</td><td>{data.tasks.filter((task) => task.volunteer === user.name && task.status === 'COMPLETED').length}</td><td>{user.joined}</td><td><StatusBadge status={user.status} /></td></tr>)}</tbody></table></div><SectionHeading title="Task board" description="Monitor pickup and delivery assignments." /><TaskCards tasks={data.tasks} /></>
  if (section === 'inventory') return <><SectionHeading title="Inventory overview" description="Available stock across collection centres, including quantities reserved for requests." /><div className="dashboard-panel"><InventoryTable inventory={data.inventory} compact /></div></>
  if (section === 'requests') return <><SectionHeading title="Shelter and organisation requests" description="Review requests and keep an eye on delivery progress." /><RequestCards requests={data.requests} onReview={actions.reviewRequest} onReserve={actions.reserveRequest} onDeliver={actions.createDeliveryTask} /></>
  if (section === 'notifications') return <><SectionHeading title="Platform notifications" description="Keep up with new registrations, donation changes and community requests." /><Notifications items={data.notifications} onRead={actions.markNotificationsRead} /></>
  if (section === 'activity') return <><SectionHeading title="Recent activity" description="A clear view of what’s moving across the Blanket Run network." /><div className="activity-feed">{data.activity.map((item) => <article key={item.id}><span className="activity-dot" /><p>{item.text}</p><small>{item.time}</small></article>)}</div></>
  return <><MetricRow role="ADMIN" data={data} /><div className="dashboard-columns"><section className="dashboard-panel"><SectionHeading title="Needs your attention" description="A few things could use a helping hand." /><div className="attention-list"><button type="button" onClick={() => actions.navigate('users')}><span className="attention-icon orange"><UserCheck size={17} /></span><span><strong>{data.users.filter((user) => user.status === 'PENDING').length} registration requests</strong><small>New neighbours are waiting to join</small></span><ArrowRight size={15} /></button><button type="button" onClick={() => actions.navigate('donations')}><span className="attention-icon blue"><Package size={17} /></span><span><strong>{pending.length} donations need review</strong><small>Help get winter essentials moving</small></span><ArrowRight size={15} /></button><button type="button" onClick={() => actions.navigate('requests')}><span className="attention-icon green"><House size={17} /></span><span><strong>{data.requests.filter((request) => request.status === 'UNDER_REVIEW').length} shelter requests</strong><small>Local organisations need support</small></span><ArrowRight size={15} /></button></div></section><section className="dashboard-panel"><SectionHeading title="Latest activity" action={<AppLink onClick={() => actions.navigate('activity')}>View all <ArrowRight size={13} /></AppLink>} /><div className="activity-feed compact">{data.activity.slice(0, 4).map((item) => <article key={item.id}><span className="activity-dot" /><p>{item.text}</p><small>{item.time}</small></article>)}</div></section></div></>
}

function DonorContent({ section, data, actions, onDonate }) {
  const mine = data.donations.filter((item) => item.donorId === 'demo-donor' || item.donor === 'Aarav Mehta')
  if (section === 'notifications') return <><SectionHeading title="Your updates" description="Follow along as your generosity makes its way to someone who needs it." /><Notifications items={data.notifications} onRead={actions.markNotificationsRead} /></>
  if (section === 'donations') return <><SectionHeading title="Your donation history" description="Every item has a story. Follow each one as it finds its way." action={<button className="button button-primary button-small" type="button" onClick={onDonate}><Plus size={15} /> New donation</button>} /><div className="dashboard-panel"><DonationTable donations={mine} showDonor={false} /></div></>
  return <><MetricRow role="DONOR" data={data} /><section className="dashboard-panel"><SectionHeading title="Your donations" description="A little warmth is already on its way." action={<button className="button button-primary button-small" type="button" onClick={onDonate}><Plus size={15} /> Give warmth</button>} /><DonationTable donations={mine.slice(0, 3)} showDonor={false} /></section><div className="warm-note"><span><Heart size={20} /></span><div><strong>Every item has a story. Yours could be someone’s turning point.</strong><p>Clean, gently used winter essentials are welcome. We’ll take care of the journey from here.</p></div></div></>
}

function VolunteerContent({ section, data, actions }) {
  const mine = data.tasks.filter((task) => ['You', 'Priya Nair'].includes(task.volunteer))
  let tasks = data.tasks.filter((task) => task.status === 'OPEN')
  if (section === 'assigned') tasks = data.tasks.filter((task) => ['CLAIMED', 'IN_PROGRESS'].includes(task.status))
  if (section === 'history') tasks = data.tasks.filter((task) => task.status === 'COMPLETED')
  if (section === 'notifications') return <><SectionHeading title="Task updates" description="The latest word from your community." /><Notifications items={data.notifications} onRead={actions.markNotificationsRead} /></>
  return <><MetricRow role="VOLUNTEER" data={data} /><SectionHeading title={section === 'overview' ? 'Open tasks in your community' : sectionTitles[section]} description={section === 'available' ? 'Claim an open task when you’re ready. Another volunteer may claim it first, so task availability updates immediately.' : section === 'history' ? 'Every task delivered a little more comfort.' : 'Update your task as the journey unfolds.'} /><TaskCards tasks={tasks} claim={(id) => { if (!actions.claimTask(id, 'Priya Nair')) window.alert('This task has already been claimed. Refresh the list and choose another.'); else window.alert('Task claimed. Thank you for showing up!') }} update={actions.setTaskStatus} mode="volunteer" />{mine.length > 0 && section === 'overview' && <div className="warm-note"><span><Heart size={20} /></span><div><strong>You’ve got this.</strong><p>Your claimed tasks are saved in this browser’s demo data. Start or complete a task from My tasks.</p></div></div>}</>
}

function CentreContent({ section, data, actions }) {
  const incoming = data.donations.filter((item) => ['APPROVED', 'PICKUP_ASSIGNED', 'PICKED_UP'].includes(item.status))
  const deliveryTasks = data.tasks.filter((task) => task.type === 'Delivery' && task.status !== 'COMPLETED')
  const history = data.tasks.filter((task) => task.status === 'COMPLETED')
  function receive(donation) {
    const raw = window.prompt(`Actual quantity received for ${donation.id}?`, String(donation.quantity))
    if (raw !== null && actions.confirmReceived(donation.id, Number(raw))) window.alert('Donation confirmed and inventory updated.')
    else if (raw !== null) window.alert('Enter a whole number equal to or greater than zero.')
  }
  if (section === 'incoming') return <><SectionHeading title="Incoming donations" description="Confirm what arrives at the hub. Actual counts are added to available inventory." /><div className="dashboard-panel"><DonationTable donations={incoming} onReceive={receive} /></div></>
  if (section === 'inventory') return <><SectionHeading title="Hub inventory" description="Update stock counts as essentials are checked, sorted and prepared for distribution." /><div className="dashboard-panel"><InventoryTable inventory={data.inventory} compact onAdjust={actions.adjustInventory} /></div></>
  if (section === 'requests') return <><SectionHeading title="Local organisation requests" description="Review requests, reserve available essentials and arrange delivery." /><RequestCards requests={data.requests} onReview={actions.reviewRequest} onReserve={actions.reserveRequest} onDeliver={actions.createDeliveryTask} /></>
  if (section === 'deliveries') return <><SectionHeading title="Pickups and deliveries" description="Track the movement of essentials between donors, hubs and local organisations." /><TaskCards tasks={data.tasks.filter((task) => task.status !== 'COMPLETED')} /></>
  if (section === 'history') return <><SectionHeading title="Distribution history" description="A record of warmth that has reached its destination." /><TaskCards tasks={history} /></>
  return <><MetricRow role="CENTRE" data={data} /><div className="dashboard-columns"><section className="dashboard-panel"><SectionHeading title="Arriving at your hub" action={<AppLink onClick={() => actions.navigate('incoming')}>See incoming <ArrowRight size={13} /></AppLink>} /><DonationTable donations={incoming.slice(0, 3)} onReceive={receive} /></section><section className="dashboard-panel"><SectionHeading title="Needs a response" action={<AppLink onClick={() => actions.navigate('requests')}>View requests <ArrowRight size={13} /></AppLink>} /><RequestCards requests={data.requests.filter((request) => ['UNDER_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED'].includes(request.status)).slice(0, 2)} onReview={actions.reviewRequest} onReserve={actions.reserveRequest} /></section></div><div className="dashboard-panel"><SectionHeading title="Inventory at a glance" /><InventoryTable inventory={data.inventory.slice(0, 4)} compact onAdjust={actions.adjustInventory} /></div><span className="sr-only">{deliveryTasks.length} active deliveries</span></>
}

export default function Dashboard({ navigate, role, section: initialSection = 'overview', preview = true, onLogout }) {
  const { data, actions: appActions } = useApp()
  const [section, setSection] = useState(initialSection)
  const [showDonationForm, setShowDonationForm] = useState(false)
  const [mobileSidebar, setMobileSidebar] = useState(false)
  const menu = menuByRole[role] || menuByRole.DONOR
  const roleLabel = roleNames[role] || roleNames.DONOR
  const unread = data.notifications.filter((item) => item.unread).length
  const activeMenu = menu.find(([key]) => key === section) ? section : 'overview'
  const rolePath = preview ? '/preview' : '/dashboard'
  const actions = {
    ...appActions,
    navigate: (next) => {
      setSection(next)
      setMobileSidebar(false)
      navigate(`${rolePath}/${role}/${next}`)
    },
  }

  function openSection(next) {
    setSection(next)
    setMobileSidebar(false)
    navigate(`${rolePath}/${role}/${next}`)
  }

  const content = role === 'ADMIN'
    ? <AdminContent section={activeMenu} data={data} actions={actions} />
    : role === 'DONOR'
      ? <DonorContent section={activeMenu} data={data} actions={appActions} onDonate={() => setShowDonationForm(true)} />
      : role === 'VOLUNTEER'
        ? <VolunteerContent section={activeMenu} data={data} actions={appActions} />
        : role === 'CENTRE'
          ? <CentreContent section={activeMenu} data={data} actions={actions} />
          : <CentreContent section={activeMenu} data={data} actions={actions} />

  return <div className="dashboard-layout">
    <aside className={`dashboard-sidebar ${mobileSidebar ? 'sidebar-open' : ''}`}>
      <a className="brand dashboard-brand" href="#/" onClick={(event) => { event.preventDefault(); navigate('/') }}><span className="brand-mark"><Snowflake size={20} /></span><span>blanket<span className="brand-run">run</span><small>WARMTH IN MOTION</small></span></a>
      <div className="sidebar-role"><span className={`role-avatar role-${role.toLowerCase()}`}>{role === 'ADMIN' ? <ShieldCheck size={18} /> : role === 'VOLUNTEER' ? <Users size={18} /> : role === 'CENTRE' ? <Building2 size={18} /> : <Heart size={18} />}</span><span><strong>{roleLabel}</strong><small>DEMO PREVIEW</small></span><ChevronDown size={14} /></div>
      <span className="sidebar-label">YOUR SPACE</span>
      <nav className="sidebar-nav" aria-label="Dashboard navigation">{menu.map(([key, label, Icon]) => <button className={activeMenu === key ? 'selected' : ''} key={key} type="button" onClick={() => openSection(key)}><Icon size={17} /><span>{label}</span>{key === 'users' && data.users.filter((user) => user.status === 'PENDING').length > 0 && <i>{data.users.filter((user) => user.status === 'PENDING').length}</i>}{key === 'notifications' && unread > 0 && <i>{unread}</i>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="sidebar-help"><span><Snowflake size={17} /></span><strong>Here for a warmer winter?</strong><small>Every small act matters.</small><button type="button" onClick={() => navigate('/')}>Visit our home <ArrowRight size={13} /></button></div>      <button className="sidebar-logout" type="button" onClick={() => preview ? navigate('/login') : onLogout?.()}><LogOut size={16} /> {preview ? 'Exit preview' : 'Log out'}</button></div>
    </aside>
    {mobileSidebar && <button className="sidebar-backdrop" type="button" aria-label="Close menu" onClick={() => setMobileSidebar(false)} />}
    <main className="dashboard-main">
      <header className="dashboard-topbar"><div className="topbar-title"><button className="sidebar-toggle" type="button" aria-label="Open dashboard menu" onClick={() => setMobileSidebar(true)}><Menu size={19} /></button><span>{roleLabel} dashboard <i> / </i> <strong>{menu.find(([key]) => key === activeMenu)?.[1]}</strong></span></div><div className="topbar-tools"><span className="preview-chip"><i /> DEMO DATA</span><button className="topbar-bell" aria-label={`${unread} unread notifications`} type="button" onClick={() => openSection(menu.some(([key]) => key === 'notifications') ? 'notifications' : role === 'ADMIN' ? 'activity' : 'overview')}><Bell size={18} />{unread > 0 && <i>{unread}</i>}</button><span className="topbar-avatar">{role === 'ADMIN' ? 'B' : role === 'CENTRE' ? 'N' : role === 'VOLUNTEER' ? 'P' : 'A'}</span><span className="topbar-user">{role === 'ADMIN' ? 'Blanket Run team' : role === 'CENTRE' ? 'North Star Hub' : role === 'VOLUNTEER' ? 'Priya Nair' : 'Aarav Mehta'}<small>{roleLabel}</small></span></div></header>
      <div className="dashboard-content"><div className="dashboard-greeting"><div><span className="eyebrow">{new Date().toLocaleDateString('en-IN', { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase()}</span><h1>{section === 'overview' ? greeting(role) : sectionTitles[activeMenu]}</h1>{section === 'overview' && <p>A little warmth goes a long way. Here’s what’s happening today.</p>}</div><div className="demo-banner"><span><ShieldCheck size={15} /></span><div><strong>{preview ? 'Interactive preview' : 'Account verified by API'}</strong><small>{preview ? 'Preview access is not real authorization.' : 'Dashboard records are sample data, not live API records.'}</small></div></div></div>
        {content}
        <footer className="dashboard-footer"><span>Blanket Run · Community warmth, in motion</span><button type="button" onClick={() => { if (window.confirm('Reset all demo changes in this browser?')) appActions.resetDemo() }}><ArrowLeft size={13} /> Reset demo data</button></footer>
      </div>
    </main>
    {showDonationForm && <DonationForm onClose={() => setShowDonationForm(false)} onCreate={appActions.createDonation} />}
  </div>
}
