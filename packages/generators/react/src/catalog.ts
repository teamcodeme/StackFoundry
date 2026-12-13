/**
 * Exact versions for the generated React apps, verified together (React 19.3, React Router 8.5, Vite 8.4,
 * Next.js 16.5, Vitest 5.1, TypeScript 6.0). Every package the generated web code imports must be listed; an unknown import
 * fails generation.
 */
export const WEB_CATALOG: Readonly<Record<string, string>> = Object.freeze({
  '@playwright/test': '1.66.0',
  '@types/node': '22.20.8',
  '@types/react': '19.3.3',
  '@types/react-dom': '19.3.0',
  '@vitejs/plugin-react': '6.3.1',
  jsdom: '31.2.0',
  next: '16.5.1',
  'oidc-client-ts': '3.5.0',
  react: '19.3.1',
  'react-dom': '19.3.1',
  'react-router': '8.5.4',
  typescript: '6.0.3',
  vite: '8.4.2',
  vitest: '5.1.2',
});

/** Packages needed without a static import in the app (peers, types, build and test tooling), per target. */
export const WEB_IMPLIED = Object.freeze({
  runtime: { react: ['react-dom'], next: ['react', 'react-dom'] } as Readonly<Record<string, readonly string[]>>,
  dev: {
    react: ['@types/react', '@types/react-dom', '@vitejs/plugin-react', 'typescript', 'vite', 'vitest', 'jsdom', '@playwright/test'],
    nextjs: ['@types/node', '@types/react', '@types/react-dom', '@vitejs/plugin-react', 'typescript', 'vitest', 'jsdom', '@playwright/test'],
  } as Readonly<Record<'react' | 'nextjs', readonly string[]>>,
});
