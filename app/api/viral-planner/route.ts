import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { generateViralProductionPlan } from '@/src/lib/provider-registry.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'viral_planner',
      maxRequests: 12,
      windowMs: 60_000,
      label: 'Viral Beat Map generation',
    });
    const parsedBody = await readJsonRequestBodyWithLimit(req, 262144);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;

    const title = String(body.title || 'Untitled Viral Production').trim().slice(0, 180);
    const prompt = String(body.prompt || title).trim().slice(0, 5000);
    const formatType =
      body.formatType === 'image'
        ? 'image'
        : body.formatType === 'long_form'
        ? 'long_form'
        : 'short_form';
    const requestedDuration = Number(body.targetDurationSec);
    const targetDurationSec = Number.isFinite(requestedDuration) && requestedDuration >= 5 && requestedDuration <= 3600
      ? Math.round(requestedDuration)
      : formatType === 'long_form' ? 300 : 60;
    const aspectRatio = ['9:16', '16:9', '1:1', '4:5'].includes(body.aspectRatio)
      ? body.aspectRatio
      : '9:16';

    const result = await generateViralProductionPlan({
      title,
      prompt,
      formatType,
      targetDurationSec,
      aspectRatio,
      visualStyle: String(body.visualStyle || 'Leica 35mm Editorial Documentary').trim().slice(0, 160),
      targetPlatform: String(body.targetPlatform || 'YouTube Shorts').trim().slice(0, 80),
      recentAngles: Array.isArray(body.recentAngles)
        ? body.recentAngles.filter((value: unknown): value is string => typeof value === 'string').slice(0, 12).map((value: string) => value.trim().slice(0, 240))
        : undefined,
      skipLiveApis: Boolean(body.skipLiveApis),
    });

    return NextResponse.json(result);
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to generate Viral Beat Map');
  }
}
