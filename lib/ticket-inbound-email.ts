import { Resend, type GetReceivingEmailResponseSuccess } from 'resend'
import EmailReplyParser from 'email-reply-parser'
import { convert } from 'html-to-text'
import { NextResponse } from 'next/server'
import { addMessage, hash, ticketDb, ticketSelect, ticketTransaction } from './tickets'
import { adminNotificationEmails, mailbox, receivingDomain } from './ticket-email-routing'
import { sendTicketNotification } from './email'

type ReceivedEmail = GetReceivingEmailResponseSuccess & {
  authentication?: { dmarc?: string; dkim?: string; spf?: string } | null
}
type Notification = Parameters<typeof sendTicketNotification>[0]

export function extractEmailReply(email: Pick<ReceivedEmail, 'text' | 'html' | 'attachments'>): string {
  const source = email.text?.trim() ? email.text : convert(email.html ?? '', {
    wordwrap: false,
    selectors: [
      { selector: 'blockquote', format: 'skip' },
      { selector: '.gmail_quote', format: 'skip' },
      { selector: 'img', format: 'skip' },
      { selector: 'a', options: { ignoreHref: true } },
    ],
  })
  const text = new EmailReplyParser().parseReply(source).trim()
  const attachments = email.attachments?.filter(a => a.content_disposition !== 'inline') ?? []
  const files = attachments.length ? `\n\n[Email attachments are not displayed here: ${attachments.map(a => a.filename || 'unnamed file').join(', ')}]` : ''
  return (text + files).trim()
}

export function isAutomaticEmail(email: Pick<ReceivedEmail,'headers'|'from'>) {
  const headers = Object.fromEntries(Object.entries(email.headers ?? {}).map(([key,value]) => [key.toLowerCase(),value.trim().toLowerCase()]))
  return Boolean(
    (headers['auto-submitted'] && headers['auto-submitted'] !== 'no') ||
    /^(bulk|junk|list)$/.test(headers.precedence ?? '') ||
    headers['x-autoreply'] || headers['x-autorespond'] ||
    headers['return-path'] === '<>' ||
    /^(mailer-daemon|postmaster|no-?reply)@/.test(mailbox(email.from) ?? '')
  )
}

function authenticatedSender(email: ReceivedEmail) {
  // Trust Resend's receiving-server verdict, never a sender-supplied header.
  return email.authentication?.dmarc === 'pass' ||
    (email.authentication?.dmarc === 'gray' && email.authentication?.dkim === 'pass')
}

