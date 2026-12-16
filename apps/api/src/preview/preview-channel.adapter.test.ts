import type { ChatEvent, OutboundDelivery, PreviewEvent } from '@chatbot/model';
import { describe, expect, it, vi } from 'vitest';
import type { BaseChannelDeps } from '../channel-base/base-channel.adapter';
import type { ChannelRepository } from '../channel-base/channel.repository';
import { PreviewChannelAdapter } from './preview-channel.adapter';
import type { PreviewCleanupService } from './preview-cleanup.service';
import type { PreviewSocketEmitter } from './preview-socket-emitter';

type OutboundHandler = (delivery: OutboundDelivery) => Promise<void>;

function createAdapter(overrides?: {
  repository?: Partial<ChannelRepository>;
  enqueue?: ReturnType<typeof vi.fn>;
  pruneExpired?: ReturnType<typeof vi.fn>;
}) {
  let registeredHandler: OutboundHandler | undefined;

  const repository = {
    isProjectOwnedByAuthor: vi.fn(async () => true),
    hasPreviewDialogContext: vi.fn(async () => false),
    pruneExpiredPreviewContexts: vi.fn(async () => 0),
    ...overrides?.repository,
  } as unknown as ChannelRepository;

  const eventQueue = {
    enqueue: overrides?.enqueue ?? vi.fn(async () => undefined),
  };

  const outboundQueue = {
    dequeue: vi.fn(async (_channel: string, handler: OutboundHandler) => {
      registeredHandler = handler;
    }),
    start: vi.fn(async () => undefined),
    stopWorkers: vi.fn(async () => undefined),
  };

  const cleanup = {
    pruneExpired: overrides?.pruneExpired ?? vi.fn(async () => 3),
  } as unknown as PreviewCleanupService;

  const deps = {
    repository,
    eventQueue,
    outboundQueue,
  } as unknown as BaseChannelDeps;

  const adapter = new PreviewChannelAdapter(cleanup, deps);

  return {
    adapter,
    repository,
    eventQueue,
    outboundQueue,
    cleanup,
    getRegisteredHandler: () => registeredHandler,
  };
}

