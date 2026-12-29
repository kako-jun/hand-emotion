import * as THREE from 'three';
import vrmProfileJson from '../samples/vrm1-humanoid.avatar-profile.json';
import customProfileJson from '../samples/gltf-custom.avatar-profile.json';
import gestureProfileJson from '../samples/gesture-only.avatar-profile.json';
import { validateAvatarProfile } from './validate';
import { sampleCueTimeline } from './motion/cueTimeline';
import { planFromText } from './modes';
import { DEFAULT_VOCABULARY, addMotionToVocabulary } from './text/vocabulary';
import type { VocabEntry } from './text/vocabulary';
import { samplePose } from './motion/interpolate';
import { createRecorder } from './ui/recorder';
import type { Mode, ModeKind, Plan } from './modes';
import { formatIssue } from './import/cues';
import type { CueFormat } from './import/cues';
import { retargetPose } from './retarget';
import { buildBrief, exportRetargetBriefMarkdown, exportRetargetBriefYaml, runtimeMotionToString } from './export';
import { HandRigPair } from './preview/handModel';
import { createCharacter } from './preview/character';
import type { CharacterAvatar } from './preview/character';
import type { VrmAvatar } from './preview/vrmAvatar';
import { EXPORT_LABELS, FORMAT_LABELS, MODE_LABELS, MODE_NAME, UNREVIEWED_BADGE, labelLeftFractions, omittedCaption, provenanceBadge, unsupportedCaption, vrmApplyNotes } from './ui/labels';
import type { ExportKind } from './ui/labels';
import type { AvatarProfile, MotionDefinition, Side } from './types/definition';

function profile(json: unknown): AvatarProfile {
  const r = validateAvatarProfile(json);
  if (!r.ok) throw new Error(`profile invalid: ${r.errors.join('; ')}`);
  return r.value;
}
const PROFILES = { vrm: profile(vrmProfileJson), custom: profile(customProfileJson), gesture: profile(gestureProfileJson) };
const RIG_B_OPTIONS: [keyof typeof PROFILES, string][] = [
  ['custom', '別の骨格（ボーンの名前が違う・動く範囲が狭い）'],
  ['gesture', '指ボーンがない骨格'],
];

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const stage = $('stage');
$('mode').textContent = MODE_NAME;
$('badge').textContent = UNREVIEWED_BADGE;
$('note').textContent = '使える言葉: ありがとう / こんにちは / 好き / 食べる / 歌う';
const textEl = $<HTMLTextAreaElement>('text');
textEl.value = `1
00:00:00,500 --> 00:00:03,000
ありがとう こんにちは

2
00:00:03,500 --> 00:00:06,000
好き！ あした 食べる

3
00:00:06,500 --> 00:00:09,000
歌うよ
`;

// --- three.js シーン(描画だけ) ---
/** ステージ背景: 上がわずかに明るい藍色の縦グラデーション（単色の黒ベタを避ける） */
function createStageBackground(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 2;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#262633');
  grad.addColorStop(1, '#17171f');
  g.fillStyle = grad;
  g.fillRect(0, 0, 2, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
/** 地面の光のたまり: 中心が明るく縁で消える放射グラデーション */
function createGlowTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(96,102,148,0.55)');
  grad.addColorStop(0.6, 'rgba(80,84,120,0.22)');
  grad.addColorStop(1, 'rgba(80,84,120,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
const scene = new THREE.Scene();
scene.background = createStageBackground();
const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 20);
camera.position.set(0, 0, 2.2);
const renderer = new THREE.WebGLRenderer({ antialias: true });
stage.appendChild(renderer.domElement);
// トゥーンの段が読めるよう、暖かい主光 + 冷色フィル + 柔らかい半球光の3点構成
scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x3a3448, 0.85));
const light = new THREE.DirectionalLight(0xffe3c0, 1.2);
light.position.set(1, 2, 3);
scene.add(light);
const fill = new THREE.DirectionalLight(0xbcd6ff, 0.4);
fill.position.set(-2, 0.5, 2);
scene.add(fill);
// 手の下に柔らかい光のたまり（宙に浮いて見えないよう、地面の手がかりだけ置く）
const ground = new THREE.Mesh(
  new THREE.CircleGeometry(1.4, 48),
  new THREE.MeshBasicMaterial({ map: createGlowTexture(), transparent: true, depthWrite: false }),
);
ground.rotation.x = -Math.PI / 2;
ground.position.y = -0.55;
scene.add(ground);

