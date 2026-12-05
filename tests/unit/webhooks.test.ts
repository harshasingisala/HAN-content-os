import assert from 'node:assert/strict'
import { randomBytes,randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { deliverWebhook,safeWebhookTarget,signWebhook,verifyWebhook,verifyWebhookEndpoint } from '../../server/webhooks.ts'

const secret=randomBytes(32),event=randomUUID(),hosts=['flows.example.test']
test('webhook target requires HTTPS and exact allowlisted host',()=>{
  assert.equal(safeWebhookTarget('https://flows.example.test/hook',hosts).hostname,'flows.example.test')
  for(const value of ['http://flows.example.test/hook','https://attacker.test/hook','https://user:pass@flows.example.test/hook',
    'https://flows.example.test/hook?token=secret','https://flows.example.test/hook#fragment'])
    assert.throws(()=>safeWebhookTarget(value,hosts))
})
test('signed webhook validation checks timestamp, event identity, raw body and replay age',()=>{
  const now=Date.now(),timestamp=String(now),body='{"id":"event"}',signature=signWebhook(secret,timestamp,event,body)
  assert.equal(verifyWebhook(secret,timestamp,event,signature,body,now),true)
  assert.equal(verifyWebhook(secret,timestamp,event,signature,body+' ',now),false)
  assert.equal(verifyWebhook(secret,String(now-301000),event,signature,body,now),false)
  const changedSignature=`${signature.slice(0,7)}${signature[7]==='0'?'1':'0'}${signature.slice(8)}`
  assert.equal(verifyWebhook(secret,timestamp,event,changedSignature,body,now),false)
})
test('delivery has stable idempotency and distinguishes accepted, transient and permanent results',async()=>{
  let init:RequestInit|undefined
  const success=await deliverWebhook('https://flows.example.test/hook',hosts,secret,event,{type:'test'},async(_url,request)=>{
    init=request;return new Response(null,{status:204})
  })
  assert.equal(success.status,'succeeded')
  assert.equal((init?.headers as Record<string,string>)['idempotency-key'],event)
  const retry=await deliverWebhook('https://flows.example.test/hook',hosts,secret,event,{},async()=>new Response(null,{status:429,headers:{'retry-after':'3'}}))
  assert.equal(retry.status,'retry');assert.equal(retry.retryAfterSeconds,3)
  const dead=await deliverWebhook('https://flows.example.test/hook',hosts,secret,event,{},async()=>new Response(null,{status:400}))
  assert.equal(dead.status,'dead')
})
test('n8n activation requires a signed challenge echo from the configured endpoint',async()=>{
  const accepted=await verifyWebhookEndpoint('https://flows.example.test/hook',hosts,secret,event,async(_url,init)=>{
    const request=JSON.parse(String(init?.body)) as {challenge:string},requestHeaders=init?.headers as Record<string,string>,eventId=requestHeaders['x-han-event-id']
    const body=JSON.stringify({eventId,challenge:request.challenge}),timestamp=String(Date.now())
    return new Response(body,{status:200,headers:{'x-han-event-id':eventId,'x-han-timestamp':timestamp,
      'x-han-response-signature':signWebhook(secret,timestamp,eventId,body)}})
  })
  assert.equal(accepted,true)
  const denied=await verifyWebhookEndpoint('https://flows.example.test/hook',hosts,secret,event,async()=>new Response('{}',{status:200}))
  assert.equal(denied,false)
})
