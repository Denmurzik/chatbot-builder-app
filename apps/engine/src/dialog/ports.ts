import type { PendingHttpRequest } from '@chatbot/engine-core';

/** Исходящий HTTP-запрос блока «HTTP-запрос». */
export interface OutgoingHttpRequest {
  id: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

// Порт запуска исходящего HTTP-запроса после фиксации транзакции (реализуется в HttpModule)
export abstract class HttpRequestLauncher {
  abstract launch(request: OutgoingHttpRequest, pending: PendingHttpRequest): void;
}
