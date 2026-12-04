import { createHmac, randomBytes,randomUUID,timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

const uuid=z.uuid()
const retrySeconds=(value:string|null)=>{
  if(!value)return 30
  const seconds=Number(value)
  if(Number.isFinite(seconds)&&seconds>=0)return Math.min(3600,Math.ceil(seconds))
  const date=Date.parse(value)
  return Number.isFinite(date)?Math.min(3600,Math.max(0,Math.ceil((date-Date.now())/1000))):30
}
export function safeWebhookTarget(value:string,allowedHosts:readonly string[]):URL {
  let url:URL
  try{url=new URL(value)}catch{throw new Error('Webhook URL is invalid')}
  if(url.protocol!=='https:'||url.username||url.password||url.hash||url.search||!allowedHosts.includes(url.hostname.toLowerCase()))
    throw new Error('Webhook URL must use HTTPS and an explicitly allowed host without credentials, query or fragment')
  return url
}
export function signWebhook(secret:Buffer,timestamp:string,eventId:string,body:string):string {
  if(secret.length<32||!/^\d{10,13}$/.test(timestamp)||!uuid.safeParse(eventId).success)throw new Error('Webhook signing input is invalid')
  return 'sha256='+createHmac('sha256',secret).update(timestamp+'.'+eventId+'.'+body,'utf8').digest('hex')
}
export function verifyWebhook(secret:Buffer,timestamp:string,eventId:string,signature:string,body:string,now=Date.now()):boolean {
  if(secret.length<32||!/^\d{10,13}$/.test(timestamp)||!uuid.safeParse(eventId).success||!/^sha256=[a-f0-9]{64}$/.test(signature))return false
  const milliseconds=timestamp.length===10?Number(timestamp)*1000:Number(timestamp)
  if(!Number.isSafeInteger(milliseconds)||Math.abs(now-milliseconds)>300000)return false
  const expected=Buffer.from(signWebhook(secret,timestamp,eventId,body))
  const supplied=Buffer.from(signature)
  return expected.length===supplied.length&&timingSafeEqual(expected,supplied)
}
export async function verifyWebhookEndpoint(urlValue:string,allowedHosts:readonly string[],secret:Buffer,connectionId:string,
  transport:typeof fetch=fetch):Promise<boolean> {
  const url=safeWebhookTarget(urlValue,allowedHosts),challenge=randomBytes(24).toString('base64url'),eventId=randomUUID(),timestamp=String(Date.now())
  const body=JSON.stringify({type:'han.webhook.challenge',connectionId,challenge})
  try {
    const response=await transport(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{'content-type':'application/json','x-han-event-id':eventId,'x-han-timestamp':timestamp,
        'x-han-signature':signWebhook(secret,timestamp,eventId,body),'idempotency-key':eventId},body})
    if(response.status!==200)return false
    const text=await response.text()
    if(text.length>2048)return false
    const responseEvent=response.headers.get('x-han-event-id')??'',responseTime=response.headers.get('x-han-timestamp')??''
    if(responseEvent!==eventId||!verifyWebhook(secret,responseTime,responseEvent,response.headers.get('x-han-response-signature')??'',text))return false
    const data=z.object({eventId:z.string(),challenge:z.string()}).strict().safeParse(JSON.parse(text))
    return data.success&&data.data.eventId===eventId&&data.data.challenge===challenge
  } catch{return false}
}
export type WebhookOutcome={status:'succeeded'|'retry'|'dead';code:string;httpStatus:number|null;retryAfterSeconds?:number}
export async function deliverWebhook(urlValue:string,allowedHosts:readonly string[],secret:Buffer,eventId:string,payload:unknown,
  transport:typeof fetch=fetch):Promise<WebhookOutcome> {
  const url=safeWebhookTarget(urlValue,allowedHosts),body=JSON.stringify(payload),timestamp=String(Date.now())
  const signature=signWebhook(secret,timestamp,eventId,body)
  try {
    const response=await transport(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{'content-type':'application/json','x-han-event-id':eventId,'x-han-timestamp':timestamp,'x-han-signature':signature,
        'idempotency-key':eventId},body})
    if(response.status>=200&&response.status<300)return {status:'succeeded',code:'webhook_delivered',httpStatus:response.status}
    if(response.status===408||response.status===425||response.status===429||response.status>=500)
      return {status:'retry',code:'webhook_retryable_http',httpStatus:response.status,retryAfterSeconds:retrySeconds(response.headers.get('retry-after'))}
    return {status:'dead',code:'webhook_rejected',httpStatus:response.status}
  } catch {
    return {status:'retry',code:'webhook_transport_uncertain',httpStatus:null,retryAfterSeconds:30}
  }
}
