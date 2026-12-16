import { describe, expect, it, vi } from 'vitest';
import { DecryptedConnection } from '../channel-base/decrypted-connection';
import type { ApiConfig } from '../config';
import type { VkApiClient, VkLongPollResponse } from './vk-api.client';
import type { VkChannelAdapter } from './vk-channel.adapter';
import { VkPollingService } from './vk-polling.service';

function makeApiConfig(vkPollingEnabled = true): ApiConfig {
  return {
    databaseUrl: 'postgresql://localhost/test',
    jwtSecret: 'secret',
    port: 3000,
    nodeEnv: 'test',
    isProduction: false,
    telegramPolling: false,
    vkApiBaseUrl: 'http://127.0.0.1:9999',
    vkPollingEnabled,
  };
}

function makeAdapterMock(connections: DecryptedConnection[] = []) {
  return {
    registerPoller: vi.fn(),
    listPublishedConnections: vi.fn().mockResolvedValue(connections),
    handlePolledUpdate: vi.fn().mockResolvedValue(undefined),
  } as unknown as VkChannelAdapter;
}

describe('VkPollingService', () => {
  it('регистрирует себя в VkChannelAdapter и игнорирует запуск при vkPollingEnabled=false', async () => {
    const adapter = makeAdapterMock();
    const getLongPollServer = vi.fn();
    const service = new VkPollingService(
      makeApiConfig(false),
      adapter,
      { getLongPollServer } as unknown as VkApiClient,
    );

    expect(adapter.registerPoller).toHaveBeenCalledWith(service);
    await service.ensureBot('bot-1', 'tok-1', 777);
    await service.onApplicationBootstrap();
    expect(getLongPollServer).not.toHaveBeenCalled();
  });

  it('Long Poll: failed=1 обновляет ts, failed=2 перезапрашивает сервер, события передаются в адаптер', async () => {
    const adapter = makeAdapterMock();
    const getLongPollServer = vi
      .fn()
      .mockResolvedValueOnce({ server: 'http://lp/1', key: 'k1', ts: '10' })
      .mockResolvedValueOnce({ server: 'http://lp/2', key: 'k2', ts: '20' });

    let call = 0;
    let resolveDone!: () => void;
    const done = new Promise<void>((r) => {
      resolveDone = r;
    });

    const pollLongPoll = vi.fn(
      async (
        _server: string,
        _key: string,
        _ts: string,
        signal: AbortSignal,
      ): Promise<VkLongPollResponse> => {
        call += 1;
        if (call === 1) return { failed: 1, ts: '15' };
        if (call === 2) return { failed: 2 };
        if (call === 3) {
          return {
            ts: '21',
            updates: [
              {
                type: 'message_new',
                event_id: 'lp-e1',
                object: { message: { id: 1, peer_id: 50, from_id: 50, text: 'привет' } },
              },
            ],
          };
        }
        resolveDone();
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return {};
      },
    );

    const service = new VkPollingService(
      makeApiConfig(true),
      adapter,
      { getLongPollServer, pollLongPoll } as unknown as VkApiClient,
    );

    await service.ensureBot('bot-lp', 'vk-tok', 777);
    // Повторный вызов с тем же токеном и groupId не создаёт второй цикл
    await service.ensureBot('bot-lp', 'vk-tok', 777);
    await done;
    await service.beforeApplicationShutdown();

    expect(getLongPollServer).toHaveBeenCalledTimes(2);
    expect(pollLongPoll).toHaveBeenNthCalledWith(
      1,
      'http://lp/1',
      'k1',
      '10',
      expect.any(AbortSignal),
    );
    expect(pollLongPoll).toHaveBeenNthCalledWith(
      2,
      'http://lp/1',
      'k1',
      '15',
      expect.any(AbortSignal),
    );
    expect(pollLongPoll).toHaveBeenNthCalledWith(
      3,
      'http://lp/2',
      'k2',
      '20',
      expect.any(AbortSignal),
    );
    expect(adapter.handlePolledUpdate).toHaveBeenCalledTimes(1);
    expect(adapter.handlePolledUpdate).toHaveBeenCalledWith(
      'bot-lp',
      'vk-tok',
      expect.objectContaining({ type: 'message_new', event_id: 'lp-e1' }),
    );
  });

  it('stopBot(botId, oldToken) не останавливает цикл, уже перезапущенный с новым токеном', async () => {
    const adapter = makeAdapterMock();
    const signals: AbortSignal[] = [];
    const getLongPollServer = vi
      .fn()
      .mockResolvedValue({ server: 'http://lp', key: 'k', ts: '1' });
    const pollLongPoll = vi.fn(
      async (_s: string, _k: string, _ts: string, signal: AbortSignal) => {
        signals.push(signal);
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return {};
      },
    );

    const service = new VkPollingService(
      makeApiConfig(true),
      adapter,
      { getLongPollServer, pollLongPoll } as unknown as VkApiClient,
    );

    await service.startBot('bot-1', 'OLD_TOKEN', 100);
    await service.startBot('bot-1', 'NEW_TOKEN', 100);

    // Старый цикл прерван при смене токена, новый работает
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);

    // Остановка со старым токеном (например, из disconnect при смене токена) не трогает новый цикл
    await service.stopBot('bot-1', 'OLD_TOKEN');
    expect(signals[1].aborted).toBe(false);

    // Остановка с актуальным токеном прерывает цикл
    await service.stopBot('bot-1', 'NEW_TOKEN');
    expect(signals[1].aborted).toBe(true);
  });

  it('onApplicationBootstrap запускает только опубликованные LONG_POLL-подключения', async () => {
    const adapter = makeAdapterMock([
      new DecryptedConnection('b-lp', 'VK', 'PUBLISHED', 'tok-lp', {
        groupId: 10,
        mode: 'LONG_POLL',
      }),
      new DecryptedConnection('b-cb', 'VK', 'PUBLISHED', 'tok-cb', {
        groupId: 20,
        mode: 'CALLBACK',
        confirmationCode: 'c',
      }),
    ]);

    const getLongPollServer = vi
      .fn()
      .mockResolvedValue({ server: 'http://lp', key: 'k', ts: '1' });
    const pollLongPoll = vi.fn(
      async (_s: string, _k: string, _ts: string, signal: AbortSignal) => {
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return {};
      },
    );

    const service = new VkPollingService(
      makeApiConfig(true),
      adapter,
      { getLongPollServer, pollLongPoll } as unknown as VkApiClient,
    );

    await service.onApplicationBootstrap();
    await vi.waitFor(() => expect(getLongPollServer).toHaveBeenCalledTimes(1));
    expect(getLongPollServer).toHaveBeenCalledWith('tok-lp', 10);

    await service.beforeApplicationShutdown();
  });
});