const RIG_X = 0.6;
/**
 * ステージに立つキャラ (標準キャラ or ユーザーが読み込んだ VRM)。
 * 標準キャラ (v6-v7): 同梱モデルの本人の手だけ不透明・他は単色の青シルエット (内部が透けない2パス描画、
 * 顔は目のくぼみが出ないよう完全な単色ベタ) で、指ボーンを本人の骨格で駆動する。
 * 読み込みに失敗した場合は従来の簡易手プレビュー (rigA/rigB) で動き続ける。
 */
let avatar: VrmAvatar | CharacterAvatar | null = null;
/** 同梱の標準キャラ。ユーザーの VRM 表示中も保持し、「外す」でここへ戻る */
let builtinAvatar: CharacterAvatar | null = null;
const rigA = new HandRigPair(PROFILES.vrm, { colors: { left: 0x6fa8dc, right: 0xf6b26b }, fingerScale: 1.4, palmScale: 1.4 });
scene.add(rigA.group);
let rigB: HandRigPair;
function setRigB(key: keyof typeof PROFILES): void {
  if (rigB) scene.remove(rigB.group);
  rigB = new HandRigPair(PROFILES[key], { colors: { left: 0x93c47d, right: 0xe06666 }, fingerScale: key === 'custom' ? 1.9 : 1.4, palmScale: key === 'custom' ? 1.1 : 1.4 });
  scene.add(rigB.group);
  positionRigs();
  $('labelB').textContent = `${PROFILES[key].id} (${PROFILES[key].capability})`;
}
// 標準キャラを読み込む (非同期)。ユーザーが先に自分の VRM を読み込んでいたら表示は差し替えない
// パスは BASE_URL (デプロイ先のベースパス) 基準で解決する。相対パスのままだとベースが変わったときに読めない
void createCharacter(`${import.meta.env.BASE_URL}models/avatar-sample-a.vrm`).then((c) => {
  if (!c) return;
  builtinAvatar = c;
  if (!avatar) {
    avatar = c;
    scene.add(c.scene);
    setAvatarView();
  }
});
const select = $<HTMLSelectElement>('rigB');
for (const [k, label] of RIG_B_OPTIONS) select.add(new Option(label, k));
const modeSel = $<HTMLSelectElement>('modeSel');
for (const k of Object.keys(MODE_LABELS) as ModeKind[]) modeSel.add(new Option(MODE_LABELS[k].name, k));
const formatSel = $<HTMLSelectElement>('format');
for (const k of Object.keys(FORMAT_LABELS) as (CueFormat | 'auto')[]) formatSel.add(new Option(FORMAT_LABELS[k], k));
function modeKind(): ModeKind {
  return modeSel.value as ModeKind;
}
function currentMode(): Mode {
  const kind = modeKind();
  return kind === 'avatar-retarget' ? { kind, profileId: PROFILES[select.value as keyof typeof PROFILES].id } : { kind };
}
setRigB('custom');
$('labelA').textContent = `${PROFILES.vrm.id} (${PROFILES.vrm.capability})`;

/**
 * retarget 比較の構図 (確定): 「手の高さを揃えて並べる」。
 * 左に全身の主表示 (avatar、無ければ rigA)、右に rigB を置き、rigB の手首が主表示の
 * 胸〜手の高さに来るようにして、両手の動きを同じ高さで比べられるようにする。
 * rigB の手首は演者座標 (原点 = 演者の胸中央、y≈0) で描かれるのに対し、avatar は地に立ち
 * 手首が胸中央の高さ (handBaseY) に来るので、retarget かつ avatar 表示中は rigB のグループへ
 * handBaseY 分の y オフセットを加える。avatar が無い従来の rigA vs rigB は両方とも演者座標で
 * 描かれるため、オフセットは 0 のまま (従来の構図を壊さない)。
 */
