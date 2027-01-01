import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { toApiErrorResponse, verifyBearerToken } from '@/src/lib/firebase-admin.ts';
import { ensureDirectorProfileAndSeed } from '@/src/lib/studio-repository.ts';
import {
  CreativeControlError,
  deleteBrandKit,
  deleteStyleReference,
  deleteVoicePreset,
  listCreativeControls,
  runSceneContinuityCheck,
  saveBrandKit,
  saveStyleReference,
  saveVoicePreset,
} from '@/src/lib/creative-controls.ts';
import { withRouteObservability } from '@/src/lib/observability.ts';

const BRAND_KIT_FIELDS = [
  'brandName',
  'watermarkText',
  'watermarkPosition',
  'primaryAccentHex',
  'secondaryAccentHex',
  'captionPreset',
  'outroCtaTagline',
  'characterLock',
  'r2ObjectKey',
] as const;

function pickBrandKitFields(raw: Record<string, unknown>): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of BRAND_KIT_FIELDS) {
    if (raw[key] !== undefined) picked[key] = raw[key];
  }
  return picked;
}

/**
 * GET /api/studio/creative-controls
 * Lists reusable brand kits, style references, voice presets, and current defaults.
 */
export async function GET(req: NextRequest) {
  return withRouteObservability(req, 'api.creative_controls.list', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      setScope({ userUid: decoded.uid });
      await ensureDirectorProfileAndSeed(
        decoded.uid,
        decoded.email || `${decoded.uid}@users.storyframe.studio`,
        decoded.name
      );
      const controls = await listCreativeControls(decoded.uid);
      return NextResponse.json(controls);
    } catch (error: unknown) {
      if (error instanceof CreativeControlError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Failed to load creative controls');
    }
  });
}

/**
 * POST /api/studio/creative-controls
 * Actions: save/delete brand kit, style reference, voice preset; run continuity check.
 */
export async function POST(req: NextRequest) {
  return withRouteObservability(req, 'api.creative_controls.action', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      setScope({ userUid: decoded.uid });
      await ensureDirectorProfileAndSeed(
        decoded.uid,
        decoded.email || `${decoded.uid}@users.storyframe.studio`,
        decoded.name
      );
      const parsedBody = await readJsonRequestBodyWithLimit(req, 1048576);
      if (!parsedBody.ok) {
        return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
      }
      const body = parsedBody.body;
      const action = String(body.action || '').trim().toLowerCase();

      if (action === 'save_brand_kit') {
        const brandKit = await saveBrandKit({
          userUid: decoded.uid,
          id: body.id ? Number(body.id) : null,
          name: body.name ? String(body.name) : null,
          brandKit: pickBrandKitFields(
            body.brandKit && typeof body.brandKit === 'object'
              ? (body.brandKit as Record<string, unknown>)
              : body
          ),
          isDefault: body.isDefault !== false,
        });
        return NextResponse.json({ brandKit });
      }
      if (action === 'delete_brand_kit') {
        const result = await deleteBrandKit(decoded.uid, Number(body.id || 0));
        return NextResponse.json(result);
      }
      if (action === 'save_style_reference') {
        const styleReference = await saveStyleReference({
          userUid: decoded.uid,
          id: body.id ? Number(body.id) : null,
          name: String(body.name || ''),
          description: body.description ? String(body.description) : null,
          referenceImageUrl: body.referenceImageUrl ? String(body.referenceImageUrl) : null,
          visualStylePrompt: body.visualStylePrompt ? String(body.visualStylePrompt) : null,
          colorPaletteJson: body.colorPalette ?? body.colorPaletteJson ?? null,
          isDefault: Boolean(body.isDefault),
        });
        return NextResponse.json({ styleReference });
      }
      if (action === 'delete_style_reference') {
        const result = await deleteStyleReference(decoded.uid, Number(body.id || 0));
        return NextResponse.json(result);
      }
      if (action === 'save_voice_preset') {
        const voicePreset = await saveVoicePreset({
          userUid: decoded.uid,
          id: body.id ? Number(body.id) : null,
          name: String(body.name || ''),
          voiceName: String(body.voiceName || ''),
          stylePrompt: body.stylePrompt ? String(body.stylePrompt) : null,
          voiceProfileJson: body.voiceProfileJson ?? body.voiceProfile ?? null,
          isDefault: Boolean(body.isDefault),
        });
        return NextResponse.json({ voicePreset });
      }
      if (action === 'delete_voice_preset') {
        const result = await deleteVoicePreset(decoded.uid, Number(body.id || 0));
        return NextResponse.json(result);
      }
      if (action === 'run_continuity') {
        const projectId = Number(body.projectId || 0);
        setScope({ projectId: projectId || null });
        if (!projectId) {
          return NextResponse.json({ error: 'projectId is required.' }, { status: 400 });
        }
        const continuity = await runSceneContinuityCheck({ projectId, userUid: decoded.uid });
        return NextResponse.json({ continuity });
      }

      return NextResponse.json({ error: `Unsupported action: ${action || '(none)'}` }, { status: 400 });
    } catch (error: unknown) {
      if (error instanceof CreativeControlError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Creative controls action failed');
    }
  });
}
