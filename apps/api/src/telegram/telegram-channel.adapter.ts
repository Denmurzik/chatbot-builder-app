import type { OutboundDelivery } from '@chatbot/model';
import { BadGatewayException, Inject, Injectable, Logger } from '@nestjs/common';
import { GrammyError } from 'grammy';
import { BaseChannelAdapter } from '../channel-base/base-channel.adapter';
import type { DecryptedConnection } from '../channel-base/decrypted-connection';
import type {
  SingleMessengerAdminAdapter,
  VerifiedMessengerInfo,
} from '../common/messenger-admin.port';
import { API_CONFIG, type ApiConfig } from '../config';
import { TelegramApiFactory } from './telegram-api.factory';
import { errorName } from './telegram-errors';
import { TelegramFormatter } from './telegram-formatter';
import { TelegramWebhookService } from './telegram-webhook.service';
import { TelegramUpdateMapper, type TelegramUpdate } from './update-mapper';

// Узкий интерфейс long polling, который TelegramPollingService регистрирует в адаптере
export interface TelegramPoller {
  ensureBot(botId: string, token: string): Promise<void>;
  stopBot(botId: string, token?: string): Promise<void>;
}

// Адаптер канала Telegram: приём webhook/polling, исходящая доставка сообщений и администрирование
@Injectable()
export class TelegramChannelAdapter
  extends BaseChannelAdapter
  implements SingleMessengerAdminAdapter
{
  readonly messenger = 'TELEGRAM' as const;
  private readonly logger = new Logger(TelegramChannelAdapter.name);
  private poller: TelegramPoller | null = null;

  constructor(
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly apiFactory: TelegramApiFactory,
    private readonly webhook: TelegramWebhookService,
    private readonly formatter: TelegramFormatter,
    private readonly mapper: TelegramUpdateMapper,
  ) {
    super('TELEGRAM');
  }

  registerPoller(poller: TelegramPoller): void {
    this.poller = poller;
  }

  // Проверка токена вызовом getMe: 401/404 -> null, прочие ошибки -> 502
  async verifyToken(token: string): Promise<VerifiedMessengerInfo | null> {
    try {
      const me = await this.apiFactory.create(token).getMe();
      return { username: me.username ?? '' };
    } catch (err) {
      if (err instanceof GrammyError && (err.error_code === 401 || err.error_code === 404)) {
        return null;
      }
      throw new BadGatewayException('Telegram недоступен, попробуйте позже');
    }
  }

  async connect(botId: string, token: string): Promise<void> {
    await this.webhook.connect(botId, token);
    if (this.config.telegramPolling) {
      await this.poller?.ensureBot(botId, token);
    }
  }

  async disconnect(botId: string, token: string): Promise<void> {
    await this.poller?.stopBot(botId, token);
    await this.webhook.disconnect(botId, token);
  }

  listPublishedConnections(): Promise<DecryptedConnection[]> {
    return this.repository.findPublishedConnections('TELEGRAM');
  }

  async handleWebhook(botId: string, update: TelegramUpdate): Promise<boolean> {
    const conn = await this.repository.findPublishedTelegramBot(botId);
    if (!conn) return false;
    return this.processUpdate(botId, conn.token, update);
  }

  // Приём обновления из long polling без повторного чтения bot.status (исключает гонку после publish)
  async handlePolledUpdate(
    botId: string,
    token: string,
    update: TelegramUpdate,
  ): Promise<boolean> {
    return this.processUpdate(botId, token, update);
  }

  protected async deliverOutbound(delivery: OutboundDelivery): Promise<void> {
    if (delivery.channel !== 'TELEGRAM') return;
    if (delivery.messages.length === 0) return;

    const conn = await this.repository.findConnection(delivery.botId, 'TELEGRAM');
    if (!conn || conn.token.length === 0) {
      this.logger.warn(
        `Не удалось доставить сообщение: у бота ${delivery.botId} нет подключения к Telegram`,
      );
      return;
    }

    let chatId: number;
    try {
      chatId = this.formatter.parseChatId(delivery.chatId);
    } catch (err) {
      this.logger.error(
        `Некорректный chatId при отправке в Telegram для бота ${delivery.botId}: ${errorName(err)}`,
      );
      return;
    }

    const api = this.apiFactory.create(conn.token);
    for (const msg of delivery.messages) {
      const formatted = this.formatter.formatMessage(msg);
      try {
        if (formatted.reply_markup) {
          await api.sendMessage(chatId, formatted.text, {
            reply_markup: formatted.reply_markup,
          });
        } else {
          await api.sendMessage(chatId, formatted.text);
        }
      } catch (err) {
        this.logger.error(
          `Ошибка отправки сообщения в Telegram для бота ${delivery.botId}: ${errorName(err)}`,
        );
        // Прерываем цикл на первой ошибке, чтобы последующие сообщения не обогнали упавшее
        break;
      }
    }
  }

  private async processUpdate(
    botId: string,
    token: string,
    update: TelegramUpdate,
  ): Promise<boolean> {
    const mapped = this.mapper.map(botId, update);
    if (mapped) {
      await this.enqueueInbound(mapped.event, mapped.jobId);
    }
    if (update.callback_query?.id && token.length > 0) {
      await this.answerCallback(botId, token, update.callback_query.id);
    }
    return mapped !== null;
  }

  // Снимает индикатор загрузки на кнопке; сбой не должен ломать приём события
  private async answerCallback(
    botId: string,
    token: string,
    callbackQueryId: string,
  ): Promise<void> {
    try {
      await this.apiFactory.create(token).answerCallbackQuery(callbackQueryId);
    } catch (err) {
      this.logger.warn(
        `Не удалось ответить на нажатие кнопки бота ${botId}: ${errorName(err)}`,
      );
    }
  }
}
