import { Resend } from 'resend'
import { adminNotificationEmails, mailbox, ticketEmailRepliesEnabled, ticketReplyAddress } from './ticket-email-routing'
import { hash, ticketDb } from './tickets'

const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'shamikararavindu@gmail.com'
const ADMIN_EMAIL_2 = process.env.ADMIN_EMAIL_2 ?? 'ravindu.shamikara@education.nt.gov.au'
const ADMIN_EMAILS = [ADMIN_EMAIL, ADMIN_EMAIL_2].filter(Boolean)
const FROM = `MPS Asset Register <${process.env.FROM_EMAIL ?? 'macfarlane@clenturait.com.au'}>`
const SCHOOL = 'Macfarlane Primary School'

function baseTemplate(title: string, body: string) {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px;">
    <tr><td align="center">
      <table width="100%" style="max-width:560px;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08);">
        <tr><td style="background:#1e3a8a;padding:24px 32px;">
          <p style="margin:0;color:#93c5fd;font-size:11px;font-weight:600;letter-spacing:2px;text-transform:uppercase;">${SCHOOL}</p>
          <h1 style="margin:4px 0 0;color:#fff;font-size:20px;font-weight:700;">${title}</h1>
        </td></tr>
        <tr><td style="padding:28px 32px;">${body}</td></tr>
        <tr><td style="padding:16px 32px;background:#f9fafb;border-top:1px solid #e5e7eb;">
          <p style="margin:0;color:#9ca3af;font-size:12px;">MPS School Asset Register · ${SCHOOL}</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`
}

function row(label: string, value: string | null | undefined) {
  if (!value) return ''
  return `<tr>
    <td style="padding:6px 0;color:#6b7280;font-size:13px;width:140px;vertical-align:top;">${label}</td>
    <td style="padding:6px 0;color:#111827;font-size:13px;font-weight:500;">${value}</td>
  </tr>`
}

const TYPE_LABELS: Record<string, string> = {
  issue: '🔧 Issue / Problem',
  borrow: '✋ Borrow Request',
  relocate: '🚚 Relocation Request',
}

const PRIORITY_LABELS: Record<string, string> = {
  low: '🟢 Low',
  medium: '🟡 Medium',
  high: '🟠 High',
  urgent: '🔴 Urgent',
}

async function sendMail(to: string | string[], subject: string, html: string) {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    console.warn('Email not configured — set RESEND_API_KEY in environment variables')
    return
  }
  const resend = new Resend(apiKey)
  const recipients = Array.isArray(to) ? to : [to]
  await Promise.all(recipients.map(addr =>
    resend.emails.send({ from: FROM, to: addr, subject, html })
  ))
}

// ── 0. Password reset ─────────────────────────────────────────────────────────

export async function sendPasswordResetEmail(params: {
  toEmail: string
  toName: string
  code: string
}) {
  const { toEmail, toName, code } = params
  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">Hi ${toName},</p>
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">
      We received a request to reset your password for the MPS School Asset Register.
      Use the code below to reset your password.
    </p>
    <div style="background:#f3f4f6;border:2px dashed #d1d5db;border-radius:12px;padding:20px 32px;text-align:center;margin-bottom:20px;">
      <p style="margin:0 0 4px;color:#6b7280;font-size:12px;text-transform:uppercase;letter-spacing:1px;">Your reset code</p>
      <p style="margin:0;color:#1e3a8a;font-size:36px;font-weight:800;letter-spacing:8px;font-family:monospace;">${code}</p>
    </div>
    <p style="margin:0 0 8px;color:#374151;font-size:14px;">
      Go to the MPS School Asset Register forgot password page and enter this code when prompted.
    </p>
    <p style="margin:0;color:#6b7280;font-size:13px;">
      This code expires in <strong>1 hour</strong>. If you did not request this, you can safely ignore this email.
    </p>
  `
  await sendMail(toEmail, 'Your MPS School Asset Register password reset code', baseTemplate('Password Reset Code', body))
}

// ── 1. Notify admin of new request ────────────────────────────────────────────

