#!/usr/bin/env node
/**
 * Cross-platform i18n check script.
 * Extracts messages to a temp file and compares against the committed file
 * to ensure src/i18n/messages/en.json is up to date.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const projectDir = path.join(__dirname, '..');
const formatjs = require.resolve('@formatjs/cli/bin/formatjs');
const enFile = path.join(projectDir, 'src', 'i18n', 'messages', 'en.json');
// A directory of its own, so checks running at once in other worktrees can't swap or delete the file.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-check-'));
const tmpFile = path.join(tmpDir, 'en.json');

let committed;
let extracted;
try {
  execFileSync(
    process.execPath,
    [
      formatjs,
      'extract',
      'src/**/*.{ts,tsx}',
      '--ignore',
      '**/*.d.ts',
      '--out-file',
      tmpFile,
      '--flatten',
    ],
    { stdio: 'inherit', cwd: projectDir }
  );

  committed = fs.readFileSync(enFile, 'utf8');
  extracted = fs.readFileSync(tmpFile, 'utf8');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

if (JSON.stringify(JSON.parse(committed)) !== JSON.stringify(JSON.parse(extracted))) {
  console.error(
    'Error: src/i18n/messages/en.json is out of date. Run pnpm i18n:extract to update it.'
  );
  process.exit(1);
}
