import type { PreviewEvent } from '@chatbot/model';
import { describe, expect, it, vi } from 'vitest';
import type { AuthService } from '../auth/auth.service';
import type { PreviewChannelAdapter } from './preview-channel.adapter';
import { PreviewGateway } from './preview.gateway';

function createMocks() {
  const authService = {
    authenticateWithExpiry: vi.fn(async () => ({
      author: { id: 'author-1', email: 'dev@example.com' },
      exp: Math.floor(Date.now() / 1000) + 3600,
    })),
  } as unknown as AuthService;

  const adapter = {
    setEmitter: vi.fn(),
    verifyProjectOwnership: vi.fn(async () => true),
    resolveSessionId: vi.fn(async () => 'sess-1'),
    enqueuePreviewEvent: vi.fn(async () => true),
  } as unknown as PreviewChannelAdapter;

  const emitRoom = vi.fn();
  const server = {
    to: vi.fn(() => ({ emit: emitRoom })),
    use: vi.fn(),
  };

  const gateway = new PreviewGateway(authService, adapter);
  gateway.afterInit(server as never);

  return { gateway, authService, adapter, server, emitRoom };
}

interface TestClientData {
  author: { id: string; email: string };
  jwtExp: number;
  chatId?: string;
  sessionId?: string;
  [key: string]: unknown;
}

function createClient(data?: Record<string, unknown>) {
  return {
    id: 'sock-1',
    data: {
      author: { id: 'author-1', email: 'dev@example.com' },
      jwtExp: Math.floor(Date.now() / 1000) + 3600,
      ...data,
    } as TestClientData,
    join: vi.fn(async () => undefined),
    leave: vi.fn(async () => undefined),
    emit: vi.fn(),
    disconnect: vi.fn(),
  };
}

describe('PreviewGateway', () => {
  it('afterInit регистрирует шлюз как PreviewSocketEmitter и emitPreview шлёт событие в комнату', () => {
    const { gateway, adapter, server, emitRoom } = createMocks();
    expect(adapter.setEmitter).toHaveBeenCalledWith(gateway);
    expect(server.use).toHaveBeenCalledTimes(1);

    const event: PreviewEvent = { type: 'currentBlock', blockId: 'blk-1' };
    gateway.emitPreview('preview:proj-1:sess-1', event);

    expect(server.to).toHaveBeenCalledWith('preview:proj-1:sess-1');
    expect(emitRoom).toHaveBeenCalledWith('preview', event);
  });

  it('start проверяет владельца проекта, присоединяет к комнате и ставит START_COMMAND', async () => {
    const { gateway, adapter } = createMocks();
    const client = createClient();

    const res = await gateway.start(client as never, { projectId: 'proj-1', sessionId: 'sess-1' });

    expect(res).toEqual({ chatId: 'preview:proj-1:sess-1' });
    expect(adapter.verifyProjectOwnership).toHaveBeenCalledWith('proj-1', 'author-1');
    expect(adapter.resolveSessionId).toHaveBeenCalledWith('author-1', 'proj-1', 'sess-1');
    expect(client.join).toHaveBeenCalledWith('preview:proj-1:sess-1');
    expect(adapter.enqueuePreviewEvent).toHaveBeenCalledWith('sess-1', {
      type: 'START_COMMAND',
      channel: 'PREVIEW',
      botId: null,
      chatId: 'preview:proj-1:sess-1',
      userId: 'author:author-1',
    });
  });

  it('start возвращает forbidden при чужом проекте и откатывает комнату при ошибке очереди', async () => {
    const { gateway, adapter } = createMocks();
    vi.mocked(adapter.verifyProjectOwnership).mockResolvedValueOnce(false);
    const client = createClient();

    const forbidden = await gateway.start(client as never, { projectId: 'other-proj' });
    expect(forbidden).toEqual({ error: 'forbidden' });

    vi.mocked(adapter.verifyProjectOwnership).mockResolvedValueOnce(true);
    vi.mocked(adapter.enqueuePreviewEvent).mockResolvedValueOnce(false);
    const failed = await gateway.start(client as never, { projectId: 'proj-1' });
    expect(failed).toEqual({ error: 'Не удалось отправить событие' });
    expect(client.leave).toHaveBeenCalledWith('preview:proj-1:sess-1');
    expect(client.data.chatId).toBeUndefined();
    expect(client.data.sessionId).toBeUndefined();
  });

  it('input валидирует длину и ставит TEXT_MESSAGE через адаптер', async () => {
    const { gateway, adapter } = createMocks();
    const client = createClient({
      chatId: 'preview:proj-1:sess-1',
      sessionId: 'sess-1',
    });

    expect(await gateway.input(client as never, { text: 'Привет' })).toEqual({ ok: true });
    expect(adapter.enqueuePreviewEvent).toHaveBeenCalledWith('sess-1', {
      type: 'TEXT_MESSAGE',
      channel: 'PREVIEW',
      botId: null,
      chatId: 'preview:proj-1:sess-1',
      userId: 'author:author-1',
      payload: 'Привет',
    });

    const tooLong = await gateway.input(client as never, { text: 'x'.repeat(4097) });
    expect(tooLong).toEqual({ error: 'Текст сообщения не должен превышать 4096 символов' });
  });

  it('button разбирает <sourceBlockId>:<idx> и ставит BUTTON_PRESS через адаптер', async () => {
    const { gateway, adapter } = createMocks();
    const client = createClient({
      chatId: 'preview:proj-1:sess-1',
      sessionId: 'sess-1',
    });

    expect(await gateway.button(client as never, { callbackData: 'blk-2:0' })).toEqual({
      ok: true,
    });
    expect(adapter.enqueuePreviewEvent).toHaveBeenCalledWith('sess-1', {
      type: 'BUTTON_PRESS',
      channel: 'PREVIEW',
      botId: null,
      chatId: 'preview:proj-1:sess-1',
      userId: 'author:author-1',
      payload: 'blk-2:0',
      sourceBlockId: 'blk-2',
    });

    const bad = await gateway.button(client as never, { callbackData: 'invalid' });
    expect(bad).toEqual({ error: 'Некорректные данные кнопки' });
  });

  it('restart ставит START_COMMAND для активного сеанса и отклоняет истёкший JWT', async () => {
    const { gateway, adapter } = createMocks();
    const client = createClient({
      chatId: 'preview:proj-1:sess-1',
      sessionId: 'sess-1',
    });

    expect(await gateway.restart(client as never)).toEqual({ ok: true });
    expect(adapter.enqueuePreviewEvent).toHaveBeenCalledWith('sess-1', {
      type: 'START_COMMAND',
      channel: 'PREVIEW',
      botId: null,
      chatId: 'preview:proj-1:sess-1',
      userId: 'author:author-1',
    });

    const expiredClient = createClient({
      chatId: 'preview:proj-1:sess-1',
      sessionId: 'sess-1',
      jwtExp: Math.floor(Date.now() / 1000) - 10,
    });
    expect(await gateway.restart(expiredClient as never)).toEqual({ error: 'unauthorized' });
    expect(expiredClient.emit).toHaveBeenCalledWith('preview', {
      type: 'system',
      text: 'Сессия истекла. Войдите снова.',
      blockId: null,
    });
  });
});