export async function sendNewRequestNotification(params: {
  requestId: number
  assetTag: string
  assetName: string
  requestType: string
  priority: string
  requesterName: string
  requesterEmail?: string | null
  requesterPhone?: string | null
  reason?: string | null
}) {
  const { requestId, assetTag, assetName, requestType, priority, requesterName, requesterEmail, requesterPhone, reason } = params
  const body = `
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">A new request has been submitted and needs your attention.</p>
    <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
      <tr><td style="background:#f9fafb;padding:12px 16px;border-bottom:1px solid #e5e7eb;">
        <span style="font-weight:700;color:#1e3a8a;font-family:monospace;font-size:14px;">${assetTag}</span>
        <span style="color:#6b7280;font-size:14px;margin-left:8px;">— ${assetName}</span>
      </td></tr>
      <tr><td style="padding:16px;">
        <table cellpadding="0" cellspacing="0" width="100%">
          ${row('Request Type', TYPE_LABELS[requestType] ?? requestType)}
          ${row('Priority', PRIORITY_LABELS[priority] ?? priority)}
          ${row('Submitted By', requesterName)}
          ${row('Email', requesterEmail)}
          ${row('Phone', requesterPhone)}
          ${reason ? row('Description', reason) : ''}
        </table>
      </td></tr>
    </table>
    <p style="margin:0;color:#6b7280;font-size:13px;">Please log in to the MPS School Asset Register to review and action this request (Request #${requestId}).</p>
  `
  await sendMail(
    ADMIN_EMAILS,
    `[${PRIORITY_LABELS[priority] ?? priority}] New ${requestType} request — ${assetTag}`,
    baseTemplate('New Request Submitted', body)
  )
}

// ── 2. Confirm receipt to requester ───────────────────────────────────────────

export async function sendRequestConfirmation(params: {
  requesterName: string
  requesterEmail: string
  assetTag: string
  assetName: string
  requestType: string
}) {
  const { requesterName, requesterEmail, assetTag, assetName, requestType } = params
  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">Hi ${requesterName},</p>
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">Your request has been received. The IT team will review it shortly.</p>
    <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
      <tr><td style="padding:16px;">
        <table cellpadding="0" cellspacing="0" width="100%">
          ${row('Device', `${assetTag} — ${assetName}`)}
          ${row('Request Type', TYPE_LABELS[requestType] ?? requestType)}
          ${row('Status', '⏳ Pending review')}
        </table>
      </td></tr>
    </table>
    <p style="margin:0;color:#6b7280;font-size:13px;">You will receive another email once your request has been reviewed.</p>
  `
  await sendMail(requesterEmail, `Request received — ${assetTag}`, baseTemplate('Request Received', body))
}

// ── 3. Notify admin of new allocation ─────────────────────────────────────────

export async function sendAllocationNotification(params: {
  assetTag: string
  assetName: string
  assetType: string
  allocatedTo: string
  allocatedToRole: string | null
  locationName?: string | null
  purpose?: string | null
  isTemporary: boolean
  expectedReturn?: string | null
  allocatedByName: string
  notes?: string | null
}) {
  const { assetTag, assetName, assetType, allocatedTo, allocatedToRole, locationName, purpose, isTemporary, expectedReturn, allocatedByName, notes } = params
  const body = `
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">A device has been allocated by <strong>${allocatedByName}</strong>.</p>
    <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
      <tr><td style="background:#f9fafb;padding:12px 16px;border-bottom:1px solid #e5e7eb;">
        <span style="font-weight:700;color:#1e3a8a;font-family:monospace;font-size:14px;">${assetTag}</span>
        <span style="color:#6b7280;font-size:14px;margin-left:8px;">— ${assetName} (${assetType})</span>
      </td></tr>
      <tr><td style="padding:16px;">
        <table cellpadding="0" cellspacing="0" width="100%">
          ${row('Allocated To', allocatedTo)}
          ${row('Role', allocatedToRole)}
          ${row('Location', locationName)}
          ${row('Purpose', purpose)}
          ${row('Type', isTemporary ? '⏳ Temporary' : '📌 Permanent')}
          ${expectedReturn ? row('Expected Return', expectedReturn) : ''}
          ${notes ? row('Notes', notes) : ''}
        </table>
      </td></tr>
    </table>
    <p style="margin:0;color:#6b7280;font-size:13px;">Log in to the MPS School Asset Register to view the full asset list.</p>
  `
  await sendMail(ADMIN_EMAILS, `Device allocated — ${assetTag} → ${allocatedTo}`, baseTemplate('Device Allocated', body))
}

// ── 3b. Notify teacher when a device is allocated to them ─────────────────────

export async function sendDeviceAllocatedToTeacher(params: {
  teacherEmail: string
  teacherName: string
  assetTag: string
  assetName: string
  assetType: string
  locationName?: string | null
  purpose?: string | null
  isTemporary: boolean
  expectedReturn?: string | null
  allocatedByName: string
  notes?: string | null
}) {
  const { teacherEmail, teacherName, assetTag, assetName, assetType, locationName, purpose, isTemporary, expectedReturn, allocatedByName, notes } = params
  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">Hi ${teacherName},</p>
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">
      The following device has been allocated to you by <strong>${allocatedByName}</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
      <tr><td style="background:#f9fafb;padding:12px 16px;border-bottom:1px solid #e5e7eb;">
        <span style="font-weight:700;color:#1e3a8a;font-family:monospace;font-size:14px;">${assetTag}</span>
        <span style="color:#6b7280;font-size:14px;margin-left:8px;">— ${assetName} (${assetType})</span>
      </td></tr>
      <tr><td style="padding:16px;">
        <table cellpadding="0" cellspacing="0" width="100%">
          ${row('Location', locationName)}
          ${row('Purpose', purpose)}
          ${row('Type', isTemporary ? '⏳ Temporary loan' : '📌 Permanent allocation')}
          ${expectedReturn ? row('Expected Return', expectedReturn) : ''}
          ${notes ? row('Notes', notes) : ''}
        </table>
      </td></tr>
    </table>
    <p style="margin:0;color:#6b7280;font-size:13px;">Please contact the IT team if you have any questions.</p>
  `
  await sendMail(teacherEmail, `Device allocated to you — ${assetTag} ${assetName}`, baseTemplate('Device Allocated to You', body))
}

