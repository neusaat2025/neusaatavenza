import { beforeEach, expect, it, vi } from 'vitest';
const { incr } = vi.hoisted(() => ({ incr: vi.fn() }));
vi.mock('../queues.js', () => ({ redis: { incr } }));
const { bumpLiveVersion } = await import('./live-cache.js');
beforeEach(() => { vi.resetAllMocks(); });
it('coalesces concurrent invalidations and releases the slot afterwards', async () => {
  let release!: () => void;
  incr.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve; }));
  const first = bumpLiveVersion('tenant');
  const second = bumpLiveVersion('tenant');
  expect(incr).toHaveBeenCalledTimes(1);
  release(); await Promise.all([first, second]);
  incr.mockResolvedValueOnce(2);
  await bumpLiveVersion('tenant');
  expect(incr).toHaveBeenCalledTimes(2);
});
it('preserves the best-effort contract on cache failure', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  incr.mockRejectedValueOnce(new Error('offline'));
  await expect(bumpLiveVersion('other')).resolves.toBeUndefined();
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('live_cache_invalidation_failed'));
  warning.mockRestore();
});
