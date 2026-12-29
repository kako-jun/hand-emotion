import { describe, expect, it } from 'vitest';
import { PRESET_MOTIONS } from '../src/text/presets';
import type { MotionCategory, MotionDefinition, Provenance } from '../src/types/definition';
import {
  CAPTURE_ERROR_LABELS,
  EXPORT_LABELS,
  FORMAT_LABELS,
  MODE_LABELS,
  MODE_NAME,
  REC_MODEL_NOTE,
  REC_NOTICE,
  REC_STATUS,
  REC_TITLE,
  REC_VOCAB_NOTE,
  UNREVIEWED_BADGE,
  detectionLabel,
  labelLeftFractions,
  omittedCaption,
  provenanceBadge,
  unknownCaption,
  unsupportedCaption,
  vrmApplyNotes,
} from '../src/ui/labels';

// Issue #13: 文言の平易化・統一で、線引き (手話そのものを名乗らない) と
// 区分バッジの出し分けが崩れていないことを守る。
// REC_NOTICE の正規表現チェックは capture.test.ts、vrmApplyNotes の
// 0件・両側ケースは vrm.test.ts が既に担保しているので、ここでは不足分だけを足す。

const FORBIDDEN = /手話通訳|手話翻訳|手話対応/;

const motionWith = (category: MotionCategory, status: Provenance['status']): MotionDefinition => {
  const [base] = PRESET_MOTIONS;
  return { ...base, category, provenance: { ...base.provenance, status } };
};

describe('provenanceBadge の全分岐 (E-62)', () => {
  it('jsl かつ監修済みだけが「監修済み」になる', () => {
    expect(provenanceBadge(motionWith('jsl', 'reviewed'))).toBe('監修済み');
  });
  it('jsl でも未監修なら手話風身振りとして出す', () => {
    expect(provenanceBadge(motionWith('jsl', 'unreviewed'))).toBe('未監修・手話風身振り');
  });
  it('指文字は監修済みなら「監修済み・指文字」', () => {
    expect(provenanceBadge(motionWith('kana-fingerspelling', 'reviewed'))).toBe('監修済み・指文字');
  });
  it('指文字は未監修なら「未監修・指文字」', () => {
    expect(provenanceBadge(motionWith('kana-fingerspelling', 'unreviewed'))).toBe('未監修・指文字');
  });
  it('身振りは監修済みなら「監修済み・身振り」', () => {
    expect(provenanceBadge(motionWith('sign-like-gesture', 'reviewed'))).toBe('監修済み・身振り');
  });
  it('身振りは未監修なら UNREVIEWED_BADGE そのもの', () => {
    expect(provenanceBadge(motionWith('sign-like-gesture', 'unreviewed'))).toBe(UNREVIEWED_BADGE);
  });
});

describe('変更された全ラベルの禁止語・空文字チェック (E-65)', () => {
  it('定数ラベルと関数出力のすべてに禁止語が無く、空文字が無い', () => {
    const all: [string, string][] = [
      ['MODE_NAME', MODE_NAME],
      ['UNREVIEWED_BADGE', UNREVIEWED_BADGE],
      ['REC_TITLE', REC_TITLE],
      ['REC_NOTICE', REC_NOTICE],
      ['REC_MODEL_NOTE', REC_MODEL_NOTE],
      ['REC_VOCAB_NOTE', REC_VOCAB_NOTE],
    ];
    for (const [k, v] of Object.entries(MODE_LABELS)) {
      all.push([`MODE_LABELS.${k}.name`, v.name], [`MODE_LABELS.${k}.description`, v.description]);
    }
    for (const [k, v] of Object.entries(FORMAT_LABELS)) all.push([`FORMAT_LABELS.${k}`, v]);
    for (const [k, v] of Object.entries(EXPORT_LABELS)) {
      all.push([`EXPORT_LABELS.${k}.name`, v.name], [`EXPORT_LABELS.${k}.file`, v.file], [`EXPORT_LABELS.${k}.mime`, v.mime]);
    }
    for (const [k, v] of Object.entries(CAPTURE_ERROR_LABELS)) all.push([`CAPTURE_ERROR_LABELS.${k}`, v]);
    for (const [k, v] of Object.entries(REC_STATUS)) all.push([`REC_STATUS.${k}`, v]);
    all.push(
      ['detectionLabel([])', detectionLabel([])],
      ['detectionLabel([left])', detectionLabel(['left'])],
      ['unknownCaption', unknownCaption('x')],
      ['omittedCaption', omittedCaption(['あした'])],
      ['unsupportedCaption', unsupportedCaption(['あした'])],
      ['vrmApplyNotes', vrmApplyNotes({ unreachable: ['left'], armOverridden: ['right'] })],
    );
    for (const [name, text] of all) {
      expect(text.length, name).toBeGreaterThan(0);
      expect(text, name).not.toMatch(FORBIDDEN);
    }
  });
});