// ── 3c. Notify teacher when a class set is allocated to them ──────────────────

export async function sendSetAllocatedToTeacher(params: {
  teacherEmail: string
  teacherName: string
  setName: string
  devices: { assetTag: string; name: string; type: string }[]
  locationName?: string | null
  allocatedByName: string
  notes?: string | null
}) {
  const { teacherEmail, teacherName, setName, devices, locationName, allocatedByName, notes } = params
  const deviceRows = devices.map(d =>
    `<tr>
      <td style="padding:5px 8px;font-family:monospace;color:#1e3a8a;font-size:13px;font-weight:600;">${d.assetTag}</td>
      <td style="padding:5px 8px;color:#111827;font-size:13px;">${d.name}</td>
      <td style="padding:5px 8px;color:#6b7280;font-size:13px;">${d.type}</td>
    </tr>`
  ).join('')
  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">Hi ${teacherName},</p>
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">
      The following class set (${devices.length} device${devices.length !== 1 ? 's' : ''}) has been allocated to you by <strong>${allocatedByName}</strong>.
    </p>
    <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
      <tr><td style="background:#f9fafb;padding:12px 16px;border-bottom:1px solid #e5e7eb;">
        <span style="font-weight:700;color:#1e3a8a;font-size:15px;">📦 ${setName}</span>
        ${locationName ? `<span style="color:#6b7280;font-size:13px;margin-left:8px;">— ${locationName}</span>` : ''}
      </td></tr>
      <tr><td style="padding:0;">
        <table cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;">
          <tr style="background:#f9fafb;border-bottom:1px solid #e5e7eb;">
            <th style="padding:7px 8px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:.5px;">Tag</th>
            <th style="padding:7px 8px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:.5px;">Device</th>
            <th style="padding:7px 8px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:.5px;">Type</th>
          </tr>
          ${deviceRows}
        </table>
      </td></tr>
      ${notes ? `<tr><td style="padding:12px 16px;border-top:1px solid #e5e7eb;font-size:13px;color:#374151;"><strong>Notes:</strong> ${notes}</td></tr>` : ''}
    </table>
    <p style="margin:0;color:#6b7280;font-size:13px;">Please contact the IT team if you have any questions.</p>
  `
  await sendMail(teacherEmail, `Class set allocated to you — ${setName} (${devices.length} devices)`, baseTemplate('Class Set Allocated to You', body))
}

// ── 4. Notify admin when device is returned ───────────────────────────────────

export async function sendReturnNotification(params: {
  assetTag: string
  assetName: string
  returnedFrom: string
  returnedByName: string
}) {
  const { assetTag, assetName, returnedFrom, returnedByName } = params
  const body = `
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">A device has been marked as returned by <strong>${returnedByName}</strong>.</p>
    <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
      <tr><td style="padding:16px;">
        <table cellpadding="0" cellspacing="0" width="100%">
          ${row('Device', `${assetTag} — ${assetName}`)}
          ${row('Returned From', returnedFrom)}
          ${row('Status', '✅ Now Available')}
        </table>
      </td></tr>
    </table>
    <p style="margin:0;color:#6b7280;font-size:13px;">Log in to the MPS School Asset Register to view the full asset list.</p>
  `
  await sendMail(ADMIN_EMAILS, `Device returned — ${assetTag} now available`, baseTemplate('Device Returned', body))
}

// ── 5. Request status update to requester ─────────────────────────────────────

export async function sendRequestStatusUpdate(params: {
  requesterName: string
  requesterEmail: string
  assetTag: string
  assetName: string
  requestType: string
  status: string
  handlerNotes?: string | null
  maintenanceApplied?: boolean
}) {
  const { requesterName, requesterEmail, assetTag, assetName, requestType, status, handlerNotes, maintenanceApplied } = params
  const approved = status === 'approved' || status === 'completed'
  const statusLabel = status === 'approved' ? '✅ Approved' : status === 'completed' ? '✅ Completed' : '❌ Rejected'

  let message = approved
    ? 'Good news — your request has been approved.'
    : 'Your request has been reviewed and unfortunately cannot be fulfilled at this time.'

  if (maintenanceApplied) {
    message = 'Your issue report has been reviewed and approved. The device has been placed into <strong>maintenance</strong> and the IT team will work on resolving the issue.'
  }

  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">Hi ${requesterName},</p>
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">${message}</p>
    <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
      <tr><td style="padding:16px;">
        <table cellpadding="0" cellspacing="0" width="100%">
          ${row('Device', `${assetTag} — ${assetName}`)}
          ${row('Request Type', TYPE_LABELS[requestType] ?? requestType)}
          ${row('Status', statusLabel)}
          ${maintenanceApplied ? row('Device Status', '🔧 In Maintenance') : ''}
          ${handlerNotes ? row('Notes from IT', handlerNotes) : ''}
        </table>
      </td></tr>
    </table>
    <p style="margin:0;color:#6b7280;font-size:13px;">If you have any questions, please contact the IT team directly.</p>
  `
  const subject = maintenanceApplied
    ? `Your device is now in maintenance — ${assetTag}`
    : `Your request has been ${status} — ${assetTag}`
  await sendMail(requesterEmail, subject, baseTemplate(maintenanceApplied ? 'Device In Maintenance' : `Request ${approved ? 'Approved' : 'Rejected'}`, body))
}

