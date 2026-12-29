const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const ts = require('typescript');

const source = readFileSync('src/app/ops-pulse/team-ops/losses/page.tsx', 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

for (const cutoff of ['', 'recoverable']) {
  test(`Losses opens pending disputes ${cutoff ? 'during' : 'before'} the recovery window`, () => {
    const page = {};
    const destinations = [];
    const modules = {
      'next/navigation': { redirect: url => destinations.push(url) },
      '@/lib/ops-pulse/loss-recovery-controls': { defaultLossFilter: () => cutoff },
    };
    new Function('exports', 'require', outputText)(page, id => modules[id]);
    page.default();
    assert.deepEqual(destinations, ['/team-ops/losses/nl?view=initial']);
  });
}
