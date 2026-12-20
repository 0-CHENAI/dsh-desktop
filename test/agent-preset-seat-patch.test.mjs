// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import * as jsxRuntime from 'react/jsx-runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'

function loadAgentPresetModule() {
  const source = readFileSync('node_modules/@deepseek-ai/dsh-client-ui-agent-preset/lib/client.js', 'utf8')
  let exported
  const menuProps = []
  const Icon = (props) => React.createElement('svg', props)
  const Menu = (props) => {
    menuProps.push(props)
    return React.createElement(
      'div',
      { 'data-mock-menu': true, className: props.className },
      props.anchor,
      props.open
        ? React.createElement(
            'div',
            { role: 'menu' },
            ...(props.items ?? []).map((item) =>
              item.type === 'label'
                ? React.createElement('div', { key: item.id, 'data-label-id': item.id }, item.text)
                : React.createElement(
                    'button',
                    { key: item.id, type: 'button', role: 'menuitem', 'data-preset-id': item.id, onClick: () => props.onSelect(item.id) },
                    item.label
                  )
            ),
            ...(props.footer ?? []).map((item) =>
              React.createElement(
                'button',
                { key: item.id, type: 'button', role: 'menuitem', 'data-footer-id': item.id, onClick: () => props.onSelect(item.id) },
                item.label
              )
            )
          )
        : null
    )
  }
  const primitives = {
    Menu,
    Toast: () => null,
    Button: (props) => React.createElement('button', props),
    Modal: () => null,
    IconAgentPresetOutlineRegular: Icon,
    IconChevronDownOutlineRegular: Icon,
    IconSearchOutlineRegular: Icon,
    IconSparkleRegular: Icon,
    IconWarningOutlineRegular: Icon,
    IconPlusOutlineRegular: Icon,
    IconTrashOutlineRegular: Icon,
    IconDownloadOutlineRegular: Icon,
    IconUploadOutlineRegular: Icon
  }
  const vendors = {
    react: React,
    'react/jsx-runtime': jsxRuntime,
    '@deepseek-ai/dsh-client-store': { createSnapshotStore: (v) => ({ getSnapshot: () => v, set() {}, subscribe: () => () => {} }) },
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
    '@deepseek-ai/dsh-client-ui-primitives/client': primitives
  }
  const previousLoader = window.__ModuleLoader__
  window.__ModuleLoader__ = {
    load({ factory }) {
      exported = factory((name) => vendors[name] ?? {})
    }
  }
  try {
    new Function('window', source)(window)
  } finally {
    window.__ModuleLoader__ = previousLoader
  }
  return { exported, menuProps }
}

