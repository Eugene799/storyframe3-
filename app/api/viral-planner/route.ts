import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { generateViralProductionPlan } from '@/src/lib/provider-registry.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'viral_planner',
      maxRequests: 20,
      windowMs: 60_000,
      label: 'viral planner',
    });
    const body = await req.json();

    const title = String(body.title || 'Untitled Viral Production').trim();
    const prompt = String(body.prompt || title).trim();
    const formatType =
      body.formatType === 'image'
        ? 'image'
        : body.formatType === 'long_form'
        ? 'long_form'
        : 'short_form';
    const targetDurationSec = Number(body.targetDurationSec) || (formatType === 'long_form' ? 300 : 60);
    const aspectRatio = ['9:16', '16:9', '1:1', '4:5'].includes(body.aspectRatio)
      ? body.aspectRatio
      : '9:16';

    const result = await generateViralProductionPlan({
      title,
      prompt,
      formatType,
      targetDurationSec,
      aspectRatio,
      visualStyle: body.visualStyle || 'Leica 35mm Editorial Documentary',
      targetPlatform: body.targetPlatform || 'YouTube Shorts',
      recentAngles: Array.isArray(body.recentAngles) ? body.recentAngles : undefined,
      skipLiveApis: Boolean(body.skipLiveApis),
    });

    return NextResponse.json(result);
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to generate Viral Beat Map');
  }
}
