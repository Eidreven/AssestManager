import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('ticket email replies use verified, participant-scoped, retry-safe delivery', async t => {
  const temp = mkdtempSync(join(tmpdir(),'mps-inbound-email-'))
  process.env.TURSO_DATABASE_URL = `file:${join(temp,'test.db')}`
  delete process.env.SKIP_DB_SCHEMA_INIT
  process.env.RESEND_API_KEY = 're_local_test_only'
  process.env.RESEND_RECEIVING_DOMAIN = 'antsoni.resend.app'
  process.env.ADMIN_EMAIL = 'admin@school.test'
  process.env.ADMIN_EMAIL_2 = ''
  const signingKey = randomBytes(32)
  process.env.RESEND_WEBHOOK_SECRET = `whsec_${signingKey.toString('base64')}`
  const { db } = await import('../lib/db')
  await db.getAllAssets()
  const { ticketDb } = await import('../lib/tickets')
  const c = await ticketDb()
  await c.execute(`INSERT INTO users(id,name,email,password_hash,role) VALUES(1,'Mary Teacher','mary@school.test','unused','teacher'),(2,'IT Admin','admin@school.test','unused','admin'),(3,'Assigned IT','it@school.test','unused','teacher'),(4,'Other Staff','other@school.test','unused','teacher')`)
  await c.execute(`INSERT INTO it_tickets(id,requester_id,description,priority,assigned_to_id) VALUES(1,1,'Projector problem','medium',3),(2,1,'Other problem','low',3)`)
  const { sendTicketNotification } = await import('../lib/email')
  const { ticketReplyAddress } = await import('../lib/ticket-email-routing')
  const { handleResendTicketWebhook, extractEmailReply } = await import('../lib/ticket-inbound-email')
  const received = new Map<string, Record<string,unknown>>()
  const sends: { to: string[]; reply_to?: string; headers?: Record<string,string>; html: string }[] = []
  const delivered = new Map<string,string>()
  let failNextSend = false
  const originalFetch = globalThis.fetch
  let retrievals = 0
  globalThis.fetch = async (input, init) => {
    const req = new Request(input,init)
    const url = new URL(req.url)
    assert.equal(url.hostname,'api.resend.com','Tests must never contact external services')
    if (req.method === 'GET') {
      retrievals++
      const email = received.get(decodeURIComponent(url.pathname.split('/').pop()!))
      return email ? Response.json(email) : Response.json({ name:'not_found',message:'Not found' },{status:404})
    }
    assert.equal(req.method,'POST')
    assert.equal(url.pathname,'/emails')
    const body = await req.text()
    sends.push(JSON.parse(body))
    if (failNextSend) { failNextSend=false; return Response.json({ name:'rate_limit_exceeded',message:'Retry' },{status:429}) }
    const key = req.headers.get('idempotency-key')
    if (key) {
      if (delivered.has(key)) assert.equal(delivered.get(key),body,'A retry must preserve the exact outbound message')
      delivered.set(key,body)
    }
    return Response.json({id:'outbound-test-id'})
  }
  t.after(() => { globalThis.fetch=originalFetch; c.close(); rmSync(temp,{recursive:true,force:true}) })
  const notification = { id:1,requesterName:'Mary Teacher',requesterEmail:'mary@school.test',assigneeEmail:'it@school.test',asset:'General IT Issue',priority:'medium',event:'IT ticket update',message:'Please try the spare cable.' }
  assert.equal(await sendTicketNotification(notification),true)
  const teacherSend = sends.find(s=>s.to.includes('mary@school.test'))!
  assert.match(teacherSend.reply_to!,/^ticket\+[a-f0-9]{48}@antsoni\.resend\.app$/)
  assert.ok(teacherSend.html.includes('Reply to this email'))
  assert.equal(new Set(sends.map(s=>s.reply_to)).size,3,'Each recipient needs a separate reply address')
  const route = teacherSend.reply_to!
  let sequence = 0
  function makeEmail(overrides: Record<string,unknown> = {}) {
    const id = `email-${++sequence}`
    const email = { id,object:'email',from:'Mary Teacher <mary@school.test>',to:[route],subject:'Re: IT ticket',text:'It works now, thank you!\n\nOn Monday, IT Admin wrote:\n> Please try the spare cable.',html:null,headers:{'auto-submitted':'no'},attachments:[],message_id:`<${id}@school.test>`,authentication:{dmarc:'pass',dkim:'pass',spf:'pass'},...overrides }
    received.set(id,email)
    return email
  }
  async function webhook(email: ReturnType<typeof makeEmail>, options: { signature?: string; timestamp?: string; eventId?: string } = {}) {
    const payload=JSON.stringify({type:'email.received',created_at:new Date().toISOString(),data:{email_id:email.id,text:'Do not trust a body in webhook metadata'}})
    const eventId=options.eventId ?? `evt-${email.id}`
    const timestamp=options.timestamp ?? String(Math.floor(Date.now()/1000))
    const signature=options.signature ?? `v1,${createHmac('sha256',signingKey).update(`${eventId}.${timestamp}.${payload}`).digest('base64')}`
    const res=await handleResendTicketWebhook(new Request('http://localhost/api/webhooks/resend',{method:'POST',headers:{'svix-id':eventId,'svix-timestamp':timestamp,'svix-signature':signature},body:payload}))
    return {status:res.status,body:await res.json()}
  }
  const messages=async()=> (await c.execute('SELECT * FROM ticket_messages ORDER BY id')).rows

  await t.test('rejects invalid and expired signatures before reading email',async()=>{
    const email=makeEmail()
    const before=retrievals
    assert.equal((await webhook(email,{signature:'v1,invalid'})).status,400)
    assert.equal((await webhook(email,{timestamp:'1'})).status,400)
    assert.equal(retrievals,before)
  })
  await t.test('keeps normal notifications working until receiving is configured',async()=>{
    const secret=process.env.RESEND_WEBHOOK_SECRET
    delete process.env.RESEND_WEBHOOK_SECRET
    try {
      const before=sends.length
      assert.equal(await sendTicketNotification(notification),true)
      assert.equal(sends[before].reply_to,undefined)
      assert.ok(!sends[before].html.includes('Reply to this email'))
      assert.equal((await webhook(makeEmail())).status,503)
    } finally { process.env.RESEND_WEBHOOK_SECRET=secret }
  })
  await t.test('retrieves the full email, strips quotes, and notifies IT without echoing the teacher',async()=>{
    const email=makeEmail()
    const before=sends.length
    assert.equal((await webhook(email)).status,200)
    const rows=await messages()
    assert.equal(rows.length,1)
    assert.equal(rows[0].body,'It works now, thank you!')
    assert.equal(rows[0].sender_id,1)
    assert.ok(sends.length>before)
    assert.equal(sends.slice(before).some(s=>s.to.includes('mary@school.test')),false)
    assert.equal((await webhook(email)).body.duplicate,true)
    const anotherDelivery=makeEmail({message_id:email.message_id})
    assert.equal((await webhook(anotherDelivery)).body.duplicate,true)
    assert.equal((await messages()).length,1)
  })
  await t.test('ignores auto replies, spoofed senders, unknown tokens, and forwarded addresses',async()=>{
    const cases=[
      {headers:{'Auto-Submitted':'auto-replied'}},
      {headers:{Precedence:'bulk'}},
      {authentication:{dmarc:'fail',dkim:'fail',spf:'fail'}},
      {authentication:null},
      {from:'Other Staff <other@school.test>'},
      {to:[`ticket+${'a'.repeat(48)}@antsoni.resend.app`]},
      {to:[route.replace('antsoni.resend.app','unrelated.test')]},
    ]
    const before=(await messages()).length
    for(const item of cases)assert.ok((await webhook(makeEmail(item))).body.ignored)
    const outsiderRoute=await ticketReplyAddress(1,'other@school.test')
    assert.equal((await webhook(makeEmail({from:'other@school.test',to:[outsiderRoute]}))).body.ignored,'not_a_ticket_participant')
    assert.equal((await messages()).length,before)
  })
  await t.test('only the currently assigned IT person can use their reply address',async()=>{
    const itRoute=await ticketReplyAddress(1,'it@school.test')
    const email=makeEmail({from:'Assigned IT <it@school.test>',to:[itRoute],text:'I have checked the projector.'})
    assert.equal((await webhook(email)).body.ok,true)
    assert.equal((await messages()).at(-1)!.sender_id,3)
    await c.execute('UPDATE it_tickets SET assigned_to_id=2 WHERE id=1')
    assert.equal((await webhook(makeEmail({from:'it@school.test',to:[itRoute]}))).body.ignored,'not_a_ticket_participant')
    await c.execute('UPDATE it_tickets SET assigned_to_id=3 WHERE id=1')
  })
  await t.test('reopens recent closed tickets but leaves archived tickets alone',async()=>{
    await c.execute("UPDATE it_tickets SET status='closed',closed_at=datetime('now') WHERE id=1")
    assert.equal((await webhook(makeEmail({text:'The problem came back.'}))).body.ok,true)
    const ticket=(await c.execute('SELECT status,closed_at FROM it_tickets WHERE id=1')).rows[0]
    assert.equal(ticket.status,'in_progress');assert.equal(ticket.closed_at,null)
    await c.execute("UPDATE it_tickets SET status='closed',closed_at=datetime('now','-31 days') WHERE id=1")
    assert.equal((await webhook(makeEmail())).body.ignored,'archived_ticket')
    await c.execute("UPDATE it_tickets SET status='in_progress',closed_at=NULL WHERE id=1")
  })
  await t.test('retries failed notifications without duplicating the saved reply',async()=>{
    const email=makeEmail({text:'Please check again tomorrow.'})
    const count=(await messages()).length
    failNextSend=true
    const oldError=console.error
    try { console.error=()=>{};assert.equal((await webhook(email)).status,500) } finally { console.error=oldError }
    assert.equal((await messages()).length,count+1)
    const beforeRetry=sends.length
    assert.equal((await webhook(email)).body.duplicate,true)
    assert.equal(sends.length-beforeRetry,1,'Retry must skip recipients whose notification already succeeded')
    assert.equal((await messages()).length,count+1)
    assert.equal((await c.execute({sql:'SELECT notified FROM ticket_inbound_emails WHERE email_id=?',args:[email.id]})).rows[0].notified,1)
  })
  await t.test('handles HTML-only replies and attachment notices without rendering untrusted HTML',async()=>{
    assert.equal(extractEmailReply({text:null,html:'<div>Thank you &amp; goodbye.</div><blockquote>Old quoted text</blockquote>',attachments:[]}), 'Thank you & goodbye.')
    const email=makeEmail({text:null,html:'<p>The screen is still blank.</p><blockquote>Old message</blockquote>',attachments:[{id:'file-1',filename:'screen.png',content_disposition:'attachment',content_type:'image/png',content_id:null,size:5}]})
    assert.equal((await webhook(email)).body.ok,true)
    const body=String((await messages()).at(-1)!.body)
    assert.ok(body.includes('The screen is still blank.'))
    assert.ok(body.includes('screen.png'))
    assert.ok(!body.includes('Old message'))
  })
  await t.test('ignores empty replies and routes using the address rather than the subject',async()=>{
    const before=(await messages()).length
    assert.equal((await webhook(makeEmail({text:'',html:null}))).body.ignored,'empty_reply')
    assert.equal((await messages()).length,before)
    assert.equal((await webhook(makeEmail({subject:'Re: [IT #2] a different ticket',text:'Still belongs to ticket one.'}))).body.ok,true)
    assert.equal((await messages()).at(-1)!.ticket_id,1)
  })
})
