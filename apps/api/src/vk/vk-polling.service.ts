import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { API_CONFIG, type ApiConfig } from '../config';
import { VkApiClient } from './vk-api.client';
import { VkChannelAdapter, type VkPoller } from './vk-channel.adapter';

const RETRY_DELAY_MS = 1000;

interface PollingEntry {
  token: string;
  groupId: number;
  controller: AbortController;
  loop: Promise<void>;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

// Сервис циклов VK Bots Long Poll: жизненный цикл подключённых ботов и корректная остановка при завершении
@Injectable()
export class VkPollingService implements VkPoller, OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(VkPollingService.name);
  private readonly entries = new Map<string, PollingEntry>();

  constructor(
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly adapter: VkChannelAdapter,
    private readonly vkApi: VkApiClient,
  ) {
    this.adapter.registerPoller(this);
  }

  // Запускает (или перезапускает при смене токена/группы) цикл Long Poll для бота
  async ensureBot(botId: string, token: string, groupId: number): Promise<void> {
    if (!this.config.vkPollingEnabled) return;

    const existing = this.entries.get(botId);
    if (existing) {
      if (existing.token === token && existing.groupId === groupId) {
        return;
      }
      await this.stopBot(botId);
    }

    const controller = new AbortController();
    const loop = this.runLoop(botId, token, groupId, controller.signal);
    this.entries.set(botId, { token, groupId, controller, loop });
    this.logger.log(`VK Bots Long Poll запущен для бота ${botId} (группа ${groupId})`);
  }
  
  startBot(botId: string, token: string, groupId: number): Promise<void> {
    return this.ensureBot(botId, token, groupId);
  }

  // Останавливает цикл Long Poll; если передан token, останавливает только при совпадении с активным токеном
  async stopBot(botId: string, token?: string): Promise<void> {
    const entry = this.entries.get(botId);
    if (!entry) return;
    if (token !== undefined && entry.token !== token) {
      return;
    }
    this.entries.delete(botId);
    entry.controller.abort();
    await entry.loop.catch(() => undefined);
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.vkPollingEnabled) return;
    const connections = await this.adapter.listPublishedConnections();
    for (const conn of connections) {
      if (conn.vk?.mode === 'LONG_POLL' && conn.vk.groupId) {
        await this.ensureBot(conn.botId, conn.token, conn.vk.groupId);
      }
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    const active = [...this.entries.values()];
    this.entries.clear();
    for (const entry of active) {
      entry.controller.abort();
    }
    await Promise.all(active.map((entry) => entry.loop.catch(() => undefined)));
  }

  private async runLoop(
    botId: string,
    token: string,
    groupId: number,
    signal: AbortSignal,
  ): Promise<void> {
    let serverInfo: { key: string; server: string; ts: string } | null = null;

    while (!signal.aborted) {
      try {
        if (!serverInfo) {
          serverInfo = await this.vkApi.getLongPollServer(token, groupId);
          if (signal.aborted) break;
        }

        const res = await this.vkApi.pollLongPoll(
          serverInfo.server,
          serverInfo.key,
          serverInfo.ts,
          signal,
        );
        if (signal.aborted) break;

        if (res.failed === 1) {
          if (res.ts !== undefined) serverInfo = { ...serverInfo, ts: res.ts };
          continue;
        }
        if (res.failed === 2 || res.failed === 3) {
          serverInfo = null;
          continue;
        }

        if (res.ts !== undefined) serverInfo = { ...serverInfo, ts: res.ts };

        for (const update of res.updates ?? []) {
          if (signal.aborted) break;
          await this.adapter.handlePolledUpdate(botId, token, update);
        }
      } catch (err) {
        if (signal.aborted) break;
        this.logger.warn(
          `Ошибка VK Long Poll для бота ${botId}: ${err instanceof Error ? err.name : 'UnknownError'}`,
        );
        serverInfo = null;
        await abortableDelay(RETRY_DELAY_MS, signal);
      }
    }
  }
}
