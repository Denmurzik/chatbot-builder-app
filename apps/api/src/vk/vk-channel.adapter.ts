import { timingSafeEqual } from 'node:crypto';
import type { OutboundDelivery } from '@chatbot/model';
import {
  BadGatewayException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { BaseChannelAdapter, type BaseChannelDeps } from '../channel-base/base-channel.adapter';
import type { DecryptedConnection } from '../channel-base/decrypted-connection';
import type {
  MessengerConnectConfig,
  SingleMessengerAdminAdapter,
  VerifiedMessengerInfo,
} from '../common/messenger-admin.port';
import { API_CONFIG, type ApiConfig } from '../config';
import { VkApiClient, VkApiError } from './vk-api.client';
import { VkFormatter } from './vk-formatter';
import {
  VkUpdateMapper,
  type VkMessageEventObject,
  type VkUpdate,
} from './vk-update-mapper';

// Коды ошибок VK API, означающие недействительный токен, отсутствие прав или неверный group_id
const INVALID_TOKEN_CODES = new Set([5, 15, 27, 100, 113]);

// Узкий интерфейс для управления циклами Bots Long Poll (разрывает цикл DI между адаптером и polling-сервисом)
export interface VkPoller {
  ensureBot(botId: string, token: string, groupId: number): Promise<void>;
  stopBot(botId: string, token?: string): Promise<void>;
}

// Тело запроса VK Callback API
export interface VkCallbackBody {
  type?: string;
  group_id?: number;
  secret?: string;
  [key: string]: unknown;
}

function secretsEqual(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Адаптер канала ВКонтакте: приём Callback API и Long Poll, исходящая доставка и администрирование
@Injectable()
export class VkChannelAdapter extends BaseChannelAdapter implements SingleMessengerAdminAdapter {
  readonly messenger = 'VK' as const;
  private readonly logger = new Logger(VkChannelAdapter.name);
  private poller: VkPoller | null = null;

  constructor(
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly vkApi: VkApiClient,
    private readonly formatter: VkFormatter,
    private readonly mapper: VkUpdateMapper,
    @Optional() deps?: BaseChannelDeps,
  ) {
    super('VK', deps);
  }

  // Регистрирует сервис Long Poll (вызывается из конструктора VkPollingService)
  registerPoller(poller: VkPoller): void {
    this.poller = poller;
  }

  async verifyToken(
    token: string,
    config?: MessengerConnectConfig,
  ): Promise<VerifiedMessengerInfo | null> {
    try {
      const group = await this.vkApi.getGroupById(token, config?.groupId);
      if (config?.groupId !== undefined && group.id !== config.groupId) {
        return null;
      }
      return {
        groupId: group.id,
        groupName: group.name,
        username: group.screenName,
      };
    } catch (err) {
      if (err instanceof VkApiError && INVALID_TOKEN_CODES.has(err.code)) {
        return null;
      }
      throw new BadGatewayException('VK недоступен, попробуйте позже');
    }
  }

  async connect(botId: string, token: string, config?: MessengerConnectConfig): Promise<void> {
    if (this.config.vkPollingEnabled && config?.mode === 'LONG_POLL' && config.groupId) {
      await this.poller?.ensureBot(botId, token, config.groupId);
      return;
    }
    // При переключении на CALLBACK или отключении VK_POLLING останавливаем возможный старый цикл Long Poll
    await this.poller?.stopBot(botId);
  }

  async disconnect(botId: string, token: string): Promise<void> {
    await this.poller?.stopBot(botId, token);
  }

  // Возвращает опубликованные подключения VK (используется VkPollingService на старте)
  listPublishedConnections(): Promise<DecryptedConnection[]> {
    return this.repository.findPublishedConnections('VK');
  }

  // Обработка входящего запроса VK Callback API
  async handleWebhook(botId: string, body: VkCallbackBody | undefined): Promise<string> {
    const conn = await this.repository.findConnection(botId, 'VK');
    if (!conn || !conn.vk) {
      throw new NotFoundException('Подключение VK не найдено');
    }
    if (!body || body.group_id !== conn.vk.groupId) {
      throw new ForbiddenException('Некорректный идентификатор сообщества VK');
    }
    if (conn.vk.secret && !secretsEqual(body.secret, conn.vk.secret)) {
      throw new ForbiddenException('Неверный секретный ключ VK');
    }
    // Подтверждение Callback API должно работать и на неопубликованном боте (status === 'CREATED')
    if (body.type === 'confirmation') {
      return conn.vk.confirmationCode ?? '';
    }
    if (conn.status !== 'PUBLISHED') {
      return 'ok';
    }
    if (body.type !== 'message_new' && body.type !== 'message_event') {
      return 'ok';
    }
    await this.processUpdate(botId, conn.token, body as VkUpdate);
    return 'ok';
  }

  // Обработка события из Bots Long Poll (без повторного чтения bot.status во избежание гонки при публикации)
  async handlePolledUpdate(botId: string, token: string, update: VkUpdate): Promise<void> {
    if (!update || (update.type !== 'message_new' && update.type !== 'message_event')) {
      return;
    }
    await this.processUpdate(botId, token, update);
  }

  // Доставка исходящей пачки сообщений пользователю ВКонтакте
  protected async deliverOutbound(delivery: OutboundDelivery): Promise<void> {
    if (delivery.channel !== 'VK') return;

    const conn = await this.repository.findConnection(delivery.botId, 'VK');
    if (!conn) {
      this.logger.warn(`Пропуск исходящей доставки VK: подключение бота ${delivery.botId} не найдено`);
      return;
    }

    let peerId: number;
    try {
      peerId = this.formatter.parseChatId(delivery.chatId);
    } catch (err) {
      this.logger.warn(
        `Пропуск исходящей доставки VK для бота ${delivery.botId}: ${
          err instanceof Error ? err.message : 'некорректный chatId'
        }`,
      );
      return;
    }

    for (const message of delivery.messages) {
      const formatted = this.formatter.formatMessage(message);
      try {
        await this.vkApi.sendMessage(conn.token, {
          peerId,
          message: formatted.text,
          ...(formatted.keyboard ? { keyboard: formatted.keyboard } : {}),
        });
      } catch (err) {
        this.logger.warn(
          `Ошибка отправки сообщения VK для бота ${delivery.botId}: ${
            err instanceof Error ? err.message : 'UnknownError'
          }`,
        );
        break;
      }
    }
  }

  private async processUpdate(botId: string, token: string, update: VkUpdate): Promise<void> {
    if (update.type === 'message_event') {
      const obj = update.object as VkMessageEventObject | undefined;
      if (obj?.event_id && typeof obj.user_id === 'number' && typeof obj.peer_id === 'number') {
        try {
          await this.vkApi.sendMessageEventAnswer(token, {
            eventId: obj.event_id,
            userId: obj.user_id,
            peerId: obj.peer_id,
          });
        } catch (err) {
          this.logger.warn(
            `Не удалось отправить messages.sendMessageEventAnswer для бота ${botId}: ${
              err instanceof Error ? err.name : 'UnknownError'
            }`,
          );
        }
      }
    }

    const mapped = this.mapper.map(botId, update);
    if (!mapped) return;
    await this.enqueueInbound(mapped.event, mapped.jobId);
  }
}
