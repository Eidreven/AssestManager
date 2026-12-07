import { createClient, type Transaction, type InValue } from '@libsql/client'
import { createHash, randomBytes } from 'crypto'
import { cookies } from 'next/headers'
import bcrypt from 'bcryptjs'
import { db } from './db'

const client = () => createClient({ url: process.env.TURSO_DATABASE_URL!, authToken: process.env.TURSO_AUTH_TOKEN })
let ready: Promise<void> | undefined
export async function ticketDb() {
  const c = client()
  if (!ready) ready = c.batch([
    `CREATE TABLE IF NOT EXISTS ticket_settings (id INTEGER PRIMARY KEY CHECK(id=1), code_hash TEXT NOT NULL, version TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ticket_sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, version TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS it_tickets (id INTEGER PRIMARY KEY AUTOINCREMENT, requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL, description TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'medium', status TEXT NOT NULL DEFAULT 'new', assigned_to_id INTEGER REFERENCES users(id) ON DELETE SET NULL, maintenance_job_id INTEGER REFERENCES maintenance_jobs(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), closed_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS ticket_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL REFERENCES it_tickets(id) ON DELETE CASCADE, sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL, sender_name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'message', body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS ticket_login_attempts (key TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 1, window_start TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS ticket_email_routes (token TEXT PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES it_tickets(id) ON DELETE CASCADE, recipient_email TEXT NOT NULL, UNIQUE(ticket_id,recipient_email))`,
    `CREATE TABLE IF NOT EXISTS ticket_inbound_emails (email_id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, ticket_id INTEGER NOT NULL REFERENCES it_tickets(id) ON DELETE CASCADE, notification_json TEXT NOT NULL, notified INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS ticket_email_deliveries (idempotency_key TEXT PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES it_tickets(id) ON DELETE CASCADE, recipient_email TEXT NOT NULL, sent_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE INDEX IF NOT EXISTS idx_ticket_requester ON it_tickets(requester_id)`,
    `CREATE INDEX IF NOT EXISTS idx_ticket_assigned ON it_tickets(assigned_to_id)`,
    `CREATE INDEX IF NOT EXISTS idx_ticket_messages ON ticket_messages(ticket_id, id)`,
  ], 'write').then(() => {}).catch(err => { ready = undefined; throw err })
  await ready
  return c
}

