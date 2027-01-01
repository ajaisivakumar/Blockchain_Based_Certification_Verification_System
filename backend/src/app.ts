import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { env, getIntegrationStatus } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { authRouter } from './routes/authRoutes.js';
import { jobRouter } from './routes/jobRoutes.js';
import { certificateRouter } from './routes/certificateRoutes.js';
import { verificationRouter } from './routes/verificationRoutes.js';
import { batchRouter } from './routes/batchRoutes.js';
import { phdagRouter } from './routes/phdagRoutes.js';
import { blockchainRouter } from './routes/blockchainRoutes.js';
import { dashboardRouter } from './routes/dashboardRoutes.js';
import { experimentRouter } from './routes/experimentRoutes.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(helmet());

  const allowedOrigins = (env.CLIENT_URL || 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin) || env.NODE_ENV === 'development') {
          callback(null, true);
        } else {
          callback(new Error(`Origin ${origin} not allowed by CORS`));
        }
      },
      credentials: true,
    })
  );

  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: env.NODE_ENV === 'production' ? 300 : 2000,
      standardHeaders: true,
      legacyHeaders: false,
      skip: (req) => req.path.endsWith('/stream'),
    })
  );

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.get('/api/health', (_req, res) => {
    const integrations = getIntegrationStatus();
    res.json({
      ok: true,
      environment: env.NODE_ENV,
      network: env.ETHEREUM_NETWORK,
      chainId: env.CHAIN_ID,
      integrations,
    });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/jobs', jobRouter);
  app.use('/api/certificates', certificateRouter);
  app.use('/api/verify', verificationRouter);
  app.use('/api/batches', batchRouter);
  app.use('/api/phdag', phdagRouter);
  app.use('/api/blockchain', blockchainRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/experiments', experimentRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