function rigBOffsetY(): number {
  return modeKind() === 'avatar-retarget' && avatar ? avatar.handBaseY : 0;
}

/** 主表示と rigB の配置だけを行う (カメラとラベルは layout() 側。setRigB からも呼ぶ) */
function positionRigs(): void {
  const retarget = modeKind() === 'avatar-retarget';
  rigA.group.position.set(retarget ? -RIG_X : 0, 0, 0);
  rigA.group.visible = !avatar;
  if (avatar) avatar.scene.position.set(retarget ? -RIG_X : 0, 0, 0);
  rigB.group.position.set(RIG_X, rigBOffsetY(), 0);
  rigB.group.visible = retarget;
}

/**
 * モードごとのプレビュー構成: リターゲットのときだけ主表示と別骨格を並べ、他は主表示だけを中央に出す。
 * 主表示は avatar (標準キャラ / 読み込んだ VRM) があればそちら、無ければ簡易手 rigA。
 * avatar 表示中も比較は成立する (左 = avatar 本人、右 = rigB) ので、rigB の表示は avatar の有無に依存させない。
 * これにより「別の骨格で比べる」は標準キャラ常駐時でも到達できる (labels.ts の説明文どおり)。
 */
function layout(): void {
  const retarget = modeKind() === 'avatar-retarget';
  positionRigs();
  $('labelB').hidden = !retarget;
  $('rigBRow').hidden = !retarget;
  frameCamera();
  placeLabels();
}

/**
 * 全身表示 (full) のカメラを、モードと avatar の有無から決める。
 * - retarget: 主表示と rigB の両方が画角に収まるよう、必要な縦・横の半幅から距離を引き、
 *   両者の中間 (x=0、縦は被写体範囲の中心) を見る。avatar がある場合は被写体の縦範囲を
 *   足元 (y=0) から頭頂 (胸中央 + 0.5: 同梱モデルの実測では胸中央 1.14 に対し頭頂 1.56 で
 *   差は約 0.42。余白込みで 0.5 とする) とし、rigB 側は手首の可動域 (演者座標で
 *   おおむね -0.4〜+0.35、前腕・指の張り出し込み) がその範囲に収まることを優先する。
 *   avatar が無い場合は両手 (演者座標) の範囲が被写体になる。
 * - それ以外: 従来の定位置 (avatar は上半身寄り、簡易手は原点)。
 * 手のアップ表示中はカメラを手追従 (updateHandCamera) に任せるので何もしない。
 */
function frameCamera(): void {
  if (viewMode !== 'full') return;
  if (modeKind() === 'avatar-retarget') {
    let centerY = -0.02;
    let halfHeight = 0.62;
    if (avatar) {
      const top = avatar.handBaseY + 0.5;
      const bottom = Math.min(0, avatar.handBaseY - 0.7);
      centerY = (top + bottom) / 2;
      halfHeight = (top - bottom) / 2;
    }
    const halfWidth = RIG_X + 0.45; // 左右の中心 (±RIG_X) + 各被写体の横の張り出し
    const tanHalf = Math.tan(((camera.fov / 2) * Math.PI) / 180);
    const dist = (Math.max(halfHeight, halfWidth / camera.aspect) / tanHalf) * 1.05;
    camera.position.set(0, centerY, dist);
    camera.lookAt(0, centerY, 0);
  } else if (avatar) {
    camera.position.set(0, 1.28, 1.5);
    camera.lookAt(0, 1.22, 0);
  } else {
    camera.position.set(0, 0, 2.2);
    camera.lookAt(0, 0, 0);
  }
}

