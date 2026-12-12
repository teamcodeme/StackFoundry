import { readSelection } from './read-selection.js';
/** Phase 0 backend selection only. No provider is executable yet. */
export const BACKEND_PROFILES = Object.freeze([
  { language: 'nodejs', framework: 'nestjs', provider: 'native' },
  { language: 'golang', framework: 'gin-kratos', provider: 'go-duck' },
  { language: 'golang', framework: 'gin', provider: 'native' },
  { language: 'java', framework: 'spring-boot', provider: 'jhipster' },
  { language: 'java', framework: 'spring-boot', provider: 'native' },
  { language: 'python', framework: 'fastapi', provider: 'native' },
  { language: 'php', framework: 'laravel', provider: 'native' },
] as const);
for (const profile of BACKEND_PROFILES) Object.freeze(profile);

export type BackendSelection = typeof BACKEND_PROFILES[number];
export type BackendLanguage = BackendSelection['language'];
export const DEFAULT_BACKEND = BACKEND_PROFILES[0];

export interface BackendPlan {
  readonly selection: BackendSelection;
  readonly outputRoot: 'apps/api';
  readonly ownership: 'native-layout' | 'reserved-native-target' | 'external-provider';
  readonly adapter: string;
  readonly requiresVerifiedVersion: boolean;
  readonly status: 'layout-only' | 'planned';
}

/** Match the full tuple, never silently downgrade a provider/framework. */
export function planBackend(selection: unknown = DEFAULT_BACKEND): BackendPlan {
  const input = readSelection(selection, ['language', 'framework', 'provider'], 'backend selection');
  const match = BACKEND_PROFILES.find(profile =>
    profile.language === input.language && profile.framework === input.framework &&
    profile.provider === input.provider);
  if (!match) throw new Error('Unsupported backend language/framework/provider combination');
  const external = match.provider !== 'native';
  const node = match.language === 'nodejs';
  const adapter = external ? 'integration-' + match.provider : ({
    nodejs: 'generator-nest',
    golang: 'generator-go',
    java: 'generator-java',
    python: 'generator-python',
    php: 'generator-laravel',
  })[match.language];
  return {
    selection: { ...match },
    outputRoot: 'apps/api',
    ownership: external ? 'external-provider' : node ? 'native-layout' : 'reserved-native-target',
    adapter,
    requiresVerifiedVersion: external,
    status: node ? 'layout-only' : 'planned',
  };
}
