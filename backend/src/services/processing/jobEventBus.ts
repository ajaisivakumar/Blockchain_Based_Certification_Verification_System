import { EventEmitter } from 'node:events';
import { prisma } from '../../config/prisma.js';

export interface LiveJobEventPayload {
  id: string;
  jobId: string;
  certificateId: string | null;
  batchId: string | null;
  stage: string;
  status: string;
  message: string;
  details: unknown;
  timestamp: string;
}

class JobEventBus extends EventEmitter {
  async emitJobEvent(params: {
    jobId: string;
    certificateId?: string | null;
    batchId?: string | null;
    stage: string;
    status: string;
    message: string;
    details?: Record<string, unknown>;
  }): Promise<LiveJobEventPayload> {
    const created = await prisma.processingEvent.create({
      data: {
        jobId: params.jobId,
        certificateId: params.certificateId ?? null,
        batchId: params.batchId ?? null,
        stage: params.stage,
        status: params.status,
        message: params.message,
        details: (params.details ?? {}) as never,
      },
    });

    const payload: LiveJobEventPayload = {
      id: created.id,
      jobId: created.jobId,
      certificateId: created.certificateId,
      batchId: created.batchId,
      stage: created.stage,
      status: created.status,
      message: created.message,
      details: created.details,
      timestamp: created.timestamp.toISOString(),
    };

    this.emit(`job:${params.jobId}`, payload);
    return payload;
  }
}

export const jobEventBus = new JobEventBus();
jobEventBus.setMaxListeners(100);
