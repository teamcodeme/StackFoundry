/**
 * Exact versions for the generated web app (verified together: Angular 22.3 needs TypeScript >=6.0 <6.1).
 * Every package the generated web code imports must be listed; an unknown import fails generation.
 */
export const WEB_CATALOG: Readonly<Record<string, string>> = Object.freeze({
  '@angular/build': '22.3.1',
  '@angular/cdk': '22.3.3',
  '@angular/cli': '22.3.1',
  '@angular/common': '22.3.3',
  '@angular/compiler': '22.3.3',
  '@angular/compiler-cli': '22.3.3',
  '@angular/core': '22.3.3',
  '@angular/forms': '22.3.3',
  '@angular/material': '22.3.3',
  '@angular/platform-browser': '22.3.3',
  '@angular/router': '22.3.3',
  '@playwright/test': '1.66.0',
  jsdom: '31.2.0',
  'oidc-client-ts': '3.5.0',
  rxjs: '7.8.2',
  tslib: '2.9.1',
  typescript: '6.0.3',
  vitest: '5.1.2',
});

/** Packages needed without a static import (peers, the compiler, build and test tooling). */
export const WEB_IMPLIED = Object.freeze({
  runtime: { '@angular/core': ['@angular/compiler', 'rxjs', 'tslib'], '@angular/material': ['@angular/cdk'] } as Readonly<Record<string, readonly string[]>>,
  dev: ['@angular/build', '@angular/cli', '@angular/compiler-cli', 'typescript', 'vitest', 'jsdom', '@playwright/test'] as readonly string[],
});
