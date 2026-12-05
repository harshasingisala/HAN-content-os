import assert from 'node:assert/strict'
import { test } from 'node:test'
import { qrMatrix,qrSvg } from '../../src/lib/qr.ts'

test('QR links encode a byte-mode URL with a four-module quiet zone',()=>{
  const url='https://han.example/r/AbCdEf0123456789_-'
  const matrix=qrMatrix(url)
  assert.equal(matrix.length,33)
  assert.ok(matrix.every(row=>row.length===33&&row.every(module=>typeof module==='boolean')))
  const svg=qrSvg(url)
  assert.match(svg,/viewBox="0 0 41 41"/)
  assert.match(svg,/shape-rendering="crispEdges"/)
  assert.ok((svg.match(/M\d+ \d+h1v1h-1z/g)??[]).length>200)
})

test('QR encoder rejects payloads outside the implemented version capacity',()=>{
  assert.throws(()=>qrMatrix('x'.repeat(79)),/78 UTF-8 bytes maximum/)
})
