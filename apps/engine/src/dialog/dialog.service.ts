import type { Bot, Prisma, PrismaClient } from '@chatbot/db';
import {
  DialogEngine,
  escapeValue,
  type EngineResult,
  type HttpOutcome,
} from '@chatbot/engine-core';
import {
  environmentSchema,
  parsePreviewChatId,
  scenarioSchema,
  toDbChannel,
  type ChatEvent,
  type Environment,
  type OutboundDelivery,
  type PreviewEvent,
  type Scenario,
} from '@chatbot/model';
import { SecretVault } from '@chatbot/vault';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { PRISMA } from '../infra/tokens';
import { ContextRepository, type DialogContextRow } from './context.repository';
import { buildEnvironment } from './environment';
import { decryptHeaders, toStoredHeaders } from './http-headers';
import { HttpRequestLauncher } from './ports';

// Ошибка обработки события с исходящими уведомлениями (например, системное сообщение об ошибке в превью)
export class DialogProcessError extends Error {
  constructor(
    readonly deliveries: OutboundDelivery[],
    override readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'DialogProcessError';
  }
}

interface Processed {
  result: EngineResult;
  contextId: string;
  httpRequestId: string | null;
  projectId: string;
}

// Обработка одного события диалога по п. 2.2: транзакция с блокировкой контекста,
// формирование исходящих доставок и запуск HTTP-запросов только после фиксации
@Injectable()
export class DialogService {
  private readonly logger = new Logger(DialogService.name);

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly vault: SecretVault,
    private readonly engine: DialogEngine,
    private readonly repository: ContextRepository,
    private readonly launcher: HttpRequestLauncher,
  ) {}

  async process(event: ChatEvent): Promise<OutboundDelivery[]> {
    const isPreview = event.channel === 'PREVIEW';
    const dbChannel = toDbChannel(event.channel);
    let previewProjectId: string | null = null;
    if (isPreview) {
      const parsed = parsePreviewChatId(event.chatId);
      if (!parsed) {
        this.logger.warn(`Некорректный chatId превью, событие пропущено: chatId=${event.chatId}`);
        return [];
      }
      previewProjectId = parsed.projectId;
    } else if (!event.botId) {
      this.logger.warn(`Отсутствует botId для канала ${event.channel}, событие пропущено`);
      return [];
    }
    const contextBotId = isPreview ? null : event.botId;

    let processed: Processed | null;
    try {
      processed = await this.prisma.$transaction(async (tx): Promise<Processed | null> => {
        let scenario: Scenario;
        let envVars: Environment;
        let env: Record<string, string>;
        let projectId: string;

        if (isPreview) {
          const project = await tx.project.findUnique({ where: { id: previewProjectId! } });
          if (!project) {
            this.logger.warn(`Проект ${previewProjectId} не найден, событие превью пропущено`);
            return null;
          }
          scenario = scenarioSchema.parse(project.scenario);
          envVars = environmentSchema.parse(project.environment);
          env = buildEnvironment(project.id, envVars, this.vault);
          projectId = project.id;
        } else {
          const botId = contextBotId!;
          const bot = await this.findBot(botId, tx);
          if (!bot || bot.status !== 'PUBLISHED' || !bot.publishedScenario) {
            this.logger.warn(`Бот ${botId} не найден или не опубликован, событие пропущено`);
            return null;
          }
          scenario = scenarioSchema.parse(bot.publishedScenario);
          envVars = environmentSchema.parse(bot.environment);
          env = buildEnvironment(botId, envVars, this.vault);
          projectId = bot.projectId;
        }
        const secretMasks = collectSecretMasks(envVars, env);

        await this.repository.ensureExists(tx, contextBotId, event.chatId, event.userId, dbChannel);
        const row = await this.loadContext(tx, contextBotId, event.chatId);
        if (!row) throw new Error('Контекст диалога не найден после создания');

        let outcome: HttpOutcome | undefined;
        if (event.type === 'RESPONSE_RECEIVED' || event.type === 'REQUEST_FAILED') {
          const httpReq = event.requestId
            ? await tx.httpRequest.findUnique({ where: { id: event.requestId } })
            : null;
          // Итог строится по статусу строки, а не по типу события: расхождение означает устаревшее событие
          if (httpReq?.status === 'SUCCEEDED') {
            outcome = {
              kind: 'response',
              status: httpReq.responseCode ?? 200,
              body: httpReq.responseBody ?? '',
            };
          } else if (httpReq?.status === 'FAILED' || httpReq?.status === 'TIMED_OUT') {
            outcome = {
              kind: 'failure',
              code: httpReq.responseCode ?? 0,
              message: httpReq.error ?? 'Не удалось выполнить запрос',
            };
          } else if (httpReq?.status === 'SENT') {
            this.logger.log(
              `ответ отброшен: запрос ещё в статусе SENT, botId=${contextBotId ?? 'preview'}, chatId=${event.chatId}, requestId=${event.requestId ?? 'null'}`,
            );
            return null;
          }
        }

        // Событие не соответствует статусу строки (ответ на неуспешный запрос и наоборот): отбрасывается
        const expectedKind =
          event.type === 'RESPONSE_RECEIVED'
            ? 'response'
            : event.type === 'REQUEST_FAILED'
              ? 'failure'
              : null;
        if (expectedKind && outcome && outcome.kind !== expectedKind) {
          this.logger.log(
            `ответ отброшен: событие ${event.type} не соответствует статусу запроса, requestId=${event.requestId ?? 'null'}`,
          );
          return null;
        }

        const result = this.engine.handleEvent(event, toState(row), scenario, env, outcome);
        if (result.stale) {
          this.logger.log(
            `ответ отброшен: botId=${contextBotId ?? 'preview'}, chatId=${event.chatId}, requestId=${event.requestId ?? 'null'}`,
          );
          return null;
        }

        const data = {
          userId: event.userId,
          channel: dbChannel,
          state: result.context.state,
          currentBlockId: result.context.currentBlockId,
          variables: result.context.variables,
          currentRequestId: result.context.currentRequestId,
        };
        const saved = await tx.dialogContext.update({ where: { id: row.id }, data });

        let httpRequestId: string | null = null;
        if (result.httpRequest) {
          const request = result.httpRequest;
          // В базу пишутся маски вместо секретных заголовков и секретных переменных окружения (п. 2.13)
          const storedUrl = maskSecrets(request.url, secretMasks, 'URL');
          const storedHeaders = toStoredHeaders(request.headers).map((h) =>
            h.secret ? h : { ...h, value: maskSecrets(h.value, secretMasks, 'HEADER') },
          );
          const storedBody = maskSecrets(request.body ?? '', secretMasks, 'JSON');

          if (result.resumeRequestId) {
            const updated = await tx.httpRequest.update({
              where: { id: result.resumeRequestId },
              data: {
                method: request.method,
                url: storedUrl,
                headers: storedHeaders as object[],
                body: storedBody,
                status: 'SENT',
                attempt: { increment: 1 },
                responseCode: null,
                responseBody: null,
                error: null,
              },
            });
            httpRequestId = updated.id;
          } else {
            const created = await tx.httpRequest.create({
              data: {
                dialogContextId: saved.id,
                blockId: request.blockId,
                method: request.method,
                url: storedUrl,
                headers: storedHeaders as object[],
                body: storedBody,
                status: 'SENT',
              },
            });
            httpRequestId = created.id;
            await tx.dialogContext.update({
              where: { id: saved.id },
              data: { currentRequestId: created.id },
            });
          }
        }
        return { result, contextId: saved.id, httpRequestId, projectId };
      });
    } catch (error) {
      if (isPreview) {
        // После отката транзакции передаём системное сообщение об ошибке в превью через OutboundQueue
        const delivery: OutboundDelivery = {
          channel: 'PREVIEW',
          botId: null,
          chatId: event.chatId,
          events: [
            { type: 'system', text: `Ошибка сценария: ${describeError(error)}`, blockId: null },
          ],
        };
        throw new DialogProcessError([delivery], error);
      }
      throw error;
    }
    if (!processed) return [];

    // После фиксации: запускаем исходящий HTTP-запрос и возвращаем пакет исходящих доставок
    if (processed.result.httpRequest && processed.httpRequestId) {
      const request = processed.result.httpRequest;
      this.launcher.launch(
        {
          id: processed.httpRequestId,
          method: request.method,
          url: request.url,
          headers: decryptHeaders(request.headers, processed.projectId, this.vault),
          body: request.body,
        },
        request,
      );
    }

    if (event.channel === 'PREVIEW') {
      return [buildPreviewDelivery(event.chatId, processed.result)];
    }
    if (processed.result.outbox.length > 0) {
      return [
        {
          channel: event.channel,
          botId: contextBotId!,
          chatId: event.chatId,
          messages: processed.result.outbox,
        },
      ];
    }
    return [];
  }

  // Загружает контекст диалога с блокировкой строки (операция DialogEngine.loadContext, I/O-часть)
  loadContext(
    tx: Prisma.TransactionClient,
    botId: string | null,
    chatId: string,
  ): Promise<DialogContextRow | null> {
    return this.repository.lockForUpdate(tx, botId, chatId);
  }

  // Находит бота по идентификатору (операция DialogEngine.findBot, I/O-часть).
  // В транзакции читает строку с FOR SHARE: публикация (UPDATE bot -> UPDATE dialog_context)
  // сериализуется с движком, и событие всегда видит согласованные сценарий и контекст
  async findBot(botId: string, tx?: Prisma.TransactionClient): Promise<Bot | null> {
    if (!tx) return this.prisma.bot.findUnique({ where: { id: botId } });
    const rows = await tx.$queryRaw<Bot[]>`
      SELECT id, project_id AS "projectId", name, status, published_scenario AS "publishedScenario",
             environment, published_at AS "publishedAt"
      FROM bot
      WHERE id = ${botId}
      FOR SHARE`;
    return rows[0] ?? null;
  }
}

