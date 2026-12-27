// src/lib/monid/__tests__/ts-loader.mjs
// Hook ligero para Node 22.15+/25+ que resuelve alias `@/*` e imports relativos sin extensión `.ts`
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const candidateBase = path.join(frontendRoot, 'src', specifier.slice(2));
      for (const ext of ['', '.ts', '.tsx', '/index.ts']) {
        if (existsSync(candidateBase + ext)) {
          return nextResolve(pathToFileURL(candidateBase + ext).href, context);
        }
      }
    }

    if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const candidateBase = path.resolve(parentDir, specifier);
      for (const ext of ['', '.ts', '.tsx', '/index.ts']) {
        if (existsSync(candidateBase + ext) && (ext !== '' || specifier.endsWith('.ts') || specifier.endsWith('.mjs'))) {
          return nextResolve(pathToFileURL(candidateBase + ext).href, context);
        }
      }
    }

    return nextResolve(specifier, context);
  },
});
