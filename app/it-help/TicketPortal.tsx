'use client'

import { useCallback, useEffect, useState } from 'react'
import TicketWorkspace from '@/components/TicketWorkspace'
import PortalSignIn from '@/components/PortalSignIn'

export default function TicketPortal() {
  const [checking,setChecking] = useState(true)
  const [signedIn,setSignedIn] = useState(false)
  const [error,setError] = useState('')
  useEffect(() => {
    fetch('/api/it-portal',{ cache: 'no-store' }).then(async res => {
      if (res.ok) setSignedIn(true)
      else if (res.status !== 401) { const data=await res.json(); setError(data.error || 'Could not load the portal.') }
    }).catch(() => setError('Could not connect. Please refresh and try again.')).finally(() => setChecking(false))
  },[])
  const signOut = useCallback(async () => {
    try {
      const res = await fetch('/api/it-portal/logout',{ method:'POST' })
      if (!res.ok) throw new Error('Could not sign out. Please try again.')
      setSignedIn(false); setError('')
    } catch (err) { setError((err as Error).message) }
  },[])
  return <div className="min-h-screen bg-gray-50">
    <header className="bg-blue-900 text-white px-4 py-5"><div className="max-w-5xl mx-auto"><p className="font-semibold">Macfarlane Primary School</p><p className="text-blue-200 text-sm">Staff IT Support</p></div></header>
    <main className={`mx-auto px-4 sm:px-6 py-6 sm:py-8 ${signedIn?'max-w-5xl':'max-w-lg'}`}>
      {checking ? <p role="status">Opening IT Help...</p> : signedIn ? <><TicketWorkspace portal onSignOut={signOut}/>{error && <p role="alert" className="text-red-700 mt-4">{error}</p>}</> : <div className="space-y-6">
        <h1 className="text-2xl font-bold text-gray-900">IT Help</h1>
        {error && <p role="alert" className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-md">{error}</p>}
        <PortalSignIn onSignedIn={() => { setSignedIn(true); setError('') }}/>
      </div>}
    </main>
  </div>
}