// Формирует исходящую доставку превью: сообщения, системные уведомления, подсветка блока и переменные
function buildPreviewDelivery(chatId: string, result: EngineResult): OutboundDelivery {
  const events: PreviewEvent[] = [];
  for (const message of result.outbox) {
    if (message.kind === 'system') {
      events.push({ type: 'system', text: message.text, blockId: message.blockId ?? null });
    } else {
      events.push({ type: 'message', message });
    }
  }
  events.push({
    type: 'currentBlock',
    blockId: result.highlightBlockId ?? result.context.currentBlockId,
  });
  events.push({
    type: 'variables',
    variables: result.context.variables,
  });
  return {
    channel: 'PREVIEW',
    botId: null,
    chatId,
    events,
  };
}

// Формирует краткое описание ошибки (ZodError или обычного Error) для системного сообщения в превью
export function describeError(error: unknown): string {
  if (error && typeof error === 'object' && 'issues' in error && Array.isArray(error.issues)) {
    const first = error.issues[0] as { path?: Array<string | number>; message?: string } | undefined;
    if (first?.message) {
      const loc = first.path && first.path.length > 0 ? `${first.path.join('.')}: ` : '';
      return `${loc}${first.message}`.slice(0, 200);
    }
  }
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message.trim().split('\n')[0]!.slice(0, 200);
  }
  return 'неизвестная ошибка';
}

