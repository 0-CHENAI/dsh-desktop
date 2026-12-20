import { readFile } from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const projectRoot = path.resolve(import.meta.dirname, '..')

interface Registration {
  config: {
    name: string
    id?: string
    order?: number
    inject?: () => Record<string, unknown>
  }
  component: (props: Record<string, unknown>) => unknown
}

describe('DSH Desktop client slot occupants', () => {
  it('shows one official whale beside the sidebar wordmark and the same whale in the conversation hero', async () => {
    const source = await readFile(
      path.join(projectRoot, 'packages', 'dsh-desktop-client-ui', 'client.js'),
      'utf8'
    )
    expect(source).not.toMatch(/Bisheng|enterprise\.work|dshEnterprise|desktop\.chatWork|remote\.skills|SharedCollection|WorkResource/)
    let definition: {
      factory: (require: (id: string) => unknown) => {
        apply: (ctx: unknown) => void
        inject: string[]
      }
    } | undefined
    const appended: Array<{ textContent?: string }> = []
    const removeStyle = vi.fn()
    const disposeStyles: Array<() => void> = []
    const document = {
      getElementById: vi.fn(() => null),
      querySelector: vi.fn(() => null),
      createElement: vi.fn(() => ({ id: '', dataset: {}, textContent: '', remove: removeStyle })),
      head: { appendChild: (node: { textContent?: string }) => appended.push(node) }
    }
    const sandboxWindow = {
      dshDesktop: {
        getRepairDraft: vi.fn(),
        openRepairAgent: vi.fn(),
        openInFinder: vi.fn(async () => undefined)
      },
      confirm: vi.fn(() => true),
      alert: vi.fn(),
      __ModuleLoader__: {
        load: (value: typeof definition) => {
          definition = value
        }
      }
    }
    vm.runInNewContext(source, {
      document,
      navigator: { language: 'en-US' },
      window: sandboxWindow
    })

    expect(definition).toBeDefined()
    const createElement = (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ): { type: unknown; props: Record<string, unknown> } => ({
      type,
      props: { ...props, children }
    })
    const BrandWordmark = vi.fn()
    const FishLogo = vi.fn()
    const plugin = definition!.factory((id) => {
      if (id === 'react') {
        return {
          createElement,
          useEffect: (effect: () => void | (() => void)) => effect(),
          useState: (initial: unknown) => [initial, vi.fn()]
        }
      }
      if (id === '@deepseek-ai/dsh-client-ui-primitives/client') {
        return { BrandWordmark, FishLogo }
      }
      throw new Error(`Unexpected client dependency: ${id}`)
    })

    const registrations: Registration[] = []
    const slots = {
      inject: (_name: string, callback: () => unknown): unknown => {
        const result = callback()
        if (result && typeof result === 'object' && Symbol.iterator in result) {
          for (const _entry of result as Iterable<unknown>) void _entry
        }
        return result
      },
      register: (
        config: Registration['config'],
        component: Registration['component']
      ): (() => void) => {
        registrations.push({ config, component })
        return () => undefined
      }
    }
    const disposeTokens = vi.fn()
    const overrideTokens = vi.fn(() => disposeTokens)
    const deleteSession = vi.fn(async () => undefined)
    plugin.apply({
      slots,
      theme: { overrideTokens },
      locale: { register: () => () => undefined, bind: () => (key: string) => key },
      effect: (setup: () => (() => void) | undefined) => {
        const dispose = setup()
        if (dispose) disposeStyles.push(dispose)
      },
      get: (name: string) => {
        if (name === 'uiWorkspace') return { deleteSession }
        if (name === 'sessions') return {
          list: { getSnapshot: () => ({ byId: { one: { cwd: 'D:\\工作区\\项目' } } }) }
        }
        return undefined
      }
    })
    expect(overrideTokens).toHaveBeenCalledWith('dsh-desktop-client-ui', expect.objectContaining({
      '--dsw-alias-bg-base': { light: 'var(--dsw-static-neutral-bluish-00)', dark: 'var(--dsw-static-neutral-bluish-900)' },
      '--dsw-alias-tooltip-bg': { light: 'var(--dsw-static-neutral-bluish-00)', dark: 'var(--dsw-static-neutral-bluish-750)' },
      '--dsw-alias-tooltip-label': { light: 'var(--dsw-alias-label-primary)', dark: 'var(--dsw-static-neutral-bluish-00)' },
      '--dsw-alias-tooltip-key-bg': {
        light: 'color-mix(in srgb, var(--dsw-alias-tooltip-bg), black 8%)',
        dark: 'color-mix(in srgb, var(--dsw-alias-tooltip-bg), white 18%)'
      },
      '--dsh-desktop-tooltip-border': { light: '1px solid var(--dsw-alias-border-l2)', dark: 'none' },
      '--dsh-desktop-tooltip-shadow': { light: '0 4px 12px rgba(0, 0, 0, 0.12)', dark: 'none' }
    }))
    const registeredTokens = (overrideTokens.mock.calls[0] as unknown[] | undefined)?.[1] as Record<string, { light: unknown; dark: unknown }> | undefined
    expect(registeredTokens).toBeDefined()
    for (const pair of Object.values(registeredTokens ?? {})) {
      expect(typeof pair.light).toBe('string')
      expect(typeof pair.dark).toBe('string')
    }

    expect(plugin.inject).toEqual(['locale', 'slots', 'sessions', 'uiWorkspace', 'configForms', 'sidebarRight', 'sidebarRightTabs', 'theme'])
    expect(registrations.map(({ config }) => config.name)).toEqual([
      'conversation.input.dock',
      'sidebar.brand.mark',
      'sidebar.brand.name',
      'conversation.hero.brand.mark',
      'sidebar.workspaces.session.menu.item',
      'sidebar.workspaces.session.menu.item'
    ])
    expect(registrations.some(({ config }) => config.id === 'desktop-enterprise-entry')).toBe(false)
    expect(registrations.some(({ config }) => config.name === 'sidebar.settings.action')).toBe(false)
    expect(source).not.toContain('desktop-unread-session')

    const sessionMenus = registrations.filter(({ config }) => config.name === 'sidebar.workspaces.session.menu.item')
    expect(sessionMenus.map(({ config }) => config.id)).toEqual([
      'desktop-delete-session',
      'desktop-open-session-folder'
    ])
    const useMenuOpenState = () => [false, vi.fn()] as const
    const deletion = sessionMenus[0]
    const folder = sessionMenus[1]
    if (!deletion || !folder) throw new Error('Expected the delete and open-folder session menus')
    const deletionNode = deletion.component({
      ...deletion.config.inject?.(),
      sessionId: 'one',
      displayTitle: '标题',
      useMenuOpenState
    }) as { props: { onSelect: () => void } }
    deletionNode.props.onSelect()
    expect(sandboxWindow.confirm).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(deleteSession).toHaveBeenCalledWith('one'))
    const folderNode = folder.component({
      ...folder.config.inject?.(),
      sessionId: 'one',
      useMenuOpenState
    }) as { props: { onSelect: () => void } }
    folderNode.props.onSelect()
    await vi.waitFor(() => expect(sandboxWindow.dshDesktop.openInFinder).toHaveBeenCalledWith('D:\\工作区\\项目'))

    // Desktop toolbar styles have an owned lifetime; branding stays in currentColor.
    expect(appended).toHaveLength(2)
    expect(appended[0]?.textContent).toContain('.ghc-card')
    expect(appended[1]?.textContent).toContain("[data-dsh-preset-search]")
    expect(appended[1]?.textContent).toContain("[data-dsh-market-nav-icon] span[class*=\"navIcon\"]")
    expect(appended[1]?.textContent).toContain("[data-dsh-better-sidebar-settings-nav] span[class*=\"navIcon\"]")
    const tooltipCss = appended[1]?.textContent ?? ''
    expect(tooltipCss).toContain('[role="tooltip"][data-side]')
    expect(tooltipCss).toContain('border: var(--dsh-desktop-tooltip-border, none)')
    expect(tooltipCss).toContain('box-shadow: var(--dsh-desktop-tooltip-shadow, none)')
    expect(tooltipCss).not.toContain('body:not([data-ds-dark-theme])')
    expect(tooltipCss).not.toContain('body[data-ds-dark-theme]')
    expect(tooltipCss).not.toContain('--dsw-alias-tooltip-')
    for (const dispose of disposeStyles) dispose()
    expect(disposeTokens).toHaveBeenCalledOnce()
    expect(removeStyle).toHaveBeenCalledTimes(2)

    const sidebarName = registrations.find(
      ({ config }) => config.name === 'sidebar.brand.name'
    )!.component({}) as { type: unknown; props: Record<string, unknown> }
    expect(sidebarName.type).toBe(BrandWordmark)
    expect(sidebarName.props.includeMark).toBe(false)

    for (const name of ['sidebar.brand.mark', 'conversation.hero.brand.mark']) {
      expect(registrations.find(({ config }) => config.name === name)?.component).toBe(FishLogo)
    }
  })
})
