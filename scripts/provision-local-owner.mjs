import { randomUUID } from 'node:crypto'
import { localEnvironment, provisionUser } from './local-fixtures.mjs'

const env = localEnvironment()
try {
  const owner = await provisionUser(env.admin, 'local-owner')
  const org = randomUUID()
  await env.sql.begin(async tx => {
    await tx`insert into public.organizations (id,name) values (${org},'HAN Media Factory')`
    await tx`insert into public.admin_memberships (organization_id,user_id,role) values (${org},${owner.id},'owner')`
  })
  // The credentials are returned only to the terminal where the operator requests them.
  console.log('Local owner:', owner.email)
  console.log('Local password:', owner.password)
} finally {
  await env.sql.end()
}
