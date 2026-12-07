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

## Replies By Email (Resend)

The app supports text replies to new IT ticket notification emails. It uses the receiving domain `antsoni.resend.app`, with a different opaque Reply-To address for each ticket participant. Device QR URLs and the original device request/maintenance email workflow are unchanged.

### Activate In Production

1. In Resend, open Webhooks and add `https://YOUR-VERCEL-DOMAIN/api/webhooks/resend` as an endpoint. Subscribe to `email.received`.
2. Copy that webhook's signing secret into Vercel's environment variables as `RESEND_WEBHOOK_SECRET`. The value begins with `whsec_`.
3. Set `RESEND_RECEIVING_DOMAIN=antsoni.resend.app` in Vercel (this is also the app default).
4. Ensure `RESEND_API_KEY` permits fetching received emails as well as sending. A sending-only API key cannot retrieve the reply body; use a Full access key.
5. Redeploy, create a test ticket, and reply to a new notification from that ticket participant's registered email. Confirm the message appears in the ticket and the Resend webhook delivery succeeds.

No MX changes or cron are needed when using the existing Resend-managed receiving domain. The normal From address stays unchanged. Until the signing secret is configured, ticket notifications retain the portal instructions and do not advertise email replies. Older notification emails do not acquire the new Reply-To address retroactively.

### Reply Behaviour

- Signed webhooks are verified against the original request body. The app then retrieves the full email from Resend; webhook metadata is not used as the message body.
- The sender must match the notification recipient and still be the ticket owner, currently assigned IT person, a registered admin, or a configured admin notification email. Forwarding a notification does not give another address permission to post.
- Resend's trusted DMARC verdict must pass, or be gray with an aligned DKIM pass. Messages with missing or failing sender authentication are ignored and logged.
- Standard quoted history and signatures are removed where the parser recognizes them. HTML-only messages are converted to plain text. Attachments are not downloaded or displayed; a notice lists non-inline attachment names in the conversation.
- Auto replies and delivery notices are ignored. Notification emails suppress automatic responses, and the replying sender is excluded from the recipients.
- Email replies reopen tickets closed within the last 30 days. Older archived tickets remain archived. Held tickets stay on hold until IT resumes them.
- Replies are saved transactionally with a durable processing receipt. Replayed provider events and duplicate RFC Message-IDs cannot add a second conversation message. Failed notification sends are retried on webhook replay with stable per-recipient Resend idempotency keys. Successful recipient deliveries are also recorded in Turso, so partial retries skip emails already sent and can make progress through provider rate limits.
- Unexpected processing failures return HTTP 500 for Resend to retry. Intentionally ignored messages return HTTP 200 with a reason, visible in the webhook response/logs. Received emails remain available in the Resend receiving dashboard.

### References

- https://resend.com/docs/dashboard/receiving/introduction
- https://resend.com/docs/api-reference/emails/retrieve-received-email
- https://resend.com/docs/webhooks/verify-webhooks-requests

## Verification

Run `npm run test:tickets` for isolated SQLite integration checks. The checks create temporary data, fake cookies and notification delivery, and do not contact production services. Run `npx tsc --noEmit` and `npm run build` with the deployment's environment configured.
