import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const MAX_LINES = 500;
const SCAN_DIRS = ['src', 'server', 'tests', 'scripts'];
const ROOT_FILES = ['server.ts', 'playwright.config.ts', 'vite.config.ts', 'vitest.config.ts', 'vitest.live.config.ts'];
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const REQUIRED_GITIGNORE_ENTRIES = ['agent_server_state.json', 'playwright-report/', 'test-results/'];
const SECRET_PATTERNS = [
  { name: 'Google API key', regex: /AIza[0-9A-Za-z\-_]{35}/ },
  { name: 'OpenAI/Stripe secret key', regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: 'GitHub PAT', regex: /\bghp_[A-Za-z0-9]{36}\b/ },
  { name: 'Private key block', regex: /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/ },
];

function walkFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(full));
    } else if (CODE_EXTS.has(path.extname(entry.name))) {
      files.push(full);
    }
  }
  return files;
}

const errors = [];
const warnings = [];
const filesToCheck = [
  ...SCAN_DIRS.flatMap((dir) => walkFiles(path.join(ROOT, dir))),
  ...ROOT_FILES.map((name) => path.join(ROOT, name)).filter((p) => fs.existsSync(p)),
];

for (const file of filesToCheck) {
  const rel = path.relative(ROOT, file);
  const content = fs.readFileSync(file, 'utf-8');
  const lineCount = content.split(/\r?\n/).length;
  if (lineCount > MAX_LINES) {
    errors.push(`[line-limit] ${rel} has ${lineCount} lines (max ${MAX_LINES}).`);
  }
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.regex.test(content)) {
      errors.push(`[secret-scan] Possible ${pattern.name} found in ${rel}.`);
    }
  }
}

const gitignorePath = path.join(ROOT, '.gitignore');
if (fs.existsSync(gitignorePath)) {
  const gitignore = fs.readFileSync(gitignorePath, 'utf-8');
  for (const entry of REQUIRED_GITIGNORE_ENTRIES) {
    if (!gitignore.includes(entry)) {
      errors.push(`[gitignore] ${entry} should be listed in .gitignore.`);
    }
  }
} else {
  errors.push('[gitignore] Missing .gitignore file.');
}

const tmpDir = path.join(ROOT, 'tmp');
if (fs.existsSync(tmpDir)) {
  const tmpEntries = fs.readdirSync(tmpDir);
  if (tmpEntries.length > 0) {
    warnings.push(`[tmp-scratch] tmp/ contains ${tmpEntries.length} file(s) (${tmpEntries.join(', ')}).`);
  }
}

if (warnings.length > 0) {
  console.warn('Guideline warnings:\n' + warnings.map((w) => `  - ${w}`).join('\n'));
}

if (errors.length > 0) {
  console.error('Guideline checks failed:\n' + errors.map((e) => `  - ${e}`).join('\n'));
  process.exit(1);
}

console.log(`All guideline checks passed (${filesToCheck.length} files: 500-line limit, secret scan, .gitignore).`);
