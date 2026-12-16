import { EventQueue, OutboundQueue } from '@chatbot/queue';
import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { API_CONFIG, type ApiConfig } from '../config';

export const EVENT_QUEUE = Symbol('EVENT_QUEUE');
export const OUTBOUND_QUEUE = Symbol('OUTBOUND_QUEUE');

const outboundLogger = new Logger('OutboundQueue');

// Глобальный модуль очередей: входящая EventQueue (производитель) и исходящая OutboundQueue (потребитель)
@Global()
@Module({
  providers: [
    {
      provide: EVENT_QUEUE,
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig): EventQueue => {
        const redisUrl = process.env.REDIS_URL?.trim();
        if (!redisUrl) throw new Error('Не задана переменная окружения REDIS_URL');
        return new EventQueue(redisUrl, config.queuePrefix ? { prefix: config.queuePrefix } : {});
      },
    },
    {
      provide: OUTBOUND_QUEUE,
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig): OutboundQueue => {
        const redisUrl = process.env.REDIS_URL?.trim();
        if (!redisUrl) throw new Error('Не задана переменная окружения REDIS_URL');
        return new OutboundQueue(redisUrl, {
          ...(config.queuePrefix ? { prefix: config.queuePrefix } : {}),
          autoStart: false,
          onError: (error, context) =>
            outboundLogger.error(`Ошибка исходящей очереди (${context})`, error),
        });
      },
    },
  ],
  exports: [EVENT_QUEUE, OUTBOUND_QUEUE],
})
export class QueueModule implements OnModuleDestroy, OnApplicationShutdown {
  constructor(
    @Inject(EVENT_QUEUE) private readonly eventQueue: EventQueue,
    @Inject(OUTBOUND_QUEUE) private readonly outboundQueue: OutboundQueue,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.outboundQueue.stopWorkers();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.outboundQueue.close();
    await this.eventQueue.close();
  }
}
