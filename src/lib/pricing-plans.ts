export type QualityTrackId = 'fast_preview' | 'standard' | 'high_quality';

export interface SubscriptionPlanSpec {
  id: string;
  trackId: QualityTrackId;
  tierRank: 1 | 2 | 3 | 4;
  tag: string;
  name: string;
  priceMonthlyUsd: number;
  priceDisplay: string;
  credits: number;
  scenesIncluded: number;
  costPerSceneUsd: number;
  short60sCostUsd: number; // 10 scenes
  short3mCostUsd: number; // 30 scenes
  long5mCostUsd: number; // 50 scenes
  long15mCostUsd: number; // 150 scenes
  short60sCount: number;
  short3mCount: number;
  long5mCount: number;
  long15mCount: number;
  maxCostUsd: number;
  netProfitUsd: number;
  profitMarginPct: number;
  maxQualityTier: QualityTrackId;
  videoYieldSummary: string;
  unitCostBreakdown: string;
  features: string[];
  highlighted: boolean;
}

export interface QualityTrackSpec {
  trackId: QualityTrackId;
  badge: string;
  title: string;
  subtitle: string;
  statusLabel: string;
  isBootstrapDefault: boolean;
  costPerSceneUsd: number;
  creditsPerScene: number;
  short60sCostDisplay: string;
  short3mCostDisplay: string;
  long5mTo15mCostDisplay: string;
  revenueUnlockRule: string;
  plans: SubscriptionPlanSpec[];
}

