import { NextRequest } from 'next/server'
import { ticketApi } from '@/lib/ticket-api'
export const dynamic = 'force-dynamic'
function handle(req: NextRequest, { params }: { params: { path?: string[] } }) { return ticketApi(req, params.path ?? [], true) }
export { handle as GET, handle as POST }