function placeLabels(): void {
  const w = stage.clientWidth;
  const retarget = modeKind() === 'avatar-retarget';
  // ラベルの横位置は実際に使うカメラから割り出す: z=0 の面で見える横の半幅は
  // カメラ距離 (カメラは z 軸上から原点側を見る配置なので position.z が距離) に
  // tan(fov/2) と aspect を掛けたもの。以前は距離 2.2 固定で、avatar カメラ (距離 1.5) や
  // retarget の引きカメラでは被写体の中心とずれていた。
  const halfWidth = camera.position.z * Math.tan(((camera.fov / 2) * Math.PI) / 180) * camera.aspect;
  // 手のアップ表示中は上の前提 (カメラが z 軸上から原点側を見る) が崩れるため再配置しない
  // (frameCamera が手アップ時に何もしないのと同じ扱い)。全身に戻れば再計算されて直る。
  const fractions = labelLeftFractions(viewMode, retarget, halfWidth, RIG_X);
  if (!fractions) return;
  $('labelA').style.left = `${w * fractions.labelA}px`;
  $('labelB').style.left = `${w * fractions.labelB}px`;
}
function resize(): void {
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  frameCamera(); // retarget のカメラ距離は aspect で変わるので、リサイズでも引き直す
  placeLabels();
}
addEventListener('resize', resize);

// --- 表示切り替え (v8): 全身 / 手のアップ ---
// 手のアップは専用カメラワーク: 毎フレーム両手首の中点を注視点にし、両手の間隔から
// 距離を決めてカメラを滑らかに追従させる。手の表情 (指の形) を大きく確認するための表示で、
// 姿勢の計算や再生には一切干渉しない (カメラだけを動かす)。
type ViewMode = 'full' | 'hand';
let viewMode: ViewMode = 'full';
const viewFullBtn = $<HTMLButtonElement>('viewFull');
const viewHandBtn = $<HTMLButtonElement>('viewHand');
const handCamTarget = new THREE.Vector3();
let handCamInit = false;
function setViewMode(m: ViewMode): void {
  viewMode = m;
  viewFullBtn.classList.toggle('active', m === 'full');
  viewHandBtn.classList.toggle('active', m === 'hand');
  viewFullBtn.setAttribute('aria-pressed', String(m === 'full'));
  viewHandBtn.setAttribute('aria-pressed', String(m === 'hand'));
  if (m === 'full') {
    handCamInit = false;
    setAvatarView(); // 全身の定位置カメラへ戻す
  }
}
viewFullBtn.addEventListener('click', () => setViewMode('full'));
viewHandBtn.addEventListener('click', () => setViewMode('hand'));

// --- 手順ナビ (v10): ウィザード風ステップナビ ---
// 左ペイン上部のナビで段階を切り替え、選択中の段階の本文だけを表示する。
// ナビは常時表示で現在地 (aria-current) が一目で分かり、全段階へ 1 クリックで移動できる。
// 表示の切り替えだけで、再生や録画などの状態には干渉しない。
const stepBody = $('stepBody');
const stepNavItems = Array.from(document.querySelectorAll<HTMLButtonElement>('.step-nav-item'));
const stepSections = new Map<string, HTMLElement>();
for (const b of stepNavItems) {
  const id = b.dataset.stepTarget;
  if (id) stepSections.set(id, $(id));
}
let currentStep = 'stepChar';
function setStep(id: string): void {
  if (!stepSections.has(id)) return;
  currentStep = id;
  for (const b of stepNavItems) {
    const on = b.dataset.stepTarget === id;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'step');
    else b.removeAttribute('aria-current');
  }
  for (const [key, sec] of stepSections) sec.hidden = key !== id;
  stepBody.scrollTop = 0;
}
for (const b of stepNavItems) b.addEventListener('click', () => setStep(b.dataset.stepTarget ?? ''));
$('stepNav').addEventListener('keydown', (e) => {
  const idx = stepNavItems.findIndex((b) => b.dataset.stepTarget === currentStep);
  let next = -1;
  if (e.key === 'ArrowDown') next = Math.min(idx + 1, stepNavItems.length - 1);
  else if (e.key === 'ArrowUp') next = Math.max(idx - 1, 0);
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = stepNavItems.length - 1;
  if (next >= 0 && next !== idx) {
    e.preventDefault();
    setStep(stepNavItems[next].dataset.stepTarget ?? '');
    stepNavItems[next].focus();
  }
});
setStep('stepChar');
/**
 * 手のアップ表示のカメラ更新 (frame から毎フレーム呼ぶ)。手首の取得元は表示中のアバター or 簡易手。
 * 追従対象を主アバター (avatar ?? rigA) の手首だけに限るのは意図的: リターゲット比較中の
 * rigB まで含めると、主役でない比較用の手に引っ張られて注視点と距離がぶれてしまうため。
 */
