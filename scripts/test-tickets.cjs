// Isolated integration checks: real SQLite transactions, fake cookies and email delivery.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { createClient } = require('@libsql/client')
const { NextRequest } = require('next/server')
const root = path.resolve(__dirname, '..')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-tickets-'))
process.env.TURSO_DATABASE_URL = `file:${path.join(temp, 'test.db')}`
const client = createClient({ url: process.env.TURSO_DATABASE_URL })
const jar = new Map()
let auth = null
const emails = []
const all = async sql => (await client.execute(sql)).rows
const db = {
  getUserById: async id => (await client.execute({ sql:'SELECT * FROM users WHERE id=?',args:[id] })).rows[0],
  getAllUsers: async () => all('SELECT id,name,email,role FROM users'),
  getAllSets: async () => all('SELECT * FROM asset_sets'),
  getAllAssets: async () => (await all('SELECT a.*,s.name AS set_name FROM assets a LEFT JOIN asset_sets s ON a.set_id=s.id')).map(a=>({ ...a,current_allocation: a.id===1 ? {allocated_to:'Mary Teacher'} : null })),
}
const originalLoad = Module._load
Module._load = function(name, parent, isMain) {
  if (parent?.filename.startsWith(path.join(root,'lib'))) {
    if (name==='./db') return { db }
    if (name==='./auth') return { getAuthFromCookies:()=>auth,isAdmin:a=>a?.role==='admin'||a?.role==='superadmin' }
    if (name==='./email') return { sendTicketNotification:async p=>{emails.push(p);return true} }
    if (name==='next/headers') return { cookies:()=>({get:key=>jar.has(key)?{value:jar.get(key)}:undefined,set:(key,value)=>jar.set(key,value),delete:key=>jar.delete(key)}) }
  }
  return originalLoad.call(this,name,parent,isMain)
}
const oldTs = require.extensions['.ts']
require.extensions['.ts'] = (module, filename) => {
  if (!filename.startsWith(root)) return oldTs ? oldTs(module,filename) : require.extensions['.js'](module,filename)
  const result=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}})
  module._compile(result.outputText,filename)
}