describe('PreviewChannelAdapter', () => {
  it('доставляет PreviewEvent[] в точном порядке через зарегистрированный PreviewSocketEmitter', async () => {
    const { adapter, outboundQueue, getRegisteredHandler } = createAdapter();
    const emitted: Array<{ chatId: string; event: PreviewEvent }> = [];
    const emitter: PreviewSocketEmitter = {
      emitPreview: vi.fn((chatId, event) => {
        emitted.push({ chatId, event });
      }),
    };

    adapter.setEmitter(emitter);
    await adapter.onModuleInit();

    expect(outboundQueue.dequeue).toHaveBeenCalledWith('PREVIEW', expect.any(Function));

    const events: PreviewEvent[] = [
      { type: 'currentBlock', blockId: 'b-1' },
      { type: 'message', message: { kind: 'text', text: 'Привет' } },
      { type: 'variables', variables: { name: 'Иван' } },
      { type: 'system', text: 'Диалог завершён', blockId: null },
    ];

    const delivery: OutboundDelivery = {
      channel: 'PREVIEW',
      botId: null,
      chatId: 'preview:proj-1:sess-1',
      events,
    };

    await getRegisteredHandler()?.(delivery);

    expect(emitted).toEqual(events.map((event) => ({ chatId: 'preview:proj-1:sess-1', event })));
  });

  it('игнорирует доставки чужих каналов и не падает без установленного emitter', async () => {
    const { adapter, getRegisteredHandler } = createAdapter();
    await adapter.onModuleInit();

    const previewDelivery: OutboundDelivery = {
      channel: 'PREVIEW',
      botId: null,
      chatId: 'preview:proj-1:sess-1',
      events: [{ type: 'currentBlock', blockId: 'b-1' }],
    };
    await expect(getRegisteredHandler()?.(previewDelivery)).resolves.toBeUndefined();

    const emitter: PreviewSocketEmitter = { emitPreview: vi.fn() };
    adapter.setEmitter(emitter);

    const telegramDelivery: OutboundDelivery = {
      channel: 'TELEGRAM',
      botId: 'bot-1',
      chatId: 'tg:123',
      messages: [{ kind: 'text', text: 'hi' }],
    };
    await getRegisteredHandler()?.(telegramDelivery);
    expect(emitter.emitPreview).not.toHaveBeenCalled();
  });

  it('enqueuePreviewEvent ставит событие в EventQueue и возвращает true при успехе', async () => {
    const { adapter, eventQueue } = createAdapter();
    const event: ChatEvent = {
      type: 'TEXT_MESSAGE',
      channel: 'PREVIEW',
      botId: null,
      chatId: 'preview:proj-1:sess-1',
      userId: 'author:a-1',
      payload: 'Тест',
    };

    const ok = await adapter.enqueuePreviewEvent('sess-1', event);

    expect(ok).toBe(true);
    expect(eventQueue.enqueue).toHaveBeenCalledTimes(1);
    expect(eventQueue.enqueue).toHaveBeenCalledWith(
      event,
      expect.stringMatching(/^preview-sess-1-[0-9a-f-]{36}$/),
    );
  });

  it('enqueuePreviewEvent перехватывает сбой EventQueue и возвращает false', async () => {
    const enqueue = vi.fn(async () => {
      throw new Error('Redis unavailable');
    });
    const { adapter } = createAdapter({ enqueue });
    const event: ChatEvent = {
      type: 'START_COMMAND',
      channel: 'PREVIEW',
      botId: null,
      chatId: 'preview:proj-1:sess-1',
      userId: 'author:a-1',
    };

    const ok = await adapter.enqueuePreviewEvent('sess-1', event);
    expect(ok).toBe(false);
  });

  it('verifyProjectOwnership делегирует проверку в ChannelRepository.isProjectOwnedByAuthor', async () => {
    const isProjectOwnedByAuthor = vi.fn(async () => true);
    const { adapter } = createAdapter({ repository: { isProjectOwnedByAuthor } });

    const owned = await adapter.verifyProjectOwnership('proj-42', 'author-7');

    expect(owned).toBe(true);
    expect(isProjectOwnedByAuthor).toHaveBeenCalledWith('proj-42', 'author-7');
  });

  it('resolveSessionId переиспользует существующий sessionId того же автора и проекта', async () => {
    const hasPreviewDialogContext = vi.fn(async () => true);
    const { adapter } = createAdapter({ repository: { hasPreviewDialogContext } });

    const sessionId = await adapter.resolveSessionId('author-1', 'proj-1', '  existing-sess  ');

    expect(sessionId).toBe('existing-sess');
    expect(hasPreviewDialogContext).toHaveBeenCalledWith(
      'preview:proj-1:existing-sess',
      'author:author-1',
    );
  });

  it('resolveSessionId генерирует новый UUID при отсутствии контекста или невалидном rawSessionId', async () => {
    const hasPreviewDialogContext = vi.fn(async () => false);
    const { adapter } = createAdapter({ repository: { hasPreviewDialogContext } });

    const unknown = await adapter.resolveSessionId('author-1', 'proj-1', 'missing-sess');
    expect(unknown).not.toBe('missing-sess');
    expect(unknown).toMatch(/^[0-9a-f-]{36}$/);

    const empty = await adapter.resolveSessionId('author-1', 'proj-1', '   ');
    expect(empty).toMatch(/^[0-9a-f-]{36}$/);

    const tooLong = await adapter.resolveSessionId('author-1', 'proj-1', 'a'.repeat(129));
    expect(tooLong).toMatch(/^[0-9a-f-]{36}$/);

    const nonString = await adapter.resolveSessionId('author-1', 'proj-1', 12345);
    expect(nonString).toMatch(/^[0-9a-f-]{36}$/);

    expect(hasPreviewDialogContext).toHaveBeenCalledTimes(1);
  });

  it('pruneExpired делегирует вызов в PreviewCleanupService', async () => {
    const pruneExpired = vi.fn(async () => 5);
    const { adapter } = createAdapter({ pruneExpired });

    const deleted = await adapter.pruneExpired(60_000);

    expect(deleted).toBe(5);
    expect(pruneExpired).toHaveBeenCalledWith(60_000);
  });
});