function updateHandCamera(dt: number): void {
  const src = avatar ?? rigA;
  const l = src.snapshot('left').wrist;
  const r = src.snapshot('right').wrist;
  const mid = new THREE.Vector3((l[0] + r[0]) / 2, (l[1] + r[1]) / 2, (l[2] + r[2]) / 2);
  const span = Math.hypot(l[0] - r[0], l[1] - r[1], l[2] - r[2]);
  if (!handCamInit) {
    handCamTarget.copy(mid);
    handCamInit = true;
  }
  const k = 1 - Math.exp(-6 * dt);
  handCamTarget.lerp(mid, k);
  // 両手が離れているときは少し引く。近づいているときは寄って大きく見せる
  const dist = THREE.MathUtils.clamp(0.38 + span * 1.05, 0.5, 0.95);
  const desired = handCamTarget.clone().add(new THREE.Vector3(0, 0.04, dist));
  camera.position.lerp(desired, k);
  camera.lookAt(handCamTarget);
}

// --- 再生状態(可変) ---
/** 実行時の語彙(同梱 + 録画で追加した語。保存しない) */
let vocab: readonly VocabEntry[] = DEFAULT_VOCABULARY;
/** 録画 motion の再生確認中(あれば字幕タイムラインの代わりにこの motion の姿勢を流す) */
let audition: { motion: MotionDefinition; time: number; onEnd?: () => void } | null = null;
let plan: Plan | null = null;
let time = 0;
let playing = false;
const seek = $<HTMLInputElement>('seek');
const playBtn = $<HTMLButtonElement>('play');
const total = (): number => (plan && plan.ok ? plan.timeline.total : 0);

