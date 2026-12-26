import { bindings, defineConfig, triggers } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'knue-bookflow',
    compatibilityDate: '2024-11-01',
    entrypoint: 'src/index.ts',
    placement: {
      region: 'aws:ap-northeast-2',
    },
    observability: {
      redactQueryString: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
      },
      traces: {
        enabled: true,
        headSamplingRate: 0.1,
      },
    },
    triggers: [
      triggers.fetch({
        pattern: 'book.kadragon.work/*',
        zone: 'kadragon.work',
      }),
      triggers.scheduled({
        schedule: '0 3 * * *',
      }),
    ],
    env: {
      ENVIRONMENT: bindings.text('production'),
      DB: bindings.d1({
        name: 'knue-bookflow-db',
        id: '4f8f9103-6005-47ef-83fd-37977ca20ffd',
      }),
      // Scheduled Sejong handoffs run through the placed fetch handler.
      SELF: bindings.worker({
        worker: 'knue-bookflow',
      }),
      AI: bindings.ai({}),
      ASSETS: bindings.assets(),
    },
  },
});
