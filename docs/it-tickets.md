# Staff IT Tickets

## Setup

Uses the existing Turso database and Resend configuration. No cron or additional service is required. Ticket tables and indexes are created automatically on first use.

1. Sign in as Admin or SuperAdmin and open Admin Settings.
2. In IT Ticket Portal, save a shared access code (4 to 128 characters).
3. Download the QR code. Its destination is `/it-help` on the current deployment.
4. Staff select an existing account and enter the shared code.

Existing printed device QR codes keep their original `/scan/:id` URLs. The staff option on those pages uses the same account picker, shared access code, and saved portal session. After sign-in, the existing device request form and `/api/requests` workflow continue unchanged, including maintenance approval. Visitor reporting remains available. Signing out of a device QR page ends only the portal session, not the main admin login.

## Sessions

Portal cookies contain random tokens; only token hashes are stored in the database. Portal sessions cannot access the main application's login or admin privileges. Every portal request checks the token against the current code version. Saving a code invalidates all portal sessions, even when the same code is saved again. Staff can sign out or change accounts themselves.

There is no server-side session timeout. Browsers cap persistent cookies, so the cookie is renewed on each portal visit for the maximum supported duration of 400 days. Clearing browser data, private browsing, or extended inactivity can still require sign-in again.

The account picker intentionally shows registered names and emails publicly. A shared code permits selecting any listed staff account, as requested. Login failure limits are stored in the database, not process memory.

## Workflow

Staff devices include direct allocations matched to account name/email and devices in class sets for which the account is the responsible teacher. Tickets can instead be for a general IT issue. Replies refresh automatically while the portal is open. Admins assign tickets; the assigned person and admins can reply, hold, resume, close, reopen, and convert device tickets into maintenance jobs. Notifications use the existing admin email addresses plus the requester and assignee as appropriate. Email failure does not discard a saved ticket or reply.

Maintenance conversion is transactional and reuses any existing open maintenance job. For a new job, it saves the previous asset state and allocation in the existing maintenance snapshot format, ends the allocation, and moves the asset into maintenance. The existing maintenance completion flow can restore the original allocation. Ticket and maintenance statuses remain separate; IT closes the conversation after resolution.

Closed tickets leave the normal list after 30 days from closure. Admins can access them through Archive. Open and held tickets remain visible. Nothing is automatically deleted.

## Verification

Run `npm run test:tickets` for isolated SQLite integration checks. The checks create temporary data, fake cookies and notification delivery, and do not contact production services. Run `npx tsc --noEmit` and `npm run build` with the deployment's environment configured.
