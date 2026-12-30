import { describe, it, expect, vi } from 'vitest';
import { syncProductsToGoogleDriveBackup } from '../src/utils/driveBackup';
import { Product } from '../src/types';

const sampleProduct: Product = {
  id: 'p1',
  title: 'Test Item',
  url: 'https://www.amazon.pl/dp/B0CH8KJ5PW',
  currentPrice: 81.48,
  previousPrice: 142.43,
  lowestPrice: 81.48,
  currency: 'zł',
  inStock: true,
  lastChecked: '2026-08-29T18:40:11.986Z',
  priceHistory: [{ timestamp: '2026-08-29T18:40:11.986Z', price: 81.48 }],
  status: 'active',
};

describe('Google Drive JSON Backup Sync Helper', () => {
  it('skips backup when product list is empty or token is missing unless allowEmpty is set', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    expect(await syncProductsToGoogleDriveBackup([], 'tok-123', undefined, fetchMock as any)).toEqual({
      synced: false,
      skipped: true,
    });
    expect(await syncProductsToGoogleDriveBackup([sampleProduct], null, undefined, fetchMock as any)).toEqual({
      synced: false,
      skipped: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const deletedLast = await syncProductsToGoogleDriveBackup([], 'tok-123', undefined, fetchMock as any, {
      allowEmpty: true,
    });
    expect(deletedLast).toEqual({ synced: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('posts non-empty product list with Bearer token and logs success', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const logger = vi.fn();

    const result = await syncProductsToGoogleDriveBackup([sampleProduct], 'tok-123', logger, fetchMock as any);

    expect(result).toEqual({ synced: true });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/drive/backup',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer tok-123' }),
      })
    );
    expect(logger).toHaveBeenCalledWith('success', expect.stringContaining('1 product(s)'));
  });

  it('logs warning when Drive returns 401 expired token', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: 'expired' }),
    });
    const logger = vi.fn();

    const result = await syncProductsToGoogleDriveBackup([sampleProduct], 'expired-tok', logger, fetchMock as any);

    expect(result.synced).toBe(false);
    expect(result.error).toContain('expired');
    expect(logger).toHaveBeenCalledWith('warning', expect.any(String), expect.stringContaining('expired'));
  });

  it('handles network errors gracefully without throwing', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('Network down'));
    const logger = vi.fn();

    const result = await syncProductsToGoogleDriveBackup([sampleProduct], 'tok-123', logger, fetchMock as any);

    expect(result.synced).toBe(false);
    expect(result.error).toBe('Network down');
    expect(logger).toHaveBeenCalledWith('warning', expect.any(String), 'Network down');
  });
});
