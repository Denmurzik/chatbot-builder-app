import {
  outboundDeliverySchema,
  type ChannelType,
  type OutboundDelivery,
} from '@chatbot/model';
import { Queue, Worker } from 'bullmq';
import type IORedis from 'ioredis';
import { createRedisConnection } from './connection';
import { Partitioner } from './partition';

export interface OutboundQueueOptions {
  // Префикс ключей BullMQ в Redis (по умолчанию стандартный «bull»)
  prefix?: string;
  /** По умолчанию true; в NestJS api передавать false, чтобы стартовать воркеры в onApplicationBootstrap после регистрации всех каналов. */
  autoStart?: boolean;
  onError?: (error: unknown, context: string) => void;
}

export type OutboundHandler = (delivery: OutboundDelivery) => Promise<void>;

// Исходящая очередь доставки сообщений: 16 разделов outbound-0..15 с маршрутизацией по ChannelType
export class OutboundQueue {
  private readonly connection: IORedis;
  private readonly redisUrl: string | null;
  private readonly ownsConnection: boolean;
  private readonly prefix?: string;
  private readonly autoStart: boolean;
  private readonly onError?: (error: unknown, context: string) => void;
  private readonly queues: Queue[];
  private readonly handlers = new Map<ChannelType, OutboundHandler>();
  private workerConnection: IORedis | null = null;
  private workers: Worker[] = [];
  private startPromise: Promise<void> | null = null;
  private closed = false;

  constructor(redis: string | IORedis, options: OutboundQueueOptions = {}) {
    this.ownsConnection = typeof redis === 'string';
    this.redisUrl = typeof redis === 'string' ? redis : null;
    this.prefix = options.prefix;
    this.autoStart = options.autoStart ?? true;
    this.onError = options.onError;
    this.connection = typeof redis === 'string' ? createRedisConnection(redis) : redis;
    this.queues = Array.from(
      { length: Partitioner.PARTITIONS },
      (_, p) =>
        new Queue(Partitioner.outboundQueueName(p), {
          connection: this.connection,
          ...(this.prefix ? { prefix: this.prefix } : {}),
        }),
    );
  }

  // Ставит исходящую доставку в раздел, соответствующий ключу диалога
  async enqueue(delivery: OutboundDelivery, jobId?: string): Promise<void> {
    const partition = Partitioner.partitionOf(
      Partitioner.dialogKey(delivery.botId, delivery.chatId),
    );
    await this.queues[partition].add('outbound', delivery, {
      ...(jobId ? { jobId } : {}),
      attempts: 1,
      removeOnComplete: 1000,
      removeOnFail: 1000,
    });
  }

  // Регистрирует обработчик для указанного канала; при autoStart запускает общий пул воркеров
  async dequeue(channel: ChannelType, handler: OutboundHandler): Promise<void> {
    this.handlers.set(channel, handler);
    if (this.autoStart) {
      await this.start();
    }
  }

  // Идемпотентно запускает 16 воркеров на outbound-0..15
  async start(): Promise<void> {
    if (!this.startPromise) {
      this.startPromise = this.doStart().catch((error) => {
        this.startPromise = null;
        throw error;
      });
    }
    return this.startPromise;
  }

  // Идемпотентно останавливает воркеров и закрывает их Redis-соединение
  async stopWorkers(): Promise<void> {
    if (this.startPromise) {
      await this.startPromise.catch(() => undefined);
    }
    this.startPromise = null;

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

  private async doStart(): Promise<void> {
    await Promise.all(this.queues.map((q) => q.setGlobalConcurrency(1)));

    const workerConn = this.createWorkerConnection();
    const workers = Array.from(
      { length: Partitioner.PARTITIONS },
      (_, p) => {
        const worker = new Worker(
          Partitioner.outboundQueueName(p),
          async (job) => {
            try {
              const delivery = outboundDeliverySchema.parse(job.data);
              const handler = this.handlers.get(delivery.channel);
              if (!handler) {
                this.onError?.(
                  new Error(`Обработчик исходящего канала ${delivery.channel} не зарегистрирован`),
                  `${Partitioner.outboundQueueName(p)}:${job.id ?? 'unknown'}`,
                );
                return;
              }
              await handler(delivery);
            } catch (error) {
              this.onError?.(error, `${Partitioner.outboundQueueName(p)}:${job.id ?? 'unknown'}`);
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
          this.onError?.(error, `worker:${Partitioner.outboundQueueName(p)}`);
        });
        return worker;
      },
    );

    this.workerConnection = workerConn;
    this.workers = workers;

    try {
      await Promise.all(workers.map((w) => w.waitUntilReady()));
    } catch (error) {
      const created = this.workers;
      const conn = this.workerConnection;
      this.workers = [];
      this.workerConnection = null;
      await Promise.all(created.map((w) => w.close()));
      if (conn) await conn.quit();
      throw error;
    }
  }

  private createWorkerConnection(): IORedis {
    return this.redisUrl !== null
      ? createRedisConnection(this.redisUrl)
      : this.connection.duplicate({ maxRetriesPerRequest: null });
  }
}
