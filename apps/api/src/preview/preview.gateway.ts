import type { IncomingMessage } from 'node:http';
import type { PreviewEvent } from '@chatbot/model';
import type { OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { DefaultEventsMap, Namespace, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import type { AuthenticatedAuthor } from '../auth/current-author.decorator';
import { SESSION_COOKIE_NAME } from '../config';
import { PreviewChannelAdapter } from './preview-channel.adapter';
import type { PreviewSocketEmitter } from './preview-socket-emitter';

interface PreviewSocketData {
  author?: AuthenticatedAuthor;
  jwtExp?: number | null;
  chatId?: string;
  sessionId?: string;
}

interface ServerToClientEvents {
  preview: (event: PreviewEvent) => void;
}

type PreviewSocket = Socket<
  DefaultEventsMap,
  ServerToClientEvents,
  DefaultEventsMap,
  PreviewSocketData
>;

type PreviewNamespace = Namespace<
  DefaultEventsMap,
  ServerToClientEvents,
  DefaultEventsMap,
  PreviewSocketData
>;

interface StartPayload {
  projectId?: unknown;
  sessionId?: unknown;
}

interface InputPayload {
  text?: unknown;
}

interface ButtonPayload {
  callbackData?: unknown;
}

const MAX_TEXT_LENGTH = 4096;
const MAX_CALLBACK_DATA_LENGTH = 64;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const ENQUEUE_ERROR_MESSAGE = 'Не удалось отправить событие';
const SESSION_EXPIRED_MESSAGE = 'Сессия истекла. Войдите снова.';

// Извлекает hostname (без порта) из заголовка Host или первой части X-Forwarded-Host
function extractHostname(header: string | string[] | undefined): string | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return null;
  const first = raw.split(',')[0]?.trim();
  if (!first) return null;
  try {
    const parsed = new URL(`http://${first}`);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

// Защита в глубину от CSWSH: при наличии заголовка Origin сравниваем hostname (nginx шлёт Host без порта)
function isSameOriginRequest(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const forwardedHost = req.headers['x-forwarded-host'];
  const rawForwarded = Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost;
  const targetHostname = extractHostname(rawForwarded?.trim() ? rawForwarded : req.headers.host);
  if (!targetHostname) return false;
  try {
    return new URL(origin).hostname.toLowerCase() === targetHostname;
  } catch {
    return false;
  }
}

// Извлекает значение cookie по имени из заголовка Cookie без дополнительных зависимостей
function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const prefix = `${name}=`;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      const rawValue = trimmed.slice(prefix.length);
      try {
        return decodeURIComponent(rawValue);
      } catch {
        return rawValue;
      }
    }
  }
  return null;
}

