import type { OutboundDelivery } from '@chatbot/model';
import { BadGatewayException } from '@nestjs/common';
import { GrammyError, HttpError } from 'grammy';
import { describe, expect, it, vi } from 'vitest';
import type { ChannelRepository } from '../channel-base/channel.repository';
import { DecryptedConnection } from '../channel-base/decrypted-connection';
import type { ApiConfig } from '../config';
import type { TelegramApi, TelegramApiFactory } from './telegram-api.factory';
import { TelegramChannelAdapter, type TelegramPoller } from './telegram-channel.adapter';
import { TelegramFormatter } from './telegram-formatter';
import type { TelegramWebhookService } from './telegram-webhook.service';
import { TelegramUpdateMapper } from './update-mapper';

const grammyError = (code: number) =>
  new GrammyError('failed', { ok: false, error_code: code, description: 'err' }, 'getMe', {});

const chat = { id: 555, type: 'private' as const, first_name: 'A' };
const from = { id: 777, is_bot: false, first_name: 'A' };

function createFixture(options?: {
  telegramPolling?: boolean;
  api?: Partial<TelegramApi>;
  repo?: Partial<ChannelRepository>;
}) {
  const config = {
    telegramPolling: options?.telegramPolling ?? false,
  } as ApiConfig;

  const api: TelegramApi = {
    setWebhook: vi.fn().mockResolvedValue(true),
    deleteWebhook: vi.fn().mockResolvedValue(true),
    getMe: vi.fn().mockResolvedValue({ username: 'my_bot' }),
    answerCallbackQuery: vi.fn().mockResolvedValue(true),
    sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
    ...options?.api,
  };
  const apiFactory = {
    create: vi.fn().mockReturnValue(api),
  } as unknown as TelegramApiFactory;

  const webhook = {
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
  } as unknown as TelegramWebhookService;

  const repository = {
    findPublishedConnections: vi.fn().mockResolvedValue([]),
    findPublishedTelegramBot: vi.fn().mockResolvedValue(null),
    findConnection: vi.fn().mockResolvedValue(null),
    ...options?.repo,
  } as unknown as ChannelRepository;

  const eventQueue = {
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
  const outboundQueue = {
    dequeue: vi.fn().mockResolvedValue(undefined),
    start: vi.fn().mockResolvedValue(undefined),
    stopWorkers: vi.fn().mockResolvedValue(undefined),
  };

  const poller: TelegramPoller = {
    ensureBot: vi.fn().mockResolvedValue(undefined),
    stopBot: vi.fn().mockResolvedValue(undefined),
  };

  const adapter = new TelegramChannelAdapter(
    config,
    apiFactory,
    webhook,
    new TelegramFormatter(),
    new TelegramUpdateMapper(),
  );
  // Имитируем property injection из BaseChannelAdapter
  Object.assign(adapter, { repository, eventQueue, outboundQueue });
  adapter.registerPoller(poller);

  return { adapter, api, apiFactory, webhook, repository, eventQueue, outboundQueue, poller };
}

describe('TelegramChannelAdapter', () => {
  describe('verifyToken / connect / disconnect', () => {
    it('возвращает username для валидного токена', async () => {
      const { adapter } = createFixture();
      await expect(adapter.verifyToken('tok')).resolves.toEqual({ username: 'my_bot' });
    });

    it('401 и 404 от Telegram -> null', async () => {
      for (const code of [401, 404]) {
        const { adapter } = createFixture({
          api: { getMe: vi.fn().mockRejectedValue(grammyError(code)) },
        });
        await expect(adapter.verifyToken('tok')).resolves.toBeNull();
      }
    });

    it('сетевая ошибка и 500 от Telegram -> 502', async () => {
      const { adapter: netAdapter } = createFixture({
        api: { getMe: vi.fn().mockRejectedValue(new HttpError('net', new Error('down'))) },
      });
      await expect(netAdapter.verifyToken('tok')).rejects.toThrow(BadGatewayException);

      const { adapter: errAdapter } = createFixture({
        api: { getMe: vi.fn().mockRejectedValue(grammyError(500)) },
      });
      await expect(errAdapter.verifyToken('tok')).rejects.toThrow(
        'Telegram недоступен, попробуйте позже',
      );
    });

    it('connect в режиме webhook не вызывает poller.ensureBot', async () => {
      const { adapter, webhook, poller } = createFixture({ telegramPolling: false });
      await adapter.connect('bot-1', 'tok');
      expect(webhook.connect).toHaveBeenCalledWith('bot-1', 'tok');
      expect(poller.ensureBot).not.toHaveBeenCalled();
    });

    it('connect в режиме polling вызывает webhook.connect и poller.ensureBot', async () => {
      const { adapter, webhook, poller } = createFixture({ telegramPolling: true });
      await adapter.connect('bot-1', 'tok');
      expect(webhook.connect).toHaveBeenCalledWith('bot-1', 'tok');
      expect(poller.ensureBot).toHaveBeenCalledWith('bot-1', 'tok');
    });

    it('disconnect останавливает polling с токеном и вызывает webhook.disconnect', async () => {
      const { adapter, webhook, poller } = createFixture({ telegramPolling: true });
      await adapter.disconnect('bot-1', 'tok');
      expect(poller.stopBot).toHaveBeenCalledWith('bot-1', 'tok');
      expect(webhook.disconnect).toHaveBeenCalledWith('bot-1', 'tok');
    });

    it('listPublishedConnections читает опубликованные подключения TELEGRAM из репозитория', async () => {
      const conns = [new DecryptedConnection('b1', 'TELEGRAM', 'PUBLISHED', 'tok')];
      const { adapter, repository } = createFixture({
        repo: { findPublishedConnections: vi.fn().mockResolvedValue(conns) },
      });
      await expect(adapter.listPublishedConnections()).resolves.toEqual(conns);
      expect(repository.findPublishedConnections).toHaveBeenCalledWith('TELEGRAM');
    });
  });

  describe('handleWebhook / handlePolledUpdate', () => {
    it('игнорирует webhook для неопубликованного или неизвестного бота', async () => {
      const { adapter, eventQueue } = createFixture({
        repo: { findPublishedTelegramBot: vi.fn().mockResolvedValue(null) },
      });
      const handled = await adapter.handleWebhook('bot-1', {
        update_id: 1,
        message: { message_id: 1, date: 0, chat, from, text: 'hi' },
      });
      expect(handled).toBe(false);
      expect(eventQueue.enqueue).not.toHaveBeenCalled();
    });

    it('ставит событие из webhook в очередь с channel=TELEGRAM', async () => {
      const conn = new DecryptedConnection('bot-1', 'TELEGRAM', 'PUBLISHED', 'tok');
      const { adapter, eventQueue } = createFixture({
        repo: { findPublishedTelegramBot: vi.fn().mockResolvedValue(conn) },
      });
      const handled = await adapter.handleWebhook('bot-1', {
        update_id: 7,
        message: { message_id: 1, date: 0, chat, from, text: 'привет' },
      });
      expect(handled).toBe(true);
      expect(eventQueue.enqueue).toHaveBeenCalledWith(
        {
          type: 'TEXT_MESSAGE',
          channel: 'TELEGRAM',
          botId: 'bot-1',
          chatId: 'tg:555',
          userId: 'tg:777',
          payload: 'привет',
        },
        'tg-bot-1-7',
      );
    });

    it('отвечает на callback_query best-effort и не падает при ошибке answerCallbackQuery', async () => {
      const conn = new DecryptedConnection('bot-1', 'TELEGRAM', 'PUBLISHED', 'tok');
      const answerCallbackQuery = vi.fn().mockRejectedValue(new Error('timeout'));
      const { adapter, eventQueue } = createFixture({
        repo: { findPublishedTelegramBot: vi.fn().mockResolvedValue(conn) },
        api: { answerCallbackQuery },
      });

      const handled = await adapter.handleWebhook('bot-1', {
        update_id: 9,
        callback_query: {
          id: 'cb-1',
          from,
          chat_instance: 'x',
          data: 'q1:0',
          message: { message_id: 5, date: 0, chat },
        },
      });
      expect(handled).toBe(true);
      expect(eventQueue.enqueue).toHaveBeenCalledTimes(1);
      expect(answerCallbackQuery).toHaveBeenCalledWith('cb-1');
    });

    it('не вызывает answerCallbackQuery, если у подключения пустой токен', async () => {
      const conn = new DecryptedConnection('bot-1', 'TELEGRAM', 'PUBLISHED', '');
      const { adapter, api } = createFixture({
        repo: { findPublishedTelegramBot: vi.fn().mockResolvedValue(conn) },
      });
      await adapter.handleWebhook('bot-1', {
        update_id: 10,
        callback_query: {
          id: 'cb-2',
          from,
          chat_instance: 'x',
          data: 'q1:0',
          message: { message_id: 5, date: 0, chat },
        },
      });
      expect(api.answerCallbackQuery).not.toHaveBeenCalled();
    });

    it('handlePolledUpdate не перечитывает репозиторий и ставит событие в очередь', async () => {
      const { adapter, repository, eventQueue } = createFixture();
      const handled = await adapter.handlePolledUpdate('bot-1', 'tok', {
        update_id: 11,
        message: { message_id: 1, date: 0, chat, from, text: '/start' },
      });
      expect(handled).toBe(true);
      expect(repository.findPublishedTelegramBot).not.toHaveBeenCalled();
      expect(eventQueue.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'START_COMMAND', channel: 'TELEGRAM', botId: 'bot-1' }),
        'tg-bot-1-11',
      );
    });
  });

  describe('deliverOutbound', () => {
    it('отправляет пачку сообщений через один экземпляр TelegramApi', async () => {
      const conn = new DecryptedConnection('bot-1', 'TELEGRAM', 'PUBLISHED', 'tok');
      const { adapter, api, apiFactory } = createFixture({
        repo: { findConnection: vi.fn().mockResolvedValue(conn) },
      });

      const delivery: OutboundDelivery = {
        channel: 'TELEGRAM',
        botId: 'bot-1',
        chatId: 'tg:555',
        messages: [
          { kind: 'text', text: 'Привет' },
          {
            kind: 'question',
            text: 'Выбор?',
            buttons: [{ label: 'Да', callbackData: 'b1:0' }],
          },
          { kind: 'question', text: 'Без кнопок', buttons: [] },
          { kind: 'system', text: 'Инфо', blockId: null },
        ],
      };

      await (adapter as unknown as { deliverOutbound(d: OutboundDelivery): Promise<void> }).deliverOutbound(
        delivery,
      );

      expect(apiFactory.create).toHaveBeenCalledTimes(1);
      expect(apiFactory.create).toHaveBeenCalledWith('tok');
      expect(api.sendMessage).toHaveBeenNthCalledWith(1, 555, 'Привет');
      expect(api.sendMessage).toHaveBeenNthCalledWith(2, 555, 'Выбор?', {
        reply_markup: { inline_keyboard: [[{ text: 'Да', callback_data: 'b1:0' }]] },
      });
      expect(api.sendMessage).toHaveBeenNthCalledWith(3, 555, 'Без кнопок');
      expect(api.sendMessage).toHaveBeenNthCalledWith(4, 555, 'Инфо');
    });

    it('прерывает цикл отправки на первой ошибке, чтобы последующие сообщения не обогнали упавшее', async () => {
      const conn = new DecryptedConnection('bot-1', 'TELEGRAM', 'PUBLISHED', 'tok');
      const sendMessage = vi
        .fn()
        .mockResolvedValueOnce({ message_id: 1 })
        .mockRejectedValueOnce(new Error('network'))
        .mockResolvedValueOnce({ message_id: 3 });
      const { adapter } = createFixture({
        repo: { findConnection: vi.fn().mockResolvedValue(conn) },
        api: { sendMessage },
      });

      const delivery: OutboundDelivery = {
        channel: 'TELEGRAM',
        botId: 'bot-1',
        chatId: 'tg:555',
        messages: [
          { kind: 'text', text: '1' },
          { kind: 'text', text: '2' },
          { kind: 'text', text: '3' },
        ],
      };

      await (adapter as unknown as { deliverOutbound(d: OutboundDelivery): Promise<void> }).deliverOutbound(
        delivery,
      );

      expect(sendMessage).toHaveBeenCalledTimes(2);
    });

    it('не бросает исключение при отсутствии подключения или некорректном chatId', async () => {
      const { adapter, apiFactory } = createFixture({
        repo: { findConnection: vi.fn().mockResolvedValue(null) },
      });
      const deliver = (d: OutboundDelivery) =>
        (adapter as unknown as { deliverOutbound(d: OutboundDelivery): Promise<void> }).deliverOutbound(
          d,
        );

      await expect(
        deliver({
          channel: 'TELEGRAM',
          botId: 'bot-missing',
          chatId: 'tg:555',
          messages: [{ kind: 'text', text: 'x' }],
        }),
      ).resolves.toBeUndefined();
      expect(apiFactory.create).not.toHaveBeenCalled();

      const conn = new DecryptedConnection('bot-1', 'TELEGRAM', 'PUBLISHED', 'tok');
      const fixture2 = createFixture({
        repo: { findConnection: vi.fn().mockResolvedValue(conn) },
      });
      await expect(
        (
          fixture2.adapter as unknown as { deliverOutbound(d: OutboundDelivery): Promise<void> }
        ).deliverOutbound({
          channel: 'TELEGRAM',
          botId: 'bot-1',
          chatId: 'vk:123',
          messages: [{ kind: 'text', text: 'x' }],
        }),
      ).resolves.toBeUndefined();
      expect(fixture2.apiFactory.create).not.toHaveBeenCalled();
    });
  });
});
