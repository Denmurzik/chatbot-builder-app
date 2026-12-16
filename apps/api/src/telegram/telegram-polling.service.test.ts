import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DecryptedConnection } from '../channel-base/decrypted-connection';
import type { ApiConfig } from '../config';
import type { TelegramChannelAdapter } from './telegram-channel.adapter';

interface MockBotInstance {
  token: string;
  options: unknown;
  middleware: ((ctx: { update: unknown }) => Promise<void>) | null;
  use: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

const { createdBots, BotMock } = vi.hoisted(() => {
  const instances: MockBotInstance[] = [];
  const Ctor = vi.fn((token: string, options?: unknown) => {
    const inst: MockBotInstance = {
      token,
      options,
      middleware: null,
      use: vi.fn((fn: (ctx: { update: unknown }) => Promise<void>) => {
        inst.middleware = fn;
      }),
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
    };
    instances.push(inst);
    return inst;
  });
  return { createdBots: instances, BotMock: Ctor };
});

vi.mock('grammy', () => ({
  Bot: BotMock,
}));

import { TelegramPollingService } from './telegram-polling.service';

function createService(telegramPolling = true) {
  const config = { telegramPolling } as ApiConfig;
  const adapter = {
    registerPoller: vi.fn(),
    listPublishedConnections: vi.fn().mockResolvedValue([]),
    handlePolledUpdate: vi.fn().mockResolvedValue(true),
  } as unknown as TelegramChannelAdapter;
  const service = new TelegramPollingService(config, adapter);
  return { service, adapter };
}

describe('TelegramPollingService', () => {
  beforeEach(() => {
    createdBots.length = 0;
    BotMock.mockClear();
  });

  it('регистрирует себя в TelegramChannelAdapter в конструкторе', () => {
    const { service, adapter } = createService();
    expect(adapter.registerPoller).toHaveBeenCalledWith(service);
  });

  it('ensureBot запускает polling, передаёт обновления в handlePolledUpdate и игнорирует повторный вызов с тем же токеном', async () => {
    const { service, adapter } = createService();

    await service.ensureBot('bot-1', 'tok-1');
    await service.ensureBot('bot-1', 'tok-1');

    expect(createdBots).toHaveLength(1);
    expect(createdBots[0]!.token).toBe('tok-1');
    expect(createdBots[0]!.start).toHaveBeenCalledTimes(1);

    const update = { update_id: 42 };
    await createdBots[0]!.middleware?.({ update });
    expect(adapter.handlePolledUpdate).toHaveBeenCalledWith('bot-1', 'tok-1', update);
  });

  it('смена токена: ensureBot(NEW) останавливает старый, а последующий stopBot(OLD) НЕ убивает новый цикл', async () => {
    const { service } = createService();

    await service.ensureBot('bot-1', 'OLD_TOKEN');
    const oldBot = createdBots[0]!;

    await service.ensureBot('bot-1', 'NEW_TOKEN');
    const newBot = createdBots[1]!;

    expect(oldBot.stop).toHaveBeenCalledTimes(1);
    expect(newBot.start).toHaveBeenCalledTimes(1);

    // Имитируем disconnect(botId, OLD_TOKEN) после connect(botId, NEW_TOKEN)
    await service.stopBot('bot-1', 'OLD_TOKEN');
    expect(newBot.stop).not.toHaveBeenCalled();

    // Остановка с актуальным токеном останавливает новый цикл
    await service.stopBot('bot-1', 'NEW_TOKEN');
    expect(newBot.stop).toHaveBeenCalledTimes(1);
  });

  it('stopBot без указания токена останавливает активного бота', async () => {
    const { service } = createService();
    await service.ensureBot('bot-1', 'tok-1');
    await service.stopBot('bot-1');
    expect(createdBots[0]!.stop).toHaveBeenCalledTimes(1);
  });

  it('onApplicationBootstrap запускает polling для опубликованных подключений при telegramPolling=true', async () => {
    const { service, adapter } = createService(true);
    vi.mocked(adapter.listPublishedConnections).mockResolvedValue([
      new DecryptedConnection('b1', 'TELEGRAM', 'PUBLISHED', 'tok-1'),
      new DecryptedConnection('b2', 'TELEGRAM', 'PUBLISHED', 'tok-2'),
    ]);

    await service.onApplicationBootstrap();
    expect(createdBots.map((b) => b.token)).toEqual(['tok-1', 'tok-2']);

    await service.beforeApplicationShutdown();
    expect(createdBots[0]!.stop).toHaveBeenCalledTimes(1);
    expect(createdBots[1]!.stop).toHaveBeenCalledTimes(1);
  });

  it('onApplicationBootstrap ничего не делает при telegramPolling=false', async () => {
    const { service, adapter } = createService(false);
    await service.onApplicationBootstrap();
    expect(adapter.listPublishedConnections).not.toHaveBeenCalled();
    expect(createdBots).toHaveLength(0);
  });
});
