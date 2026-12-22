import { readFileSync, writeFileSync } from 'node:fs';
const html = readFileSync('apps/desktop/index.html', 'utf8')
  .replace('/src/main.tsx', './main.js')
  .replace('</head>', '<link rel="stylesheet" href="./main.css" /></head>');
writeFileSync('dist/desktop/index.html', html);
