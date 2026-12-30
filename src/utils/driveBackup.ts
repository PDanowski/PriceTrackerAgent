import { Product } from '../types';

export type DriveBackupLogger = (
  type: 'info' | 'success' | 'warning' | 'error',
  message: string,
  details?: string
) => void;

export interface DriveBackupResult {
  synced: boolean;
  skipped?: boolean;
  error?: string;
}

export interface DriveBackupOptions {
  allowEmpty?: boolean;
}

/**
 * Syncs the current product list to Price_Tracker_Products_Backup.json on Google Drive.
 * Skips empty arrays by default so refreshes never accidentally wipe backups unless allowEmpty is true.
 */
export async function syncProductsToGoogleDriveBackup(
  products: Product[],
  token: string | null | undefined,
  addLog?: DriveBackupLogger,
  fetchImpl: typeof fetch = fetch,
  options: DriveBackupOptions = {}
): Promise<DriveBackupResult> {
  if (!Array.isArray(products) || (!options.allowEmpty && products.length === 0)) {
    return { synced: false, skipped: true };
  }
  if (!token) {
    return { synced: false, skipped: true };
  }

  try {
    const res = await fetchImpl('/api/drive/backup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ products, accessToken: token }),
    });

    if (res.ok) {
      addLog?.('success', `Synced Google Drive JSON backup (${products.length} product(s)).`);
      return { synced: true };
    }

    const errData = await res.json().catch(() => ({}));
    const errMsg =
      res.status === 401
        ? 'Google sign-in expired. Please sign in again to sync Drive backup.'
        : errData?.error || `Drive backup returned HTTP ${res.status}`;
    addLog?.('warning', 'Could not sync Google Drive JSON backup.', errMsg);
    return { synced: false, error: errMsg };
  } catch (err: any) {
    const errMsg = err?.message || 'Network error while syncing Google Drive backup';
    addLog?.('warning', 'Could not sync Google Drive JSON backup.', errMsg);
    return { synced: false, error: errMsg };
  }
}
