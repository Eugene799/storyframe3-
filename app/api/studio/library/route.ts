import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { db } from '@/src/db/index.ts';
import { userSettings } from '@/src/db/schema.ts';
import { eq } from 'drizzle-orm';
import {
  extractStudioLibraryFromBrandKit,
  normalizeChannelPresetBundle,
  normalizeCharacterCastCard,
} from '@/src/lib/studio-cast-and-presets.ts';

async function loadOrInitSettings(userUid: string) {
  const [row] = await db
    .select()
    .from(userSettings)
    .where(eq(userSettings.userUid, userUid))
    .limit(1);
  if (row) return row;
  const [created] = await db
    .insert(userSettings)
    .values({ userUid, brandKitJson: {} })
    .returning();
  return created;
}

export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const settingsRow = await loadOrInitSettings(decoded.uid);
    const library = extractStudioLibraryFromBrandKit(settingsRow.brandKitJson);
    return NextResponse.json(library);
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to load Character Cast & Channel Presets library.');
  }
}

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const parsedBody = await readJsonRequestBodyWithLimit(req, 1048576);
      if (!parsedBody.ok) {
        return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
      }
      const body = parsedBody.body;
    const action = String(body.action || '');

    const settingsRow = await loadOrInitSettings(decoded.uid);
    const prevBrandKit =
      settingsRow.brandKitJson && typeof settingsRow.brandKitJson === 'object'
        ? (settingsRow.brandKitJson as Record<string, unknown>)
        : {};
    const library = extractStudioLibraryFromBrandKit(prevBrandKit);

    if (action === 'upsert_character_card') {
      const normalized = normalizeCharacterCastCard(body.card);
      if (!normalized) {
        return NextResponse.json(
          { error: 'Character card requires both a name and an outfit lock description.' },
          { status: 400 }
        );
      }
      const nextCards = [
        normalized,
        ...library.characterCastLibrary.filter((c) => c.id !== normalized.id),
      ].slice(0, 30);

      await db
        .update(userSettings)
        .set({
          brandKitJson: {
            ...prevBrandKit,
            characterCastLibrary: nextCards,
          },
          updatedAt: new Date(),
        })
        .where(eq(userSettings.userUid, decoded.uid));

      return NextResponse.json({
        card: normalized,
        characterCastLibrary: nextCards,
        channelPresets: library.channelPresets,
      });
    }

    if (action === 'delete_character_card') {
      const cardId = String(body.cardId || '').trim();
      if (!cardId) {
        return NextResponse.json({ error: 'cardId is required.' }, { status: 400 });
      }
      const nextCards = library.characterCastLibrary.filter((c) => c.id !== cardId);
      await db
        .update(userSettings)
        .set({
          brandKitJson: {
            ...prevBrandKit,
            characterCastLibrary: nextCards,
          },
          updatedAt: new Date(),
        })
        .where(eq(userSettings.userUid, decoded.uid));

      return NextResponse.json({
        deletedId: cardId,
        characterCastLibrary: nextCards,
        channelPresets: library.channelPresets,
      });
    }

    if (action === 'upsert_channel_preset') {
      const normalized = normalizeChannelPresetBundle(body.preset);
      if (!normalized) {
        return NextResponse.json(
          { error: 'Channel preset requires a valid name.' },
          { status: 400 }
        );
      }
      const nextPresets = [
        normalized,
        ...library.channelPresets.filter((p) => p.id !== normalized.id),
      ].slice(0, 25);

      await db
        .update(userSettings)
        .set({
          brandKitJson: {
            ...prevBrandKit,
            channelPresets: nextPresets,
          },
          updatedAt: new Date(),
        })
        .where(eq(userSettings.userUid, decoded.uid));

      return NextResponse.json({
        preset: normalized,
        characterCastLibrary: library.characterCastLibrary,
        channelPresets: nextPresets,
      });
    }

    if (action === 'delete_channel_preset') {
      const presetId = String(body.presetId || '').trim();
      if (!presetId) {
        return NextResponse.json({ error: 'presetId is required.' }, { status: 400 });
      }
      const nextPresets = library.channelPresets.filter((p) => p.id !== presetId);
      await db
        .update(userSettings)
        .set({
          brandKitJson: {
            ...prevBrandKit,
            channelPresets: nextPresets,
          },
          updatedAt: new Date(),
        })
        .where(eq(userSettings.userUid, decoded.uid));

      return NextResponse.json({
        deletedId: presetId,
        characterCastLibrary: library.characterCastLibrary,
        channelPresets: nextPresets,
      });
    }

    return NextResponse.json({ error: `Unsupported library action: ${action}` }, { status: 400 });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to update Character Cast & Channel Presets library.');
  }
}
