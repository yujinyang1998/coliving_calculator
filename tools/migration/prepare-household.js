import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, relative, isAbsolute, dirname } from 'node:path';
import { prepareHouseholdMigration, initialImportSQL, safeMigrationSummary } from './household-migration.js';

const args = process.argv.slice(2);
if (args.length !== 3) {
  console.error('Usage: node tools/migration/prepare-household.js <backup.json> <private-identities.json> <.private/output-prefix>');
  process.exitCode = 1;
} else {
  try {
    const [backupPath, identityPath, prefix] = args.map(path => resolve(path));
    const privateRoot = resolve('.private'), privateOutput = relative(privateRoot, prefix);
    if (!privateOutput || privateOutput.startsWith('..') || isAbsolute(privateOutput)) throw new Error('Prepared migration files must be written inside .private/.');
    const backup = JSON.parse(await readFile(backupPath, 'utf8')), mapping = JSON.parse(await readFile(identityPath, 'utf8'));
    const plan = await prepareHouseholdMigration(backup, mapping);
    await mkdir(dirname(prefix), { recursive: true });
    // Exclusive creation prevents accidental replacement of a previous backup.
    await writeFile(prefix + '.prepared.json', JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' });
    await writeFile(prefix + '.sql', initialImportSQL(plan), { flag: 'wx' });
    await writeFile(prefix + '.summary.json', JSON.stringify(safeMigrationSummary(plan), null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify(safeMigrationSummary(plan), null, 2));
    console.log('Prepared locally. No data was uploaded and the original backup remains unchanged.');
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'An input file is not valid JSON. No migration was prepared.'
      : error.message?.startsWith('ENOENT') ? 'An input file was not found.' : error.message);
    process.exitCode = 1;
  }
}
