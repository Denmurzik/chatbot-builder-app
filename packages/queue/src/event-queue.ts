import { chatEventSchema, type ChatEvent } from '@chatbot/model';
import { Queue, Worker } from 'bullmq';
import type IORedis from 'ioredis';
import { createRedisConnection } from './connection';
import { Partitioner } from './partition';

export interface EventQueueOptions {
  // Префикс ключей BullMQ в Redis (по умолчанию стандартный «bull»)
  prefix?: string;
}

export type EventHandler = (event: ChatEvent, jobId?: string) => Promise<void>;

export interface QueueConsumer {
  close(): Promise<void>;
}

// Очередь событий диалогов: 16 разделов BullMQ, порядок сохраняется внутри раздела
export class EventQueue {
  private readonly connection: IORedis;
  private readonly redisUrl: string | null;
  private readonly ownsConnection: boolean;
  private readonly prefix?: string;
  private readonly queues: Queue[];
  private workerConnection: IORedis | null = null;
  private workers: Worker[] = [];
  private closed = false;

  constructor(redis: string | IORedis, options: EventQueueOptions = {}) {
    this.ownsConnection = typeof redis === 'string';
    this.redisUrl = typeof redis === 'string' ? redis : null;
    this.prefix = options.prefix;
    this.connection = typeof redis === 'string' ? createRedisConnection(redis) : redis;
    this.queues = Array.from(
      { length: Partitioner.PARTITIONS },
      (_, p) =>
        new Queue(Partitioner.queueName(p), {
          connection: this.connection,
          ...(this.prefix ? { prefix: this.prefix } : {}),
        }),
    );
  }

  // Повторный вызов с тем же jobId не создаёт второго задания
  async enqueue(event: ChatEvent, jobId: string): Promise<void> {
    const partition = Partitioner.partitionOf(Partitioner.dialogKey(event.botId, event.chatId));
    await this.queues[partition].add('event', event, {
      jobId,
      attempts: 1,
      removeOnComplete: 1000,
    });
  }

  // Ограничение числа одновременных заданий на каждый из 16 разделов
  async setGlobalConcurrency(n: number): Promise<void> {
    await Promise.all(this.queues.map((q) => q.setGlobalConcurrency(n)));
  }

  // Запускает 16 воркеров (по одному на раздел) и возвращает хэндл для остановки
  async dequeue(
    handler: EventHandler,
    options?: { onError?: (error: unknown, context: string) => void },
  ): Promise<QueueConsumer> {
    await this.stopWorkers();
    await this.setGlobalConcurrency(1);

    const workerConn = this.createWorkerConnection();
    const workers = Array.from(
      { length: Partitioner.PARTITIONS },
      (_, p) => {
        const worker = new Worker(
          Partitioner.queueName(p),
          async (job) => {
            try {
              const event = chatEventSchema.parse(job.data);
              await handler(event, job.id);
            } catch (error) {
              options?.onError?.(error, `${Partitioner.queueName(p)}:${job.id ?? 'unknown'}`);
            }
          },
          {
            connection: workerConn,
            concurrency: 1,
            maxStalledCount: 0,
            ...(this.prefix ? { prefix: this.prefix } : {}),
          },
        );
        worker.on('error', (error) => {
          options?.onError?.(error, `worker:${Partitioner.queueName(p)}`);
        });
        return worker;
      },
    );

    this.workerConnection = workerConn;
    this.workers = workers;

    try {
      await Promise.all(workers.map((w) => w.waitUntilReady()));
    } catch (error) {
      await this.stopWorkers();
      throw error;
    }

    return {
      close: () => this.stopWorkers(),
    };
  }

  // Идемпотентно останавливает воркеров и закрывает их Redis-соединение
  async stopWorkers(): Promise<void> {
    const workers = this.workers;
    const workerConn = this.workerConnection;
    this.workers = [];
    this.workerConnection = null;

    if (workers.length > 0) {
      await Promise.all(workers.map((w) => w.close()));
    }
    if (workerConn) {
      await workerConn.quit();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.stopWorkers();
    await Promise.all(this.queues.map((q) => q.close()));
    if (this.ownsConnection) await this.connection.quit();
  }

  private createWorkerConnection(): IORedis {
    return this.redisUrl !== null
      ? createRedisConnection(this.redisUrl)
      : this.connection.duplicate({ maxRetriesPerRequest: null });
  }
}
