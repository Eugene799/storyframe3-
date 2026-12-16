/**
 * Backwards-compatible entry point for the durable 12-stage production pipeline.
 * The stage queue, durable checkpoints, and resume/retry/cancel controls live in
 * production-pipeline.ts. Existing callers can keep importing from this module.
 */
export {
  queueProductionPipeline,
  executeMultiAgentProductionPipeline,
  drainNextProductionStage,
  recoverExpiredPipelineLeases,
  resumeProductionPipeline,
  retryProductionStage,
  cancelProductionPipeline,
  getProductionPipelineState,
  PIPELINE_STAGE_ORDER,
  PIPELINE_STAGES,
  PIPELINE_AGENT_SPECS,
  PipelineControlError,
  PipelineBusyError,
  PipelineCancelledError,
  PipelineStageExecutionError,
} from './production-pipeline.ts';

export type {
  ProductionRunInput,
  ProductionPipelineResult,
  ProductionPipelineState,
  PipelineStageName,
  StageCheckpoint,
  SceneCheckpoint,
} from './production-pipeline.ts';