async function main() {
  // Use the application's actual CREATE TABLE statements, not a parallel test schema.
  const source=ts.createSourceFile('db.ts',fs.readFileSync(path.join(root,'lib/db.ts'),'utf8'),ts.ScriptTarget.Latest,true)
  const tables=[]
  const migrations=[]
  function visit(node) { if(ts.isNoSubstitutionTemplateLiteral(node)) { if(node.text.startsWith('CREATE TABLE IF NOT EXISTS')) tables.push(node.text); if(node.text.startsWith('ALTER TABLE')) migrations.push(node.text) };ts.forEachChild(node,visit) }
  visit(source)
  for(const sql of tables) await client.execute(sql)
  for(const sql of migrations) { try { await client.execute(sql) } catch(err) { if(!String(err).includes('duplicate column')) throw err } }
  await client.execute("INSERT INTO users(id,name,email,password_hash,role) VALUES(1,'Mary Teacher','mary@school.test','unused','teacher'),(2,'IT Admin','admin@school.test','unused','admin'),(3,'IT Person','it@school.test','unused','teacher'),(4,'Other Teacher','other@school.test','unused','teacher')")
  await client.execute("INSERT INTO asset_sets(id,name,responsible_teacher) VALUES(1,'Mary Class Set','Mary Teacher')")
  await client.execute("INSERT INTO assets(id,asset_tag,name,type,status,set_id) VALUES(1,'IPAD-1','iPad','tablet','allocated',NULL),(2,'IPAD-2','Class iPad','tablet','available',1),(3,'OTHER-1','Other device','laptop','available',NULL)")
  await client.execute("INSERT INTO allocations(asset_id,allocated_to,allocated_by_id,purpose,notes) VALUES(1,'Mary Teacher',2,'Teaching','Return to Mary')")
  const {ticketApi}=require('../lib/ticket-api.ts')
  const call=async (portal,method,route='',body) => {
    const url=new URL(`http://localhost/${portal?'api/it-portal':'api/it-tickets'}/${route}`)
    const req=new NextRequest(url,{method,...(body===undefined?{}:{headers:{'content-type':'application/json','origin':'http://localhost'},body:JSON.stringify(body)})})
    const response=await ticketApi(req,url.pathname.split('/').slice(3).filter(Boolean),portal)
    return { status:response.status,data:await response.json() }
  }
  const login=async id=>call(true,'POST','login',{user_id:id,code:'staff-code'})
  auth={userId:2,role:'admin'}
  assert.equal((await call(false,'PUT','settings',{code:'staff-code'})).status,200)
  assert.equal((await call(true,'GET','accounts?q=M')).data[0].email,'mary@school.test')
  assert.equal((await call(true,'POST','login',{user_id:1,code:'wrong'})).status,401)
  assert.equal((await login(1)).status,200)
  for(let i=0;i<16;i++) assert.equal((await login(1)).status,200, 'Successful school logins must not exhaust the failure limit')
  const maryCookie=jar.get('mps_ticket_portal')
  let overview=await call(true,'GET')
  assert.deepEqual(overview.data.assets.map(a=>a.id),[1,2])
  assert.equal((await call(true,'POST','',{asset_id:3,description:'Fault',priority:'medium'})).status,400)
  const created=await call(true,'POST','',{asset_id:1,description:'My iPad will not charge',priority:'urgent'})
  assert.equal(created.status,201)
  const id=created.data.id
  assert.equal(emails.length,1)
  assert.equal((await call(true,'POST',`${id}/status`,{status:'closed',note:'No'})).status,403)
  await login(4)
  assert.equal((await call(true,'GET')).data.tickets.length,0)
  assert.equal((await call(true,'GET',String(id))).status,404)
  jar.set('mps_ticket_portal',maryCookie)
  assert.equal((await call(false,'POST',`${id}/assign`,{assigned_to_id:3})).status,200)
  auth={userId:4,role:'teacher'}
  assert.equal((await call(false,'GET',String(id))).status,404)
  auth={userId:3,role:'teacher'}
  assert.equal((await call(false,'GET',String(id))).data.canManage,true)
  assert.equal((await call(false,'POST',`${id}/reply`,{message:'I will check it today.'})).status,200)
  assert.equal((await call(true,'GET',String(id))).data.messages.at(-1).body,'I will check it today.')
  assert.equal((await call(false,'POST',`${id}/status`,{status:'on_hold',note:''})).status,400)
  assert.equal((await call(false,'POST',`${id}/status`,{status:'on_hold',note:'Waiting for charger'})).status,200)
  assert.equal((await call(false,'POST',`${id}/status`,{status:'in_progress',note:'Charger arrived'})).status,200)
  const converted=await call(false,'POST',`${id}/maintenance`,{})
  assert.equal(converted.status,200)
  const duplicate=await call(false,'POST',`${id}/maintenance`,{})
  assert.equal(duplicate.data.maintenanceId,converted.data.maintenanceId)
  assert.equal((await all('SELECT * FROM maintenance_jobs')).length,1)
  const job=(await all('SELECT * FROM maintenance_jobs'))[0]
  assert.equal(JSON.parse(job.previous_state_json).allocation.allocated_to,'Mary Teacher')
  assert.equal(JSON.parse(job.previous_state_json).status,'allocated')
  assert.equal((await all('SELECT status FROM assets WHERE id=1'))[0].status,'maintenance')
  assert.ok((await all('SELECT returned_at FROM allocations WHERE asset_id=1'))[0].returned_at)
  const general=await call(true,'POST','',{asset_id:null,description:'Email help',priority:'medium'})
  auth={userId:2,role:'admin'}
  assert.equal((await call(false,'POST',`${general.data.id}/maintenance`,{})).status,400)
  const setTicket=await call(true,'POST','',{asset_id:2,description:'Class set iPad issue',priority:'low'})
  await client.execute(`CREATE TRIGGER reject_conversion BEFORE UPDATE OF maintenance_job_id ON it_tickets WHEN NEW.id=${setTicket.data.id} BEGIN SELECT RAISE(ABORT,'test rollback'); END`)
  const originalError=console.error
  let failedConversion
  try { console.error=()=>{}; failedConversion=await call(false,'POST',`${setTicket.data.id}/maintenance`,{}) } finally { console.error=originalError }
  assert.equal(failedConversion.status,500)
  assert.equal((await all('SELECT * FROM maintenance_jobs')).length,1,'Failed conversion must roll back the new job')
  assert.equal((await all('SELECT set_id FROM assets WHERE id=2'))[0].set_id,1,'Failed conversion must preserve the class set')
  await client.execute('DROP TRIGGER reject_conversion')
  assert.equal((await call(false,'POST',`${setTicket.data.id}/maintenance`,{})).status,200)
  const classJob=(await all('SELECT * FROM maintenance_jobs WHERE asset_id=2'))[0]
  assert.equal(JSON.parse(classJob.previous_state_json).set_id,1)
  await call(false,'POST',`${id}/status`,{status:'closed',note:'Resolved'})
  assert.equal((await call(true,'POST',`${id}/reply`,{message:'Late reply'})).status,400)
  await client.execute({sql:"UPDATE it_tickets SET closed_at=datetime('now','-31 days') WHERE id=?",args:[id]})
  assert.equal((await call(true,'GET')).data.tickets.some(t=>t.id===id),false)
  assert.equal((await call(true,'GET',String(id))).status,404)
  assert.equal((await call(false,'GET','?archive=1')).data.tickets[0].id,id)
  // An old open ticket must remain visible.
  await client.execute({sql:"UPDATE it_tickets SET created_at=datetime('now','-60 days') WHERE id=?",args:[general.data.id]})
  assert.ok((await call(true,'GET')).data.tickets.some(t=>t.id===general.data.id))
  await call(false,'PUT','settings',{code:'new-staff-code'})
  assert.equal((await call(true,'GET')).status,401)
  assert.equal((await login(1)).status,401)
  for(let i=0;i<14;i++) assert.equal((await login(1)).status,401)
  assert.equal((await login(1)).status,429)
  console.log('PASS: account search, code authentication, allocations and class sets, ticket creation, ownership, assignment, replies, hold/resume, atomic maintenance conversion, duplicate prevention, archive, and code-change session revocation.')
}
main().catch(err=>{console.error(err);process.exitCode=1}).finally(()=>{client.close();Module._load=originalLoad;fs.rmSync(temp,{recursive:true,force:true})})
