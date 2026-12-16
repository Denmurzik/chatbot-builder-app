/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'Запрет циклических зависимостей между модулями',
      severity: 'error',
      from: {},
      to: {
        circular: true,
      },
    },
    {
      name: 'packages-no-apps',
      comment: 'Пакеты packages/* не могут зависеть от приложений apps/*',
      severity: 'error',
      from: {
        path: '^packages/',
      },
      to: {
        path: '^apps/',
      },
    },
    {
      name: 'model-no-project-packages',
      comment: '@chatbot/model не зависит ни от одного пакета или приложения проекта',
      severity: 'error',
      from: {
        path: '^packages/model/',
      },
      to: {
        path: '^(packages/(?!model/)|apps/)',
      },
    },
    {
      name: 'engine-core-only-model',
      comment: '@chatbot/engine-core из пакетов проекта зависит только от @chatbot/model',
      severity: 'error',
      from: {
        path: '^packages/engine-core/',
      },
      to: {
        path: '^(packages/(?!(engine-core|model)/)|apps/)',
      },
    },
    {
      name: 'web-allowed-packages',
      comment: 'apps/web из пакетов проекта импортирует только @chatbot/model и @chatbot/engine-core',
      severity: 'error',
      from: {
        path: '^apps/web/',
      },
      to: {
        path: '^packages/(?!(model|engine-core)/)',
      },
    },
    {
      name: 'no-cross-app-imports',
      comment: 'Запрет импортов между приложениями apps/*',
      severity: 'error',
      from: {
        path: '^apps/([^/]+)/',
      },
      to: {
        path: '^apps/',
        pathNot: '^apps/$1/',
      },
    },
    {
      name: 'api-business-no-interaction',
      comment:
        'В apps/api слой бизнес-логики и channel-base не могут зависеть от слоя взаимодействия (telegram, vk, preview)',
      severity: 'error',
      from: {
        path: '^apps/api/src/(auth|projects|validation|publication|import-export|channel-base)/',
        pathNot:
          '(^|/)(app\\.module|main|configure-app|index|config)\\.ts$|\\.(test|int\\.test)\\.ts$|(^|/)testing/',
      },
      to: {
        path: '^apps/api/src/(telegram|vk|preview)/',
      },
    },
    {
      name: 'api-business-no-channel-base',
      comment:
        'В apps/api прикладные модули бизнес-логики не зависят от базового пакета каналов channel-base',
      severity: 'error',
      from: {
        path: '^apps/api/src/(auth|projects|validation|publication|import-export)/',
        pathNot:
          '(^|/)(app\\.module|main|configure-app|index|config)\\.ts$|\\.(test|int\\.test)\\.ts$|(^|/)testing/',
      },
      to: {
        path: '^apps/api/src/channel-base/',
      },
    },
    {
      name: 'api-channel-base-deps',
      comment:
        'Пакет channel-base зависит только от базовой инфраструктуры (prisma, vault, queue, @chatbot/{model,db,vault,queue}) и не импортирует common, бизнес-модули, адаптеры каналов или engine-core',
      severity: 'error',
      from: {
        path: '^apps/api/src/channel-base/',
        pathNot: '\\.(test|int\\.test)\\.ts$',
      },
      to: {
        path: '^(apps/api/src/(common|auth|projects|validation|publication|import-export|preview|telegram|vk)/|packages/engine-core/)',
      },
    },
    {
      name: 'api-base-no-upper-layers',
      comment:
        'В apps/api базовый слой (prisma, vault, queue, common) не может зависеть от бизнес-логики, channel-base или взаимодействия',
      severity: 'error',
      from: {
        path: '^apps/api/src/(prisma|vault|queue|common)/',
        pathNot:
          '(^|/)(app\\.module|main|configure-app|index|config)\\.ts$|\\.(test|int\\.test)\\.ts$|(^|/)testing/',
      },
      to: {
        path: '^apps/api/src/(auth|projects|validation|publication|import-export|channel-base|preview|telegram|vk)/',
      },
    },
    {
      name: 'api-messenger-adapters-no-infra',
      comment:
        'Адаптеры мессенджеров (telegram, vk) не могут напрямую зависеть от БД, хранилища секретов, очереди, бизнес-модулей, preview и engine-core',
      severity: 'error',
      from: {
        path: '^apps/api/src/(telegram|vk)/',
        pathNot: '\\.(test|int\\.test)\\.ts$',
      },
      to: {
        path: '^(apps/api/src/(prisma|vault|queue|auth|projects|validation|publication|import-export|preview)/|packages/(db|vault|queue|engine-core)/)',
      },
    },
    {
      name: 'api-messenger-adapters-isolated',
      comment: 'Адаптеры мессенджеров telegram и vk не могут зависеть друг от друга',
      severity: 'error',
      from: {
        path: '^apps/api/src/(telegram|vk)/',
        pathNot: '\\.(test|int\\.test)\\.ts$',
      },
      to: {
        path: '^apps/api/src/(telegram|vk)/',
        pathNot: '^apps/api/src/$1/',
      },
    },
    {
      name: 'api-preview-deps',
      comment:
        'Адаптер превью (preview) работает через channel-base и auth, не обращается напрямую к БД, vault, queue, common, бизнес-модулям и адаптерам мессенджеров',
      severity: 'error',
      from: {
        path: '^apps/api/src/preview/',
        pathNot: '\\.(test|int\\.test)\\.ts$',
      },
      to: {
        path: '^(apps/api/src/(prisma|vault|queue|common|projects|validation|publication|import-export|telegram|vk)/|packages/(db|vault|queue|engine-core)/)',
      },
    },
    {
      name: 'api-projects-publication-isolated',
      comment: 'В apps/api модули projects и publication не могут зависеть друг от друга',
      severity: 'error',
      from: {
        path: '^apps/api/src/(projects|publication)/',
        pathNot:
          '(^|/)(app\\.module|main|configure-app|index|config)\\.ts$|\\.(test|int\\.test)\\.ts$|(^|/)testing/',
      },
      to: {
        path: '^apps/api/src/(projects|publication)/',
        pathNot: '^apps/api/src/$1/',
      },
    },
    {
      name: 'engine-business-no-interaction',
      comment:
        'В apps/engine слой бизнес-логики (dialog, dispatcher) не может зависеть от слоя взаимодействия (http)',
      severity: 'error',
      from: {
        path: '^apps/engine/src/(dialog|dispatcher)/',
        pathNot:
          '(^|/)(app\\.module|main|configure-app|index|config)\\.ts$|\\.(test|int\\.test)\\.ts$|(^|/)testing/',
      },
      to: {
        path: '^apps/engine/src/http/',
      },
    },
    {
      name: 'engine-dialog-no-queue',
      comment:
        'В apps/engine модуль dialog не зависит от dispatcher, http и @chatbot/queue',
      severity: 'error',
      from: {
        path: '^apps/engine/src/dialog/',
        pathNot: '\\.(test|int\\.test)\\.ts$',
      },
      to: {
        path: '^(apps/engine/src/(dispatcher|http)/|packages/queue/)',
      },
    },
    {
      name: 'engine-base-no-upper-layers',
      comment:
        'В apps/engine базовый слой (infra) не может зависеть от бизнес-логики или взаимодействия',
      severity: 'error',
      from: {
        path: '^apps/engine/src/infra/',
        pathNot:
          '(^|/)(app\\.module|main|configure-app|index|config)\\.ts$|\\.(test|int\\.test)\\.ts$|(^|/)testing/',
      },
      to: {
        path: '^apps/engine/src/(dialog|dispatcher|http)/',
      },
    },
  ],
  options: {
    doNotFollow: {
      path: '(^|/)node_modules/|(^|/)dist/',
    },
    exclude: {
      path: '(^|/)coverage/|\\.(test|int\\.test)\\.(ts|tsx)$|(^|/)(test|testing|scripts|examples)/',
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'tsconfig.base.json',
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
      mainFields: ['main', 'types', 'typings'],
    },
    reporterOptions: {
      dot: {
        collapsePattern: '^(packages/[^/]+|apps/[^/]+/src/[^/]+)',
      },
      archi: {
        collapsePattern: '^(packages/[^/]+|apps/[^/]+/src/[^/]+)',
        filters: {
          includeOnly: {
            path: '^(packages|apps)/',
          },
        },
      },
    },
  },
};
