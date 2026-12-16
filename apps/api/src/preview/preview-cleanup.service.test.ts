import { describe, expect, it, vi } from 'vitest';
import type { ChannelRepository } from '../channel-base/channel.repository';
import { PreviewCleanupService } from './preview-cleanup.service';

describe('PreviewCleanupService', () => {
  it('pruneExpired вычисляет cutoff и делегирует удаление в ChannelRepository', async () => {
    const pruneExpiredPreviewContexts = vi.fn(async (_cutoff: Date) => 4);
    const repository = { pruneExpiredPreviewContexts } as unknown as ChannelRepository;
    const service = new PreviewCleanupService(repository);

    const before = Date.now();
    const deleted = await service.pruneExpired(10_000);
    const after = Date.now();

    expect(deleted).toBe(4);
    expect(pruneExpiredPreviewContexts).toHaveBeenCalledTimes(1);
    const cutoff = pruneExpiredPreviewContexts.mock.calls[0]?.[0];
    expect(cutoff).toBeInstanceOf(Date);
    expect(cutoff?.getTime()).toBeGreaterThanOrEqual(before - 10_000);
    expect(cutoff?.getTime()).toBeLessThanOrEqual(after - 10_000);
  });

  it('onModuleInit не запускает интервал в NODE_ENV=test и onModuleDestroy безопасен', () => {
    const repository = {
      pruneExpiredPreviewContexts: vi.fn(async () => 0),
    } as unknown as ChannelRepository;
    const service = new PreviewCleanupService(repository);

    service.onModuleInit();
    expect(() => service.onModuleDestroy()).not.toThrow();
  });
});
