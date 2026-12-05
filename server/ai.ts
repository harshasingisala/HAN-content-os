import { z } from 'zod'

export const aiProvider = z.enum(['openai','gemini','anthropic'])
export type AiProvider = z.infer<typeof aiProvider>
export type AiUsage = { inputTokens: number|null; outputTokens: number|null; totalTokens: number|null }
export type AiRequest = { model: string; system: string; prompt: string; outputSchema: Record<string, unknown>; signal?: AbortSignal }
export type AiResult = { provider: AiProvider; model: string; text: string; structured: unknown; usage: AiUsage; providerRequestId: string | null }
export type AiAdapter = { provider: AiProvider; generate(request: AiRequest): Promise<AiResult>; checkModel(model:string,signal?:AbortSignal):Promise<void> }

export class AiProviderError extends Error {
  readonly status: 'configuration'|'rate_limited'|'permission_denied'|'model_unavailable'|'unavailable'|'invalid_response'
  readonly retryAfterSeconds: number | null
  constructor(status: 'configuration'|'rate_limited'|'permission_denied'|'model_unavailable'|'unavailable'|'invalid_response',
    retryAfterSeconds: number | null = null) { super(status); this.status=status; this.retryAfterSeconds=retryAfterSeconds }
}

export function exactTokenCostUsd(tokens:number,usdPerMillion:string):string {
  if(!Number.isSafeInteger(tokens)||tokens<0||!/^\d{1,6}(?:\.\d{1,6})?$/.test(usdPerMillion))throw new Error('Invalid token pricing input')
  const [whole,decimal='']=usdPerMillion.split('.')
  const rateMicros=BigInt(whole)*1000000n+BigInt((decimal+'000000').slice(0,6))
  const costPicos=BigInt(tokens)*rateMicros
  const dollars=costPicos/1000000000000n, fraction=(costPicos%1000000000000n).toString().padStart(12,'0').replace(/0+$/,'')
  return dollars.toString()+(fraction?'.'+fraction:'')
}
export function sumExactUsd(left:string,right:string):string {
  const parse=(value:string)=>{if(!/^\d{1,8}(?:\.\d{1,12})?$/.test(value))throw new Error('Invalid USD amount')
    const [whole,decimal='']=value.split('.');return BigInt(whole)*1000000000000n+BigInt((decimal+'000000000000').slice(0,12))}
  const sum=parse(left)+parse(right),dollars=sum/1000000000000n,fraction=(sum%1000000000000n).toString().padStart(12,'0').replace(/0+$/,'')
  return dollars.toString()+(fraction?'.'+fraction:'')
}

const usageNumber = z.number().int().nonnegative().finite()
const usage = z.object({ input: usageNumber, output: usageNumber, total: usageNumber }).refine(v => v.total >= v.input + v.output)
const objectSchema = z.record(z.string(), z.unknown())

function parseJson(text: string): unknown {
  try { return JSON.parse(text) }
  catch { throw new AiProviderError('invalid_response') }
}
function matchesSchema(value: unknown, schema: Record<string,unknown>): boolean {
  if(Array.isArray(schema.enum)&&!schema.enum.includes(value))return false
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
    const object=value as Record<string,unknown>
    const properties=typeof schema.properties==='object'&&schema.properties!==null?schema.properties as Record<string,unknown>:{}
    const required=Array.isArray(schema.required)?schema.required.filter((v):v is string=>typeof v==='string'):[]
    if(required.some(key=>!(key in object)))return false
    if(schema.additionalProperties===false&&Object.keys(object).some(key=>!(key in properties)))return false
    return Object.entries(object).every(([key,item])=>!(key in properties)||typeof properties[key]!=='object'||properties[key]===null||matchesSchema(item,properties[key] as Record<string,unknown>))
  }
  if(schema.type==='array')return Array.isArray(value)&&value.length>=Number(schema.minItems??0)&&value.length<=Number(schema.maxItems??Number.MAX_SAFE_INTEGER)&&
    (schema.items===undefined||typeof schema.items!=='object'||schema.items===null||value.every(item=>matchesSchema(item,schema.items as Record<string,unknown>)))
  if(schema.type==='string')return typeof value==='string'
  if(schema.type==='number')return typeof value==='number'&&Number.isFinite(value)
  if(schema.type==='integer')return typeof value==='number'&&Number.isSafeInteger(value)
  if(schema.type==='boolean')return typeof value==='boolean'
  return true
}
function readUsage(input: unknown): AiUsage {
  const parsed = usage.safeParse(input)
  return parsed.success ? { inputTokens: parsed.data.input, outputTokens: parsed.data.output, totalTokens: parsed.data.total }
    : { inputTokens: null, outputTokens: null, totalTokens: null }
}
function providerError(response: Response): AiProviderError {
  if (response.status === 401 || response.status === 403) return new AiProviderError('permission_denied')
  if (response.status === 404) return new AiProviderError('model_unavailable')
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after'))
    return new AiProviderError('rate_limited', Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds,3600) : null)
  }
  return new AiProviderError(response.status >= 500 ? 'unavailable' : 'invalid_response')
}
function checkedRequest(request: AiRequest): AiRequest {
  if (!request.model.trim() || request.model.length > 120 || request.system.length > 12000 || request.prompt.length > 30000 ||
      new TextEncoder().encode(JSON.stringify(request.outputSchema)).length > 16000 || !objectSchema.safeParse(request.outputSchema).success)
    throw new AiProviderError('invalid_response')
  return request
}
function validated(provider: AiProvider, model: string, text: string, schema: Record<string,unknown>, usageValue: AiUsage,
  id: string | null): AiResult {
  if (text.length > 60000) throw new AiProviderError('invalid_response')
  const structured = parseJson(text)
  if (!objectSchema.safeParse(structured).success || !matchesSchema(structured,schema)) throw new AiProviderError('invalid_response')
  return { provider, model, text, structured, usage: usageValue, providerRequestId: id }
}

