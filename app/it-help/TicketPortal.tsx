'use client'

import { FormEvent, useCallback, useEffect, useState } from 'react'
import TicketWorkspace from '@/components/TicketWorkspace'
interface Account { id: number; name: string; email: string }

export default function TicketPortal() {
  const [checking,setChecking] = useState(true)
  const [signedIn,setSignedIn] = useState(false)
  const [query,setQuery] = useState('')
  const [accounts,setAccounts] = useState<Account[]>([])
  const [selected,setSelected] = useState<Account | null>(null)
  const [code,setCode] = useState('')
  const [busy,setBusy] = useState(false)
  const [searching,setSearching] = useState(false)
  const [error,setError] = useState('')
  useEffect(() => {
    fetch('/api/it-portal',{ cache: 'no-store' }).then(async res => {
      if (res.ok) setSignedIn(true)
      else if (res.status !== 401) { const data=await res.json(); setError(data.error || 'Could not load the portal.') }
    }).catch(() => setError('Could not connect. Please refresh and try again.')).finally(() => setChecking(false))
  },[])
  useEffect(() => {
    if (selected || !query.trim()) { setAccounts([]); return }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setSearching(true)
      try {
        const res = await fetch(`/api/it-portal/accounts?q=${encodeURIComponent(query.trim())}`,{ signal: controller.signal })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error)
        setAccounts(data)
      } catch (err) { if (!controller.signal.aborted) setError((err as Error).message || 'Could not find accounts.') }
      finally { if (!controller.signal.aborted) setSearching(false) }
    },250)
    return () => { clearTimeout(timer); controller.abort() }
  },[query,selected])
  const signOut = useCallback(async () => {
    try {
      const res = await fetch('/api/it-portal/logout',{ method:'POST' })
      if (!res.ok) throw new Error('Could not sign out. Please try again.')
      setSignedIn(false); setSelected(null); setQuery(''); setCode(''); setError('')
    } catch (err) { setError((err as Error).message) }
  },[])
  async function login(e: FormEvent) {
    e.preventDefault(); if (!selected) return
    setBusy(true); setError('')
    try {
      const res = await fetch('/api/it-portal/login',{ method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ user_id:selected.id,code }) })
      const data=await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not sign in.')
      setSignedIn(true); setCode('')
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  return <div className="min-h-screen bg-gray-50">
    <header className="bg-blue-900 text-white px-4 py-5"><div className="max-w-5xl mx-auto"><p className="font-semibold">Macfarlane Primary School</p><p className="text-blue-200 text-sm">Staff IT Support</p></div></header>
    <main className={`mx-auto px-4 sm:px-6 py-6 sm:py-8 ${signedIn?'max-w-5xl':'max-w-lg'}`}>
      {checking ? <p role="status">Opening IT Help...</p> : signedIn ? <><TicketWorkspace portal onSignOut={signOut}/>{error && <p role="alert" className="text-red-700 mt-4">{error}</p>}</> : <div className="space-y-6">
        <h1 className="text-2xl font-bold text-gray-900">IT Help</h1>
        {error && <p role="alert" className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-md">{error}</p>}
        {!selected ? <section className="space-y-3"><label htmlFor="account-search" className="block text-lg font-semibold">Your name</label><input id="account-search" className="input text-lg min-h-14" autoComplete="name" placeholder="Start typing your name" value={query} onChange={e=>{ setQuery(e.target.value); setError(''); setSearching(false) }}/>
          {searching && <p role="status" className="text-gray-500">Finding accounts...</p>}
          <ul className="divide-y divide-gray-200 border-b border-gray-200">{accounts.map(account=><li key={account.id}><button className="w-full text-left py-4 px-2 hover:bg-blue-50 rounded-md min-h-14" onClick={()=>{ setSelected(account); setError('') }}><span className="block text-lg font-semibold break-words">{account.name}</span><span className="block text-gray-600 break-all">{account.email}</span></button></li>)}</ul>
          {query.trim() && !searching && accounts.length===0 && <p className="text-gray-500">No matching accounts. Try your first name or email.</p>}
        </section> : <form onSubmit={login} className="space-y-5">
          <div className="border-l-4 border-blue-600 pl-4"><p className="text-lg font-semibold break-words">{selected.name}</p><p className="text-gray-600 break-all">{selected.email}</p><button type="button" className="text-blue-700 underline py-2 min-h-12" onClick={()=>{setSelected(null);setCode('');setError('')}}>Choose another account</button></div>
          <div><label className="block text-lg font-semibold mb-2" htmlFor="portal-code">Staff access code</label><input id="portal-code" type="password" className="input text-lg min-h-14" autoComplete="current-password" required maxLength={128} value={code} onChange={e=>setCode(e.target.value)}/></div>
          <button className="btn-primary w-full min-h-14 text-lg" disabled={busy}>{busy?'Opening...':'Continue'}</button>
        </form>}
      </div>}
    </main>
  </div>
}