export async function processReceivedTicketEmail(email: ReceivedEmail) {
  if (isAutomaticEmail(email)) return { ignored: 'automatic_email' }
  if (!authenticatedSender(email)) return { ignored: 'unverified_sender' }
  const sender = mailbox(email.from)
  if (!sender) return { ignored: 'invalid_sender' }
  const tokens = new Set<string>()
  for (const recipient of email.to) {
    const address = mailbox(recipient)
    const [local,domain] = address?.split('@') ?? []
    if (domain === receivingDomain() && /^ticket\+[a-f0-9]{48}$/.test(local)) tokens.add(local.slice(7))
  }
  if (tokens.size === 0) return { ignored: 'no_ticket_address' }
  if ((email.text?.length ?? 0) > 1_000_000 || (email.html?.length ?? 0) > 2_000_000) return { ignored: 'message_too_large' }
  const message = extractEmailReply(email)
  if (!message || message.length > 100_000) return { ignored: message ? 'message_too_large' : 'empty_reply' }

  const result = await ticketTransaction(async tx => {
    const routes = []
    for (const token of Array.from(tokens)) {
      const r = (await tx.execute({ sql: 'SELECT ticket_id FROM ticket_email_routes WHERE token=? AND recipient_email=?', args: [token,sender] })).rows[0]
      if (r) routes.push(Number(r.ticket_id))
    }
    const ticketIds = Array.from(new Set(routes))
    if (ticketIds.length !== 1) return { ignored: 'unknown_or_ambiguous_ticket' }
    const ticketId = ticketIds[0]
    const dedupeKey = hash(`${ticketId}\0${sender}\0${email.message_id || email.id}`)
    const existing = (await tx.execute({ sql: 'SELECT * FROM ticket_inbound_emails WHERE email_id=? OR dedupe_key=?', args: [email.id,dedupeKey] })).rows[0]
    if (existing) return { delivery: existing, duplicate: true }
    const ticket = (await tx.execute({ sql: `${ticketSelect} WHERE t.id=?`, args: [ticketId] })).rows[0]
    if (!ticket) return { ignored: 'ticket_not_found' }
    const user = (await tx.execute({ sql: 'SELECT id,name,role FROM users WHERE lower(email)=?', args: [sender] })).rows[0]
    const admin = adminNotificationEmails().includes(sender) || user?.role === 'admin' || user?.role === 'superadmin'
    const owner = user && Number(user.id) === Number(ticket.requester_id)
    const assigned = user && Number(user.id) === Number(ticket.assigned_to_id)
    if (!admin && !owner && !assigned) return { ignored: 'not_a_ticket_participant' }
    if (ticket.status === 'closed' && ticket.closed_at && Date.parse(String(ticket.closed_at).replace(' ','T')+'Z') <= Date.now() - 30*86400000) return { ignored: 'archived_ticket' }
    const senderName = user ? String(user.name) : `IT team (${sender})`
    const senderId = user ? Number(user.id) : null
    const reopened = ticket.status === 'closed'
    if (reopened) {
      await tx.execute({ sql: `UPDATE it_tickets SET status='in_progress',closed_at=NULL WHERE id=?`, args: [ticketId] })
      await addMessage(tx,ticketId,senderId,senderName,'Ticket reopened by email reply.','event')
    }
    await addMessage(tx,ticketId,senderId,senderName,message)
    const notification: Notification = {
      id: ticketId, requesterName: String(ticket.requester_name), requesterEmail: String(ticket.requester_email),
      assigneeEmail: ticket.assigned_email ? String(ticket.assigned_email) : undefined,
      asset: ticket.asset_tag ? `${ticket.asset_tag} - ${ticket.asset_name}` : 'General IT Issue',
      priority: String(ticket.priority), event: `Reply from ${senderName}${reopened ? ' (ticket reopened)' : ''}`,
      message, staffReply: Boolean(owner && !admin && !assigned), excludeEmail: sender,
      notificationId: email.id,
      inReplyTo: email.message_id && /^[^\r\n]{1,998}$/.test(email.message_id) ? email.message_id : undefined,
    }
    await tx.execute({ sql: 'INSERT INTO ticket_inbound_emails(email_id,dedupe_key,ticket_id,notification_json) VALUES(?,?,?,?)', args: [email.id,dedupeKey,ticketId,JSON.stringify(notification)] })
    return { delivery: { email_id: email.id, notified: 0, notification_json: JSON.stringify(notification) }, duplicate: false }
  })
  if ('ignored' in result) return { ignored: result.ignored }
  const delivery = result.delivery
  if (!Number(delivery.notified)) {
    // Durable receipt + Resend idempotency allow retries without duplicating messages or emails.
    const sent = await sendTicketNotification(JSON.parse(String(delivery.notification_json)) as Notification)
    if (!sent) throw new Error('Inbound ticket reply saved; notification delivery needs retry')
    await (await ticketDb()).execute({ sql: 'UPDATE ticket_inbound_emails SET notified=1 WHERE email_id=?', args: [delivery.email_id] })
  }
  return { ok: true, duplicate: result.duplicate }
}

export async function handleResendTicketWebhook(req: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET
  const apiKey = process.env.RESEND_API_KEY
  if (!secret || !apiKey) return NextResponse.json({ error: 'Email reply receiving is not configured.' }, { status: 503 })
  const resend = new Resend(apiKey)
  const payload = await req.text()
  if (payload.length > 128_000) return NextResponse.json({ error: 'Payload too large.' }, { status: 413 })
  let event
  try {
    event = resend.webhooks.verify({ payload, headers: { id: req.headers.get('svix-id') ?? '', timestamp: req.headers.get('svix-timestamp') ?? '', signature: req.headers.get('svix-signature') ?? '' }, webhookSecret: secret })
  } catch {
    return NextResponse.json({ error: 'Invalid webhook signature.' }, { status: 400 })
  }
  if (event.type !== 'email.received') return NextResponse.json({ ignored: 'unrelated_event' })
  try {
    if (!event.data?.email_id || typeof event.data.email_id !== 'string') return NextResponse.json({ ignored: 'missing_email_id' })
    const { data, error } = await resend.emails.receiving.get(event.data.email_id, { html_format: 'cid' })
    if (error || !data) throw new Error(`Could not retrieve incoming email: ${error?.name ?? 'empty response'}`)
    if (data.id !== event.data.email_id) throw new Error('Received email ID mismatch')
    const result = await processReceivedTicketEmail(data as ReceivedEmail)
    if (result.ignored) console.info('Ticket email ignored:', event.data.email_id, result.ignored)
    return NextResponse.json(result)
  } catch (err) {
    console.error('Resend ticket webhook error:',err)
    return NextResponse.json({ error: 'Could not process email reply. Please retry.' }, { status: 500 })
  }
}
