import { readFileSync } from 'node:fs';

const readLocalSql = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const settings = "SET LOCAL lock_timeout = '4s';\nSET LOCAL statement_timeout = '45s';\nSET LOCAL search_path = public, pg_temp;\n";
const controlStatement = /^\s*(?:BEGIN|COMMIT|ROLLBACK|ABORT|START TRANSACTION)(?:[ \t]+(?:WORK|TRANSACTION))?\s*;/im;

function migrationBody(path) {
  const transaction = readLocalSql(path).match(/^\s*BEGIN;\n([\s\S]+)\nCOMMIT;\s*$/);
  if (!transaction || controlStatement.test(transaction[1])) {
    throw new Error(`Review transaction boundaries in ${path}`);
  }
  return transaction[1];
}

const mode = process.argv[2];
if (!['--installed', '--migration', '--apply'].includes(mode)) {
  throw new Error('Usage: node scripts/release-2231-preflight.mjs --migration|--installed|--apply');
}

const assertions = readLocalSql('../tests/fixtures/2231-production-assertions.sql');
if (!/\nROLLBACK;\s*$/.test(assertions) || controlStatement.test(assertions.replace(/\nROLLBACK;\s*$/, ''))) {
  throw new Error('Production diagnostics assertions must end in ROLLBACK and never commit');
}

if (mode === '--installed') {
  process.stdout.write('BEGIN READ ONLY;\n' + settings + assertions);
} else {
  // Both functions and their dependencies must be installed or rolled back together.
  const migrations = [
    '../migrations/20261222_production_diagnostics.sql',
    '../migrations/20261223_worker_output_diagnostics.sql',
  ].map(migrationBody).join('\n');
  const ending = mode === '--apply' ? 'COMMIT;\n' : assertions;
  process.stdout.write('BEGIN;\n' + settings + migrations + '\n' + ending);
}