export class TicketError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}
export function requireTicket(condition: unknown, message: string, status = 400): asserts condition {
  if (!condition) throw new TicketError(message, status)
}
export function textInput(value: unknown, label: string, max = 5000) {
  requireTicket(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max, `${label} is required (maximum ${max} characters).`)
  return value.trim()
}
export const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const cookieName = 'mps_ticket_portal'
export async function portalUser() {
  const token = cookies().get(cookieName)?.value
  if (!token) return null
  const c = await ticketDb()
  const r = await c.execute({ sql: `SELECT u.id, u.name, u.email FROM ticket_sessions s JOIN ticket_settings st ON st.id=1 AND st.version=s.version JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`, args: [hash(token)] })
  const user = r.rows[0]
  return user ? { id: Number(user.id), name: String(user.name), email: String(user.email) } : null
}
export async function signInPortal(userId: number, code: string, ip: string) {
  const c = await ticketDb()
  const key = hash(ip)
  await c.execute(`DELETE FROM ticket_login_attempts WHERE window_start < datetime('now', '-15 minutes')`)
  const attempts = await c.execute({ sql: `INSERT INTO ticket_login_attempts(key) VALUES (?) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1 RETURNING attempts`, args: [key] })
  requireTicket(Number(attempts.rows[0].attempts) <= 15, 'Too many attempts. Please try again in 15 minutes.', 429)
  const settings = (await c.execute('SELECT * FROM ticket_settings WHERE id=1')).rows[0]
  requireTicket(settings, 'The IT team needs to set up the portal access code first.', 503)
  requireTicket(await bcrypt.compare(code, String(settings.code_hash)), 'The access code is incorrect.', 401)
  const user = await db.getUserById(userId)
  requireTicket(user, 'Please select your account again.')
  const token = randomBytes(32).toString('hex')
  // INSERT SELECT prevents issuing a session against a code changed during sign-in.
  const result = await c.execute({ sql: `INSERT INTO ticket_sessions(token_hash,user_id,version) SELECT ?,?,version FROM ticket_settings WHERE id=1 AND version=?`, args: [hash(token), userId, String(settings.version)] })
  requireTicket(result.rowsAffected === 1, 'The access code changed. Please enter the new code.', 401)
  await c.execute({ sql: 'DELETE FROM ticket_login_attempts WHERE key=?', args: [key] })
  savePortalCookie(token)
  return { id: user.id, name: user.name, email: user.email }
}
export function savePortalCookie(token: string) {
  // Browsers cap persistent cookies; refresh on visits without expiring server sessions.
  cookies().set(cookieName, token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 60 * 60 * 24 * 400 })
}
export function renewPortalCookie() {
  const token = cookies().get(cookieName)?.value
  if (token) savePortalCookie(token)
}
export async function signOutPortal() {
  const token = cookies().get(cookieName)?.value
  if (token) await (await ticketDb()).execute({ sql: 'DELETE FROM ticket_sessions WHERE token_hash=?', args: [hash(token)] })
  cookies().delete(cookieName)
}
export async function setPortalCode(code: string) {
  requireTicket(code.length >= 4 && code.length <= 128, 'Use an access code between 4 and 128 characters.')
  const codeHash = await bcrypt.hash(code, 12)
  await (await ticketDb()).batch([
    { sql: `INSERT INTO ticket_settings(id,code_hash,version) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET code_hash=excluded.code_hash,version=excluded.version`, args: [codeHash, randomBytes(16).toString('hex')] },
    'DELETE FROM ticket_sessions',
  ], 'write')
}
export async function assignedDevices(user: { name: string; email: string }) {
  const [assets, sets] = await Promise.all([db.getAllAssets(), db.getAllSets()])
  const matches = (value: string | null | undefined) => !!value && [user.name.toLowerCase(), user.email.toLowerCase()].includes(value.trim().toLowerCase())
  const setIds = new Set(sets.filter(s => matches(s.responsible_teacher)).map(s => s.id))
  return assets.filter(a => matches(a.current_allocation?.allocated_to) || (a.set_id && setIds.has(a.set_id)))
    .map(a => ({ id: a.id, asset_tag: a.asset_tag, name: a.name, set_name: a.set_name }))
}
export const ticketSelect = `SELECT t.*, u.name AS requester_name,u.email AS requester_email,a.asset_tag,a.name AS asset_name,assignee.name AS assigned_name,assignee.email AS assigned_email FROM it_tickets t JOIN users u ON u.id=t.requester_id LEFT JOIN assets a ON a.id=t.asset_id LEFT JOIN users assignee ON assignee.id=t.assigned_to_id`
export async function getTicket(id: number) {
  return (await (await ticketDb()).execute({ sql: `${ticketSelect} WHERE t.id=?`, args: [id] })).rows[0]
}
export async function addMessage(tx: Transaction, ticketId: number, userId: number | null, name: string, body: string, kind = 'message') {
  await tx.execute({ sql: 'INSERT INTO ticket_messages(ticket_id,sender_id,sender_name,body,kind) VALUES(?,?,?,?,?)', args: [ticketId,userId,name,body,kind] })
  await tx.execute({ sql: `UPDATE it_tickets SET updated_at=datetime('now') WHERE id=?`, args: [ticketId] })
}
export async function ticketTransaction<T>(fn: (tx: Transaction) => Promise<T>) {
  const tx = await (await ticketDb()).transaction('write')
  try { const result = await fn(tx); await tx.commit(); return result } catch (err) { await tx.rollback(); throw err } finally { tx.close() }
}
export type TicketArgs = InValue[]
