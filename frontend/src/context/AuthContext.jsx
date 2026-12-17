import { useState } from 'react'
import { AppContext } from './AppContext'
import { initialData } from '../data/seed'
import { loadDemoData, saveDemoData } from '../services/mockStore'

function makeId(prefix) {
  return `${prefix}-${Date.now().toString(36)}`
}

export function AppProvider({ children }) {
  const [data, setData] = useState(loadDemoData)
  const [lastRegistrationId, setLastRegistrationId] = useState('')
  const [authenticatedUser, setAuthenticatedUser] = useState(null)

  function update(mutator) {
    setData((current) => {
      const next = mutator(current)
      saveDemoData(next)
      return next
    })
  }

  const actions = {
    register(form) {
      const registration = {
        ...form,
        id: makeId('u'),
        status: 'PENDING',
        joined: new Date().toISOString().slice(0, 10),
      }
      update((current) => ({
        ...current,
        users: [registration, ...current.users],
        notifications: [{
          id: makeId('n'),
          title: 'Registration submitted',
          detail: `${registration.name} is awaiting admin verification.`,
          time: 'Just now',
          unread: true,
        }, ...current.notifications],
        activity: [{ id: makeId('a'), text: `${registration.name} submitted a registration request`, time: 'Just now' }, ...current.activity],
      }))
      setLastRegistrationId(registration.id)
      return registration
    },
    reviewUser(id, status) {
      const user = data.users.find((item) => item.id === id)
      if (!user) return
      update((current) => ({
        ...current,
        users: current.users.map((item) => item.id === id ? { ...item, status } : item),
        notifications: [{
          id: makeId('n'),
          title: status === 'ACTIVE' ? 'Registration approved' : 'Registration not approved',
          detail: `${user.name}’s request was ${status === 'ACTIVE' ? 'approved' : 'rejected'} in demo mode.`,
          time: 'Just now',
          unread: true,
        }, ...current.notifications],
        activity: [{ id: makeId('a'), text: `${user.name}’s registration was ${status.toLowerCase()}`, time: 'Just now' }, ...current.activity],
      }))
    },
    toggleSuspension(id) {
      update((current) => ({
        ...current,
        users: current.users.map((user) => user.id === id
          ? { ...user, status: user.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED' }
          : user),
      }))
    },
    createDonation(form) {
      const donation = {
        ...form,
        id: `BR-${Math.floor(2050 + Math.random() * 8000)}`,
        donor: 'You',
        donorId: 'demo-donor',
        status: 'PENDING',
        date: new Date().toISOString().slice(0, 10),
      }
      update((current) => ({
        ...current,
        donations: [donation, ...current.donations],
        activity: [{ id: makeId('a'), text: `${donation.quantity} ${donation.category.toLowerCase()} submitted as ${donation.id}`, time: 'Just now' }, ...current.activity],
      }))
      return donation
    },
    setDonationStatus(id, status) {
      const donation = data.donations.find((item) => item.id === id)
      update((current) => ({
        ...current,
        donations: current.donations.map((donation) => donation.id === id ? { ...donation, status } : donation),
        notifications: donation ? [{
          id: makeId('n'),
          title: `Donation ${id} updated`,
          detail: `${donation.category} donation is now ${status.toLowerCase().replaceAll('_', ' ')}.`,
          time: 'Just now',
          unread: true,
        }, ...current.notifications] : current.notifications,
        activity: [{ id: makeId('a'), text: `Donation ${id} updated to ${status.toLowerCase().replaceAll('_', ' ')}`, time: 'Just now' }, ...current.activity],
      }))
    },
    claimTask(id, volunteer = 'You') {
      const task = data.tasks.find((item) => item.id === id)
      if (!task || task.status !== 'OPEN') return false
      update((current) => ({
        ...current,
        tasks: current.tasks.map((item) => item.id === id ? { ...item, status: 'CLAIMED', volunteer } : item),
        notifications: [{
          id: makeId('n'),
          title: 'Task claimed',
          detail: `You’re on your way to ${task.destination}.`,
          time: 'Just now',
          unread: true,
        }, ...current.notifications],
        activity: [{ id: makeId('a'), text: `You claimed task ${id}`, time: 'Just now' }, ...current.activity],
      }))
      return true
    },
    setTaskStatus(id, status) {
      const task = data.tasks.find((item) => item.id === id)
      update((current) => ({
        ...current,
        tasks: current.tasks.map((task) => task.id === id ? { ...task, status } : task),
        requests: status === 'COMPLETED' && task?.requestId
          ? current.requests.map((request) => request.id === task.requestId ? { ...request, status: 'FULFILLED' } : request)
          : current.requests,
        inventory: status === 'COMPLETED' && task?.requestId
          ? current.inventory.map((stock) => {
            const request = current.requests.find((item) => item.id === task.requestId)
            const requestedItem = request?.items.find((item) => item.category === stock.category)
            if (!requestedItem || stock.centre !== 'North Star Collection Hub') return stock
            const delivered = Math.min(request.approvedItems?.[requestedItem.category] ?? requestedItem.quantity, stock.quantity)
            return { ...stock, quantity: stock.quantity - delivered, reserved: Math.max(0, stock.reserved - delivered) }
          })
          : current.inventory,
        notifications: status === 'COMPLETED'
          ? [{
            id: makeId('n'),
            title: task?.requestId ? 'Shelter delivery completed' : 'Task completed',
            detail: task?.requestId ? `Delivery task ${id} is complete and inventory has been updated.` : `Thank you for completing task ${id}.`,
            time: 'Just now',
            unread: true,
          }, ...current.notifications]
          : current.notifications,
        activity: [{ id: makeId('a'), text: `Task ${id} updated to ${status.toLowerCase().replaceAll('_', ' ')}`, time: 'Just now' }, ...current.activity],
      }))
    },
    confirmReceived(id, quantity) {
      const donation = data.donations.find((item) => item.id === id)
      if (!donation || !Number.isInteger(Number(quantity)) || Number(quantity) < 0) return false
      update((current) => {
        const inventory = [...current.inventory]
        const existing = inventory.find((item) => item.centre === donation.centre && item.category === donation.category)
        if (existing) existing.quantity += Number(quantity)
        else inventory.push({ centre: donation.centre, category: donation.category, quantity: Number(quantity), reserved: 0 })
        return {
          ...current,
          inventory,
          donations: current.donations.map((item) => item.id === id ? { ...item, status: 'RECEIVED', receivedQuantity: Number(quantity) } : item),
          notifications: [{
            id: makeId('n'),
            title: `Donation ${id} received`,
            detail: `${quantity} ${donation.category.toLowerCase()} arrived at ${donation.centre}.`,
            time: 'Just now',
            unread: true,
          }, ...current.notifications],
          activity: [{ id: makeId('a'), text: `${quantity} ${donation.category.toLowerCase()} received for ${id}`, time: 'Just now' }, ...current.activity],
        }
      })
      return true
    },
    adjustInventory(centre, category, amount) {
      update((current) => ({
        ...current,
        inventory: current.inventory.map((item) => item.centre === centre && item.category === category
          ? { ...item, quantity: Math.max(item.reserved, item.quantity + amount) }
          : item),
      }))
    },
    reviewRequest(id, status, approvedItems) {
      const request = data.requests.find((item) => item.id === id)
      if (!request) return
      update((current) => ({
        ...current,
        requests: current.requests.map((item) => item.id === id ? { ...item, status, ...(approvedItems ? { approvedItems } : {}) } : item),
        notifications: [{
          id: makeId('n'),
          title: `Request ${id} reviewed`,
          detail: `${request.organisation}’s request is now ${status.toLowerCase().replaceAll('_', ' ')}.`,
          time: 'Just now',
          unread: true,
        }, ...current.notifications],
        activity: [{ id: makeId('a'), text: `Request ${id} marked ${status.toLowerCase().replaceAll('_', ' ')}`, time: 'Just now' }, ...current.activity],
      }))
    },
    reserveRequest(id) {
      const request = data.requests.find((item) => item.id === id)
      if (!request) return
      update((current) => {
        const inventory = current.inventory.map((stock) => {
          const item = request.items.find((requested) => requested.category === stock.category)
          if (item && stock.centre === 'North Star Collection Hub') {
            const requestedQuantity = request.approvedItems?.[item.category] ?? item.quantity
            return { ...stock, reserved: Math.min(stock.quantity, stock.reserved + requestedQuantity) }
          }
          return stock
        })
        return {
          ...current,
          inventory,
          requests: current.requests.map((item) => item.id === id ? { ...item, status: 'ALLOCATED' } : item),
        }
      })
    },
    createDeliveryTask(requestId) {
      const request = data.requests.find((item) => item.id === requestId)
      if (!request) return
      const items = request.items.map((item) => `${request.approvedItems?.[item.category] ?? item.quantity} ${item.category.toLowerCase()}`).join(' · ')
      update((current) => ({
        ...current,
        tasks: [{
          id: `T-${Math.floor(320 + Math.random() * 500)}`,
          requestId,
          type: 'Delivery',
          title: `Delivery for ${request.organisation}`,
          location: 'North Star Collection Hub',
          destination: request.location,
          items,
          date: 'Tomorrow, 10:00 AM',
          status: 'OPEN',
          volunteer: '',
        }, ...current.tasks],
        requests: current.requests.map((item) => item.id === requestId ? { ...item, status: 'OUT_FOR_DELIVERY' } : item),
      }))
    },
    addCentre(form) {
      update((current) => ({
        ...current,
        centres: [{ ...form, id: makeId('c'), active: true }, ...current.centres],
      }))
    },
    toggleCentre(id) {
      update((current) => ({
        ...current,
        centres: current.centres.map((centre) => centre.id === id ? { ...centre, active: !centre.active } : centre),
      }))
    },
    markNotificationsRead() {
      update((current) => ({
        ...current,
        notifications: current.notifications.map((item) => ({ ...item, unread: false })),
      }))
    },
    resetDemo() {
      const fresh = structuredClone(initialData)
      saveDemoData(fresh)
      setData(fresh)
      setLastRegistrationId('')
    },
  }

  const value = { data, actions, lastRegistrationId, authenticatedUser, setAuthenticatedUser }
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}
