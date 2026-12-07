'use client'

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import styles from './TicketWorkspace.module.css'

interface User { id: number; name: string; email: string }
interface Device { id: number; name: string; asset_tag: string; set_name: string | null }
interface Ticket { id: number; description: string; priority: string; status: string; requester_name: string; requester_id: number; asset_id: number | null; asset_tag: string | null; asset_name: string | null; assigned_name: string | null; assigned_to_id: number | null; maintenance_job_id: number | null; updated_at: string }
interface Message { id: number; sender_id: number | null; sender_name: string; body: string; kind: string; created_at: string }
interface Overview { user: User; admin: boolean; tickets: Ticket[]; assets: Device[]; users: User[] }
interface Detail { ticket: Ticket; messages: Message[]; canManage: boolean; canAssign: boolean }
const labels: Record<string,string> = { new: 'New', in_progress: 'In progress', on_hold: 'On hold', closed: 'Closed', low: 'Low', medium: 'Normal', urgent: 'Urgent' }
const statusColors: Record<string,string> = { new: 'bg-blue-100 text-blue-800', in_progress: 'bg-green-100 text-green-800', on_hold: 'bg-amber-100 text-amber-800', closed: 'bg-gray-100 text-gray-600' }
const date = (value: string) => new Date(value.includes('T') ? value : value.replace(' ','T')+'Z').toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Australia/Darwin' })

