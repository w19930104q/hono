import { describe, expect, it } from 'vitest'
import { contextStorage, getContext, tryGetContext } from './src/middleware/context-storage/index'
import { Hono } from './src/hono'

describe('Nested app.fetch context isolation', () => {
  it('should isolate context for nested app.fetch calls', async () => {
    const app = new Hono()
    app.use('*', contextStorage())

    app.use('*', async (c, next) => {
      c.set('tenant', c.req.header('x-tenant') || 'default')
      await next()
    })

    app.get('/outer', async (c) => {
      const outerTenant = getContext().get('tenant')

      const innerReq = new Request('http://localhost/inner', {
        headers: { 'x-tenant': 'inner-tenant' }
      })
      const innerRes = await app.request(innerReq)
      const innerBody = await innerRes.text()

      const afterTenant = getContext().get('tenant')

      return c.json({ outerTenant, innerBody, afterTenant })
    })

    app.get('/inner', (c) => {
      const tenant = getContext().get('tenant')
      return c.text(tenant)
    })

    const req = new Request('http://localhost/outer', {
      headers: { 'x-tenant': 'outer-tenant' }
    })
    const res = await app.request(req)
    const body = await res.json()

    console.log('outerTenant:', body.outerTenant)
    console.log('innerBody:', body.innerBody)
    console.log('afterTenant:', body.afterTenant)

    expect(body.outerTenant).toBe('outer-tenant')
    expect(body.innerBody).toBe('inner-tenant')
    expect(body.afterTenant).toBe('outer-tenant')
  })

  it('should isolate concurrent requests', async () => {
    const app = new Hono()
    app.use('*', contextStorage())

    app.use('*', async (c, next) => {
      const tenant = c.req.header('x-tenant') || 'default'
      c.set('tenant', tenant)
      await next()
    })

    app.get('/data', async (c) => {
      // Simulate some async work
      await new Promise(r => setTimeout(r, 20))
      const tenant = getContext().get('tenant')
      return c.text(tenant)
    })

    const reqA = new Request('http://localhost/data', {
      headers: { 'x-tenant': 'tenant-A' }
    })
    const reqB = new Request('http://localhost/data', {
      headers: { 'x-tenant': 'tenant-B' }
    })

    const [resA, resB] = await Promise.all([
      app.request(reqA),
      app.request(reqB),
    ])

    const bodyA = await resA.text()
    const bodyB = await resB.text()

    console.log('bodyA:', bodyA)
    console.log('bodyB:', bodyB)

    expect(bodyA).toBe('tenant-A')
    expect(bodyB).toBe('tenant-B')
  })

  it('should handle no-tenant requests with empty context', async () => {
    const app = new Hono()
    app.use('*', contextStorage())

    app.get('/no-tenant', (c) => {
      const tenant = c.get('tenant')
      const ctx = tryGetContext()
      return c.json({ tenant: tenant || null, hasContext: !!ctx })
    })

    const res = await app.request('/no-tenant')
    const body = await res.json()

    console.log('no-tenant body:', body)
    expect(body.tenant).toBeNull()
    expect(body.hasContext).toBe(true)
  })
})