export const QUALITY_TRACK_CATALOG: Record<QualityTrackId, QualityTrackSpec> = {
  fast_preview: {
    trackId: 'fast_preview',
    badge: 'ACTIVE BOOTSTRAP FORMAT · $0.03 / SCENE',
    title: 'Fast Preview (720p Draft — $0.03 / scene)',
    subtitle:
      '$0.30 for a 60s short-form video (10 scenes), $0.90 for a 3-minute video (30 scenes), or $1.50 – $4.50 for a 5-to-15-minute long-form video (50–150 scenes).',
    statusLabel: 'Active Default Format (Locked for Maximum Bootstrap Cashflow)',
    isBootstrapDefault: true,
    costPerSceneUsd: 0.03,
    creditsPerScene: 5,
    short60sCostDisplay: '$0.30 / 60s video (10 scenes)',
    short3mCostDisplay: '$0.90 / 3m video (30 scenes)',
    long5mTo15mCostDisplay: '$1.50 – $4.50 / 5m–15m video (50–150 scenes)',
    revenueUnlockRule:
      'All default subscriptions run on 720p Draft ($0.03/scene) until platform revenue unlocks or user upgrades to the separate 1080p HD or 4K Cinema 4-plan tracks.',
    plans: [
      {
        id: 'draft_starter',
        trackId: 'fast_preview',
        tierRank: 1,
        tag: 'Bootstrap Entry · 73% Platform Profit Margin',
        name: '720p Draft Starter',
        priceMonthlyUsd: 9,
        priceDisplay: '$9',
        credits: 400,
        scenesIncluded: 80,
        costPerSceneUsd: 0.03,
        short60sCostUsd: 0.3,
        short3mCostUsd: 0.9,
        long5mCostUsd: 1.5,
        long15mCostUsd: 4.5,
        short60sCount: 8,
        short3mCount: 2,
        long5mCount: 1,
        long15mCount: 0,
        maxCostUsd: 2.4,
        netProfitUsd: 6.6,
        profitMarginPct: 73,
        maxQualityTier: 'fast_preview',
        videoYieldSummary: '8 × 60s Shorts ($0.30/ea) or 2 × 3m Videos ($0.90/ea) or 1 × 5m Long-Form ($1.50)',
        unitCostBreakdown: '80 scenes × $0.03 = $2.40 max API cost → +$6.60 net platform profit',
        features: [
          '400 monthly credits (80 scenes @ $0.03/scene)',
          '8 × 60s Short-Form videos ($0.30 cost each)',
          'Or 2 × 3-minute videos ($0.90 cost each) + 2 shorts',
          'Or 1 × 5-minute long-form video ($1.50 cost) + 3 shorts',
          '720p Fast Preview format + Interactive 1080p/4K Showcase',
        ],
        highlighted: false,
      },
      {
        id: 'draft_creator',
        trackId: 'fast_preview',
        tierRank: 2,
        tag: 'Consistent Output · 72% Platform Profit Margin',
        name: '720p Draft Creator',
        priceMonthlyUsd: 19,
        priceDisplay: '$19',
        credits: 900,
        scenesIncluded: 180,
        costPerSceneUsd: 0.03,
        short60sCostUsd: 0.3,
        short3mCostUsd: 0.9,
        long5mCostUsd: 1.5,
        long15mCostUsd: 4.5,
        short60sCount: 18,
        short3mCount: 6,
        long5mCount: 3,
        long15mCount: 1,
        maxCostUsd: 5.4,
        netProfitUsd: 13.6,
        profitMarginPct: 72,
        maxQualityTier: 'fast_preview',
        videoYieldSummary: '18 × 60s Shorts ($0.30/ea) or 6 × 3m Videos ($0.90/ea) or 3 × 5m Docs ($1.50/ea)',
        unitCostBreakdown: '180 scenes × $0.03 = $5.40 max API cost → +$13.60 net platform profit',
        features: [
          '900 monthly credits (180 scenes @ $0.03/scene)',
          '18 × 60s Short-Form videos ($0.30 cost each)',
          'Or 6 × 3-minute videos ($0.90 cost each)',
          'Or 3 × 5m long-form ($1.50/ea) or 1 × 15m doc ($4.50)',
          '6-Stage Viral Beat Planner + 8-Pattern Metadata Writer',
        ],
        highlighted: false,
      },
      {
        id: 'draft_pro',
        trackId: 'fast_preview',
        tierRank: 3,
        tag: 'Most Popular Bootstrap · 69% Platform Profit Margin',
        name: '720p Draft Pro',
        priceMonthlyUsd: 49,
        priceDisplay: '$49',
        credits: 2500,
        scenesIncluded: 500,
        costPerSceneUsd: 0.03,
        short60sCostUsd: 0.3,
        short3mCostUsd: 0.9,
        long5mCostUsd: 1.5,
        long15mCostUsd: 4.5,
        short60sCount: 50,
        short3mCount: 16,
        long5mCount: 10,
        long15mCount: 3,
        maxCostUsd: 15.0,
        netProfitUsd: 34.0,
        profitMarginPct: 69,
        maxQualityTier: 'fast_preview',
        videoYieldSummary: '50 × 60s Shorts or 16 × 3m Videos or 10 × 5m Docs or 3 × 15m Docs ($4.50/ea)',
        unitCostBreakdown: '500 scenes × $0.03 = $15.00 max API cost → +$34.00 net platform profit',
        features: [
          '2,500 monthly credits (500 scenes @ $0.03/scene)',
          '50 × 60s Shorts ($0.30/ea) or 16 × 3m Videos ($0.90/ea)',
          '10 × 5m Long-Form ($1.50/ea) or 3 × 15m Long-Form ($4.50/ea)',
          'Multi-Platform Staggered Auto-Publisher (6 networks)',
          'Priority upgrade credit toward 1080p HD / 4K Cinema tracks',
        ],
        highlighted: true,
      },
      {
        id: 'draft_agency',
        trackId: 'fast_preview',
        tierRank: 4,
        tag: 'High-Volume Draft Scale · 67% Platform Profit Margin',
        name: '720p Draft Agency',
        priceMonthlyUsd: 99,
        priceDisplay: '$99',
        credits: 5500,
        scenesIncluded: 1100,
        costPerSceneUsd: 0.03,
        short60sCostUsd: 0.3,
        short3mCostUsd: 0.9,
        long5mCostUsd: 1.5,
        long15mCostUsd: 4.5,
        short60sCount: 110,
        short3mCount: 36,
        long5mCount: 22,
        long15mCount: 7,
        maxCostUsd: 33.0,
        netProfitUsd: 66.0,
        profitMarginPct: 67,
        maxQualityTier: 'fast_preview',
        videoYieldSummary: '110 × 60s Shorts or 36 × 3m Videos or 22 × 5m Docs or 7 × 15m Docs ($4.50/ea)',
        unitCostBreakdown: '1,100 scenes × $0.03 = $33.00 max API cost → +$66.00 net platform profit',
        features: [
          '5,500 monthly credits (1,100 scenes @ $0.03/scene)',
          '110 × 60s Shorts ($0.30/ea) or 36 × 3m Videos ($0.90/ea)',
          '22 × 5m Long-Form ($1.50/ea) or 7 × 15m Long-Form ($4.50/ea)',
          '12-Scene Concurrent Pipeline + Automated Scene Recovery',
          'Full Cloud SQL & Cloudflare R2 Media Vault Retention',
        ],
        highlighted: false,
      },
    ],
  },

  standard: {
    trackId: 'standard',
    badge: 'UPGRADE TRACK A · 1080p FULL HD ($0.07 / SCENE)',
    title: 'Standard Production (1080p HD — $0.07 / scene)',
    subtitle:
      'Separate 4-plan upgrade track: $0.70 for a 60s short-form video (10 scenes), $2.10 for a 3-minute video (30 scenes), or $3.50 – $10.50 for a 5-to-15-minute long-form video (50–150 scenes).',
    statusLabel: 'Separate 4-Plan Upgrade Track (Unlocked via Revenue / Tier Upgrade)',
    isBootstrapDefault: false,
    costPerSceneUsd: 0.07,
    creditsPerScene: 10,
    short60sCostDisplay: '$0.70 / 60s HD video (10 scenes)',
    short3mCostDisplay: '$2.10 / 3m HD video (30 scenes)',
    long5mTo15mCostDisplay: '$3.50 – $10.50 / 5m–15m HD video (50–150 scenes)',
    revenueUnlockRule:
      'Separate 4-plan tier family dedicated to 1080p Full HD 30fps production ($0.07/scene), preserving 66%–72% platform profit margins.',
    plans: [
      {
        id: 'hd_starter',
        trackId: 'standard',
        tierRank: 1,
        tag: '1080p Upgrade Entry · 72% Platform Profit Margin',
        name: '1080p HD Starter',
        priceMonthlyUsd: 15,
        priceDisplay: '$15',
        credits: 600,
        scenesIncluded: 60,
        costPerSceneUsd: 0.07,
        short60sCostUsd: 0.7,
        short3mCostUsd: 2.1,
        long5mCostUsd: 3.5,
        long15mCostUsd: 10.5,
        short60sCount: 6,
        short3mCount: 2,
        long5mCount: 1,
        long15mCount: 0,
        maxCostUsd: 4.2,
        netProfitUsd: 10.8,
        profitMarginPct: 72,
        maxQualityTier: 'standard',
        videoYieldSummary: '6 × 60s HD Shorts ($0.70/ea) or 2 × 3m HD Videos ($2.10/ea) or 1 × 5m HD Doc ($3.50)',
        unitCostBreakdown: '60 HD scenes × $0.07 = $4.20 max API cost → +$10.80 net platform profit',
        features: [
          '600 monthly credits (60 HD scenes @ $0.07/scene)',
          '6 × 60s 1080p HD Shorts ($0.70 cost each)',
          'Or 2 × 3-minute 1080p HD videos ($2.10 cost each)',
          'Or 1 × 5-minute 1080p HD documentary ($3.50 cost)',
          '1920×1080 30fps compositor + 24kHz broadcast WAV voiceovers',
        ],
        highlighted: false,
      },
      {
        id: 'hd_creator',
        trackId: 'standard',
        tierRank: 2,
        tag: '1080p Creator · 71% Platform Profit Margin',
        name: '1080p HD Creator',
        priceMonthlyUsd: 39,
        priceDisplay: '$39',
        credits: 1600,
        scenesIncluded: 160,
        costPerSceneUsd: 0.07,
        short60sCostUsd: 0.7,
        short3mCostUsd: 2.1,
        long5mCostUsd: 3.5,
        long15mCostUsd: 10.5,
        short60sCount: 16,
        short3mCount: 5,
        long5mCount: 3,
        long15mCount: 1,
        maxCostUsd: 11.2,
        netProfitUsd: 27.8,
        profitMarginPct: 71,
        maxQualityTier: 'standard',
        videoYieldSummary: '16 × 60s HD Shorts ($0.70/ea) or 5 × 3m HD Videos ($2.10/ea) or 3 × 5m HD Docs ($3.50/ea)',
        unitCostBreakdown: '160 HD scenes × $0.07 = $11.20 max API cost → +$27.80 net platform profit',
        features: [
          '1,600 monthly credits (160 HD scenes @ $0.07/scene)',
          '16 × 60s 1080p HD Shorts ($0.70 cost each)',
          'Or 5 × 3m HD Videos ($2.10/ea) or 3 × 5m HD Docs ($3.50/ea)',
          'Or 1 × 15-minute 1080p HD Documentary ($10.50 cost)',
          'ElevenLabs Multilingual v2 Neural Voiceovers + SRT Subtitles',
        ],
        highlighted: false,
      },
      {
        id: 'hd_pro',
        trackId: 'standard',
        tierRank: 3,
        tag: 'Most Popular 1080p · 68% Platform Profit Margin',
        name: '1080p HD Studio Pro',
        priceMonthlyUsd: 99,
        priceDisplay: '$99',
        credits: 4500,
        scenesIncluded: 450,
        costPerSceneUsd: 0.07,
        short60sCostUsd: 0.7,
        short3mCostUsd: 2.1,
        long5mCostUsd: 3.5,
        long15mCostUsd: 10.5,
        short60sCount: 45,
        short3mCount: 15,
        long5mCount: 9,
        long15mCount: 3,
        maxCostUsd: 31.5,
        netProfitUsd: 67.5,
        profitMarginPct: 68,
        maxQualityTier: 'standard',
        videoYieldSummary: '45 × 60s HD Shorts or 15 × 3m HD Videos or 9 × 5m HD Docs or 3 × 15m HD Docs ($10.50/ea)',
        unitCostBreakdown: '450 HD scenes × $0.07 = $31.50 max API cost → +$67.50 net platform profit',
        features: [
          '4,500 monthly credits (450 HD scenes @ $0.07/scene)',
          '45 × 60s HD Shorts ($0.70/ea) or 15 × 3m HD Videos ($2.10/ea)',
          '9 × 5m HD Docs ($3.50/ea) or 3 × 15m HD Docs ($10.50/ea)',
          'Agent 9 Continuity Verification Gate (Min 90/100 QA Score)',
          '6-Platform Staggered Auto-Publisher + A/B Title Engine',
        ],
        highlighted: true,
      },
      {
        id: 'hd_agency',
        trackId: 'standard',
        tierRank: 4,
        tag: '1080p Agency Scale · 66% Platform Profit Margin',
        name: '1080p HD Agency',
        priceMonthlyUsd: 229,
        priceDisplay: '$229',
        credits: 11000,
        scenesIncluded: 1100,
        costPerSceneUsd: 0.07,
        short60sCostUsd: 0.7,
        short3mCostUsd: 2.1,
        long5mCostUsd: 3.5,
        long15mCostUsd: 10.5,
        short60sCount: 110,
        short3mCount: 36,
        long5mCount: 22,
        long15mCount: 7,
        maxCostUsd: 77.0,
        netProfitUsd: 152.0,
        profitMarginPct: 66,
        maxQualityTier: 'standard',
        videoYieldSummary: '110 × 60s HD Shorts or 36 × 3m HD Videos or 22 × 5m HD Docs or 7 × 15m HD Docs',
        unitCostBreakdown: '1,100 HD scenes × $0.07 = $77.00 max API cost → +$152.00 net platform profit',
        features: [
          '11,000 monthly credits (1,100 HD scenes @ $0.07/scene)',
          '110 × 60s HD Shorts or 36 × 3m HD Videos',
          '22 × 5m HD Long-Form or 7 × 15m HD Documentaries',
          'Priority 8-Scene Parallel Generation + R2 Vault Storage',
          'Dedicated Multi-Brand OAuth Publishing Profiles',
        ],
        highlighted: false,
      },
    ],
  },

  high_quality: {
    trackId: 'high_quality',
    badge: 'UPGRADE TRACK B · 4K CINEMA MASTER ($0.14 / SCENE)',
    title: 'High Quality Master (4K UHD — $0.14 / scene)',
    subtitle:
      'Separate 4-plan 4K upgrade track: $1.40 for a 60s short-form video (10 scenes), $4.20 for a 3-minute video (30 scenes), or $7.00 – $21.00 for a 5-to-15-minute long-form video (50–150 scenes).',
    statusLabel: 'Separate 4-Plan 4K Cinema Track (Unlocked on Flagship Upgrade)',
    isBootstrapDefault: false,
    costPerSceneUsd: 0.14,
    creditsPerScene: 20,
    short60sCostDisplay: '$1.40 / 60s 4K video (10 scenes)',
    short3mCostDisplay: '$4.20 / 3m 4K video (30 scenes)',
    long5mTo15mCostDisplay: '$7.00 – $21.00 / 5m–15m 4K video (50–150 scenes)',
    revenueUnlockRule:
      'Separate 4-plan tier family engineered for 4K 60fps Cinema Master ($0.14/scene) using Omni Flash 1.2 + Leonardo Phoenix + ElevenLabs v2.',
    plans: [
      {
        id: 'cinema_starter',
        trackId: 'high_quality',
        tierRank: 1,
        tag: '4K Cinema Entry · 71% Platform Profit Margin',
        name: '4K Cinema Starter',
        priceMonthlyUsd: 29,
        priceDisplay: '$29',
        credits: 1200,
        scenesIncluded: 60,
        costPerSceneUsd: 0.14,
        short60sCostUsd: 1.4,
        short3mCostUsd: 4.2,
        long5mCostUsd: 7.0,
        long15mCostUsd: 21.0,
        short60sCount: 6,
        short3mCount: 2,
        long5mCount: 1,
        long15mCount: 0,
        maxCostUsd: 8.4,
        netProfitUsd: 20.6,
        profitMarginPct: 71,
        maxQualityTier: 'high_quality',
        videoYieldSummary: '6 × 60s 4K Shorts ($1.40/ea) or 2 × 3m 4K Videos ($4.20/ea) or 1 × 5m 4K Doc ($7.00)',
        unitCostBreakdown: '60 4K scenes × $0.14 = $8.40 max API cost → +$20.60 net platform profit',
        features: [
          '1,200 monthly credits (60 4K scenes @ $0.14/scene)',
          '6 × 60s 4K UHD Shorts ($1.40 cost each)',
          'Or 2 × 3-minute 4K UHD videos ($4.20 cost each)',
          'Or 1 × 5-minute 4K Cinema Documentary ($7.00 cost)',
          '3840×2160 60fps compositor + 48kHz/24-bit lossless audio bus',
        ],
        highlighted: false,
      },
      {
        id: 'cinema_creator',
        trackId: 'high_quality',
        tierRank: 2,
        tag: '4K Documentary Creator · 70% Platform Profit Margin',
        name: '4K Cinema Creator',
        priceMonthlyUsd: 79,
        priceDisplay: '$79',
        credits: 3400,
        scenesIncluded: 170,
        costPerSceneUsd: 0.14,
        short60sCostUsd: 1.4,
        short3mCostUsd: 4.2,
        long5mCostUsd: 7.0,
        long15mCostUsd: 21.0,
        short60sCount: 17,
        short3mCount: 5,
        long5mCount: 3,
        long15mCount: 1,
        maxCostUsd: 23.8,
        netProfitUsd: 55.2,
        profitMarginPct: 70,
        maxQualityTier: 'high_quality',
        videoYieldSummary: '17 × 60s 4K Shorts ($1.40/ea) or 5 × 3m 4K Videos ($4.20/ea) or 3 × 5m 4K Docs ($7.00/ea)',
        unitCostBreakdown: '170 4K scenes × $0.14 = $23.80 max API cost → +$55.20 net platform profit',
        features: [
          '3,400 monthly credits (170 4K scenes @ $0.14/scene)',
          '17 × 60s 4K Shorts ($1.40/ea) or 5 × 3m 4K Videos ($4.20/ea)',
          '3 × 5m 4K Docs ($7.00/ea) or 1 × 15m 4K Master ($21.00)',
          'Omni Flash 1.2 + Leonardo Phoenix + ElevenLabs Multilingual v2',
          'Agent 9 Strict 96/100 Continuity QA + Auto-Recovery',
        ],
        highlighted: false,
      },
      {
        id: 'cinema_pro',
        trackId: 'high_quality',
        tierRank: 3,
        tag: 'Flagship 4K Studio · 68% Platform Profit Margin',
        name: '4K Cinema Pro',
        priceMonthlyUsd: 199,
        priceDisplay: '$199',
        credits: 9000,
        scenesIncluded: 450,
        costPerSceneUsd: 0.14,
        short60sCostUsd: 1.4,
        short3mCostUsd: 4.2,
        long5mCostUsd: 7.0,
        long15mCostUsd: 21.0,
        short60sCount: 45,
        short3mCount: 15,
        long5mCount: 9,
        long15mCount: 3,
        maxCostUsd: 63.0,
        netProfitUsd: 136.0,
        profitMarginPct: 68,
        maxQualityTier: 'high_quality',
        videoYieldSummary: '45 × 60s 4K Shorts or 15 × 3m 4K Videos or 9 × 5m 4K Docs or 3 × 15m 4K Docs ($21/ea)',
        unitCostBreakdown: '450 4K scenes × $0.14 = $63.00 max API cost → +$136.00 net platform profit',
        features: [
          '9,000 monthly credits (450 4K scenes @ $0.14/scene)',
          '45 × 60s 4K Shorts ($1.40/ea) or 15 × 3m 4K Videos ($4.20/ea)',
          '9 × 5m 4K Docs ($7.00/ea) or 3 × 15m 4K Docs ($21.00/ea)',
          'JSON2Video Cloud Render Farm + Deepgram Nova-2 Word Sync',
          'Full 12-Agent Production Graph + 6-Network Auto-Publisher',
        ],
        highlighted: true,
      },
      {
        id: 'cinema_agency',
        trackId: 'high_quality',
        tierRank: 4,
        tag: 'Enterprise 4K Volume · 66% Platform Profit Margin',
        name: '4K Cinema Agency',
        priceMonthlyUsd: 449,
        priceDisplay: '$449',
        credits: 22000,
        scenesIncluded: 1100,
        costPerSceneUsd: 0.14,
        short60sCostUsd: 1.4,
        short3mCostUsd: 4.2,
        long5mCostUsd: 7.0,
        long15mCostUsd: 21.0,
        short60sCount: 110,
        short3mCount: 36,
        long5mCount: 22,
        long15mCount: 7,
        maxCostUsd: 154.0,
        netProfitUsd: 295.0,
        profitMarginPct: 66,
        maxQualityTier: 'high_quality',
        videoYieldSummary: '110 × 60s 4K Shorts or 36 × 3m 4K Videos or 22 × 5m 4K Docs or 7 × 15m 4K Docs',
        unitCostBreakdown: '1,100 4K scenes × $0.14 = $154.00 max API cost → +$295.00 net platform profit',
        features: [
          '22,000 monthly credits (1,100 4K scenes @ $0.14/scene)',
          '110 × 60s 4K Shorts or 36 × 3m 4K Videos',
          '22 × 5m 4K Long-Form or 7 × 15m 4K Cinema Documentaries',
          '12-Scene Concurrent GPU Queue + Custom Voice Cloning',
          'Dedicated Cloudflare R2 Enterprise Media Vault',
        ],
        highlighted: false,
      },
    ],
  },
};

export const ALL_SUBSCRIPTION_PLANS: Record<string, SubscriptionPlanSpec> = (() => {
  const map: Record<string, SubscriptionPlanSpec> = {};
  for (const track of Object.values(QUALITY_TRACK_CATALOG)) {
    for (const plan of track.plans) {
      map[plan.id] = plan;
    }
  }
  // Legacy aliases map to the active bootstrap 720p Draft track so existing profiles seamlessly resolve
  map.starter = QUALITY_TRACK_CATALOG.fast_preview.plans[0];
  map.creator = QUALITY_TRACK_CATALOG.fast_preview.plans[1];
  map.studio_pro = QUALITY_TRACK_CATALOG.fast_preview.plans[2];
  map.agency_scale = QUALITY_TRACK_CATALOG.fast_preview.plans[3];
  return map;
})();

export function getPlanById(planId: string | null | undefined): SubscriptionPlanSpec {
  if (!planId) return QUALITY_TRACK_CATALOG.fast_preview.plans[2]; // default to 720p Draft Pro
  return ALL_SUBSCRIPTION_PLANS[planId] || QUALITY_TRACK_CATALOG.fast_preview.plans[2];
}
