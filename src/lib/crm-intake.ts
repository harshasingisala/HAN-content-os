function toHex(bytes:Uint8Array){return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('')}
function base64Url(bytes:Uint8Array){let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);return btoa(binary).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')}
function fromBase64Url(value:string){const binary=atob(value.replaceAll('-','+').replaceAll('_','/')+'=');return Uint8Array.from(binary,char=>char.charCodeAt(0))}

export async function createCrmIntakeSecret(){
  const bytes=crypto.getRandomValues(new Uint8Array(32)),secret=base64Url(bytes)
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
  return {secret,secretHash:toHex(digest)}
}

export async function signCrmIntakeRequest(secret:string,sentAt:number,requestId:string,rawBody:string){
  if(!Number.isSafeInteger(sentAt)||sentAt<=0||!/^[0-9a-f-]{36}$/i.test(requestId))throw new Error('Invalid signed intake metadata')
  const secretBytes=fromBase64Url(secret)
  if(secretBytes.length!==32)throw new Error('Invalid signed intake key')
  const digest=await crypto.subtle.digest('SHA-256',secretBytes)
  const key=await crypto.subtle.importKey('raw',digest,{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const signature=new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(`${sentAt}.${requestId}.${rawBody}`)))
  return toHex(signature)
}
