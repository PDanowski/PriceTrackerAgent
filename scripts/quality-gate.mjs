import { spawnSync } from 'node:child_process';

const args = new Set(process.argv.slice(2));
const fastMode = args.has('--fast');
const skipE2e = fastMode || args.has('--skip-e2e');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const steps = [
  { name: 'Guidelines', script: 'check:guidelines' },
  { name: 'Typecheck', script: 'lint' },
  { name: 'Unit tests', script: 'test' },
  ...(!fastMode ? [{ name: 'Production build', script: 'build' }] : []),
  ...(!skipE2e ? [{ name: 'E2E tests', script: 'test:e2e' }] : []),
];

const results = [];
let failed = false;

for (const step of steps) {
  console.log(`\n=== [quality-gate] ${step.name} (npm run ${step.script}) ===`);
  const start = Date.now();
  const proc = spawnSync(npmCmd, ['run', step.script], { stdio: 'inherit' });
  const durationSec = ((Date.now() - start) / 1000).toFixed(1);
  const ok = proc.status === 0;
  results.push({ name: step.name, ok, durationSec });
  if (!ok) {
    failed = true;
    break;
  }
}

console.log('\n=== [quality-gate] Summary ===');
for (const r of results) {
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(18)} ${r.durationSec}s`);
}

if (failed) {
  console.error('\nQuality gate failed.');
  process.exit(1);
}

console.log(`\nAll ${results.length} quality gates passed.`);
