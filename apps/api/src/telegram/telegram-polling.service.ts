import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Bot } from 'grammy';
import { API_CONFIG, type ApiConfig } from '../config';
import { TelegramChannelAdapter, type TelegramPoller } from './telegram-channel.adapter';
import { telegramClientOptions } from './telegram-client-options';
import { errorName } from './telegram-errors';

interface PollingEntry {
  token: string;
  bot: Bot;
}

// Управление циклами long polling Telegram-ботов (при TELEGRAM_POLLING=1)
@Injectable()
export class TelegramPollingService
  implements TelegramPoller, OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(TelegramPollingService.name);
  private readonly bots = new Map<string, PollingEntry>();

  constructor(
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly adapter: TelegramChannelAdapter,
  ) {
    this.adapter.registerPoller(this);
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.telegramPolling) return;
    const connections = await this.adapter.listPublishedConnections();
    for (const conn of connections) {
      await this.ensureBot(conn.botId, conn.token);
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    const entries = [...this.bots.values()];
    this.bots.clear();
    await Promise.all(entries.map(({ bot }) => bot.stop().catch(() => undefined)));
  }

  async ensureBot(botId: string, token: string): Promise<void> {
    if (!token) return;
    const existing = this.bots.get(botId);
    if (existing?.token === token) return;
    if (existing) {
      this.bots.delete(botId);
      await existing.bot.stop().catch(() => undefined);
    }

    const client = telegramClientOptions(this.config.telegramProxy);
    const bot = new Bot(token, client ? { client } : undefined);
    bot.use(async (ctx) => {
      try {
        await this.adapter.handlePolledUpdate(botId, token, ctx.update);
      } catch (err) {
        this.logger.error(`Ошибка приёма обновления бота ${botId}: ${errorName(err)}`);
      }
    });

    this.bots.set(botId, { token, bot });
    // Polling в фоне; сбой логируется без токена, без автоперезапуска
    void bot.start().catch((err: unknown) => {
      this.logger.error(`Polling бота ${botId} остановлен: ${errorName(err)}`);
    });
    this.logger.log(`Long polling запущен для бота ${botId}`);
  }

  // Защита от смены токена: при переданном token останавливает цикл только если токен совпадает
  async stopBot(botId: string, token?: string): Promise<void> {
    const entry = this.bots.get(botId);
    if (!entry) return;
    if (token !== undefined && entry.token !== token) return;
    this.bots.delete(botId);
    await entry.bot.stop().catch(() => undefined);
  }
}
