import { readFile } from 'node:fs/promises'
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import { describe, expect, it } from 'vitest'
import { patchPath } from './patch-path'

const PI_AI_ONBOARDING_PROVIDERS = [
  'openai',
  'anthropic',
  'google',
  'openrouter',
  'xai',
  'moonshotai-cn',
  'minimax-cn',
  'zai-coding-cn',
  'mistral',
  'groq',
  'together'
] as const

describe('desktop provider onboarding patch', () => {
  it.each(PI_AI_ONBOARDING_PROVIDERS)('%s has a bundled model catalog', (provider) => {
    expect(getBuiltinModels(provider).length).toBeGreaterThan(0)
  })

  it('is captured as a reproducible dependency patch', async () => {
    const [patch, installed] = await Promise.all([
      readFile(patchPath('@deepseek-ai/dsh-client-ui-settings-models'), 'utf8'),
      readFile('node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/client.js', 'utf8')
    ])
    expect(patch).toContain('ONBOARDING_PROVIDERS')
    expect(patch).toContain('openrouter')
    expect(patch).toContain('接入模型提供方')
    expect(patch).toContain('dshProviderGrid')
    expect(patch).toContain('aria-pressed')
    expect(installed).toMatch(/className:\s*["`]dshProviderCard["`]/)
    expect(installed).toContain('function ProviderPicker(')
    expect(installed).toMatch(/providerSearch:\s*["`]搜索提供方["`]/)
    expect(installed).toContain('.dshProviderCard[aria-pressed=true]{border-color:var(--dsw-alias-border-l1)')
    expect(installed).not.toContain('SETTINGS_PROVIDER_PRIORITY')
    expect(installed).toMatch(/left\.entry\.displayName\.localeCompare\(right\.entry\.displayName,\s*["`]en["`],\s*\{\s*sensitivity:\s*["`]base["`],\s*numeric:\s*true\s*\}\)/)
    expect(installed).toContain('.sort(compareProviders)')
    expect(installed).toContain('providerIconUrl(row.entry.provider)')
    expect(installed).toContain('providerSupportsOAuth(row)')
    expect(installed).toMatch(/oauthProviderBadge:\s*["`]OAuth["`]/)
    // Harness 0.2 provides the native first-run injection; Desktop's editor
    // remains a provider picker, not a second automatically mounted dialog.
    expect(installed).toMatch(/const deepSeekOnboardingInjected\s*=/)
    expect(installed).not.toMatch(/,\s*DeepSeekOnboardingDialog\)/)
  })
})
