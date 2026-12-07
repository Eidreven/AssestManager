import { NextRequest, NextResponse } from 'next/server'
import { getAuthFromCookies, isAdmin } from './auth'
import { db } from './db'
import { sendTicketNotification } from './email'
import { addMessage, assignedDevices, getTicket, portalUser, renewPortalCookie, requireTicket, setPortalCode, signInPortal, signOutPortal, textInput, ticketDb, TicketError, ticketSelect, ticketTransaction, type TicketArgs } from './tickets'

export async function ticketApi(req: NextRequest, path: string[], portal: boolean) {
  try {
    const method = req.method
    if (method !== 'GET') {
      const origin = req.headers.get('origin')
      requireTicket(!origin || origin === req.nextUrl.origin, 'Request not allowed.', 403)
    }
    const c = await ticketDb()
    if (portal && path[0] === 'accounts' && method === 'GET') {
      const q = (req.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 100)
      if (!q) return NextResponse.json([])
      const prefix = q.replace(/[\\%_]/g, '\\$&') + '%'
      const result = await c.execute({ sql: `SELECT id,name,email FROM users WHERE name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' ORDER BY name LIMIT 12`, args: [prefix,prefix] })
      return NextResponse.json(result.rows)
    }
    if (portal && path[0] === 'login' && method === 'POST') {
      const body = await req.json()
      requireTicket(Number.isSafeInteger(body.user_id) && body.user_id > 0, 'Select your account.')
      const code = textInput(body.code, 'Access code', 128)
      const user = await signInPortal(body.user_id, code, req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown')
      return NextResponse.json({ user })
    }
    if (portal && path[0] === 'logout' && method === 'POST') {
      await signOutPortal()
      return NextResponse.json({ ok: true })
    }
    const auth = portal ? null : getAuthFromCookies()
    const user = portal ? await portalUser() : auth ? await db.getUserById(auth.userId) : null
    requireTicket(user, 'Please sign in to the ticket portal.', 401)
    const admin = !portal && isAdmin(auth)
    const userId = user.id
    if (portal) renewPortalCookie()

    if (!portal && path[0] === 'settings') {
      requireTicket(admin, 'Admin access required.', 403)
      if (method === 'GET') return NextResponse.json({ configured: (await c.execute('SELECT id FROM ticket_settings WHERE id=1')).rows.length > 0 })
      requireTicket(method === 'PUT', 'Method not allowed.', 405)
      const body = await req.json()
      await setPortalCode(textInput(body.code, 'Access code', 128))
      return NextResponse.json({ ok: true })
    }
    if (!portal && path[0] === 'qr' && method === 'GET') {
      requireTicket(admin, 'Admin access required.', 403)
      const QRCode = await import('qrcode')
      const buffer = await QRCode.toBuffer(`${req.nextUrl.origin}/it-help`, { width: 600, margin: 3 })
      return new NextResponse(new Uint8Array(buffer), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } })
    }
    if (path.length === 0 && method === 'GET') {
      const archived = admin && req.nextUrl.searchParams.get('archive') === '1'
      const scope = admin ? '1=1' : portal ? 't.requester_id=?' : '(t.assigned_to_id=? OR t.requester_id=?)'
      const args: TicketArgs = admin ? [] : portal ? [userId] : [userId,userId]
      const visibility = archived ? `t.status='closed' AND t.closed_at <= datetime('now','-30 days')` : `(t.status!='closed' OR t.closed_at IS NULL OR t.closed_at > datetime('now','-30 days'))`
      const tickets = (await c.execute({ sql: `${ticketSelect} WHERE ${scope} AND ${visibility} ORDER BY t.updated_at DESC,t.id DESC`, args })).rows
      const [assets, users] = await Promise.all([assignedDevices(user), admin ? db.getAllUsers() : Promise.resolve([])])
      return NextResponse.json({ user: { id: userId, name: user.name, email: user.email }, admin, tickets, assets, users: users.map(u => ({ id: u.id, name: u.name, email: u.email })) })
    }
    if (path.length === 0 && method === 'POST') {
      const body = await req.json()
      const description = textInput(body.description, 'Please describe the problem')
      requireTicket(['low','medium','urgent'].includes(body.priority), 'Choose an urgency.')
      const assetId = body.asset_id == null ? null : Number(body.asset_id)
      if (assetId !== null) requireTicket((await assignedDevices(user)).some(a => a.id === assetId), 'Choose one of your assigned devices.')
      const id = await ticketTransaction(async tx => {
        const r = await tx.execute({ sql: 'INSERT INTO it_tickets(requester_id,asset_id,description,priority) VALUES(?,?,?,?)', args: [userId,assetId,description,body.priority] })
        const id = Number(r.lastInsertRowid)
        await addMessage(tx,id,userId,user.name,description)
        return id
      })
      const ticket = await getTicket(id)
      const emailSent = await notify(ticket!, 'New IT ticket', description)
      return NextResponse.json({ id, emailSent }, { status: 201 })
    }
    const id = Number(path[0])
    requireTicket(Number.isSafeInteger(id) && id > 0, 'Ticket not found.', 404)
    const ticket = await getTicket(id)
    requireTicket(ticket, 'Ticket not found.', 404)
    const assigned = !portal && Number(ticket.assigned_to_id) === userId
    const owner = Number(ticket.requester_id) === userId
    requireTicket(admin || assigned || owner, 'Ticket not found.', 404)
    if (!admin) requireTicket(ticket.status !== 'closed' || !ticket.closed_at || Date.parse(String(ticket.closed_at).replace(' ', 'T')+'Z') > Date.now()-30*86400000, 'This ticket has been archived.', 404)
    if (method === 'GET' && path.length === 1) {
      const messages = (await c.execute({ sql: 'SELECT * FROM ticket_messages WHERE ticket_id=? ORDER BY id', args: [id] })).rows
      return NextResponse.json({ ticket, messages, canManage: admin || assigned, canAssign: admin })
    }
    requireTicket(method === 'POST' && path.length === 2, 'Method not allowed.', 405)
    const body = await req.json()
    const action = path[1]
    if (action === 'reply') {
      requireTicket(ticket.status !== 'closed', 'This ticket is closed.')
      const message = textInput(body.message, 'Message')
      await ticketTransaction(async tx => {
        const current = (await tx.execute({ sql: 'SELECT status FROM it_tickets WHERE id=?', args: [id] })).rows[0]
        requireTicket(current.status !== 'closed', 'This ticket is closed.')
        await addMessage(tx,id,userId,user.name,message)
      })
      const emailSent = await notify(ticket, `Reply from ${user.name}`,message, portal || (!assigned && !admin))
      return NextResponse.json({ ok: true, emailSent })
    }
    requireTicket(admin || assigned, 'Only the assigned IT person or an admin can manage this ticket.', 403)
    let event = ''
    let maintenanceId: number | null = null
    if (action === 'assign') {
      requireTicket(admin, 'Only admins can assign tickets.', 403)
      requireTicket(ticket.status !== 'closed', 'Reopen this ticket before assigning it.')
      const assignee = await db.getUserById(Number(body.assigned_to_id))
      requireTicket(assignee, 'Select an IT person.')
      event = `Assigned to ${assignee.name}.`
      await ticketTransaction(async tx => {
        await tx.execute({ sql: `UPDATE it_tickets SET assigned_to_id=?,status=CASE WHEN status='new' THEN 'in_progress' ELSE status END WHERE id=?`, args: [assignee.id,id] })
        await addMessage(tx,id,userId,user.name,event,'event')
      })
    } else if (action === 'status') {
      requireTicket(['in_progress','on_hold','closed'].includes(body.status), 'Choose a valid status.')
      const note = textInput(body.note, 'Please add a note')
      event = `${body.status === 'on_hold' ? 'On hold' : body.status === 'closed' ? 'Closed' : 'In progress'}: ${note}`
      await ticketTransaction(async tx => {
        await tx.execute({ sql: `UPDATE it_tickets SET status=?,closed_at=CASE WHEN ?='closed' THEN datetime('now') ELSE NULL END WHERE id=?`, args: [body.status,body.status,id] })
        await addMessage(tx,id,userId,user.name,event,'event')
      })
    } else if (action === 'maintenance') {
      requireTicket(ticket.asset_id && ticket.status !== 'closed', 'An open device ticket is required.')
      maintenanceId = await ticketTransaction(async tx => {
        const current = (await tx.execute({ sql: 'SELECT * FROM it_tickets WHERE id=?', args: [id] })).rows[0]
        requireTicket(current.status !== 'closed', 'This ticket is closed.')
        if (current.maintenance_job_id) return Number(current.maintenance_job_id)
        const existing = (await tx.execute({ sql: `SELECT id FROM maintenance_jobs WHERE asset_id=? AND status!='completed' ORDER BY id DESC LIMIT 1`, args: [current.asset_id] })).rows[0]
        let jobId = existing ? Number(existing.id) : 0
        if (!jobId) {
          const asset = (await tx.execute({ sql: 'SELECT * FROM assets WHERE id=?', args: [current.asset_id] })).rows[0]
          requireTicket(asset, 'Device no longer exists.', 404)
          const allocation = (await tx.execute({ sql: 'SELECT * FROM allocations WHERE asset_id=? AND returned_at IS NULL ORDER BY allocated_at DESC,id DESC LIMIT 1', args: [current.asset_id] })).rows[0] ?? null
          const previous = { status: asset.status, location_id: asset.location_id, set_id: asset.set_id, allocation }
          const result = await tx.execute({ sql: `INSERT INTO maintenance_jobs(asset_id,reported_by_name,reported_by_email,fault_description,priority,approved_by_id,assigned_to_id,latest_note,previous_state_json) VALUES(?,?,?,?,?,?,?,?,?)`, args: [current.asset_id,ticket.requester_name,ticket.requester_email,current.description,current.priority,userId,current.assigned_to_id ?? userId,`Converted from IT ticket #${id}`,JSON.stringify(previous)] })
          jobId = Number(result.lastInsertRowid)
          await tx.execute({ sql: `UPDATE allocations SET returned_at=datetime('now') WHERE asset_id=? AND returned_at IS NULL`, args: [current.asset_id] })
          await tx.execute({ sql: `UPDATE assets SET status='maintenance',set_id=NULL WHERE id=?`, args: [current.asset_id] })
          await tx.execute({ sql: `INSERT INTO asset_logs(asset_id,event_type,actor_name,actor_id,detail) VALUES(?,?,?,?,?)`, args: [current.asset_id,'maintenance_approved',user.name,userId,`Maintenance job #${jobId} from IT ticket #${id}`] })
        }
        await tx.execute({ sql: `UPDATE it_tickets SET maintenance_job_id=?,status='in_progress' WHERE id=?`, args: [jobId,id] })
        await addMessage(tx,id,userId,user.name,`Linked to maintenance job #${jobId}.`,'event')
        return jobId
      })
      event = `Device moved to maintenance job #${maintenanceId}.`
    } else throw new TicketError('Action not found.', 404)
    const updated = await getTicket(id)
    const emailSent = await notify(updated!, 'IT ticket update',event)
    return NextResponse.json({ ok: true, maintenanceId, emailSent })
  } catch (err) {
    if (err instanceof TicketError) return NextResponse.json({ error: err.message }, { status: err.status })
    if (err instanceof SyntaxError) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    console.error('IT ticket error:',err)
    return NextResponse.json({ error: 'Could not complete this action. Please try again.' }, { status: 500 })
  }
}

async function notify(ticket: NonNullable<Awaited<ReturnType<typeof getTicket>>>, event: string, message: string, staffReply = false) {
  try {
    return await sendTicketNotification({ id: Number(ticket.id), requesterName: String(ticket.requester_name), requesterEmail: String(ticket.requester_email), assigneeEmail: ticket.assigned_email ? String(ticket.assigned_email) : undefined, asset: ticket.asset_tag ? `${ticket.asset_tag} - ${ticket.asset_name}` : 'General IT Issue', priority: String(ticket.priority), event, message, staffReply })
  } catch (err) { console.error('Ticket email error:',err); return false }
}
