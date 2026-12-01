import { describe, expect, it } from 'vitest'
import { Hono } from '../hono'
import { contextStorage, getContext, tryGetContext } from '../middleware/context-storage/index'

const importIndex = () => import('./index')

describe('JSX render context isolation in nested app.fetch', () => {
  it('should isolate JSX context when app.fetch is called during rendering', async () => {
    const { createContext, useContext, jsx } = await importIndex()

    const TenantContext = createContext('default-tenant')

    const app = new Hono()
    app.use('*', contextStorage())

    app.use('*', async (c, next) => {
      c.set('tenant', c.req.header('x-tenant') || 'default')
      await next()
    })

    // Inner handler that renders JSX
    app.get('/inner', (c) => {
      const tenant = getContext().get('tenant')
      const html = jsx(
        TenantContext.Provider,
        { value: tenant },
        jsx('span', {}, useContext(TenantContext))
      ).toString()
      return c.html(html)
    })

    // Outer handler that makes internal request during JSX render
    const OuterComponent = async () => {
      // During rendering, make an internal request
      const innerReq = new Request('http://localhost/inner', {
        headers: { 'x-tenant': 'inner-tenant' }
      })
      const innerRes = await app.request(innerReq)
      const innerHtml = await innerRes.text()

      // After internal request, check JSX context
      const currentTenant = useContext(TenantContext)
      return jsx('div', {}, `${currentTenant}:${innerHtml}`)
    }

    app.get('/outer', (c) => {
      const html = jsx(
        TenantContext.Provider,
        { value: 'outer-tenant' },
        jsx(OuterComponent, {})
      ).toString()
      return c.html(html)
    })

    const req = new Request('http://localhost/outer', {
      headers: { 'x-tenant': 'outer-tenant' }
    })
    const res = await app.request(req)
    const body = await res.text()

    console.log('Body:', body)

    // The outer component should see 'outer-tenant', not 'inner-tenant'
    expect(body).toContain('outer-tenant')
    // The inner request should have its own tenant
    expect(body).toContain('default-tenant')
  })

  it('should not leak JSX context from one request to another', async () => {
    const { createContext, useContext, jsx } = await importIndex()

    const SessionContext = createContext({ user: 'nobody' })

    const waits = new Map<string, Promise<void>>()
    const entered = new Map<string, () => void>()

    const AsyncComponent = async () => {
      const initial = useContext(SessionContext)
      entered.get(initial.user)?.()
      await waits.get(initial.user)
      const after = useContext(SessionContext)
      return jsx('div', {}, `${initial.user}->${after.user}`)
    }

    const render = async (user: string) =>
      `${await jsx(
        SessionContext.Provider,
        { value: { user } },
        jsx(AsyncComponent, {})
      ).toString()}`

    let resolveAdmin!: () => void
    let resolveAttacker!: () => void
    waits.set(
      'admin',
      new Promise<void>((resolve) => {
        resolveAdmin = resolve
      })
    )
    waits.set(
      'attacker',
      new Promise<void>((resolve) => {
        resolveAttacker = resolve
      })
    )
    const adminEntered = new Promise<void>((resolve) => {
      entered.set('admin', resolve)
    })
    const attackerEntered = new Promise<void>((resolve) => {
      entered.set('attacker', resolve)
    })

    const adminReq = render('admin')
    const attackerReq = render('attacker')

    await Promise.all([adminEntered, attackerEntered])
    resolveAttacker()
    await Promise.resolve()
    resolveAdmin()

    const [adminHtml, attackerHtml] = await Promise.all([adminReq, attackerReq])

    console.log('Admin:', adminHtml)
    console.log('Attacker:', attackerHtml)

    // With ALS, context should survive across await
    // Admin should see admin both before and after await
    expect(adminHtml).toContain('admin-&gt;admin')
    // Attacker should see attacker both before and after await
    expect(attackerHtml).toContain('attacker-&gt;attacker')
  })
})
