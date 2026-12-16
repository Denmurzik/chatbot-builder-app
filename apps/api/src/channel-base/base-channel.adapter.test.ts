import type { ChatEvent, OutboundDelivery } from '@chatbot/model';
import type { EventQueue, OutboundHandler, OutboundQueue } from '@chatbot/queue';
import { describe, expect, it, vi } from 'vitest';
import { BaseChannelAdapter, type BaseChannelDeps } from './base-channel.adapter';
import type { ChannelRepository } from './channel.repository';

class TestChannelAdapter extends BaseChannelAdapter {
  readonly delivered: OutboundDelivery[] = [];

  constructor(deps: BaseChannelDeps) {
    super('TELEGRAM', deps);
  }

  enqueue(event: ChatEvent, jobId: string): Promise<void> {
    return this.enqueueInbound(event, jobId);
  }

  protected async deliverOutbound(delivery: OutboundDelivery): Promise<void> {
    this.delivered.push(delivery);
  }
}

describe('BaseChannelAdapter', () => {
  it('регистрирует обработчик в onModuleInit, запускает воркеры в onApplicationBootstrap и останавливает в onModuleDestroy', async () => {
    let registeredHandler: OutboundHandler | undefined;
    const outboundQueue = {
      dequeue: vi.fn(async (_channel, handler: OutboundHandler) => {
        registeredHandler = handler;
      }),
      start: vi.fn(async () => undefined),
      stopWorkers: vi.fn(async () => undefined),
    } as unknown as OutboundQueue;
    const eventQueue = {
      enqueue: vi.fn(async () => undefined),
    } as unknown as EventQueue;
    const repository = {} as ChannelRepository;

    const adapter = new TestChannelAdapter({ repository, eventQueue, outboundQueue });
    expect(adapter.channelType).toBe('TELEGRAM');

    await adapter.onModuleInit();
    expect(outboundQueue.dequeue).toHaveBeenCalledWith('TELEGRAM', expect.any(Function));

    const delivery: OutboundDelivery = {
      channel: 'TELEGRAM',
      botId: 'bot-1',
      chatId: 'tg:100',
      messages: [{ kind: 'text', text: 'Привет' }],
    };
    await registeredHandler?.(delivery);
    expect(adapter.delivered).toEqual([delivery]);

    await adapter.onApplicationBootstrap();
    expect(outboundQueue.start).toHaveBeenCalledTimes(1);

    await adapter.onModuleDestroy();
    expect(outboundQueue.stopWorkers).toHaveBeenCalledTimes(1);
  });

  it('enqueueInbound передаёт событие и jobId в EventQueue', async () => {
    const eventQueue = {
      enqueue: vi.fn(async () => undefined),
    } as unknown as EventQueue;
    const outboundQueue = {
      dequeue: vi.fn(async () => undefined),
      start: vi.fn(async () => undefined),
      stopWorkers: vi.fn(async () => undefined),
    } as unknown as OutboundQueue;
    const repository = {} as ChannelRepository;

    const adapter = new TestChannelAdapter({ repository, eventQueue, outboundQueue });
    const event: ChatEvent = {
      type: 'TEXT_MESSAGE',
      channel: 'TELEGRAM',
      botId: 'bot-1',
      chatId: 'tg:100',
      userId: 'tg:200',
      payload: 'hello',
    };

    await adapter.enqueue(event, 'tg:bot-1:42');
    expect(eventQueue.enqueue).toHaveBeenCalledWith(event, 'tg:bot-1:42');
  });
});
