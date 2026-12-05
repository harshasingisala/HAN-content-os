export type ReportExportData={schema_version:number;period:{start:string;end:string;timezone:string};analytics:Record<string,unknown>[];
  missing_metrics:Record<string,unknown>[];freshness:Record<string,unknown>[];publishing:Record<string,unknown>[];finance:Record<string,unknown>[];
  attribution:Record<string,unknown>[];attribution_run_id:string|null;attribution_model:string|null;disclosures:string[];
  lead_funnel?:Record<string,unknown>[];campaign_roi?:Record<string,unknown>[];content_attribution?:Record<string,unknown>[]}

function rowsFor(value:unknown,path:string,out:Array<[string,string]>):void {
  if(Array.isArray(value)){if(!value.length){out.push([path,'']);return}value.forEach((item,index)=>rowsFor(item,`${path}[${index+1}]`,out));return}
  if(value&&typeof value==='object'){const entries=Object.entries(value);if(!entries.length){out.push([path,'']);return}
    for(const [key,item] of entries)rowsFor(item,path?`${path}.${key}`:key,out);return}
  out.push([path,value===null?'':String(value)])
}
function csvEscape(value:string):string {
  const safe=/^[=+@\-\t\r]/.test(value)?`'${value}`:value
  return `"${safe.replaceAll('"','""')}"`
}
export function reportCsv(data:ReportExportData):string {
  const rows:Array<[string,string]>=[['schema_version',String(data.schema_version)],['period.start',data.period.start],
    ['period.end',data.period.end],['period.timezone',data.period.timezone],['attribution_run_id',data.attribution_run_id??'not calculated'],
    ['attribution_model',data.attribution_model??'not calculated']]
  for(const key of ['analytics','missing_metrics','freshness','publishing','finance','attribution','lead_funnel','campaign_roi','content_attribution','disclosures'] as const)
    if(key==='lead_funnel'||key==='campaign_roi'||key==='content_attribution'){if(data[key])rowsFor(data[key],key,rows)}else rowsFor(data[key],key,rows)
  return [['field','value'],...rows].map(row=>row.map(csvEscape).join(',')).join('\r\n')+'\r\n'
}