// ── 6. Maintenance workflow updates ─────────────────────────────────────────

export async function sendMaintenanceStatusUpdate(params: {
  toEmail: string
  toName: string
  assetTag: string
  assetName: string
  status: string
  note?: string | null
  assignedToName?: string | null
}) {
  const { toEmail, toName, assetTag, assetName, status, note, assignedToName } = params
  const labels: Record<string, string> = {
    approved: 'Approved for maintenance',
    in_progress: 'Maintenance started',
    on_hold: 'Maintenance on hold',
    completed: 'Maintenance completed',
  }
  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">Hi ${toName},</p>
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">The maintenance status for this device has been updated.</p>
    <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
      <tr><td style="padding:16px;">
        <table cellpadding="0" cellspacing="0" width="100%">
          ${row('Device', `${assetTag} — ${assetName}`)}
          ${row('Status', labels[status] ?? status)}
          ${row('Assigned To', assignedToName)}
          ${note ? row('IT Note', note) : ''}
        </table>
      </td></tr>
    </table>
    <p style="margin:0;color:#6b7280;font-size:13px;">You can check the latest status in the MPS School Asset Register.</p>
  `
  await sendMail(toEmail, `${labels[status] ?? 'Maintenance update'} — ${assetTag}`, baseTemplate(labels[status] ?? 'Maintenance Update', body))
}

export async function sendMaintenanceAssignedNotification(params: {
  assigneeEmail: string
  assigneeName: string
  assetTag: string
  assetName: string
  priority: string
  faultDescription?: string | null
  requesterName?: string | null
}) {
  const { assigneeEmail, assigneeName, assetTag, assetName, priority, faultDescription, requesterName } = params
  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">Hi ${assigneeName},</p>
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">A device maintenance job has been assigned to you.</p>
    <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
      <tr><td style="padding:16px;">
        <table cellpadding="0" cellspacing="0" width="100%">
          ${row('Device', `${assetTag} — ${assetName}`)}
          ${row('Priority', PRIORITY_LABELS[priority] ?? priority)}
          ${row('Reported By', requesterName)}
          ${faultDescription ? row('Fault', faultDescription) : ''}
        </table>
      </td></tr>
    </table>
    <p style="margin:0;color:#6b7280;font-size:13px;">Please log in to the MPS School Asset Register and open Maintenance to start work.</p>
  `
  await sendMail(assigneeEmail, `Maintenance assigned — ${assetTag}`, baseTemplate('Maintenance Assigned', body))
}

