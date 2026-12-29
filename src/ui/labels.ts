// UI の表示文言。モード名は「指文字/身振り支援」。手話そのものを名乗る文言は置かない。
import type { MotionDefinition } from '../types/definition';
import { isReviewedSignLanguage } from '../validate';
import type { ModeKind } from '../modes';
import type { CueFormat } from '../import/cues';
import type { CaptureErrorKind } from '../capture/errors';
import type { CaptureWarning } from '../capture/types';

export const MODE_NAME = '指文字/身振り支援';
export const UNREVIEWED_BADGE = '未監修・手話風身振り';

/** 再生中 motion の区分バッジ。手話として扱ってよいのは jsl かつ監修済みだけ。 */
export function provenanceBadge(m: MotionDefinition): string {
  if (isReviewedSignLanguage(m)) return '監修済み';
  if (m.category === 'kana-fingerspelling') return m.provenance.status === 'reviewed' ? '監修済み・指文字' : '未監修・指文字';
  if (m.category === 'sign-like-gesture') return m.provenance.status === 'reviewed' ? '監修済み・身振り' : UNREVIEWED_BADGE;
  return '未監修・手話風身振り';
}

/**
 * ステージ上の rig ラベルの横位置 (ステージ幅に対する割合)。Issue #15 項目1。
 * 横半幅 (halfWidth) の計算は「カメラが z 軸上から原点側を見る」前提で、カメラ距離として
 * position.z を使う。手のアップ表示中はカメラが手首中点 + (0, 0.04, dist) にあり
 * position.z が距離そのものではないため前提が崩れるので、その間は再配置せず (null)
 * 全身表示時の位置を保持する。全身に戻れば呼び出し側が再計算する。
 */
export function labelLeftFractions(viewMode: 'full' | 'hand', retarget: boolean, halfWidth: number, rigX: number): { labelA: number; labelB: number } | null {
  if (viewMode !== 'full') return null;
  const half = rigX / (2 * halfWidth);
  return { labelA: retarget ? 0.5 - half : 0.5, labelB: 0.5 + half };
}

export const unknownCaption = (token: string): string => `「${token}」は未登録（動きなし）`;

/** モードの表示名と説明。手話そのものを名乗る文言は置かない(線引きは docs/spec.md)。 */
export const MODE_LABELS: Readonly<Record<ModeKind, Readonly<{ name: string; description: string }>>> = {
  'caption-wipe': { name: '字幕と身振り', description: '字幕の言葉に合わせて、手話風の身振り（未監修）と字幕を出します。登録のない言葉は、字幕だけ出ます。' },
  'fingerspelling-wipe': { name: '指文字（一文字ずつ）', description: 'かなを1文字ずつ、指文字風の手の形（未監修・あいうえおのみ）で出します。対応していない文字は、字幕だけ出ます。' },
  'avatar-retarget': { name: '別の骨格で比べる', description: '身振りを、選んだ別の骨格でも動かして、2つ並べて比べます。' },
};

export const FORMAT_LABELS: Readonly<Record<CueFormat | 'auto', string>> = {
  auto: '自動判定',
  srt: 'SRT',
  vtt: 'WebVTT',
  lrc: 'LRC',
  plain: 'ふつうの文章（1行=3秒）',
};

export const omittedCaption = (tokens: readonly string[]): string => `速度上限のため身振りを省略（字幕のみ）: ${tokens.join(' ')}`;
export const unsupportedCaption = (tokens: readonly string[]): string => `対応していない言葉（字幕のみ）: ${tokens.join(' ')}`;

export type ExportKind = 'runtime-json' | 'brief-yaml' | 'brief-markdown';
export const EXPORT_LABELS: Readonly<Record<ExportKind, Readonly<{ name: string; file: string; mime: string }>>> = {
  'runtime-json': { name: '実行用データ（JSON）', file: 'hand-emotion.runtime.json', mime: 'application/json' },
  'brief-yaml': { name: '指示書（YAML）', file: 'hand-emotion.retarget-brief.yaml', mime: 'text/yaml' },
  'brief-markdown': { name: '指示書（Markdown）', file: 'hand-emotion.retarget-brief.md', mime: 'text/markdown' },
};

