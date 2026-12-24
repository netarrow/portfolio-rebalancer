import type { BackupData } from './backupPayload';

/**
 * Two devices, one copy on Azure, used in turn: before a device uploads, it has
 * to know whether the copy there is the one it last saw. The copy is told by
 * the date Azure gives it (Last-Modified), so clocks do not matter.
 */
export type AzureCopy =
    | 'none'    // nothing there yet
    | 'known'   // the one this device uploaded or restored last
    | 'newer';  // written since by another device: never replaced unasked

/** Settings saved before the copy was tracked only have the time of the last sync: a copy dated just around it is that one. */
export const LEGACY_TOLERANCE_MS = 2 * 60_000;

export const azureCopyState = (
    remote: { exists: boolean; modified: string | null },
    seen: { knownCopy?: string; lastSync: string | null },
): AzureCopy => {
    if (!remote.exists) return 'none';
    if (seen.knownCopy && remote.modified) return remote.modified === seen.knownCopy ? 'known' : 'newer';
    if (!seen.lastSync) return 'newer';
    if (!remote.modified) return 'known';
    return Date.parse(remote.modified) > Date.parse(seen.lastSync) + LEGACY_TOLERANCE_MS ? 'newer' : 'known';
};

/** Fingerprint of the data, sync stamp left out: the same data is not uploaded twice, or merely opening a device would make its copy the newest. */
export const backupFingerprint = async (data: BackupData): Promise<string> => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data)));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
};
