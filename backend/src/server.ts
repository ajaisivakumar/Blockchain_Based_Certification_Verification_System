import { createApp } from './app.js';
import { env, getIntegrationStatus } from './config/env.js';
import { prisma } from './config/prisma.js';
import { resumeInterruptedJobsOnStartup } from './services/processing/processingPipelineService.js';

async function bootstrap() {
  const app = createApp();
  const status = getIntegrationStatus();

  if (status.missingForFullProduction.length > 0) {
    console.warn(
      '[Config] Pending external integrations:',
      status.missingForFullProduction.join(' | ')
    );
  }

  const server = app.listen(env.PORT, () => {
    console.log(
      `[Server] Certificate Verification Backend running on port ${env.PORT} (${env.NODE_ENV})`
    );
  });

  if (status.databaseConfigured) {
    resumeInterruptedJobsOnStartup().catch((err) => {
      console.warn('[Startup] Could not check interrupted jobs:', (err as Error).message);
    });
  }

  const shutdown = async () => {
    console.log('[Server] Shutting down gracefully...');
    server.close(async () => {
      await prisma.$disconnect();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((err) => {
  console.error('[Server] Fatal startup error:', err);
  process.exit(1);
});