const SIDE_JA = { left: '左', right: '右' } as const;
const sidesJa = (sides: readonly ('left' | 'right')[]): string => sides.map((s) => SIDE_JA[s]).join('・');
/** VRM 適用時の注意(表示用)。肩/肘の指定は IK 優先で適用しない / 手首が届かず腕を伸ばしきった */
export function vrmApplyNotes(r: Readonly<{ unreachable: readonly ('left' | 'right')[]; armOverridden: readonly ('left' | 'right')[] }>): string {
  return [
    r.armOverridden.length ? `肩/肘の指定は IK 優先で未適用(${sidesJa(r.armOverridden)})` : '',
    r.unreachable.length ? `手首が届かず腕を伸ばしきり(${sidesJa(r.unreachable)})` : '',
  ].filter(Boolean).join(' / ');
}

// --- 録画(Phase 4b)---

export const REC_TITLE = '自分の手を録画して動きにする';
export const REC_NOTICE = '映像はこのブラウザの中だけで処理し、保存も送信もしません（記録するのは手の位置を表す数値だけです）。録画した動きは未監修の手話風身振りとして扱います。';
export const REC_MODEL_NOTE = '初回だけ、手の検出モデル（MediaPipe Hand Landmarker）を Google の配布元から取得します。映像が外に送られることはありません。利用統計などの送信も、ブラウザ側で遮断しています。';
export const REC_VOCAB_NOTE = '言葉への追加は、このページを開いている間だけ有効です（自動では保存しません）。残したいときは JSON をダウンロードしてください。';

export const CAPTURE_ERROR_LABELS: Readonly<Record<CaptureErrorKind, string>> = {
  unsupported: 'このブラウザや接続ではカメラを使えません（https または localhost で開いてください）。',
  denied: 'カメラの使用が許可されませんでした。ブラウザのアドレスバー付近でカメラを許可してから、もう一度お試しください。',
  'no-device': 'カメラが見つかりません。接続されているか確認してください。',
  'in-use': 'カメラを開始できません(他のアプリが使用中の可能性があります)。',
  'model-unavailable': '手の検出モデルを取得できませんでした(オフライン、またはネットワークがブロックしている可能性があります)。接続を確認してもう一度お試しください。',
  unknown: 'カメラまたは検出の開始に失敗しました。',
};

export const REC_STATUS = {
  idle: 'カメラは止まっています',
  loading: 'カメラとモデルを準備中…',
  ready: '準備完了（録画できます）',
  recording: '録画中…',
  stopped: '録画を止めました',
  noFrames: '録画できたフレームがありません',
} as const;

export const detectionLabel = (sides: readonly ('left' | 'right')[]): string => (sides.length === 0 ? '手は検出されていません（検出なし）' : `検出: ${sides.map((s) => (s === 'left' ? '左手' : '右手')).join('・')}`);

const SIDE = { left: '左', right: '右' } as const;
/** 録画の警告 1 行(表示用)。可動域外は clamp せず、範囲と実測の範囲を示す */
export function captureWarningLine(w: CaptureWarning): string {
  switch (w.kind) {
    case 'range':
      return `可動域外(${SIDE[w.side]} ${w.joint} ${w.axis}): ${w.count} キーフレームで ${w.min}〜${w.max}°(範囲 ${w.limit[0]}〜${w.limit[1]}°)。値はそのまま残しています`;
    case 'dropped-hand':
      return `${SIDE[w.side]}手は ${w.frames} フレームしか検出されず、使いませんでした`;
    case 'duplicate-side':
      return `${SIDE[w.side]}手が同時に複数検出されました(${w.frames} フレーム。スコアの高い方を使用)`;
    case 'outliers':
      return `${SIDE[w.side]}手の外れ値 ${w.frames} フレームを除いて補間しました`;
    case 'long-gap':
      return `${SIDE[w.side]}手が ${w.seconds} 秒間検出されず、その区間は補間していません(再生では前後の姿勢の間をつなぎます)`;
  }
}