export function openAiAdapter(key: string, transport = fetch): AiAdapter {
  return { provider:'openai', async checkModel(model,signal) {
    if(!key)throw new AiProviderError('configuration')
    if(!model.trim()||model.length>120)throw new AiProviderError('configuration')
    const response=await transport(`https://api.openai.com/v1/models/${encodeURIComponent(model)}`,{method:'GET',redirect:'error',signal,
      headers:{authorization:`Bearer ${key}`}})
    if(!response.ok)throw providerError(response)
    const result=z.object({id:z.string().min(1)}).safeParse(await response.json())
    if(!result.success)throw new AiProviderError('invalid_response')
  }, async generate(input) {
    if (!key) throw new AiProviderError('configuration')
    const request=checkedRequest(input)
    const response=await transport('https://api.openai.com/v1/responses',{method:'POST',redirect:'error',signal:request.signal,
      headers:{authorization:`Bearer ${key}`,'content-type':'application/json'},body:JSON.stringify({model:request.model,
        instructions:request.system,input:request.prompt,store:false,text:{format:{type:'json_schema',name:'han_ai_output',strict:true,schema:request.outputSchema}}})})
    if(!response.ok)throw providerError(response)
    const parsed=z.object({id:z.string().optional(),model:z.string().optional(),status:z.string().optional(),output:z.array(z.object({
      type:z.string(),content:z.array(z.object({type:z.string(),text:z.string().optional()}).passthrough()).optional()
    }).passthrough()).optional(),usage:z.object({input_tokens:usageNumber,output_tokens:usageNumber,total_tokens:usageNumber}).optional()}).safeParse(await response.json())
    if(!parsed.success||parsed.data.status==='incomplete')throw new AiProviderError('invalid_response')
    const text=parsed.data.output?.flatMap(item=>item.type==='message'?item.content??[]:[]).find(part=>part.type==='output_text')?.text
    if(!text)throw new AiProviderError('invalid_response')
    return validated('openai',parsed.data.model??request.model,text,request.outputSchema,
      readUsage(parsed.data.usage?{input:parsed.data.usage.input_tokens,output:parsed.data.usage.output_tokens,total:parsed.data.usage.total_tokens}:null),parsed.data.id??null)
  }}
}

