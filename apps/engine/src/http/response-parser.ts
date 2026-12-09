import { extract as extractJsonPath, toText } from '@chatbot/engine-core';
import { Injectable } from '@nestjs/common';

/**
 * Класс модели BCE: ResponseParser — разбор JSON-ответа внешнего API и извлечение полей по jsonPath.
 */
@Injectable()
export class ResponseParser {
  // Разбирает тело ответа внешнего API как JSON
  parse(body: string): unknown {
    return JSON.parse(body) as unknown;
  }

  // Извлекает значение из разобранного JSON по пути jsonPath
  extract(json: unknown, path: string): { found: true; value: unknown } | { found: false } {
    return extractJsonPath(json, path);
  }

  // Преобразует извлечённое JSON-значение в строковое представление для переменной диалога
  toText(value: unknown): string {
    return toText(value);
  }
}
