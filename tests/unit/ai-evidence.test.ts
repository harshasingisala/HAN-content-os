import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { citedObservationIds } from '../../src/lib/ai-evidence.ts'

test('AI recommendations retain only unique citations from the supplied evidence set',()=>{
  const first=randomUUID(),second=randomUUID()
  assert.deepEqual(citedObservationIds({insights:[{evidence_ids:[first]}],recommendations:[{evidence_ids:[first,second]}]},[first,second]),[first,second])
  assert.throws(()=>citedObservationIds({insights:[],recommendations:[{evidence_ids:[randomUUID()]}]},[first]))
  assert.throws(()=>citedObservationIds({insights:[],recommendations:[]},[first]))
})
