import { build } from 'esbuild';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = resolve(root, 'dist');

// Overwrite-in-place build; no deletion step (stale files are replaced by name).
mkdirSync(out, { recursive: true });

const common = {
  bundle: true,
  minify: true,
  target: ['chrome116', 'edge116'],
  legalComments: 'none',
  logLevel: 'info',
};

// Background service worker (classic SW, IIFE)
await build({
  ...common,
  entryPoints: [resolve(root, 'src/background.ts')],
  outfile: resolve(out, 'background.js'),
  format: 'iife',
});

// Content script (classic, IIFE, no shared chunks)
await build({
  ...common,
  entryPoints: [resolve(root, 'src/content/index.ts')],
  outfile: resolve(out, 'content.js'),
  format: 'iife',
});

// Extension pages (popup / library)
await build({
  ...common,
  entryPoints: {
    popup: resolve(root, 'src/popup/main.tsx'),
    library: resolve(root, 'src/library/main.tsx'),
    welcome: resolve(root, 'src/welcome/main.tsx'),
  },
  outdir: out,
  format: 'iife',
  splitting: false,
});

cpSync(resolve(root, 'static'), out, { recursive: true });

const page = (title, js) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
<div id="root"></div>
<script src="${js}"></script>
</body>
</html>
`;
writeFileSync(resolve(out, 'popup.html'), page('Marklet', 'popup.js'));
writeFileSync(resolve(out, 'library.html'), page('Marklet Library', 'library.js'));
writeFileSync(resolve(out, 'welcome.html'), page('Welcome to Marklet', 'welcome.js'));

console.log('Marklet build complete -> dist/');