function setPlaying(p: boolean): void {
  playing = p;
  playBtn.textContent = p ? '一時停止' : '再生';
}
const fmtTime = (t: number): string => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(1).padStart(4, '0')}`;
let renderedCue = -2;
function renderCueList(): void {
  const ol = $('cues');
  ol.textContent = '';
  if (plan && plan.ok) {
    for (const c of plan.cues) {
      const li = document.createElement('li');
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = `${fmtTime(c.start)}-${fmtTime(c.end)}`;
      const x = document.createElement('span');
      x.textContent = c.text.replace(/\n/g, ' / ');
      li.append(t, x);
      ol.append(li);
    }
  }
  renderedCue = -2;
}
function replan(): void {
  const mode = currentMode();
  plan = textEl.value.trim() === '' ? null : planFromText(textEl.value, formatSel.value as CueFormat | 'auto', mode, vocab);
  const errBox = $('errors');
  errBox.hidden = !(plan && !plan.ok);
  errBox.textContent = plan && !plan.ok ? plan.errors.map(formatIssue).join('\n') : '';
  $('modeDesc').textContent = MODE_LABELS[mode.kind].description;
  layout();
  renderCueList();
  renderExport();
  time = 0;
  setPlaying(false);
}
for (const el of [textEl, formatSel, modeSel]) el.addEventListener(el === textEl ? 'input' : 'change', replan);
select.addEventListener('change', () => {
  setRigB(select.value as keyof typeof PROFILES);
  exportProfileSel.value = select.value;
  renderExport();
});

// --- 出力(brief model から3種を生成。表示・コピー・ダウンロードだけ) ---
const exportKindSel = $<HTMLSelectElement>('exportKind');
for (const k of Object.keys(EXPORT_LABELS) as ExportKind[]) exportKindSel.add(new Option(EXPORT_LABELS[k].name, k));
const exportProfileSel = $<HTMLSelectElement>('exportProfile');
for (const k of Object.keys(PROFILES) as (keyof typeof PROFILES)[]) exportProfileSel.add(new Option(`${PROFILES[k].id} (${PROFILES[k].capability})`, k));
exportProfileSel.value = 'custom';
function exportProfile(): AvatarProfile {
  return exportProfileSel.value === 'loaded' && avatar ? avatar.profile : PROFILES[exportProfileSel.value as keyof typeof PROFILES];
}
let exportText = '';
function renderExport(): void {
  if (!plan || !plan.ok) {
    exportText = '';
  } else {
    const src = buildBrief(plan.timeline, currentMode(), exportProfile());
    const kind = exportKindSel.value as ExportKind;
    exportText = kind === 'runtime-json' ? runtimeMotionToString(src) : kind === 'brief-yaml' ? exportRetargetBriefYaml(src.brief) : exportRetargetBriefMarkdown(src.brief);
  }
  $('exportOut').textContent = exportText || '（有効な入力がありません）';
  ($('exportCopy') as HTMLButtonElement).disabled = ($('exportDownload') as HTMLButtonElement).disabled = !exportText;
}
for (const el of [exportKindSel, exportProfileSel]) el.addEventListener('change', renderExport);
$('exportCopy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(exportText);
    $('exportStatus').textContent = 'コピーしました';
  } catch {
    $('exportStatus').textContent = 'コピーできませんでした（ブラウザの権限）';
  }
});
$('exportDownload').addEventListener('click', () => {
  const l = EXPORT_LABELS[exportKindSel.value as ExportKind];
  const url = URL.createObjectURL(new Blob([exportText], { type: `${l.mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = l.file;
  a.click();
  URL.revokeObjectURL(url);
  $('exportStatus').textContent = `${l.file} をダウンロード`;
});
// --- VRM(ブラウザ内だけで処理。未読込なら従来の手プレビュー) ---
const vrmErrors = $('vrmErrors');
/** 読み込みの連番。await 後に自分の番号でなければ結果を捨てる(連続選択・読み込み中の「外す」) */
let loadSeq = 0;
function showVrmErrors(lines: readonly string[]): void {
  vrmErrors.hidden = lines.length === 0;
  vrmErrors.textContent = lines.join('\n');
}
function setAvatarView(): void {
  // カメラは layout() 内の frameCamera() がモードと avatar の有無から決める
  // (手のアップ表示中はそちらも何もせず、手追従に任せる)。
  $('vrmClear').hidden = !avatar || avatar === builtinAvatar;
  $('labelA').textContent = avatar ? `${avatar.profile.id} (${avatar.profile.capability})` : `${PROFILES.vrm.id} (${PROFILES.vrm.capability})`;
  $('vrmStatus').textContent = avatar ? `${avatar.name}: ${avatar.profile.capability}${avatar.notes.length ? ' / ' + avatar.notes.join(' / ') : ''}` : '';
  const loaded = exportProfileSel.querySelector('option[value="loaded"]');
  const loadedLabel = avatar ? `${avatar.profile.id} (${avatar.profile.capability}) ${avatar === builtinAvatar ? '標準キャラ' : '読み込んだ VRM'}` : '';
  if (avatar && !loaded) exportProfileSel.add(new Option(loadedLabel, 'loaded'));
  else if (avatar && loaded) loaded.textContent = loadedLabel;
  if (!avatar && loaded) {
    if (exportProfileSel.value === 'loaded') exportProfileSel.value = 'custom';
    loaded.remove();
  }
  layout();
  renderExport();
}
$<HTMLInputElement>('vrmFile').addEventListener('change', async (ev) => {
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0];
  if (!f) return;
  input.value = ''; // 早期 return しても同じファイルを選び直せるよう、取り出した直後にリセット
  const seq = ++loadSeq;
  showVrmErrors([]);
  try {
    const { loadVrm } = await import('./preview/vrmAvatar');
    const r = await loadVrm(await f.arrayBuffer(), f.name);
    if (seq !== loadSeq) {
      // 後から選ばれた/外された: この結果は捨てる
      if (r.ok) r.avatar.dispose();
      return;
    }
    if (!r.ok) {
      showVrmErrors(r.errors.map((e, i) => `${i + 1}: ${e}`));
    } else {
      // 標準キャラは破棄せず舞台から下ろすだけ (「外す」で戻れるように)
      if (avatar && avatar === builtinAvatar) avatar.scene.removeFromParent();
      else avatar?.dispose();
      avatar = r.avatar;
      scene.add(avatar.scene);
      setAvatarView();
    }
  } catch (e) {
    if (seq !== loadSeq) return;
    showVrmErrors([`VRM の読み込みに失敗しました: ${e instanceof Error ? e.message : String(e)}`]);
  }
});
$('vrmClear').addEventListener('click', () => {
  loadSeq++;
  if (avatar && avatar !== builtinAvatar) {
    avatar.dispose();
    avatar = null;
  }
  // 「外す」= ユーザーの VRM を下ろし、標準キャラに戻る (標準キャラが無い場合だけ簡易手プレビュー)
  if (!avatar && builtinAvatar) {
    avatar = builtinAvatar;
    scene.add(avatar.scene);
  }
  showVrmErrors([]);
  setAvatarView();
});
$<HTMLInputElement>('file').addEventListener('change', async (ev) => {
  const f = (ev.target as HTMLInputElement).files?.[0];
  if (!f) return;
  textEl.value = await f.text();
  replan();
});
playBtn.addEventListener('click', () => {
  if (!playing && time >= total()) time = 0;
  setPlaying(!playing);
});
$('stop').addEventListener('click', () => {
  time = 0;
  setPlaying(false);
});
let dragging = false;
seek.addEventListener('pointerdown', () => { dragging = true; });
for (const ev of ['pointerup', 'pointercancel', 'change'] as const) seek.addEventListener(ev, () => { dragging = false; });
seek.addEventListener('input', () => {
  time = (Number(seek.value) / 1000) * total();
});

