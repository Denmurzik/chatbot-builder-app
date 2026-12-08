import { ViewportPortal } from '@xyflow/react';
import { Glass } from 'glisse';
import { Plus } from 'lucide-react';
import { ru } from '@/i18n/ru';
import { Button } from '@/components/ui/button';
import { NODE_GAP } from '../placement';
import { TEMPLATES, type ScenarioTemplate } from './templates';

// Пунктирная карточка справа от «Старт»: клик открывает панель выбора блока
export function FirstStepCard({
  entry,
  onClick,
}: {
  entry: { position: { x: number; y: number }; measured?: { width?: number } };
  onClick: () => void;
}) {
  const t = ru.editor.onboarding;
  return (
    <ViewportPortal>
      <button
        type="button"
        onClick={onClick}
        className="pointer-events-auto nodrag nopan absolute flex w-64 flex-col items-start gap-1 rounded-xl border-2 border-dashed bg-card/85 px-4 py-3 text-left text-muted-foreground shadow-xs transition-colors hover:border-primary hover:bg-card hover:text-accent-foreground"
        style={{
          transform: `translate(${entry.position.x + (entry.measured?.width ?? 280) + NODE_GAP}px, ${entry.position.y}px)`,
        }}
      >
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Plus className="size-4" />
          {t.firstStep}
        </span>
        <span className="text-xs">{t.firstStepHint}</span>
      </button>
    </ViewportPortal>
  );
}

// Оверлей «С чего начнём?» при первом открытии проекта с пустым сценарием
export function WelcomeOverlay({ onChoose }: { onChoose: (template: ScenarioTemplate) => void }) {
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/35 p-4 sm:p-6">
      <Glass
        variant="regular"
        role="region"
        aria-label={ru.editor.onboarding.welcomeTitle}
        className="max-h-[85dvh] w-full max-w-2xl overflow-y-auto p-6"
        style={{ borderRadius: 24 }}
      >
        <h2 className="mb-4 text-lg font-semibold">{ru.editor.onboarding.welcomeTitle}</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {TEMPLATES.map((template) => (
            <Button
              key={template.id}
              type="button"
              variant="outline"
              className="h-auto flex-col items-start gap-1 rounded-xl bg-card/80 px-4 py-3.5 text-left whitespace-normal hover:bg-card"
              onClick={() => onChoose(template)}
            >
              <span className="text-left text-sm font-medium">{template.title}</span>
              <span className="text-left text-xs font-normal text-muted-foreground">
                {template.hint}
              </span>
            </Button>
          ))}
        </div>
      </Glass>
    </div>
  );
}