describe('AgentPresetSeat fork dropdown enhancements', () => {
  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('registers enhanced seat component with recent history (max 4), search filtering, selectedItem highlight, and Awesome Presets entry', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const { exported, menuProps } = loadAgentPresetModule()

    // Picker CSS is injected without rewriting upstream css$ modules.
    const pickerStyle = document.querySelector('style[data-plugin-css="@deepseek-ai/dsh-client-ui-agent-preset/AgentPresetSeatPicker"]')
    expect(pickerStyle?.textContent).toContain('.cubgiG_searchShell')
    expect(pickerStyle?.textContent).toContain('.cubgiG_selectedItem')
    expect(pickerStyle?.textContent).toContain('.cubgiG_awesome')

    // Capture registered locales and slot component via apply(ctx).
    let locales
    let SeatComponent
    const noopStore = { getSnapshot: () => ({ value: { enabled: true } }), subscribe: () => () => {} }
    const ctx = {
      configForms: {
        get: () => noopStore,
        developerTools: { enabled: { getSnapshot: () => true, subscribe: () => () => {} } }
      },
      sessions: { list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} }, binding: () => undefined },
      locale: {
        register: (_ns, dict) => { locales = dict; return () => {} },
        bind: () => (k) => k
      },
      remote: { $on: () => () => {} },
      on: () => () => {},
      effect: (fn) => { fn() },
      inject: (_deps, fn) => {
        fn({
          effect: (run) => { run() },
          uiWorkspace: { startSession() {} },
          slots: {
            inject() {},
            register(meta, component) {
              if (meta.name === 'conversation.hero.agentPreset') SeatComponent = component
              return () => {}
            }
          }
        })
      },
      slots: { inject() {}, register: () => () => {} }
    }
    exported.apply(ctx)

    expect(SeatComponent).toBeTypeOf('function')
    expect(locales.en).toMatchObject({
      searchPresets: 'Search modes…',
      recentPresets: 'Recent',
      noMatchingPresets: 'No matching modes',
      browseAwesomePresets: 'Browse Awesome Presets…'
    })
    expect(locales.zh).toMatchObject({
      searchPresets: '搜索模式…',
      recentPresets: '最近使用',
      noMatchingPresets: '没有匹配的模式',
      browseAwesomePresets: '浏览 Awesome Presets…'
    })

    window.localStorage.setItem('dsh-agent-preset-recent', JSON.stringify(['custom-1', 'p2', 'p3', 'p4', 'p5-overflow']))
    const select = vi.fn()
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const seatState = {
      current: 'standard',
      busy: false,
      error: null,
      introduce: false,
      options: [
        { id: 'standard', name: 'Standard', description: 'Default coding mode', trust: 'system' },
        { id: 'ptc', name: 'PTC', description: 'Code workflow', trust: 'system' },
        { id: 'custom-1', name: 'Writer', description: 'Long-form writing', trust: 'user' },
        { id: 'custom-2', name: 'Analyst', description: 'Data analysis', trust: 'user' }
      ]
    }
    const t = (key) => locales.en[key] ?? key

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await React.act(async () => {
        root.render(
          React.createElement(SeatComponent, {
            sessionId: undefined,
            useSessionRetainInfo: (sel) => sel({ retainedBy: { mainView: 1 } }),
            load: () => {},
            select,
            dismissRefusal: () => {},
            introduced: () => {},
            useAgentPresetSeat: (sel) => sel(seatState),
            useDeveloperTools: (sel) => sel(true),
            t
          })
        )
      })

      // Open dropdown menu
      const trigger = host.querySelector('button[aria-haspopup="menu"]')
      expect(trigger).not.toBeNull()
      await React.act(async () => { trigger.click() })

      // Verify compact & picker class & selectedItem highlight
      const latestMenu = menuProps.at(-1)
      expect(latestMenu.compact).toBe(true)
      expect(latestMenu.side).toBe('bottom')
      expect(latestMenu.className).toContain('cubgiG_picker')
      expect(host.querySelector('[data-preset-id="standard"] .cubgiG_selectedItem')).not.toBeNull()
      expect(host.querySelector('[data-preset-id="ptc"] .cubgiG_selectedItem')).toBeNull()

      // Verify Recent, Built-in, Custom groups exist
      expect(host.querySelector('[data-label-id="recent-label"]')?.textContent).toBe('Recent')
      expect(host.querySelector('[data-label-id="built-in-label"]')?.textContent).toBe('Built-in')
      expect(host.querySelector('[data-label-id="custom-label"]')?.textContent).toBe('Custom')

      // Search filters presets and shows empty message when unmatched
      const input = host.querySelector('input[type="search"]')
      expect(input).not.toBeNull()
      const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      await React.act(async () => {
        nativeValueSetter.call(input, 'analyst')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(host.querySelector('[data-preset-id="custom-2"]')).not.toBeNull()
      expect(host.querySelector('[data-preset-id="standard"]')).toBeNull()

      await React.act(async () => {
        nativeValueSetter.call(input, 'no-such-mode')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(host.querySelector('[data-label-id="preset-empty"]')?.textContent).toBe('No matching modes')

      // Clear search and select a preset -> persisted to localStorage (max 4, newest first)
      await React.act(async () => {
        nativeValueSetter.call(input, '')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await React.act(async () => {
        host.querySelector('[data-preset-id="custom-2"]').click()
      })
      expect(select).toHaveBeenCalledWith('custom-2')
      expect(JSON.parse(window.localStorage.getItem('dsh-agent-preset-recent'))).toEqual(['custom-2', 'custom-1', 'p2', 'p3'])

      // Reopen and click Awesome Presets footer -> opens external page, does not call select
      await React.act(async () => { trigger.click() })
      await React.act(async () => {
        host.querySelector('[data-footer-id="__awesome_presets__"]').click()
      })
      expect(openSpy).toHaveBeenCalledWith('https://www.dshdesktop.com/preset/', '_blank', 'noopener,noreferrer')
      expect(select).toHaveBeenCalledTimes(1)
    } finally {
      await React.act(async () => { root.unmount() })
      host.remove()
    }
  })
})
