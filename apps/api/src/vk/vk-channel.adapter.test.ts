import type { OutboundDelivery } from '@chatbot/model';
import {
  BadGatewayException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { BaseChannelDeps } from '../channel-base/base-channel.adapter';
import type { ChannelRepository } from '../channel-base/channel.repository';
import { DecryptedConnection } from '../channel-base/decrypted-connection';
import type { ApiConfig } from '../config';
import { VkApiError, type VkApiClient } from './vk-api.client';
import { VkChannelAdapter, type VkPoller } from './vk-channel.adapter';
import { VkFormatter } from './vk-formatter';
import { VkUpdateMapper } from './vk-update-mapper';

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

function createHarness(overrides?: {
  vkPollingEnabled?: boolean;
  getGroupById?: VkApiClient['getGroupById'];
  sendMessage?: VkApiClient['sendMessage'];
  sendMessageEventAnswer?: VkApiClient['sendMessageEventAnswer'];
  findConnection?: ChannelRepository['findConnection'];
  findPublishedConnections?: ChannelRepository['findPublishedConnections'];
}) {
  const vkApi = {
    getGroupById: overrides?.getGroupById ?? vi.fn(),
    sendMessage: overrides?.sendMessage ?? vi.fn().mockResolvedValue(1),
    sendMessageEventAnswer: overrides?.sendMessageEventAnswer ?? vi.fn().mockResolvedValue(undefined),
  } as unknown as VkApiClient;

  const repository = {
    findConnection: overrides?.findConnection ?? vi.fn().mockResolvedValue(null),
    findPublishedConnections:
      overrides?.findPublishedConnections ?? vi.fn().mockResolvedValue([]),
  } as unknown as ChannelRepository;

  const eventQueue = {
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
  const outboundQueue = {
    dequeue: vi.fn().mockResolvedValue(undefined),
    start: vi.fn().mockResolvedValue(undefined),
    stopWorkers: vi.fn().mockResolvedValue(undefined),
  };

  const deps = { repository, eventQueue, outboundQueue } as unknown as BaseChannelDeps;
  const adapter = new VkChannelAdapter(
    makeApiConfig(overrides?.vkPollingEnabled ?? true),
    vkApi,
    new VkFormatter(),
    new VkUpdateMapper(),
    deps,
  );
  const poller: VkPoller = {
    ensureBot: vi.fn().mockResolvedValue(undefined),
    stopBot: vi.fn().mockResolvedValue(undefined),
  };
  adapter.registerPoller(poller);

  return { adapter, vkApi, repository, eventQueue, outboundQueue, poller };
}

describe('VkChannelAdapter', () => {
  describe('verifyToken', () => {
    it('возвращает данные сообщества при валидном токене и совпадении groupId', async () => {
      const { adapter } = createHarness({
        getGroupById: async () => ({ id: 12345, name: 'Клиника', screenName: 'clinic_bot' }),
      });
      await expect(adapter.verifyToken('vk1.a.tok', { groupId: 12345 })).resolves.toEqual({
        groupId: 12345,
        groupName: 'Клиника',
        username: 'clinic_bot',
      });
    });

    it('возвращает null при несовпадении groupId или кодах авторизации VK (5, 15, 27, 100, 113)', async () => {
      const mismatch = createHarness({
        getGroupById: async () => ({ id: 99999, name: 'Другая', screenName: 'other' }),
      });
      await expect(mismatch.adapter.verifyToken('tok', { groupId: 12345 })).resolves.toBeNull();

      for (const code of [5, 15, 27, 100, 113]) {
        const h = createHarness({
          getGroupById: () => Promise.reject(new VkApiError(code, 'denied')),
        });
        await expect(h.adapter.verifyToken('bad', { groupId: 1 })).resolves.toBeNull();
      }
    });

    it('сетевая ошибка и прочие ошибки VK API -> 502 BadGatewayException', async () => {
      const net = createHarness({
        getGroupById: () => Promise.reject(new Error('ECONNREFUSED')),
      });
      await expect(net.adapter.verifyToken('tok', { groupId: 1 })).rejects.toThrow(
        BadGatewayException,
      );

      const internal = createHarness({
        getGroupById: () => Promise.reject(new VkApiError(10, 'Internal error')),
      });
      await expect(internal.adapter.verifyToken('tok', { groupId: 1 })).rejects.toThrow(
        'VK недоступен, попробуйте позже',
      );
    });
  });

  describe('connect / disconnect', () => {
    it('запускает Long Poll при vkPollingEnabled=true и mode=LONG_POLL', async () => {
      const { adapter, poller } = createHarness({ vkPollingEnabled: true });
      await adapter.connect('bot-1', 'tok-1', { groupId: 777, mode: 'LONG_POLL' });
      expect(poller.ensureBot).toHaveBeenCalledWith('bot-1', 'tok-1', 777);
      expect(poller.stopBot).not.toHaveBeenCalled();
    });

    it('останавливает старый Long Poll при режиме CALLBACK или vkPollingEnabled=false', async () => {
      const cb = createHarness({ vkPollingEnabled: true });
      await cb.adapter.connect('bot-1', 'tok-1', { groupId: 777, mode: 'CALLBACK' });
      expect(cb.poller.stopBot).toHaveBeenCalledWith('bot-1');
      expect(cb.poller.ensureBot).not.toHaveBeenCalled();

      const disabled = createHarness({ vkPollingEnabled: false });
      await disabled.adapter.connect('bot-1', 'tok-1', { groupId: 777, mode: 'LONG_POLL' });
      expect(disabled.poller.stopBot).toHaveBeenCalledWith('bot-1');
    });

    it('disconnect передаёт botId и token в poller.stopBot', async () => {
      const { adapter, poller } = createHarness();
      await adapter.disconnect('bot-1', 'tok-old');
      expect(poller.stopBot).toHaveBeenCalledWith('bot-1', 'tok-old');
    });
  });

  describe('handleWebhook', () => {
    it('бросает 404 если подключение или vk-конфиг не найдены', async () => {
      const { adapter } = createHarness({ findConnection: vi.fn().mockResolvedValue(null) });
      await expect(
        adapter.handleWebhook('missing', { type: 'confirmation', group_id: 7 }),
      ).rejects.toThrow(NotFoundException);
    });

    it('бросает 403 при неверном group_id или неверном secret', async () => {
      const conn = new DecryptedConnection('b1', 'VK', 'PUBLISHED', 'tok', {
        groupId: 7,
        mode: 'CALLBACK',
        confirmationCode: 'conf-code',
        secret: 'sec-123',
      });
      const { adapter } = createHarness({ findConnection: vi.fn().mockResolvedValue(conn) });

      await expect(
        adapter.handleWebhook('b1', { type: 'confirmation', group_id: 8, secret: 'sec-123' }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        adapter.handleWebhook('b1', { type: 'confirmation', group_id: 7, secret: 'wrong' }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        adapter.handleWebhook('b1', { type: 'confirmation', group_id: 7 }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('возвращает confirmationCode даже на неопубликованном боте (status: CREATED)', async () => {
      const conn = new DecryptedConnection('b1', 'VK', 'CREATED', 'tok', {
        groupId: 7,
        mode: 'CALLBACK',
        confirmationCode: 'conf-created',
      });
      const { adapter, eventQueue } = createHarness({
        findConnection: vi.fn().mockResolvedValue(conn),
      });

      const res = await adapter.handleWebhook('b1', { type: 'confirmation', group_id: 7 });
      expect(res).toBe('conf-created');
      expect(eventQueue.enqueue).not.toHaveBeenCalled();
    });

    it('возвращает ok и не ставит событие в очередь для неопубликованного бота', async () => {
      const conn = new DecryptedConnection('b1', 'VK', 'CREATED', 'tok', {
        groupId: 7,
        mode: 'CALLBACK',
        confirmationCode: 'conf',
      });
      const { adapter, eventQueue } = createHarness({
        findConnection: vi.fn().mockResolvedValue(conn),
      });

      const res = await adapter.handleWebhook('b1', {
        type: 'message_new',
        group_id: 7,
        event_id: 'e1',
        object: { message: { id: 1, peer_id: 10, from_id: 10, text: 'привет' } },
      });
      expect(res).toBe('ok');
      expect(eventQueue.enqueue).not.toHaveBeenCalled();
    });

    it('ставит message_new и message_event (с sendMessageEventAnswer) в EventQueue для PUBLISHED-бота', async () => {
      const conn = new DecryptedConnection('b1', 'VK', 'PUBLISHED', 'tok-vk', {
        groupId: 7,
        mode: 'CALLBACK',
        confirmationCode: 'conf',
        secret: 'sec',
      });
      const sendMessageEventAnswer = vi.fn().mockRejectedValueOnce(new Error('vk-err'));
      const { adapter, eventQueue } = createHarness({
        findConnection: vi.fn().mockResolvedValue(conn),
        sendMessageEventAnswer,
      });

      const r1 = await adapter.handleWebhook('b1', {
        type: 'message_new',
        group_id: 7,
        secret: 'sec',
        event_id: 'e-msg',
        object: { message: { id: 1, peer_id: 10, from_id: 10, text: 'привет' } },
      });
      expect(r1).toBe('ok');

      // Ошибка sendMessageEventAnswer не мешает постановке BUTTON_PRESS
      const r2 = await adapter.handleWebhook('b1', {
        type: 'message_event',
        group_id: 7,
        secret: 'sec',
        object: { event_id: 'e-btn', user_id: 10, peer_id: 10, payload: { callbackData: 'q1:0' } },
      });
      expect(r2).toBe('ok');
      expect(sendMessageEventAnswer).toHaveBeenCalledWith('tok-vk', {
        eventId: 'e-btn',
        userId: 10,
        peerId: 10,
      });
      expect(eventQueue.enqueue).toHaveBeenCalledTimes(2);
      expect(eventQueue.enqueue).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ type: 'TEXT_MESSAGE', channel: 'VK', botId: 'b1' }),
        'vk-b1-e-msg',
      );
      expect(eventQueue.enqueue).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ type: 'BUTTON_PRESS', channel: 'VK', botId: 'b1' }),
        'vk-b1-e-btn',
      );
    });
  });

  describe('deliverOutbound', () => {
    it('последовательно отправляет текстовые сообщения и вопросы с inline-клавиатурой', async () => {
      const conn = new DecryptedConnection('b1', 'VK', 'PUBLISHED', 'tok-send', {
        groupId: 7,
        mode: 'LONG_POLL',
      });
      const sendMessage = vi.fn().mockResolvedValue(101);
      const { adapter, outboundQueue } = createHarness({
        findConnection: vi.fn().mockResolvedValue(conn),
        sendMessage,
      });

      let handler!: (delivery: OutboundDelivery) => Promise<void>;
      outboundQueue.dequeue.mockImplementation(async (_ch, fn) => {
        handler = fn;
      });
      await adapter.onModuleInit();

      await handler({
        channel: 'VK',
        botId: 'b1',
        chatId: 'vk:2000001',
        messages: [
          { kind: 'text', text: 'Здравствуйте' },
          {
            kind: 'question',
            text: 'Выберите вариант',
            buttons: [{ label: 'Да', callbackData: 'q1:0' }],
          },
        ],
      });

      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(sendMessage).toHaveBeenNthCalledWith(1, 'tok-send', {
        peerId: 2000001,
        message: 'Здравствуйте',
      });
      expect(sendMessage).toHaveBeenNthCalledWith(2, 'tok-send', {
        peerId: 2000001,
        message: 'Выберите вариант',
        keyboard: {
          inline: true,
          buttons: [
            [{ action: { type: 'callback', label: 'Да', payload: '{"callbackData":"q1:0"}' } }],
          ],
        },
      });
    });

    it('прерывает цикл доставки при ошибке sendMessage и не падает при отсутствии подключения или невалидном chatId', async () => {
      const conn = new DecryptedConnection('b1', 'VK', 'PUBLISHED', 'tok-send', {
        groupId: 7,
        mode: 'LONG_POLL',
      });
      const sendMessage = vi.fn().mockRejectedValueOnce(new Error('network down'));
      const findConnection = vi
        .fn()
        .mockResolvedValueOnce(conn)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(conn);

      const { adapter, outboundQueue } = createHarness({ findConnection, sendMessage });
      let handler!: (delivery: OutboundDelivery) => Promise<void>;
      outboundQueue.dequeue.mockImplementation(async (_ch, fn) => {
        handler = fn;
      });
      await adapter.onModuleInit();

      // Ошибка на первом сообщении прерывает цикл — второе не отправляется
      await handler({
        channel: 'VK',
        botId: 'b1',
        chatId: 'vk:55',
        messages: [
          { kind: 'text', text: 'Первое' },
          { kind: 'text', text: 'Второе' },
        ],
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);

      // Нет подключения — тихо пропускает
      await handler({
        channel: 'VK',
        botId: 'missing',
        chatId: 'vk:55',
        messages: [{ kind: 'text', text: 'Пропуск' }],
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);

      // Некорректный chatId — тихо пропускает
      await handler({
        channel: 'VK',
        botId: 'b1',
        chatId: 'tg:55',
        messages: [{ kind: 'text', text: 'Пропуск' }],
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
  });
});
