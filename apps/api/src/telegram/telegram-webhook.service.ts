import { BadGatewayException, Inject, Injectable, Logger } from '@nestjs/common';
import { webhookSecret } from '../common/webhook-secret';
import { API_CONFIG, type ApiConfig } from '../config';
import { TelegramApiFactory } from './telegram-api.factory';
import { describeError } from './telegram-errors';

const ALLOWED_UPDATES: Array<'message' | 'callback_query'> = ['message', 'callback_query'];

// Подключение бота к Telegram
@Injectable()
export class TelegramWebhookService {
  private readonly logger = new Logger(TelegramWebhookService.name);

  constructor(
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly apiFactory: TelegramApiFactory,
  ) {}

  // Ошибка Telegram -> 502; состояние бота при этом не меняется
  async connect(botId: string, token: string): Promise<void> {
    try {
      const api = this.apiFactory.create(token);
      if (this.config.telegramPolling) {
        await api.deleteWebhook();
        // Сам polling запускает TelegramChannelAdapter через TelegramPollingService
        return;
      }
      if (!this.config.publicUrl) {
        throw new BadGatewayException('Не удалось подключить бота к Telegram: не задан PUBLIC_URL');
      }
      const url = `${this.config.publicUrl.replace(/\/+$/, '')}/webhook/telegram/${botId}`;
      await api.setWebhook(url, {
        secret_token: webhookSecret(botId),
        allowed_updates: ALLOWED_UPDATES,
      });
    } catch (err) {
      if (err instanceof BadGatewayException) throw err;
      throw new BadGatewayException(`Не удалось подключить бота к Telegram: ${describeError(err)}`);
    }
  }

  // Отключение best-effort: ошибки Telegram не мешают удалению бота или смене токена
  async disconnect(botId: string, token: string): Promise<void> {
    try {
      if (this.config.telegramPolling) {
        // Polling останавливает TelegramChannelAdapter через TelegramPollingService
        return;
      }
      await this.apiFactory.create(token).deleteWebhook();
    } catch (err) {
      const name = err instanceof Error ? err.name : 'UnknownError';
      this.logger.warn(`Не удалось отключить бота ${botId} от Telegram: ${name}`);
    }
  }
}
