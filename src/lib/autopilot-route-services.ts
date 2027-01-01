import { executeAutoPublishPipeline } from './auto-publisher.ts';
import { uploadMediaFileToR2 } from './crypto-and-storage.ts';
import {
  compileRealMp4MasterFromScenes,
  type CompileRealMp4MasterParams,
} from './media-compiler.ts';
import { executeMultiAgentProductionPipeline } from './production-pipeline.ts';

export const autopilotRouteServices = {
  runProductionPipeline: (input: Parameters<typeof executeMultiAgentProductionPipeline>[0]) =>
    executeMultiAgentProductionPipeline(input, { executionMode: 'background_worker' }),
  compileMaster: (params: CompileRealMp4MasterParams & { outputMode: 'file' }) =>
    compileRealMp4MasterFromScenes(params),
  uploadMaster: uploadMediaFileToR2,
  publish: executeAutoPublishPipeline,
};
