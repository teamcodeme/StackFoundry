/**
 * Exact versions for the generated React app, verified together (React 19.3, React Router 8.5, Vite 8.4,
 * Vitest 5.1, TypeScript 6.0). Every package the generated web code imports must be listed; an unknown import
 * fails generation.
 */
export const WEB_CATALOG: Readonly<Record<string, string>> = Object.freeze({
  '@playwright/test': '1.66.0',
  '@types/react': '19.3.3',
  '@types/react-dom': '19.3.0',
  '@vitejs/plugin-react': '6.3.1',
  jsdom: '31.2.0',
  'oidc-client-ts': '3.5.0',
  react: '19.3.1',
  'react-dom': '19.3.1',
  'react-router': '8.5.4',
  typescript: '6.0.3',
  vite: '8.4.2',
  vitest: '5.1.2',
});

/** Packages needed without a static import in the app (peers, types, build and test tooling). */
export const WEB_IMPLIED = Object.freeze({
  runtime: { react: ['react-dom'] } as Readonly<Record<string, readonly string[]>>,
  dev: ['@types/react', '@types/react-dom', '@vitejs/plugin-react', 'typescript', 'vite', 'vitest', 'jsdom', '@playwright/test'] as readonly string[],
});