let lastApply: { unreachable: readonly Side[]; armOverridden: readonly Side[] } = { unreachable: [], armOverridden: [] };
/** DEV 検証用: motion の姿勢を差し替える(arm 指定つきなど、同梱語彙にない姿勢の確認) */
let debugPose: Parameters<typeof retargetPose>[0] | null = null;
let lastCaption = '';
let lastNotes = '';
let lastRetargets: { a: ReturnType<typeof retargetPose>; b: ReturnType<typeof retargetPose> } | null = null;
let lastPhase = 'idle';
let lastCue = -1;
let lastGesture = '';
const EMPTY_TL = { segments: [], total: 0 } as const;
function frame(dt: number): void {
  if (playing) {
    time += dt;
    if (time >= total()) {
      time = total();
      setPlaying(false);
    }
  }
  const tl = plan && plan.ok ? plan.timeline : EMPTY_TL;
  const s = sampleCueTimeline(tl, time);
  let shown = s.pose;
  if (audition) {
    audition.time += dt;
    shown = samplePose(audition.motion, audition.time);
    if (audition.time >= audition.motion.duration + 0.3) {
      const done = audition.onEnd;
      audition = null;
      done?.();
    }
  }
  const a = retargetPose(debugPose ?? shown, avatar ? avatar.profile : rigA.profile);
  const b = retargetPose(shown, rigB.profile);
  if (avatar) lastApply = avatar.apply(a, dt);
  else rigA.apply(a);
  if (rigB.group.visible) rigB.apply(b);
  lastRetargets = { a, b };
  lastPhase = s.phase;
  lastCue = s.cueIndex;
  const seg = tl.segments[s.cueIndex];
  const gesture = seg?.gestures && s.gestureIndex >= 0 ? seg.gestures.segments[s.gestureIndex] : undefined;
  lastGesture = gesture?.motion ? `${gesture.token}  [${provenanceBadge(gesture.motion)}]` : '';
  const caption = audition ? `${audition.motion.semantic.label}    [${provenanceBadge(audition.motion)}]` : seg ? (seg.cue.text.replace(/\n/g, ' / ') + (lastGesture ? `    ${lastGesture}` : '')) : '';
  if (caption !== lastCaption) {
    $('caption').textContent = caption;
    lastCaption = caption;
  }
  const notes = [seg?.unsupported.length ? unsupportedCaption(seg.unsupported) : '', seg?.omitted.length ? omittedCaption(seg.omitted) : '', avatar ? vrmApplyNotes(lastApply) : ''].filter(Boolean).join(' / ');
  if (notes !== lastNotes) {
    $('notes').textContent = notes;
    lastNotes = notes;
  }
  if (s.cueIndex !== renderedCue) {
    const items = $('cues').children;
    for (let i = 0; i < items.length; i++) items[i].classList.toggle('active', i === s.cueIndex);
    items[s.cueIndex]?.scrollIntoView({ block: 'nearest' });
    renderedCue = s.cueIndex;
  }
  if (!dragging) seek.value = String(tl.total ? Math.round((time / tl.total) * 1000) : 0);
  $('time').textContent = `${time.toFixed(2)} / ${tl.total.toFixed(2)} s`;
  if (viewMode === 'hand') updateHandCamera(dt);
  renderer.render(scene, camera);
}
const recorder = createRecorder(
  {
    profile: PROFILES.vrm,
    setAudition: (motion, onEnd) => { audition = motion ? { motion, time: 0, onEnd } : null; },
    addVocab: (motion) => { vocab = addMotionToVocabulary(vocab, motion); replan(); },
    removeVocab: (id) => { vocab = vocab.filter((e) => e.motion.id !== id); replan(); },
  },
  async () => (await import('./capture/mediapipe')).createHandDetector(),
);
replan();
resize();
let prev = performance.now();
renderer.setAnimationLoop((now) => {
  frame(Math.min(0.1, (now - prev) / 1000));
  prev = now;
});

