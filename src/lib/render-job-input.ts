import type { CompilerBrandStyle } from './media-compiler.ts';

export type RenderJobKind = 'master' | 'cloud_mp4';

/**
 * Durable configuration for one queued master render. Scenes are read from the
 * database by the worker, so a restart can resume the same job.
 */
export interface RenderJobInput {
  version: 1;
  kind: RenderJobKind;
  userUid: string;
  userEmail: string;
  projectId: number;
  projectTitle: string;
  aspectRatio: string;
  resolution: string;
  fps: number;
  durationSec: number;
  brandStyle: CompilerBrandStyle;
  creditsDeducted: number;
  operationType: 'render_master' | 'cloud_mp4_render';
  skipLiveApis: boolean;
  /**
   * Explicit preview renders may use bundled images and silent/synthetic
   * audio. Production renders require generated visual and voice media.
   */
  allowPlaceholderMedia?: boolean;
}
