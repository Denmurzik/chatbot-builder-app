import { randomUUID } from 'node:crypto';
import { parsePreviewChatId, type ChatEvent, type OutboundDelivery } from '@chatbot/model';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { BaseChannelAdapter, type BaseChannelDeps } from '../channel-base/base-channel.adapter';
import { PreviewCleanupService } from './preview-cleanup.service';
import type { PreviewSocketEmitter } from './preview-socket-emitter';

const MAX_SESSION_ID_LENGTH = 128;

// Адаптер канала превью: ставит входящие события в очередь и доставляет исходящие PreviewEvent в Socket.IO
@Injectable()
export class PreviewChannelAdapter extends BaseChannelAdapter {
  private readonly logger = new Logger(PreviewChannelAdapter.name);
  private emitter: PreviewSocketEmitter | null = null;

  constructor(
    private readonly cleanup: PreviewCleanupService,
    @Optional() deps?: BaseChannelDeps,
  ) {
    super('PREVIEW', deps);
  }

  setEmitter(emitter: PreviewSocketEmitter): void {
    this.emitter = emitter;
  }

  verifyProjectOwnership(projectId: string, authorId: string): Promise<boolean> {
    return this.repository.isProjectOwnedByAuthor(projectId, authorId);
  }

  // Переиспользует sessionId, если для этого проекта и автора уже существует контекст превью
  async resolveSessionId(
    authorId: string,
    projectId: string,
    rawSessionId: unknown,
  ): Promise<string> {
    if (typeof rawSessionId === 'string') {
      const candidate = rawSessionId.trim();
      if (candidate.length > 0 && candidate.length <= MAX_SESSION_ID_LENGTH) {
        const candidateChatId = `preview:${projectId}:${candidate}`;
        const parsed = parsePreviewChatId(candidateChatId);
        if (parsed && parsed.projectId === projectId && parsed.sessionId === candidate) {
          const exists = await this.repository.hasPreviewDialogContext(
            candidateChatId,
            `author:${authorId}`,
          );
          if (exists) return candidate;
        }
      }
    }
    return randomUUID();
  }

  async enqueuePreviewEvent(sessionId: string, event: ChatEvent): Promise<boolean> {
    const jobId = `preview-${sessionId}-${randomUUID()}`;
    try {
      await this.enqueueInbound(event, jobId);
      return true;
    } catch (error) {
      this.logger.error(
        `Ошибка постановки события превью ${jobId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  pruneExpired(ttlMs?: number): Promise<number> {
    return this.cleanup.pruneExpired(ttlMs);
  }

  protected async deliverOutbound(delivery: OutboundDelivery): Promise<void> {
    if (delivery.channel !== 'PREVIEW') return;
    for (const event of delivery.events) {
      this.emitter?.emitPreview(delivery.chatId, event);
    }
  }
}
