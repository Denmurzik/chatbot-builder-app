// Точка входа пакета @chatbot/queue
export {
  PARTITIONS,
  Partitioner,
  dialogKey,
  fnv1a32,
  outboundQueueName,
  partitionOf,
  queueName,
} from './partition';
export { createRedisConnection } from './connection';
export { EventQueue } from './event-queue';
export type { EventHandler, EventQueueOptions, QueueConsumer } from './event-queue';
export { OutboundQueue } from './outbound-queue';
export type { OutboundHandler, OutboundQueueOptions } from './outbound-queue';