function toState(row: DialogContextRow) {
  return {
    state: row.state,
    currentBlockId: row.currentBlockId,
    variables: row.variables,
    currentRequestId: row.currentRequestId,
  };
}

interface SecretMask {
  value: string;
  mask: string;
}

// Собирает пары (расшифрованное значение, маска) для секретных переменных окружения
export function collectSecretMasks(variables: Environment, env: Record<string, string>): SecretMask[] {
  const masks: SecretMask[] = [];
  for (const variable of variables) {
    if (!variable.secret || !variable.secretValue) continue;
    const value = env[variable.name];
    if (value) masks.push({ value, mask: variable.secretValue.mask });
  }
  // Более длинные секреты заменяем первыми, чтобы короткий не разбил длинный
  masks.sort((a, b) => b.value.length - a.value.length);
  return masks;
}

// Заменяет значения секретных переменных окружения их маской перед записью в http_request
export function maskSecrets(text: string, masks: SecretMask[], mode: 'URL' | 'HEADER' | 'JSON'): string {
  let out = text;
  for (const { value, mask } of masks) {
    const rendered = escapeValue(value, mode);
    if (rendered) out = out.replaceAll(rendered, mask);
    if (rendered !== value) out = out.replaceAll(value, mask);
  }
  return out;
}
