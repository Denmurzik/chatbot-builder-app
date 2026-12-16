import type { ChannelType, ChatEvent, OutboundDelivery } from '@chatbot/model';
import type { EventQueue, OutboundQueue } from '@chatbot/queue';
import {
  Inject,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { EVENT_QUEUE, OUTBOUND_QUEUE } from '../queue/queue.module';
import { ChannelRepository } from './channel.repository';

export interface BaseChannelDeps {
  repository: ChannelRepository;
  eventQueue: EventQueue;
  outboundQueue: OutboundQueue;
}

// Абстрактный базовый адаптер канала взаимодействия: регистрирует обработчик исходящей очереди и ставит входящие события
export abstract class BaseChannelAdapter
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy
{
  @Inject(ChannelRepository)
  protected readonly repository!: ChannelRepository;

  @Inject(EVENT_QUEUE)
  private readonly eventQueue!: EventQueue;

  @Inject(OUTBOUND_QUEUE)
  private readonly outboundQueue!: OutboundQueue;

  protected constructor(
    readonly channelType: ChannelType,
    deps?: BaseChannelDeps,
  ) {
    if (deps) {
      this.repository = deps.repository;
      this.eventQueue = deps.eventQueue;
      this.outboundQueue = deps.outboundQueue;
    }
  }

  async onModuleInit(): Promise<void> {
    await this.outboundQueue.dequeue(this.channelType, (delivery) =>
      this.deliverOutbound(delivery),
    );
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.outboundQueue.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.outboundQueue.stopWorkers();
  }

  protected enqueueInbound(event: ChatEvent, jobId: string): Promise<void> {
    return this.eventQueue.enqueue(event, jobId);
  }

  protected abstract deliverOutbound(delivery: OutboundDelivery): Promise<void>;
}