// ── 7. Admin temporary password reset ───────────────────────────────────────

export async function sendTemporaryPasswordEmail(params: {
  toEmail: string
  toName: string
  temporaryPassword: string
  resetByName: string
}) {
  const { toEmail, toName, temporaryPassword, resetByName } = params
  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">Hi ${toName},</p>
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">
      ${resetByName} has reset your MPS School Asset Register password. Use the details below to sign in.
    </p>
    <table cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
      <tr><td style="padding:16px;">
        <table cellpadding="0" cellspacing="0" width="100%">
          ${row('Name', toName)}
          ${row('Sign-in Email', toEmail)}
          ${row('Temporary Password', temporaryPassword)}
          ${row('Next Step', 'Sign in with this email and temporary password. You will be asked to choose your own password.')}
        </table>
      </td></tr>
    </table>
    <p style="margin:0 0 8px;color:#374151;font-size:14px;">Please type your email address exactly as shown above when signing in.</p>
    <p style="margin:0;color:#6b7280;font-size:13px;">You can skip the password change prompt for now, but it will keep appearing when you sign in until you choose your own password.</p>
  `
  await sendMail(toEmail, 'Your MPS School Asset Register password was reset', baseTemplate('Temporary Password', body))
}

type HandoverEmailItem = {
  assetTag: string
  assetName: string
  assetType?: string | null
  setName?: string | null
  status?: string | null
  notes?: string | null
}

function handoverRows(items: HandoverEmailItem[]) {
  return items.map(item => `
    <tr>
      <td style="padding:7px 8px;font-family:monospace;color:#1e3a8a;font-size:13px;font-weight:600;">${item.assetTag}</td>
      <td style="padding:7px 8px;color:#111827;font-size:13px;">${item.assetName}</td>
      <td style="padding:7px 8px;color:#6b7280;font-size:13px;">${item.assetType ?? ''}</td>
      <td style="padding:7px 8px;color:#6b7280;font-size:13px;">${item.setName ?? ''}</td>
      ${item.status ? `<td style="padding:7px 8px;color:#111827;font-size:13px;font-weight:600;">${item.status}</td>` : ''}
    </tr>
  `).join('')
}

function handoverTable(items: HandoverEmailItem[], includeStatus = false) {
  return `
    <table cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
      <tr style="background:#f9fafb;border-bottom:1px solid #e5e7eb;">
        <th style="padding:7px 8px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">Tag</th>
        <th style="padding:7px 8px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">Device</th>
        <th style="padding:7px 8px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">Type</th>
        <th style="padding:7px 8px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">Set</th>
        ${includeStatus ? `<th style="padding:7px 8px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">Status</th>` : ''}
      </tr>
      ${handoverRows(items)}
    </table>
  `
}

export async function sendHandoverRequestEmail(params: {
  toEmail: string
  holderName: string
  sessionTitle: string
  items: HandoverEmailItem[]
}) {
  const { toEmail, holderName, sessionTitle, items } = params
  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">Hi ${holderName},</p>
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">
      Please hand over the following device${items.length === 1 ? '' : 's'} for <strong>${sessionTitle}</strong>.
    </p>
    ${handoverTable(items)}
    <p style="margin:0;color:#6b7280;font-size:13px;">If anything is missing or already returned, please contact the IT team.</p>
  `
  await sendMail(toEmail, `Device handover request — ${sessionTitle}`, baseTemplate('Device Handover Request', body))
}

