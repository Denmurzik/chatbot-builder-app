import type { PreviewEvent } from '@chatbot/model';

// Интерфейс отправки событий превью в Socket.IO-комнату по chatId
export interface PreviewSocketEmitter {
  emitPreview(chatId: string, event: PreviewEvent): void;
}