describe('unknownCaption (E-66)', () => {
  it('未登録であることと対象トークンを含む', () => {
    const text = unknownCaption('x');
    expect(text).toContain('未登録');
    expect(text).toContain('x');
  });
});

describe('detectionLabel の件数区分 (E-68)', () => {
  it('0件は検出なしと出す', () => {
    expect(detectionLabel([])).toBe('手は検出されていません（検出なし）');
  });
  it('1件 (左のみ) は左手だけを出す', () => {
    expect(detectionLabel(['left'])).toBe('検出: 左手');
  });
  it('1件 (右のみ) は右手だけを出す', () => {
    expect(detectionLabel(['right'])).toBe('検出: 右手');
  });
  it('2件は左手・右手の順で両方出す', () => {
    expect(detectionLabel(['left', 'right'])).toBe('検出: 左手・右手');
  });
});

describe('vrmApplyNotes の片側のみケース (E-69 補足)', () => {
  it('肩/肘の未適用だけ (左のみ) は区切りなしで1件だけ出す', () => {
    expect(vrmApplyNotes({ unreachable: [], armOverridden: ['left'] })).toBe('肩/肘の指定は IK 優先で未適用(左)');
  });
  it('手首の到達不可だけ (右のみ) は区切りなしで1件だけ出す', () => {
    expect(vrmApplyNotes({ unreachable: ['right'], armOverridden: [] })).toBe('手首が届かず腕を伸ばしきり(右)');
  });
});

describe('labelLeftFractions (Issue #15 項目1: 手アップ中のラベルずれ)', () => {
  // halfWidth=1.2, rigX=0.6 なら half = 0.6 / (2*1.2) = 0.25
  it('全身・非リターゲットでは主表示が中央、rigB が右にずれる', () => {
    expect(labelLeftFractions('full', false, 1.2, 0.6)).toEqual({ labelA: 0.5, labelB: 0.75 });
  });
  it('全身・リターゲットでは主表示が左、rigB が右に対称にずれる', () => {
    expect(labelLeftFractions('full', true, 1.2, 0.6)).toEqual({ labelA: 0.25, labelB: 0.75 });
  });
  // halfWidth=0.6, rigX=0.6 なら half = 0.6 / (2*0.6) = 0.5 (halfWidth を無視して定数を返す退行を検出する)
  it('全身・リターゲットでは halfWidth が変わればずれ幅も変わる', () => {
    expect(labelLeftFractions('full', true, 0.6, 0.6)).toEqual({ labelA: 0, labelB: 1 });
  });
  it('手アップ中は再配置しない (null) — halfWidth の前提が崩れる値でも同じ', () => {
    expect(labelLeftFractions('hand', false, 1.2, 0.6)).toBeNull();
    expect(labelLeftFractions('hand', true, 1.2, 0.6)).toBeNull();
    // 手アップ時のカメラは position.z が距離ではないため、halfWidth は不定な値になりうる
    expect(labelLeftFractions('hand', true, 0.01, 0.6)).toBeNull();
    // halfWidth=0 でも除算前に return するので null になる (ゼロ除算にならない)
    expect(labelLeftFractions('hand', false, 0, 0.6)).toBeNull();
    expect(labelLeftFractions('hand', true, 0, 0.6)).toBeNull();
  });
});

describe('英字略語が平易化で消えていない (E-71)', () => {
  it('FORMAT_LABELS に SRT / WebVTT / LRC が残る', () => {
    expect(FORMAT_LABELS.srt).toBe('SRT');
    expect(FORMAT_LABELS.vtt).toBe('WebVTT');
    expect(FORMAT_LABELS.lrc).toBe('LRC');
  });
  it('EXPORT_LABELS に JSON / YAML が残る', () => {
    expect(EXPORT_LABELS['runtime-json'].name).toContain('JSON');
    expect(EXPORT_LABELS['brief-yaml'].name).toContain('YAML');
  });
  it('REC_MODEL_NOTE に MediaPipe Hand Landmarker が残る', () => {
    expect(REC_MODEL_NOTE).toContain('MediaPipe Hand Landmarker');
  });
  it('index.html の操作文言に VRM が残る', () => {
    const pages = import.meta.glob('../index.html', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const html = Object.values(pages).join('\n');
    expect(html).toContain('VRM');
  });
});
