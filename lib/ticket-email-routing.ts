import { randomBytes } from 'crypto'
import emailAddresses from 'email-addresses'
import { ticketDb } from './tickets'

export function mailbox(value: string): string | null {
  const parsed = emailAddresses.parseOneAddress(value)
  return parsed?.type === 'mailbox' ? parsed.address.toLowerCase() : null
}

export function receivingDomain() {
  const domain = (process.env.RESEND_RECEIVING_DOMAIN || 'antsoni.resend.app').trim().toLowerCase()
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(domain) || !domain.includes('.')) throw new Error('Invalid RESEND_RECEIVING_DOMAIN')
  return domain
}

export function ticketEmailRepliesEnabled() {
  return Boolean(process.env.RESEND_WEBHOOK_SECRET && process.env.RESEND_API_KEY)
}

export function adminNotificationEmails() {
  return [process.env.ADMIN_EMAIL ?? 'shamikararavindu@gmail.com', process.env.ADMIN_EMAIL_2 ?? 'ravindu.shamikara@education.nt.gov.au']
    .map(mailbox).filter((email): email is string => Boolean(email))
}

export async function ticketReplyAddress(ticketId: number, recipient: string) {
  const email = mailbox(recipient)
  if (!email) throw new Error('Invalid ticket notification recipient')
  const c = await ticketDb()
  // Reuse the address so notification retries have an identical Resend payload.
  await c.execute({ sql: `INSERT INTO ticket_email_routes(token,ticket_id,recipient_email) VALUES(?,?,?) ON CONFLICT(ticket_id,recipient_email) DO NOTHING`, args: [randomBytes(24).toString('hex'),ticketId,email] })
  const route = (await c.execute({ sql: 'SELECT token FROM ticket_email_routes WHERE ticket_id=? AND recipient_email=?', args: [ticketId,email] })).rows[0]
  return `ticket+${route.token}@${receivingDomain()}`
}
