import { randomUUID } from 'node:crypto';
import type { OutboundDelivery } from '@chatbot/model';
import { afterAll, describe, expect, it } from 'vitest';
import { createRedisConnection } from './connection';
import { OutboundQueue } from './outbound-queue';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:56379';

async function waitUntil(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 30));
  }
}

describe('OutboundQueue', () => {
  const redis = createRedisConnection(REDIS_URL);
  const prefixes: string[] = [];

  const nextPrefix = (): string => {
    const p = `test-outbound-${randomUUID()}`;
    prefixes.push(p);
    return p;
  };

  afterAll(async () => {
    for (const prefix of prefixes) {
      const keys = await redis.keys(`${prefix}:*`);
      if (keys.length > 0) await redis.del(...keys);
    }
    await redis.quit();
  });

  it('маршрутизирует TELEGRAM, VK и PREVIEW в соответствующие обработчики при autoStart: false + start()', async () => {
    const prefix = nextPrefix();
    const errors: Array<{ error: unknown; context: string }> = [];
    const queue = new OutboundQueue(redis, {
      prefix,
      autoStart: false,
      onError: (error, context) => errors.push({ error, context }),
    });

    const tg: OutboundDelivery[] = [];
    const vk: OutboundDelivery[] = [];
    const preview: OutboundDelivery[] = [];

    await queue.dequeue('TELEGRAM', async (d) => {
      tg.push(d);
    });
    await queue.dequeue('VK', async (d) => {
      vk.push(d);
    });
    await queue.dequeue('PREVIEW', async (d) => {
      preview.push(d);
    });

    // До вызова start() воркеры не запущены
    await queue.enqueue({
      channel: 'TELEGRAM',
      botId: 'bot-1',
      chatId: '100',
      messages: [{ kind: 'text', text: 'tg-msg' }],
    });
    await queue.enqueue({
      channel: 'VK',
      botId: 'bot-2',
      chatId: 'vk:200',
      messages: [{ kind: 'text', text: 'vk-msg' }],
    });
    await queue.enqueue({
      channel: 'PREVIEW',
      botId: null,
      chatId: 'preview:proj-1:sess-1',
      events: [{ type: 'currentBlock', blockId: 'b-1' }],
    });

    // Идемпотентный запуск воркеров
    await Promise.all([queue.start(), queue.start()]);

    await waitUntil(() => tg.length === 1 && vk.length === 1 && preview.length === 1);

    expect(errors).toEqual([]);
    expect(tg).toHaveLength(1);
    expect(vk).toHaveLength(1);
    expect(preview).toHaveLength(1);

    // Идемпотентное закрытие
    await queue.close();
    await queue.close();
  });

  it('сохраняет строгий порядок FIFO внутри одного dialogKey', async () => {
    const prefix = nextPrefix();
    const queue = new OutboundQueue(redis, { prefix });
    const order: string[] = [];

    await queue.dequeue('TELEGRAM', async (delivery) => {
      if (delivery.channel !== 'TELEGRAM') return;
      const first = delivery.messages[0];
      const text = first && 'text' in first ? first.text : '';
      // Искусственная задержка для первых сообщений, чтобы проверить последовательность
      if (text === 'msg-0' || text === 'msg-1') {
        await new Promise((r) => setTimeout(r, 40));
      }
      order.push(text);
    });

    const expected = ['msg-0', 'msg-1', 'msg-2', 'msg-3', 'msg-4'];
    for (const [idx, text] of expected.entries()) {
      await queue.enqueue(
        {
          channel: 'TELEGRAM',
          botId: 'bot-fifo',
          chatId: 'chat-fifo',
          messages: [{ kind: 'text', text }],
        },
        `fifo-${idx}`,
      );
    }

    await waitUntil(() => order.length === expected.length);

    expect(order).toEqual(expected);
    await queue.close();
  });
});