// 実ブラウザ検証用の読み取り口(状態の観測のみ)
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__handEmotion = {
    state: () => ({
      time,
      playing,
      total: total(),
      phase: lastPhase,
      mode: modeKind(),
      format: plan?.format ?? null,
      errors: plan && !plan.ok ? plan.errors : [],
      cueIndex: lastCue,
      cues: plan && plan.ok ? plan.cues : [],
      cueInfo: plan && plan.ok ? plan.timeline.segments.map((c) => ({ speed: c.speed, omitted: c.omitted, unsupported: c.unsupported, gestures: c.gestures?.segments.map((g) => g.token) ?? [] })) : [],
      gesture: lastGesture,
      caption: lastCaption,
      notes: lastNotes,
      rigBVisible: rigB.group.visible,
      rigA: { profile: rigA.profile.id, fallback: lastRetargets?.a.fallback, clamped: lastRetargets?.a.clamped.length, right: rigA.snapshot('right'), left: rigA.snapshot('left') },
      rigB: { profile: rigB.profile.id, fallback: lastRetargets?.b.fallback, clamped: lastRetargets?.b.clamped.length, right: rigB.snapshot('right'), left: rigB.snapshot('left') },
      view: viewMode,
      vrm: avatar ? { name: avatar.name, profile: avatar.profile.id, capability: avatar.profile.capability, fallback: lastRetargets?.a.fallback, unreachable: lastApply.unreachable, armOverridden: lastApply.armOverridden, notes: avatar.notes, left: avatar.snapshot('left'), right: avatar.snapshot('right') } : null,
      vrmErrors: vrmErrors.hidden ? [] : vrmErrors.textContent.split('\n'),
      fingerA: lastRetargets?.a.right.bones['rightIndexProximal'] ?? null,
      fingerB: lastRetargets?.b.right.bones['Index1.R'] ?? null,
    }),
    exportState: () => ({ kind: exportKindSel.value, profile: exportProfileSel.value, text: exportText }),
    setDebugPose: (p: typeof debugPose) => { debugPose = p; },
    /** DEV 検証用: 顔寄りなど任意のカメラ位置で撮る (手のアップ表示中はそちらが優先される) */
    setCamera: (pos: [number, number, number], look: [number, number, number]) => { camera.position.set(pos[0], pos[1], pos[2]); camera.lookAt(look[0], look[1], look[2]); },
    /** DEV 検証用: 全身 / 手のアップの表示切り替え */
    setView: (m: ViewMode) => setViewMode(m),
    /** DEV 検証用: 手順ナビの現在地 */
    step: () => currentStep,
    /** DEV 検証用: 手順ナビの切り替え */
    setStep: (id: string) => setStep(id),
    seekTo: (t: number) => { time = t; setPlaying(false); },
    play: () => setPlaying(true),
    recorder,
    vocabIds: () => vocab.map((e) => e.motion.id),
    auditioning: () => audition !== null,
  };
}
