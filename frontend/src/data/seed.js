export const initialData = {
  users: [
    { id: 'u-1', name: 'Aarav Mehta', email: 'aarav@example.org', phone: '+91 98765 43210', role: 'DONOR', organisation: '', address: 'Indiranagar, Bengaluru', status: 'ACTIVE', joined: '2026-11-18' },
    { id: 'u-2', name: 'Priya Nair', email: 'priya@example.org', phone: '+91 98765 10832', role: 'VOLUNTEER', organisation: '', address: 'Koramangala, Bengaluru', status: 'ACTIVE', joined: '2026-11-20' },
    { id: 'u-3', name: 'Rahul Kapoor', email: 'rahul@warmhomes.org', phone: '+91 98100 11223', role: 'CENTRE', organisation: 'Warm Homes Collection Hub', address: 'Jayanagar, Bengaluru', status: 'PENDING', joined: '2026-12-15' },
    { id: 'u-4', name: 'Ananya Das', email: 'ananya@carecollective.org', phone: '+91 98991 22771', role: 'CENTRE', organisation: 'Care Collective', address: 'Malleshwaram, Bengaluru', status: 'PENDING', joined: '2026-12-16' },
    { id: 'u-5', name: 'Kabir Singh', email: 'kabir@example.org', phone: '+91 98710 03144', role: 'VOLUNTEER', organisation: '', address: 'Whitefield, Bengaluru', status: 'ACTIVE', joined: '2026-11-25' },
  ],
  donations: [
    { id: 'BR-2048', donorId: 'u-1', donor: 'Aarav Mehta', category: 'Blankets', quantity: 12, condition: 'Gently used', address: '14, 12th Main, Indiranagar', status: 'PICKUP_ASSIGNED', date: '2026-12-16', centre: 'North Star Collection Hub', image: '' },
    { id: 'BR-2047', donorId: 'u-1', donor: 'Aarav Mehta', category: 'Jackets', quantity: 8, condition: 'New', address: '14, 12th Main, Indiranagar', status: 'RECEIVED', date: '2026-12-12', centre: 'North Star Collection Hub', image: '' },
    { id: 'BR-2046', donorId: 'u-3', donor: 'Maya Sharma', category: 'Sweaters', quantity: 15, condition: 'Gently used', address: '7, 4th Cross, HSR Layout', status: 'PENDING', date: '2026-12-17', centre: 'Care Collective', image: '' },
    { id: 'BR-2045', donorId: 'u-2', donor: 'Ishaan Roy', category: 'Blankets', quantity: 6, condition: 'New', address: '22, Lake Road, Ulsoor', status: 'APPROVED', date: '2026-12-14', centre: 'North Star Collection Hub', image: '' },
  ],
  tasks: [
    { id: 'T-318', type: 'Pickup', title: 'Blanket donation pickup', location: 'Indiranagar, Bengaluru', destination: 'North Star Collection Hub', items: '12 blankets', date: 'Today, 2:30 PM', status: 'OPEN', volunteer: '' },
    { id: 'T-317', type: 'Delivery', title: 'Warmth for 24 families', location: 'North Star Collection Hub', destination: 'Hope Shelter, Shivajinagar', items: '18 blankets · 6 jackets', date: 'Today, 4:00 PM', status: 'CLAIMED', volunteer: 'Priya Nair' },
    { id: 'T-314', type: 'Pickup', title: 'Sweater collection route', location: 'Jayanagar, Bengaluru', destination: 'Care Collective', items: '7 sweaters', date: 'Today, 5:15 PM', status: 'CLAIMED', volunteer: 'Maya Iyer' },
    { id: 'T-316', type: 'Pickup', title: 'Winter wear collection', location: 'Whitefield, Bengaluru', destination: 'Care Collective', items: '10 sweaters', date: 'Tomorrow, 10:00 AM', status: 'OPEN', volunteer: '' },
    { id: 'T-315', type: 'Delivery', title: 'Weekend community drop', location: 'Care Collective', destination: 'Sunrise Children’s Home', items: '14 jackets', date: 'Dec 15, 11:00 AM', status: 'COMPLETED', volunteer: 'Kabir Singh' },
  ],
  centres: [
    { id: 'c-1', name: 'North Star Collection Hub', address: '18, 100 Feet Road, Indiranagar', manager: 'Neha Kulkarni', active: true },
    { id: 'c-2', name: 'Care Collective', address: '4, Sampige Road, Malleshwaram', manager: 'Ananya Das', active: true },
    { id: 'c-3', name: 'Warm Hands Depot', address: '22, ITPL Main Road, Whitefield', manager: 'Dev Menon', active: false },
  ],
  inventory: [
    { centre: 'North Star Collection Hub', category: 'Blankets', quantity: 86, reserved: 18 },
    { centre: 'North Star Collection Hub', category: 'Jackets', quantity: 54, reserved: 6 },
    { centre: 'North Star Collection Hub', category: 'Sweaters', quantity: 39, reserved: 0 },
    { centre: 'Care Collective', category: 'Blankets', quantity: 42, reserved: 12 },
    { centre: 'Care Collective', category: 'Jackets', quantity: 31, reserved: 8 },
    { centre: 'Care Collective', category: 'Sweaters', quantity: 28, reserved: 0 },
  ],
  requests: [
    { id: 'SR-091', organisation: 'Hope Shelter', contact: 'Rahul Kapoor', location: 'Shivajinagar, Bengaluru', items: [{ category: 'Blankets', quantity: 24 }, { category: 'Jackets', quantity: 12 }], status: 'UNDER_REVIEW', date: '2026-12-16' },
    { id: 'SR-090', organisation: 'Sunrise Children’s Home', contact: 'Leena Thomas', location: 'Basavanagudi, Bengaluru', items: [{ category: 'Sweaters', quantity: 18 }], status: 'APPROVED', date: '2026-12-13' },
    { id: 'SR-089', organisation: 'Night Reach Bengaluru', contact: 'Arjun Rao', location: 'Majestic, Bengaluru', items: [{ category: 'Blankets', quantity: 20 }], status: 'FULFILLED', date: '2026-12-10' },
  ],
  notifications: [
    { id: 'n-1', title: 'A new volunteer is ready to help', detail: 'Priya Nair joined your volunteer network.', time: '10 min ago', unread: true },
    { id: 'n-2', title: 'A donation is ready for pickup', detail: '12 blankets from Indiranagar need a volunteer.', time: '1 hour ago', unread: true },
    { id: 'n-3', title: 'A shelter request needs review', detail: 'Hope Shelter requested blankets and jackets.', time: 'Yesterday', unread: false },
  ],
  activity: [
    { id: 'a-1', text: 'Priya Nair claimed delivery task T-317', time: '12 min ago' },
    { id: 'a-2', text: 'Donation BR-2048 was approved for pickup', time: '1 hour ago' },
    { id: 'a-3', text: 'Hope Shelter submitted request SR-091', time: 'Yesterday' },
  ],
}

export const roleNames = {
  ADMIN: 'Administrator',
  DONOR: 'Donor',
  VOLUNTEER: 'Volunteer',
  CENTRE: 'Collection centre',
}
