'use client'

import { FormEvent, useEffect, useState } from 'react'
import styles from './TicketWorkspace.module.css'
export default function TicketPortalSettings() {
  const [configured,setConfigured] = useState<boolean | null>(null)
  const [code,setCode] = useState('')
  const [busy,setBusy] = useState(false)
  const [message,setMessage] = useState('')
  const [error,setError] = useState('')
  const [url,setUrl] = useState('')
  useEffect(()=>{
    setUrl(window.location.origin+'/it-help')
    fetch('/api/it-tickets/settings').then(async res=>{ const data=await res.json(); if(!res.ok) throw new Error(data.error); setConfigured(data.configured) }).catch(err=>setError(err.message))
  },[])
  async function save(e:FormEvent) {
    e.preventDefault()
    if(configured && !confirm('Change the shared access code and sign out all saved ticket portal sessions?')) return
    setBusy(true);setError('');setMessage('')
    try {
      const res=await fetch('/api/it-tickets/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})})
      const data=await res.json();if(!res.ok)throw new Error(data.error)
      setConfigured(true);setCode('');setMessage('Access code saved. All previous portal sessions have been signed out.')
    }catch(err){setError((err as Error).message)}finally{setBusy(false)}
  }
  return <section className={`${styles.surface} border-y border-gray-200 py-6 space-y-4`}>
    <h2 className="font-semibold text-gray-900 text-lg">IT Ticket Portal</h2>
    {configured!==null && <p className="text-sm text-gray-600">{configured?'Shared access code is configured.':'Set a shared access code to open the staff portal.'}</p>}
    {error&&<p role="alert" className="text-red-700">{error}</p>}{message&&<p role="status" className="text-green-700">{message}</p>}
    <form onSubmit={save} className="flex flex-col sm:flex-row sm:items-end gap-3"><label className="flex-1 min-w-0"><span className="label">{configured?'New shared access code':'Shared access code'}</span><input type="password" autoComplete="new-password" className="input min-h-11" required minLength={4} maxLength={128} value={code} onChange={e=>setCode(e.target.value)}/></label><button className="btn-primary min-h-11" disabled={busy || configured===null}>{busy?'Saving...':'Save Access Code'}</button></form>
    <div className="flex flex-col sm:flex-row gap-5 items-start"><img src="/api/it-tickets/qr" alt="Staff IT Help QR code" width={180} height={180} className="bg-white border border-gray-200 rounded-md"/><div className="min-w-0 space-y-3"><a href={url} target="_blank" rel="noreferrer" className="block text-blue-700 underline break-all">{url}</a><a className="btn-secondary min-h-11" href="/api/it-tickets/qr" download="staff-it-help-qr.png">Download QR Code</a></div></div>
  </section>
}