export async function sendHandoverAdminSummary(params: {
  sessionTitle: string
  holderName?: string
  items: HandoverEmailItem[]
  subjectPrefix: string
}) {
  const { sessionTitle, holderName, items, subjectPrefix } = params
  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">${subjectPrefix} for <strong>${sessionTitle}</strong>.</p>
    ${holderName ? `<p style="margin:0 0 16px;color:#374151;font-size:14px;">Holder: <strong>${holderName}</strong></p>` : ''}
    ${handoverTable(items, Boolean(items[0]?.status))}
  `
  await sendMail(ADMIN_EMAILS, `${subjectPrefix} — ${sessionTitle}`, baseTemplate(subjectPrefix, body))
}

export async function sendHandoverMissingReminder(params: {
  toEmail: string
  holderName: string
  sessionTitle: string
  items: HandoverEmailItem[]
}) {
  const { toEmail, holderName, sessionTitle, items } = params
  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">Hi ${holderName},</p>
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">
      The following device${items.length === 1 ? ' is' : 's are'} still marked as missing or not collected for <strong>${sessionTitle}</strong>.
    </p>
    ${handoverTable(items, true)}
    <p style="margin:0;color:#6b7280;font-size:13px;">Please hand over these devices or contact the IT team.</p>
  `
  await sendMail(toEmail, `Missing handover items — ${sessionTitle}`, baseTemplate('Missing Handover Items', body))
}

export async function sendHandoverCollectedReceipt(params: {
  toEmail: string
  holderName: string
  sessionTitle: string
  items: HandoverEmailItem[]
}) {
  const { toEmail, holderName, sessionTitle, items } = params
  const body = `
    <p style="margin:0 0 16px;color:#374151;font-size:15px;">Hi ${holderName},</p>
    <p style="margin:0 0 20px;color:#374151;font-size:15px;">
      The following device${items.length === 1 ? ' has' : 's have'} been marked as collected for <strong>${sessionTitle}</strong>.
    </p>
    ${handoverTable(items, true)}
    <p style="margin:0;color:#6b7280;font-size:13px;">Please contact the IT team if anything in this list looks incorrect.</p>
  `
  await sendMail(toEmail, `Devices collected — ${sessionTitle}`, baseTemplate('Devices Collected', body))
}

export async function sendTicketNotification(params: {
  id: number; requesterName: string; requesterEmail: string; assigneeEmail?: string
  asset: string; priority: string; event: string; message: string; staffReply?: boolean
  excludeEmail?: string; notificationId?: string; inReplyTo?: string
}): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) return false
  const resend = new Resend(apiKey)
  const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!))
  const p = params
  const repliesEnabled = ticketEmailRepliesEnabled()
  const footer = repliesEnabled ? 'Reply to this email to add a message to this ticket. You can also use the IT Help portal.' : 'Open IT Tickets in MPS School Asset Register, or use the IT Help QR link to view the conversation.'
  const body = `<table width="100%">${row('Ticket', `#${p.id}`)}${row('Staff member', escape(p.requesterName))}${row('Email', escape(p.requesterEmail))}${row('Device', escape(p.asset))}${row('Urgency', escape(p.priority === 'medium' ? 'Normal' : p.priority))}</table><p style="white-space:pre-wrap;font-size:16px;color:#111827;">${escape(p.message)}</p><p style="color:#6b7280;">${footer}</p>`
  const recipients = new Set([...adminNotificationEmails(), ...(p.assigneeEmail ? [p.assigneeEmail] : []), ...(!p.staffReply ? [p.requesterEmail] : [])].map(mailbox).filter((email): email is string => Boolean(email) && email !== p.excludeEmail?.toLowerCase()))
  const results = await Promise.all(Array.from(recipients).map(async to => {
    const idempotencyKey = p.notificationId ? `ticket-${p.notificationId}-${hash(to).slice(0,24)}` : undefined
    const deliveryDb = idempotencyKey ? await ticketDb() : null
    if (deliveryDb && idempotencyKey) {
      const sent = await deliveryDb.execute({ sql: 'SELECT idempotency_key FROM ticket_email_deliveries WHERE idempotency_key=?', args: [idempotencyKey] })
      if (sent.rows.length) return { error: null }
    }
    const replyTo = repliesEnabled ? await ticketReplyAddress(p.id,to) : undefined
    const result = await resend.emails.send({ from: FROM, to, replyTo, subject: `[IT #${p.id}] ${p.event}`, html: baseTemplate(escape(p.event),body), headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All', ...(p.inReplyTo ? { 'In-Reply-To': p.inReplyTo, References: p.inReplyTo } : {}) } }, idempotencyKey ? { idempotencyKey } : undefined)
    if (!result.error && deliveryDb && idempotencyKey) await deliveryDb.execute({ sql: 'INSERT OR IGNORE INTO ticket_email_deliveries(idempotency_key,ticket_id,recipient_email) VALUES(?,?,?)', args: [idempotencyKey,p.id,to] })
    return result
  }))
  for (const result of results) if (result.error) console.error('Ticket notification delivery error:', result.error)
  return results.every(result => !result.error)
}
