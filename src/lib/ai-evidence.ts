import { z } from 'zod'

const citations=z.object({insights:z.array(z.object({evidence_ids:z.array(z.uuid()).min(1).max(10)})),
  recommendations:z.array(z.object({evidence_ids:z.array(z.uuid()).min(1).max(10)}))})

export function citedObservationIds(output:unknown,availableIds:readonly string[]):string[]{
  const parsed=citations.safeParse(output)
  if(!parsed.success||!parsed.data.recommendations.length)throw new Error('AI analysis has no cited recommendations')
  const available=new Set(availableIds)
  const cited=[...parsed.data.insights.flatMap(item=>item.evidence_ids),...parsed.data.recommendations.flatMap(item=>item.evidence_ids)]
  if(cited.some(id=>!available.has(id)))throw new Error('AI analysis cited evidence outside the supplied set')
  return [...new Set(cited)]
}