// Socket.IO-шлюз превью сценария: аутентификация по cookie session, комнаты по chatId и проксирование событий в очередь
@WebSocketGateway({
  namespace: '/preview',
  path: '/api/socket.io',
  allowRequest: (req: IncomingMessage, callback: (err: string | null | undefined, success: boolean) => void) => {
    if (isSameOriginRequest(req)) {
      callback(null, true);
    } else {
      callback('forbidden_origin', false);
    }
  },
})
export class PreviewGateway
  implements
    PreviewSocketEmitter,
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleDestroy
{
  private readonly expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  @WebSocketServer()
  server!: PreviewNamespace;

  constructor(
    private readonly authService: AuthService,
    private readonly adapter: PreviewChannelAdapter,
  ) {}

  afterInit(server: PreviewNamespace): void {
    this.server = server;
    this.adapter.setEmitter(this);

    server.use((socket: PreviewSocket, next) => {
      const token = parseCookie(socket.handshake.headers.cookie, SESSION_COOKIE_NAME);
      if (!token) {
        next(new Error('unauthorized'));
        return;
      }
      this.authService
        .authenticateWithExpiry(token)
        .then(({ author, exp }) => {
          socket.data.author = author;
          socket.data.jwtExp = exp;
          next();
        })
        .catch(() => {
          next(new Error('unauthorized'));
        });
    });
  }

  handleConnection(client: PreviewSocket): void {
    this.scheduleExpiryTimer(client);
  }

  handleDisconnect(client: PreviewSocket): void {
    this.clearExpiryTimer(client.id);
    client.data.chatId = undefined;
    client.data.sessionId = undefined;
  }

  onModuleDestroy(): void {
    for (const timer of this.expiryTimers.values()) {
      clearTimeout(timer);
    }
    this.expiryTimers.clear();
  }

  emitPreview(chatId: string, event: PreviewEvent): void {
    this.server?.to(chatId).emit('preview', event);
  }

  @SubscribeMessage('start')
  async start(
    @ConnectedSocket() client: PreviewSocket,
    @MessageBody() payload: StartPayload | undefined,
  ): Promise<{ chatId: string } | { error: string }> {
    if (this.rejectIfExpired(client)) {
      return { error: 'unauthorized' };
    }

    const author = client.data.author;
    if (!author) {
      this.scheduleDisconnect(client);
      return { error: 'unauthorized' };
    }

    const projectId = typeof payload?.projectId === 'string' ? payload.projectId.trim() : '';
    if (!projectId) {
      this.scheduleDisconnect(client);
      return { error: 'forbidden' };
    }

    const isOwner = await this.adapter.verifyProjectOwnership(projectId, author.id);
    if (!isOwner) {
      this.scheduleDisconnect(client);
      return { error: 'forbidden' };
    }

    const sessionId = await this.adapter.resolveSessionId(author.id, projectId, payload?.sessionId);
    const chatId = `preview:${projectId}:${sessionId}`;

    if (client.data.chatId && client.data.chatId !== chatId) {
      await client.leave(client.data.chatId);
    }
    await client.join(chatId);
    client.data.chatId = chatId;
    client.data.sessionId = sessionId;

    const enqueued = await this.adapter.enqueuePreviewEvent(sessionId, {
      type: 'START_COMMAND',
      channel: 'PREVIEW',
      botId: null,
      chatId,
      userId: `author:${author.id}`,
    });
    if (!enqueued) {
      await client.leave(chatId);
      client.data.chatId = undefined;
      client.data.sessionId = undefined;
      return { error: ENQUEUE_ERROR_MESSAGE };
    }

    return { chatId };
  }

  @SubscribeMessage('input')
  async input(
    @ConnectedSocket() client: PreviewSocket,
    @MessageBody() payload: InputPayload | undefined,
  ): Promise<{ ok: true } | { error: string }> {
    if (this.rejectIfExpired(client)) {
      return { error: 'unauthorized' };
    }

    const session = this.getActiveSession(client);
    if (!session) return { error: 'Сеанс превью не запущен' };

    if (typeof payload?.text !== 'string') {
      return { error: 'Текст сообщения должен быть строкой' };
    }
    if (payload.text.length > MAX_TEXT_LENGTH) {
      return { error: `Текст сообщения не должен превышать ${MAX_TEXT_LENGTH} символов` };
    }

    const enqueued = await this.adapter.enqueuePreviewEvent(session.sessionId, {
      type: 'TEXT_MESSAGE',
      channel: 'PREVIEW',
      botId: null,
      chatId: session.chatId,
      userId: `author:${session.author.id}`,
      payload: payload.text,
    });
    if (!enqueued) return { error: ENQUEUE_ERROR_MESSAGE };

    return { ok: true };
  }

  @SubscribeMessage('button')
  async button(
    @ConnectedSocket() client: PreviewSocket,
    @MessageBody() payload: ButtonPayload | undefined,
  ): Promise<{ ok: true } | { error: string }> {
    if (this.rejectIfExpired(client)) {
      return { error: 'unauthorized' };
    }

    const session = this.getActiveSession(client);
    if (!session) return { error: 'Сеанс превью не запущен' };

    const callbackData = typeof payload?.callbackData === 'string' ? payload.callbackData : '';
    if (callbackData.length > MAX_CALLBACK_DATA_LENGTH) {
      return { error: `Данные кнопки не должны превышать ${MAX_CALLBACK_DATA_LENGTH} символов` };
    }
    const sep = callbackData.lastIndexOf(':');
    if (!callbackData || sep <= 0) {
      return { error: 'Некорректные данные кнопки' };
    }

    const sourceBlockId = callbackData.slice(0, sep);
    const enqueued = await this.adapter.enqueuePreviewEvent(session.sessionId, {
      type: 'BUTTON_PRESS',
      channel: 'PREVIEW',
      botId: null,
      chatId: session.chatId,
      userId: `author:${session.author.id}`,
      payload: callbackData,
      sourceBlockId,
    });
    if (!enqueued) return { error: ENQUEUE_ERROR_MESSAGE };

    return { ok: true };
  }

  @SubscribeMessage('restart')
  async restart(
    @ConnectedSocket() client: PreviewSocket,
  ): Promise<{ ok: true } | { error: string }> {
    if (this.rejectIfExpired(client)) {
      return { error: 'unauthorized' };
    }

    const session = this.getActiveSession(client);
    if (!session) return { error: 'Сеанс превью не запущен' };

    const enqueued = await this.adapter.enqueuePreviewEvent(session.sessionId, {
      type: 'START_COMMAND',
      channel: 'PREVIEW',
      botId: null,
      chatId: session.chatId,
      userId: `author:${session.author.id}`,
    });
    if (!enqueued) return { error: ENQUEUE_ERROR_MESSAGE };

    return { ok: true };
  }

  private getActiveSession(
    client: PreviewSocket,
  ): { author: AuthenticatedAuthor; chatId: string; sessionId: string } | null {
    const { author, chatId, sessionId } = client.data;
    if (!author || !chatId || !sessionId) return null;
    return { author, chatId, sessionId };
  }

  // Откладываем разрыв соединения, чтобы клиент успел получить ответ ack с ошибкой
  private scheduleDisconnect(client: PreviewSocket): void {
    setTimeout(() => {
      client.disconnect(true);
    }, 10);
  }

  private isTokenExpired(client: PreviewSocket): boolean {
    const exp = client.data.jwtExp;
    return exp != null && exp * 1000 <= Date.now();
  }

  private rejectIfExpired(client: PreviewSocket): boolean {
    if (!this.isTokenExpired(client)) return false;
    this.clearExpiryTimer(client.id);
    client.emit('preview', { type: 'system', text: SESSION_EXPIRED_MESSAGE, blockId: null });
    this.scheduleDisconnect(client);
    return true;
  }

  private scheduleExpiryTimer(client: PreviewSocket): void {
    this.clearExpiryTimer(client.id);
    const exp = client.data.jwtExp;
    if (exp == null) return;

    const remainingMs = exp * 1000 - Date.now();
    if (remainingMs <= 0) {
      client.emit('preview', { type: 'system', text: SESSION_EXPIRED_MESSAGE, blockId: null });
      client.disconnect(true);
      return;
    }

    const delay = Math.min(remainingMs, MAX_TIMER_DELAY_MS);
    const timer = setTimeout(() => {
      this.expiryTimers.delete(client.id);
      if (this.isTokenExpired(client)) {
        client.emit('preview', { type: 'system', text: SESSION_EXPIRED_MESSAGE, blockId: null });
        client.disconnect(true);
      } else {
        this.scheduleExpiryTimer(client);
      }
    }, delay);
    timer.unref();
    this.expiryTimers.set(client.id, timer);
  }

  private clearExpiryTimer(socketId: string): void {
    const timer = this.expiryTimers.get(socketId);
    if (timer) {
      clearTimeout(timer);
      this.expiryTimers.delete(socketId);
    }
  }
}
