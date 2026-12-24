// Known-answer checks for the Azure guard: a copy written by another device is
// never replaced unasked, and the same data is not uploaded twice.
// Run with: npx esbuild scripts/verify-azure-guard.ts --bundle --platform=node --format=esm | node --input-type=module
import { azureCopyState, backupFingerprint } from '../src/utils/azureGuard';
import type { BackupData } from '../src/utils/backupPayload';

const eq = (label: string, actual: unknown, expected: unknown) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    console.log(`ok ${label}`);
};
const MON = 'Mon, 07 Jan 2030 10:00:00 GMT', TUE = 'Tue, 08 Jan 2030 10:00:00 GMT';
const at = (modified: string | null) => ({ exists: true, modified });
eq('nothing there', azureCopyState({ exists: false, modified: null }, { lastSync: null }), 'none');
eq('the copy it left', azureCopyState(at(MON), { knownCopy: MON, lastSync: '2030-01-07T10:00:01Z' }), 'known');
eq('written since by another device', azureCopyState(at(TUE), { knownCopy: MON, lastSync: '2030-01-07T10:00:01Z' }), 'newer');
eq('a wrong clock here changes nothing', azureCopyState(at(TUE), { knownCopy: MON, lastSync: '2031-01-01T00:00:00Z' }), 'newer');
eq('a device that never synced', azureCopyState(at(MON), { lastSync: null }), 'newer');
eq('older settings: its own last upload', azureCopyState(at(MON), { lastSync: '2030-01-07T09:59:50Z' }), 'known');
eq('older settings: a newer copy', azureCopyState(at(TUE), { lastSync: '2030-01-07T10:00:01Z' }), 'newer');
const data = (n: number) => ({ transactions: [{ id: n }], portfolios: [] }) as unknown as BackupData;
eq('same data, same fingerprint', await backupFingerprint(data(1)) === await backupFingerprint(data(1)), true);
eq('a change is seen', await backupFingerprint(data(1)) === await backupFingerprint(data(2)), false);
console.log('\nAll checks passed');
