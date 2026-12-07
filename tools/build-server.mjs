import { readFileSync, writeFileSync } from 'node:fs';

const files = ['js/rng.js', 'js/rules.js', 'tools/server-entry.js'];
export function writeServer() {
  const sources = files.map((file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8').trimEnd());
  const bundled = '// Generated from ' + files.join(', ') + '.\n' +
    '(function () {\nvar self = globalThis;\n' + sources.join('\n\n') + '\n})();\n';
  writeFileSync(new URL('../score-script.js', import.meta.url), bundled);
}