export function geminiAdapter(key: string, transport = fetch): AiAdapter {
  return { provider:'gemini', async checkModel(model,signal) {
    if(!key)throw new AiProviderError('configuration')
    const modelId=model.trim().replace(/^models\//,'')
    if(!modelId||modelId.length>120)throw new AiProviderError('configuration')
    const response=await transport(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}`,{method:'GET',redirect:'error',signal,
      headers:{'x-goog-api-key':key}})
    if(!response.ok)throw providerError(response)
    const result=z.object({name:z.string().min(1)}).passthrough().safeParse(await response.json())
    if(!result.success)throw new AiProviderError('invalid_response')
  }, async generate(input) {
    if(!key)throw new AiProviderError('configuration')
    const request=checkedRequest(input)
    const response=await transport('https://generativelanguage.googleapis.com/v1beta/interactions',{method:'POST',redirect:'error',signal:request.signal,
      headers:{'x-goog-api-key':key,'content-type':'application/json'},body:JSON.stringify({model:request.model,store:false,
        system_instruction:request.system,input:request.prompt,response_format:{type:'text',mime_type:'application/json',schema:request.outputSchema}})})
    if(!response.ok)throw providerError(response)
    const parsed=z.object({id:z.string().optional(),model:z.string().optional(),status:z.string(),steps:z.array(z.object({type:z.string(),
      content:z.array(z.object({type:z.string(),text:z.string().optional()}).passthrough()).optional()}).passthrough()).optional(),
      usage:z.object({total_tokens:usageNumber,total_input_tokens:usageNumber,total_output_tokens:usageNumber}).optional()}).safeParse(await response.json())
    if(!parsed.success||parsed.data.status!=='completed')throw new AiProviderError('invalid_response')
    const text=parsed.data.steps?.flatMap(step=>step.type==='model_output'?step.content??[]:[]).filter(part=>part.type==='text').map(part=>part.text??'').join('')
    if(!text)throw new AiProviderError('invalid_response')
    return validated('gemini',parsed.data.model??request.model,text,request.outputSchema,
      readUsage(parsed.data.usage?{input:parsed.data.usage.total_input_tokens,output:parsed.data.usage.total_output_tokens,total:parsed.data.usage.total_tokens}:null),parsed.data.id??null)
  }}
}

export function anthropicAdapter(key: string, transport = fetch): AiAdapter {
  return { provider:'anthropic', async checkModel(model,signal) {
    if(!key)throw new AiProviderError('configuration')
    if(!model.trim()||model.length>120)throw new AiProviderError('configuration')
    const response=await transport(`https://api.anthropic.com/v1/models/${encodeURIComponent(model)}`,{method:'GET',redirect:'error',signal,
      headers:{'x-api-key':key,'anthropic-version':'2023-06-01'}})
    if(!response.ok)throw providerError(response)
    const result=z.object({id:z.string().min(1)}).passthrough().safeParse(await response.json())
    if(!result.success)throw new AiProviderError('invalid_response')
  }, async generate(input) {
    if(!key)throw new AiProviderError('configuration')
    const request=checkedRequest(input)
    const response=await transport('https://api.anthropic.com/v1/messages',{method:'POST',redirect:'error',signal:request.signal,
      headers:{'x-api-key':key,'anthropic-version':'2023-06-01','content-type':'application/json'},body:JSON.stringify({model:request.model,
        max_tokens:4096,system:request.system,messages:[{role:'user',content:request.prompt}],tools:[{name:'han_ai_output',description:'Return the requested structured output.',
          input_schema:request.outputSchema}],tool_choice:{type:'tool',name:'han_ai_output'}})})
    if(!response.ok)throw providerError(response)
    const parsed=z.object({id:z.string().optional(),model:z.string().optional(),stop_reason:z.string().optional(),content:z.array(z.object({
      type:z.string(),text:z.string().optional(),input:z.unknown().optional()}).passthrough()),usage:z.object({input_tokens:usageNumber,output_tokens:usageNumber}).optional()}).safeParse(await response.json())
    if(!parsed.success||parsed.data.stop_reason!=='tool_use')throw new AiProviderError('invalid_response')
    const tool=parsed.data.content.find(part=>part.type==='tool_use')?.input
    if(!objectSchema.safeParse(tool).success)throw new AiProviderError('invalid_response')
    const text=JSON.stringify(tool)
    const inputTokens=parsed.data.usage?.input_tokens??null,outputTokens=parsed.data.usage?.output_tokens??null
    return validated('anthropic',parsed.data.model??request.model,text,request.outputSchema,
      readUsage(inputTokens!==null&&outputTokens!==null?{input:inputTokens,output:outputTokens,total:inputTokens+outputTokens}:null),parsed.data.id??null)
  }}
}

