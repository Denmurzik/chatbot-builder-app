import { isStaleResponse } from '@chatbot/engine-core';
import type { ChatEvent, OutboundDelivery } from '@chatbot/model';
import type { EventQueue, OutboundQueue, QueueConsumer } from '@chatbot/queue';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { DialogContextRow } from '../dialog/context.repository';
import { DialogProcessError, DialogService } from '../dialog/dialog.service';
import { APP_CONFIG, EVENT_QUEUE, OUTBOUND_QUEUE, type AppConfig } from '../infra/tokens';

// Диспетчер событий: по одному воркеру с concurrency = 1 на каждый из 16 разделов очереди (п. 2.2)
@Injectable()
export class EventDispatcher implements OnModuleDestroy {
  private readonly logger = new Logger(EventDispatcher.name);
  private consumer: QueueConsumer | null = null;

  constructor(
    @Inject(APP_CONFIG) _config: AppConfig,
    @Inject(EVENT_QUEUE) private readonly queue: EventQueue,
    @Inject(OUTBOUND_QUEUE) private readonly outboundQueue: OutboundQueue,
    private readonly dialog: DialogService,
  ) {}

  // Запускает воркеры всех разделов очереди (вызывается из AppModule после recoverAfterRestart)
  async start(): Promise<void> {
    if (this.consumer) return;
    this.consumer = await this.queue.dequeue((event, jobId) => this.handle(event, jobId), {
      onError: (error, context) =>
        this.logger.error(`Ошибка обработки события (${context})`, error),
    });
  }

  // Ошибка задания пишется в журнал и не повторяется: повтор обогнал бы следующие события диалога
  private async handle(event: ChatEvent, jobId?: string): Promise<void> {
    let deliveries: OutboundDelivery[] = [];
    try {
      deliveries = await this.dialog.process(event);
    } catch (error) {
      if (error instanceof DialogProcessError) {
        await this.enqueueDeliveries(error.deliveries, jobId);
      }
      this.logger.error(`Задание ${jobId} завершилось ошибкой`, error);
      return;
    }
    await this.enqueueDeliveries(deliveries, jobId);
  }

  // Ошибка записи в исходящую очередь логируется, но не роняет воркер и не откатывает контекст в БД
  private async enqueueDeliveries(deliveries: OutboundDelivery[], jobId?: string): Promise<void> {
    for (let i = 0; i < deliveries.length; i++) {
      const delivery = deliveries[i];
      try {
        await this.outboundQueue.enqueue(delivery, jobId ? `out-${jobId}-${i}` : undefined);
      } catch (error) {
        this.logger.error(
          `Не удалось поставить исходящую доставку в очередь (${delivery.channel}, chatId=${delivery.chatId})`,
          error,
        );
      }
    }
  }

  // Помещает событие в очередь нужного раздела (класс модели EventDispatcher, SD-1, спринт 1)
  enqueue(event: ChatEvent, jobId: string): Promise<void> {
    return this.queue.enqueue(event, jobId);
  }

  // Проверка актуальности события HTTP-ответа по текущему контексту (SD-4, п. 2.8)
  isStale(event: ChatEvent, ctx: DialogContextRow | null): boolean {
    return isStaleResponse(event, ctx);
  }

  // Воркеры закрываются раньше Prisma и очередей (они закрываются в onApplicationShutdown InfraModule)
  async onModuleDestroy(): Promise<void> {
    await this.consumer?.close();
    this.consumer = null;
  }
}