export default function TicketWorkspace({ portal = false, onSignOut }: { portal?: boolean; onSignOut?: () => void }) {
  const base = portal ? '/api/it-portal' : '/api/it-tickets'
  const [overview,setOverview] = useState<Overview | null>(null)
  const [detail,setDetail] = useState<Detail | null>(null)
  const [selectedId,setSelectedId] = useState<number | null>(null)
  const selectedRef = useRef<number | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [creating,setCreating] = useState(false)
  const [archive,setArchive] = useState(false)
  const [filter,setFilter] = useState('all')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  const [description,setDescription] = useState('')
  const [assetId,setAssetId] = useState('')
  const [priority,setPriority] = useState('medium')
  const [reply,setReply] = useState('')
  const [note,setNote] = useState('')
  const [status,setStatus] = useState('in_progress')
  const [assignee,setAssignee] = useState('')

  useEffect(() => {
    if ((creating || detail) && window.matchMedia('(max-width: 1279px)').matches) {
      window.scrollTo({ top: 0, behavior: 'instant' })
      headingRef.current?.focus({ preventScroll: true })
    }
  },[creating,detail?.ticket.id])

  const request = useCallback(async (path: string, body?: unknown) => {
    const res = await fetch(base+path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = await res.json()
    if (res.status === 401 && portal) onSignOut?.()
    if (!res.ok) throw new Error(data.error ?? 'Could not complete this action.')
    return data
  },[base,portal,onSignOut])
  const refresh = useCallback(async () => {
    const data = await request(archive ? '?archive=1' : '')
    setOverview(data)
    const id = selectedRef.current
    if (id && data.tickets.some((t: Ticket) => t.id === id)) {
      const next = await request(`/${id}`)
      if (selectedRef.current === id) setDetail(next)
    } else if (id) { selectedRef.current = null; setSelectedId(null); setDetail(null) }
  },[request,archive])
  useEffect(() => {
    refresh().catch(err => setError(err.message))
    const timer = setInterval(() => { if (document.visibilityState === 'visible') refresh().catch(() => {}) },15000)
    return () => clearInterval(timer)
  },[refresh])

  async function open(id: number) {
    selectedRef.current = id; setSelectedId(id); setDetail(null); setCreating(false); setReply(''); setNote(''); setError('')
    try { const data = await request(`/${id}`); if (selectedRef.current === id) { setDetail(data); setAssignee(String(data.ticket.assigned_to_id ?? '')); setStatus(data.ticket.status === 'new' ? 'in_progress' : data.ticket.status) } } catch (err) { setError((err as Error).message) }
  }
  async function act(action: string, body: unknown) {
    if (!selectedId) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request(`/${selectedId}/${action}`,body)
      setReply(''); setNote('')
      await refresh()
      setNotice(result.emailSent === false ? 'Saved. Email notification could not be delivered; the conversation is available here.' : 'Saved.')
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  async function create(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('',{ description, priority, asset_id: assetId ? Number(assetId) : null })
      setDescription(''); setAssetId(''); setPriority('medium'); setCreating(false)
      await refresh(); await open(result.id)
      setNotice(result.emailSent === false ? `Ticket #${result.id} submitted. IT can view it here; email delivery was unavailable.` : `Ticket #${result.id} sent to IT.`)
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  if (!overview) return <div className="py-8" role="status">{error || 'Loading your IT tickets...'}</div>
  const tickets = overview.tickets.filter(t => filter === 'all' || t.status === filter || (filter === 'mine' && t.assigned_to_id === overview.user.id))
  return <div className={`${styles.surface} space-y-5`}>
    <header className="flex flex-wrap justify-between items-start gap-4">
      <div className="min-w-0"><h1 className="text-2xl font-bold text-gray-900">{portal ? 'IT Help' : 'IT Tickets'}</h1><p className="text-gray-600 mt-1 break-words">{overview.user.name}</p>{portal && <p className="text-sm text-gray-500 break-all">{overview.user.email}</p>}</div>
      <div className="grid grid-cols-1 gap-2 w-full sm:w-auto sm:flex sm:flex-wrap">{portal && <button className="btn-secondary min-h-11" onClick={onSignOut}>Sign Out / Change Account</button>}<button className="btn-primary min-h-11 order-first sm:order-none" disabled={busy || creating} onClick={() => { setCreating(true); setSelectedId(null); selectedRef.current=null; setDetail(null); setError(''); setNotice('') }}>New Ticket</button></div>
    </header>
    {error && <p role="alert" className="p-3 bg-red-50 text-red-800 rounded-md border border-red-200">{error}</p>}
    {notice && <p role="status" className="p-3 bg-green-50 text-green-800 rounded-md border border-green-200">{notice}</p>}
    <div className="grid xl:grid-cols-[300px_minmax(0,1fr)] gap-6 items-start">
      <section className={`${selectedId || creating ? 'hidden xl:block' : ''} min-w-0`} aria-label="Ticket list">
        <div className="flex flex-wrap items-center gap-3 pb-3">
          <label className="flex-1 text-sm">Status<select className="input mt-1" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">All tickets</option>{!portal && <option value="mine">Assigned to me</option>}{Object.entries(labels).slice(0,4).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          {overview.admin && <label className="flex gap-2 text-sm items-center min-h-12 px-2 cursor-pointer"><input type="checkbox" checked={archive} onChange={e => { setArchive(e.target.checked); selectedRef.current=null; setSelectedId(null); setDetail(null) }}/>Archive</label>}
        </div>
        <div className="border-y border-gray-200 divide-y divide-gray-200">
          {tickets.length === 0 && <p className="py-6 text-gray-500">No tickets here.</p>}
          {tickets.map(t => <button key={t.id} className={`w-full text-left p-4 hover:bg-blue-50 ${selectedId===t.id?'bg-blue-50 border-l-4 border-blue-700':''}`} onClick={() => open(t.id)}>
            <div className="flex flex-wrap gap-2 items-center"><span className="text-sm font-semibold">#{t.id}</span><span className={`badge ${statusColors[t.status]}`}>{labels[t.status]}</span>{t.priority==='urgent' && <span className="badge bg-red-100 text-red-800">Urgent</span>}</div>
            <p className="mt-2 line-clamp-2 break-words text-gray-900">{t.description}</p><p className="text-xs text-gray-500 mt-2 break-words">{portal ? t.asset_tag || 'General IT Issue' : t.requester_name} · {date(t.updated_at)}</p>
          </button>)}
        </div>
      </section>
      <section className="min-w-0" aria-label="Ticket details">
        {(selectedId || creating) && <button className="btn-secondary mb-4 xl:hidden min-h-11" onClick={() => { selectedRef.current=null; setSelectedId(null); setDetail(null); setCreating(false) }}>Back to Tickets</button>}
        {creating ? <form onSubmit={create} className="space-y-5">
          <h2 ref={headingRef} tabIndex={-1} className="text-xl font-semibold outline-none">New IT Ticket</h2>
          <div><label className="label" htmlFor="ticket-device">What do you need help with?</label><select id="ticket-device" className="input min-h-12 text-base" value={assetId} onChange={e => setAssetId(e.target.value)}><option value="">General IT Issue</option>{overview.assets.map(a => <option key={a.id} value={a.id}>{a.asset_tag} - {a.name}{a.set_name ? ` (${a.set_name})` : ''}</option>)}</select></div>
          <div><label className="label" htmlFor="ticket-description">Tell us what happened</label><textarea id="ticket-description" className="input text-base resize-y" rows={5} required maxLength={5000} value={description} onChange={e => setDescription(e.target.value)} /></div>
          <fieldset><legend className="label">How urgent is it?</legend><div className="grid grid-cols-3 gap-2">{['low','medium','urgent'].map(p => <label key={p} className={`flex items-center justify-center gap-2 min-h-12 p-2 border rounded-md cursor-pointer ${priority===p?'border-blue-700 bg-blue-50 text-blue-900':'border-gray-300'}`}><input type="radio" name="priority" value={p} checked={priority===p} onChange={() => setPriority(p)}/>{labels[p]}</label>)}</div></fieldset>
          <button className="btn-primary min-h-12 w-full sm:w-auto" disabled={busy}>{busy?'Sending...':'Send Ticket'}</button>
        </form> : detail ? <div className="space-y-5">
          <div className="border-b border-gray-200 pb-4 space-y-2"><div className="flex flex-wrap gap-2 items-center"><h2 ref={headingRef} tabIndex={-1} className="text-xl font-semibold outline-none">Ticket #{detail.ticket.id}</h2><span className={`badge ${statusColors[detail.ticket.status]}`}>{labels[detail.ticket.status]}</span><span className="badge bg-gray-100 text-gray-700">{labels[detail.ticket.priority]}</span></div><p className="break-words">{detail.ticket.asset_tag ? `${detail.ticket.asset_tag} - ${detail.ticket.asset_name}` : 'General IT Issue'}</p><p className="text-sm text-gray-500 break-words">{detail.ticket.requester_name} · {detail.ticket.assigned_name ? `Assigned to ${detail.ticket.assigned_name}` : 'Waiting for IT assignment'}</p>{detail.ticket.maintenance_job_id && <p className="text-sm text-blue-700">Maintenance job #{detail.ticket.maintenance_job_id}{!portal && <> · <a className="inline-flex items-center min-h-11 underline" href="/maintenance">Open Maintenance</a></>}</p>}</div>
          {detail.canAssign && <form className="flex flex-col sm:flex-row sm:items-end gap-2" onSubmit={e => { e.preventDefault(); act('assign',{ assigned_to_id: Number(assignee) }) }}><label className="flex-1 min-w-0"><span className="label">Assign to IT person</span><select className="input min-h-11" required value={assignee} onChange={e => setAssignee(e.target.value)}><option value="">Select person</option>{overview.users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label><button className="btn-secondary min-h-11" disabled={busy || detail.ticket.status==='closed'}>Assign</button></form>}
          <div className="space-y-4" aria-label="Conversation" aria-live="polite">{detail.messages.map(m => <article key={m.id} className={m.kind==='event'?'border-l-2 border-amber-400 pl-3 py-2':'border-l-2 border-blue-200 pl-3 py-2'}><p className="text-sm font-semibold break-words">{m.sender_name} <span className="font-normal text-xs text-gray-500">{date(m.created_at)}</span></p><p className="whitespace-pre-wrap break-words mt-1 leading-relaxed">{m.body}</p></article>)}</div>
          {detail.ticket.status !== 'closed' && <form onSubmit={e => { e.preventDefault(); act('reply',{ message: reply }) }} className="space-y-2"><label htmlFor="ticket-reply" className="label">Your reply</label><textarea id="ticket-reply" className="input text-base resize-y" rows={3} required maxLength={5000} value={reply} onChange={e => setReply(e.target.value)}/><button className="btn-primary min-h-11 w-full sm:w-auto" disabled={busy || !reply.trim()}>Send Reply</button></form>}
          {detail.canManage && <div className="border-t border-gray-200 pt-5 space-y-4"><form onSubmit={e => { e.preventDefault(); act('status',{ status, note }) }} className="space-y-3"><label className="block"><span className="label">Ticket status</span><select className="input min-h-11" value={status} onChange={e => setStatus(e.target.value)}><option value="in_progress">In Progress / Resume</option><option value="on_hold">On Hold</option><option value="closed">Closed</option></select></label><label className="block"><span className="label">Status note</span><textarea className="input" rows={2} required maxLength={5000} value={note} onChange={e => setNote(e.target.value)}/></label><button className="btn-secondary min-h-11 w-full sm:w-auto" disabled={busy}>Update Status</button></form>{detail.ticket.asset_id && !detail.ticket.maintenance_job_id && detail.ticket.status!=='closed' && <button className="btn-warning min-h-11 w-full sm:w-auto" disabled={busy} onClick={() => { if (confirm('Move this device into maintenance? Its previous allocation will be saved for its return.')) act('maintenance',{}) }}>Convert to Maintenance</button>}</div>}
        </div> : <p className="py-8 text-gray-500">{selectedId?'Loading conversation...':'Select a ticket or create a new one.'}</p>}
      </section>
    </div>
  </div>
}