export const aiPrompts = {
  caption: { version:'caption.v1', system:'You are a careful social content assistant. Respect the provided brand rules and return JSON only. Do not invent facts, offers or results.',
    schema:{type:'object',additionalProperties:false,properties:{caption:{type:'string'},hashtags:{type:'array',items:{type:'string'}},review_notes:{type:'array',items:{type:'string'}}},required:['caption','hashtags','review_notes']} },
  adaptation: { version:'adaptation.v1', system:'Adapt only the supplied approved claims for the requested platform. Preserve meaning and flag uncertainty. Return JSON only.',
    schema:{type:'object',additionalProperties:false,properties:{adapted_copy:{type:'string'},changes:{type:'array',items:{type:'string'}},review_notes:{type:'array',items:{type:'string'}}},required:['adapted_copy','changes','review_notes']} },
  audit: { version:'audit.v1', system:'Audit supplied content against the supplied brand rules. Cite evidence from those inputs and return JSON only.',
    schema:{type:'object',additionalProperties:false,properties:{findings:{type:'array',items:{type:'object',properties:{severity:{type:'string'},evidence:{type:'string'},recommendation:{type:'string'}},required:['severity','evidence','recommendation'],additionalProperties:false}},summary:{type:'string'}},required:['findings','summary']} },
  analysis: { version:'analysis.v1', system:'Analyze only the supplied measured analytics observations. Distinguish observation from hypothesis. Do not claim causation, invent benchmarks, or treat missing values as zero. Cite every insight and recommendation with supplied observation UUIDs. Return JSON only.',
    schema:{type:'object',additionalProperties:false,properties:{summary:{type:'string'},insights:{type:'array',items:{type:'object',additionalProperties:false,properties:{observation:{type:'string'},evidence_ids:{type:'array',items:{type:'string'},minItems:1,maxItems:10},limitation:{type:'string'}},required:['observation','evidence_ids','limitation']}},recommendations:{type:'array',minItems:1,maxItems:8,items:{type:'object',additionalProperties:false,properties:{action:{type:'string'},rationale:{type:'string'},evidence_ids:{type:'array',items:{type:'string'},minItems:1,maxItems:10},confidence:{type:'string',enum:['low','medium','high']},success_measure:{type:'string'}},required:['action','rationale','evidence_ids','confidence','success_measure']}},caveats:{type:'array',items:{type:'string'}}},required:['summary','insights','recommendations','caveats']} },
  strategy: { version:'strategy.v1', system:'Develop a cautious strategy recommendation from the supplied client measurements only. Cite every recommendation with measured observation UUIDs. Separate facts from hypotheses, disclose sample and data limits, and never assert causality or fabricate benchmarks. Return JSON only.',
    schema:{type:'object',additionalProperties:false,properties:{summary:{type:'string'},insights:{type:'array',items:{type:'object',additionalProperties:false,properties:{observation:{type:'string'},evidence_ids:{type:'array',items:{type:'string'},minItems:1,maxItems:10},limitation:{type:'string'}},required:['observation','evidence_ids','limitation']}},recommendations:{type:'array',minItems:1,maxItems:8,items:{type:'object',additionalProperties:false,properties:{action:{type:'string'},rationale:{type:'string'},evidence_ids:{type:'array',items:{type:'string'},minItems:1,maxItems:10},confidence:{type:'string',enum:['low','medium','high']},success_measure:{type:'string'}},required:['action','rationale','evidence_ids','confidence','success_measure']}},caveats:{type:'array',items:{type:'string'}}},required:['summary','insights','recommendations','caveats']} },
  experiment: { version:'experiment.v1', system:'Suggest a measurable experiment based only on supplied observations. Cite supplied evidence UUIDs; state one change, a success measure and a limitation. Do not predict guaranteed results or claim causal proof. Return JSON only.',
    schema:{type:'object',additionalProperties:false,properties:{summary:{type:'string'},insights:{type:'array',items:{type:'object',additionalProperties:false,properties:{observation:{type:'string'},evidence_ids:{type:'array',items:{type:'string'},minItems:1,maxItems:10},limitation:{type:'string'}},required:['observation','evidence_ids','limitation']}},recommendations:{type:'array',minItems:1,maxItems:8,items:{type:'object',additionalProperties:false,properties:{action:{type:'string'},rationale:{type:'string'},evidence_ids:{type:'array',items:{type:'string'},minItems:1,maxItems:10},confidence:{type:'string',enum:['low','medium','high']},success_measure:{type:'string'}},required:['action','rationale','evidence_ids','confidence','success_measure']}},caveats:{type:'array',items:{type:'string'}}},required:['summary','insights','recommendations','caveats']} },
} as const

export function aiRegistry(keys: {openai?:string;gemini?:string;anthropic?:string}, transport = fetch) {
  return new Map<AiProvider,AiAdapter>([
    ...(keys.openai?[ [ 'openai',openAiAdapter(keys.openai,transport) ] as const ]:[]),
    ...(keys.gemini?[ [ 'gemini',geminiAdapter(keys.gemini,transport) ] as const ]:[]),
    ...(keys.anthropic?[ [ 'anthropic',anthropicAdapter(keys.anthropic,transport) ] as const ]:[]),
  ])
}

export function aiProviderReadiness(adapters: Map<AiProvider,AiAdapter> | undefined,
  models: Partial<Record<AiProvider,string>> | undefined,rates?:Partial<Record<AiProvider,{input:string;output:string}>>) {
  return (['openai','gemini','anthropic'] as const).map(provider => ({
    provider,
    configured: Boolean(adapters?.has(provider) && models?.[provider]?.trim()),
    model:adapters?.has(provider)&&models?.[provider]?.trim()?models[provider]!.trim():null,
    costTracking:Boolean(rates?.[provider]),
    status:adapters?.has(provider)&&models?.[provider]?.trim()?'configured_unverified' as const:'awaiting_configuration' as const,
  }))
}
