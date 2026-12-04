// 標準キャラ: 同梱モデル (AvatarSample_A) を「1体のつながったキャラ」として表示する。
// 狙い (kako の v5 仕様): 全身の可愛い人間がいて、その本人の手だけが不透明で主役、
// 手以外 (腕・胴・頭・脚・服すべて) はゴーストにする。別物の手を重ねる方式 (v4) は廃止。
// v6 仕様: ゴーストは元の肌・服の色が透ける半透明 (v5) ではなく、単色の青のシルエットにする。
// さらに「内部パーツが透ける」問題 (前髪越しに目が見える等) を無くすため、シルエットは
// 深度プリパス + EqualDepth の2パスで描く: 先に色なしで最前面の深度だけを書き、
// 色パスはその深度と一致する断片だけを1回だけ塗る。これで自己重なりで濃淡が積み重ならず、
// 見えるのは一番外側の表面だけで、内側の構造 (目・口・体の内側) は一切見えない。
// v7 仕様: それでも顔の表面には目・口の造形そのものが作るレリーフ陰影 (目のくぼみ) が
// 薄く残り「ちょっとこわい」ため、顔メッシュだけは色パスを完全な単色ベタ (無照明) にする。
// 顔の全プリミティブ (目・眉・まつ毛・口・肌) が同一色で塗られるので、造形の凹凸が
// 陰影として読めなくなり、なめらかで特徴のないシルエットの頭になる。
// なお目パーツをジオメトリごと落とす案は不可: 実測では目の後ろに肌の面が無く
// (ソケットが開いている)、落とすと頭に穴が開く。平らに塗る方が確実。
// - 手の不透明化はメッシュ分割で行う: 手・指ボーンへ支配的にスキニングされた三角形だけを
//   不透明トゥーンにし、残りをシルエットにする。手と腕は同一スケルトンのままなので接続は切れない。
// - 手の動きはモデル本人の指ボーンを駆動する: 既存の toVrmPose (VRM 1.0 規約) の出力を
//   そのまま書くのではなく、VRM 0.x のこのモデルに合わせて共役変換してから書く。
//   このモデルはモデル空間では -Z を向き (正面が +Z の 1.0 と逆)、three-vrm の normalized rig は
//   モデル空間の rest 位置を返す。そこで rest 位置を rotY(π) 回した「仮想 rig」で toVrmPose を解き、
//   出力 quaternion を q -> R^-1 q R と共役して実ボーンへ書き、表示は wrapper を π 回して正面へ向ける。
//   (実測で検証済み: 仮想空間での手首目標位置と表示上の手首位置が一致し、指の屈曲方向も自然になる。)
// モデルの出典・ライセンスは docs/ghost-model.md を参照。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin } from '@pixiv/three-vrm';
import type { VRM } from '@pixiv/three-vrm';
import { buildRestRig, handBasis, toVrmPose } from '../avatar/vrmPose';
import type { RestRig } from '../avatar/vrmPose';
import { generateVrmProfile } from '../avatar/vrmProfile';
import vrmTable from '../../samples/vrm1-humanoid.avatar-profile.json';
import type { RetargetedPose } from '../retarget';
import type { AvatarProfile, Side, Vec3 } from '../types/definition';
import type { HandSnapshot } from './vrmAvatar';
import { createHandToonMaterial, getHandGradientMap, getSilhouetteGradientMap } from './toon';

/** シルエットの単色 (青)。元の肌・服の色は一切出さない */
const SILHOUETTE_COLOR = 0x4a6fd4;
/** シルエットの不透明度。最前面だけを1回塗るので、重なりで濃くなることはない */
const SILHOUETTE_OPACITY = 0.5;
/** 表示用 wrapper の回転 (VRM 0.x のモデルを正面へ向ける) かつ共役変換の軸 */
const DISPLAY_ROT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
/** DISPLAY_ROT の逆。毎フレーム clone().invert() しないよう、モジュール読み込み時に1回だけ事前計算して保持する */
const DISPLAY_ROT_INV = DISPLAY_ROT.clone().invert();

/** 手として不透明にするボーン (手首 + 全指関節)。これ以外は全部ゴースト */
const HAND_BONE_NAMES: ReadonlySet<string> = (() => {
  const set = new Set<string>();
  for (const side of ['left', 'right'] as const) {
    set.add(`${side}Hand`);
    for (const finger of ['Thumb', 'Index', 'Middle', 'Ring', 'Little'] as const) {
      for (const seg of ['Metacarpal', 'Proximal', 'Intermediate', 'Distal'] as const) set.add(`${side}${finger}${seg}`);
    }
  }
  return set;
})();

/**
 * 元マテリアルのアルファ抜き閾値。MASK の物は元の alphaTest を使い、
 * BLEND のデカール類 (眉・アイライン等) は 0.5 の切り抜きに直す。
 * 深度パスと色パスで同じ閾値を使うため、両パスの抜き範囲は必ず一致する。
 */
export function silhouetteCutoff(src: THREE.Material): number {
  const s = src as THREE.MeshStandardMaterial;
  if (s.alphaTest) return s.alphaTest;
  return s.transparent ? 0.5 : 0;
}

/**
 * 単色シルエットの材質。元のテクスチャは色には使わず、アルファ (髪の切り抜き等) だけを使う。
 * - depth パス: 色を書かず最前面の深度だけを書く (colorWrite=false, 不透明扱い)
 * - color パス: 深度がプリパスと一致する断片だけを単色で1回塗る (EqualDepth)
 * どちらのパスも同じシェーダ差し替え (アルファ閾値の discard + 色の単色化) を通すので、
 * 頂点変形と抜き範囲が一致し、EqualDepth の比較がずれない。
 * flat=true (顔まわりの color パス専用, v7): 照明を一切受けない MeshBasicMaterial にし、
 * 目・口・鼻の造形が作る陰影の段差そのものを消す。色はシルエット色の明部段と揃う
 * 素の SILHOUETTE_COLOR で、周囲 (髪・首) との境界が浮かないようにしてある。
 * テクスチャのアルファは抜き判定 (discard) だけに使い、塗りの不透明度は opacity で
 * 固定する (diffuseColor.a = opacity)。目まわりのテクスチャはアルファが一様でなく、
 * 乗算したままだと塗りムラが「くぼみ」のように読めてしまうため。
 */
function makeSilhouetteMaterial(src: THREE.Material, pass: 'depth' | 'color', flat = false): THREE.Material {
  const s = src as THREE.MeshStandardMaterial;
  const cutoff = silhouetteCutoff(src);
  if (pass === 'color' && flat) {
    const basic = new THREE.MeshBasicMaterial({
      color: SILHOUETTE_COLOR,
      map: s.map ?? null,
      side: s.side,
      transparent: true,
      opacity: SILHOUETTE_OPACITY,
      depthWrite: false,
      depthFunc: THREE.EqualDepth,
    });
    basic.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        #ifdef USE_MAP
          if ( texture2D( map, vMapUv ).a < ${cutoff.toFixed(4)} ) discard;
        #endif
        diffuseColor.rgb = diffuse;
        diffuseColor.a = opacity;`,
      );
    };
    basic.customProgramCacheKey = () => `silhouette-color-flat-${cutoff}`;
    return basic;
  }
  const mat = new THREE.MeshToonMaterial({
    color: SILHOUETTE_COLOR,
    map: s.map ?? null,
    gradientMap: getSilhouetteGradientMap(),
    side: s.side,
  });
  if (pass === 'depth') {
    mat.colorWrite = false;
    mat.depthWrite = true;
  } else {
    mat.transparent = true;
    mat.opacity = SILHOUETTE_OPACITY;
    mat.depthWrite = false;
    mat.depthFunc = THREE.EqualDepth;
  }
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#include <map_fragment>
      #ifdef USE_MAP
        if ( texture2D( map, vMapUv ).a < ${cutoff.toFixed(4)} ) discard;
      #endif
      diffuseColor.rgb = diffuse;`,
    );
  };
  mat.customProgramCacheKey = () => `silhouette-${pass}-${cutoff}`;
  return mat;
}

/**
 * 顔まわりのメッシュかどうか。three-vrm は glTF のプリミティブ単位でメッシュを分割するため、
 * 顔は FaceMouth / EyeWhite / FaceEyeline / FaceEyelash / FaceBrow / EyeIris / EyeHighlight /
 * Face(SKIN) / EyeExtra の9メッシュに分かれて届く。判定はメッシュ名 (分割後も元の 'Face' で始まる)
 * とマテリアル名 (Face / Eye / Brow を含む) の両方で行う。特に EyeWhite・EyeIris・EyeHighlight・
 * EyeExtra は名前に 'Face' を含まないため、肌だけ平らにしても眼球側の陰影が「目のくぼみ」として
 * 残る (v7 初版で実測)。体 (Body) や髪 (Hair) の名前・マテリアルにはこの語が無いので誤判定しない。
 */
export function isFaceMesh(mesh: THREE.Mesh): boolean {
  if (mesh.name.startsWith('Face')) return true;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return mats.some((m) => /Face|Eye|Brow/.test(m.name ?? ''));
}

/** 元マテリアルのテクスチャを引き継いだ、不透明トゥーンの手材質にする (v5 から無変更) */
function toHandMaterial(src: THREE.Material): THREE.Material {
  const s = src as THREE.MeshStandardMaterial;
  // v5 のゴースト材質経由と同じ色味にするため、元の色をわずかに明るい青白へ寄せてから使う
  const color = s.color ? s.color.clone().lerp(new THREE.Color(0xe8ecff), 0.3) : new THREE.Color(0xffffff);
  const mat = createHandToonMaterial({ color, rimStrength: 0.35 });
  if (s.map) mat.map = s.map;
  // alphaTest は引き継がない (v5 のゴースト経由でも 0 で、手のテクスチャは不透明前提)
  mat.side = s.side;
  return mat;
}

type GroupItem = { start: number; count: number; materialIndex: number };
export type TriClass = { hand: number[]; body: number[]; handGroups: GroupItem[]; bodyGroups: GroupItem[] };

/**
 * ジオメトリの三角形を「手頂点が過半数のもの」と「それ以外」に振り分ける。
 * グループ (マテリアル) 単位の並びを保ち、出力側でもグループを組み直す。
 * (単体テストから検証できるよう export した純粋関数。振る舞いは export 前と同一)
 */
export function classifyTriangles(geo: THREE.BufferGeometry, isHandVertex: (i: number) => boolean): TriClass {
  const index = geo.getIndex();
  const vertCount = geo.getAttribute('position').count;
  const total = index ? index.count : vertCount;
  const vi = (i: number): number => (index ? index.getX(i) : i);
  const groups: GroupItem[] = geo.groups.length
    ? geo.groups.map((g) => ({ start: g.start, count: g.count, materialIndex: g.materialIndex ?? 0 }))
    : [{ start: 0, count: total, materialIndex: 0 }];
  const out: TriClass = { hand: [], body: [], handGroups: [], bodyGroups: [] };
  for (const g of groups) {
    const handStart = out.hand.length;
    const bodyStart = out.body.length;
    for (let t = g.start; t + 2 < g.start + g.count; t += 3) {
      const a = vi(t);
      const b = vi(t + 1);
      const c = vi(t + 2);
      const n = (isHandVertex(a) ? 1 : 0) + (isHandVertex(b) ? 1 : 0) + (isHandVertex(c) ? 1 : 0);
      const dst = n >= 2 ? out.hand : out.body;
      dst.push(a, b, c);
    }
    if (out.hand.length > handStart) out.handGroups.push({ start: handStart, count: out.hand.length - handStart, materialIndex: g.materialIndex });
    if (out.body.length > bodyStart) out.bodyGroups.push({ start: bodyStart, count: out.body.length - bodyStart, materialIndex: g.materialIndex });
  }
  return out;
}

/**
 * 元ジオメトリの属性 (モーフ含む) を共有し、index とグループだけ差し替えた派生ジオメトリを作る。
 * 注意: 属性を共有するため、派生ジオメトリ同士 (および深度ツインと共有する本体ジオメトリ) を
 * VRMUtils.deepDispose で走査すると同じジオメトリ/属性が二重に dispose される。
 * そのため CharacterAvatar.dispose() は deepDispose を使わず、資源を一意化してから dispose する。
 */
function deriveGeometry(geo: THREE.BufferGeometry, idx: number[], groups: GroupItem[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const name of Object.keys(geo.attributes)) g.setAttribute(name, geo.getAttribute(name));
  g.morphAttributes = geo.morphAttributes;
  g.morphTargetsRelative = geo.morphTargetsRelative;
  g.setIndex(idx);
  for (const gr of groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  return g;
}

const mapMaterials = (m: THREE.Material | THREE.Material[], f: (s: THREE.Material) => THREE.Material): THREE.Material | THREE.Material[] =>
  Array.isArray(m) ? m.map(f) : f(m);

/**
 * 全メッシュを走査し、手・指ボーン支配の三角形だけを不透明トゥーンへ分離し、
 * 残りを単色シルエット (色パス) + 深度ツイン (プリパス) の2枚構成にする。
 * 分離した手メッシュは元メッシュと同じスケルトンを共有するので、手は腕と一体のまま動く。
 * 戻り値の morphPairs は「本物メッシュ → 深度ツイン」の対応で、モーフ (表情) の同期に使う。
 */
function splitHandMaterials(vrm: VRM): { morphPairs: [THREE.Mesh, THREE.Mesh][] } {
  const handBones = new Set<THREE.Object3D>();
  for (const [name, bone] of Object.entries(vrm.humanoid.humanBones)) {
    if (HAND_BONE_NAMES.has(name)) handBones.add(bone.node);
  }
  const additions: { parent: THREE.Object3D; mesh: THREE.Object3D }[] = [];
  const morphPairs: [THREE.Mesh, THREE.Mesh][] = [];
  /** メッシュ本体をシルエットの色パスにし、同じジオメトリの深度ツインを兄弟に足す。
   * 顔メッシュだけは色パスを完全な単色ベタにする (v7: 目のくぼみ等のレリーフ陰影を消す) */
  const applySilhouette = (mesh: THREE.Mesh): void => {
    const srcMats = mesh.material;
    const flat = isFaceMesh(mesh);
    mesh.material = mapMaterials(srcMats, (m) => makeSilhouetteMaterial(m, 'color', flat));
    mesh.renderOrder = 2; // 不透明 (手・深度ツイン) の後に、一致した断片だけ塗る
    const twin = mesh.clone();
    twin.geometry = mesh.geometry;
    twin.material = mapMaterials(srcMats, (m) => makeSilhouetteMaterial(m, 'depth'));
    twin.frustumCulled = false;
    twin.renderOrder = 0;
    if (mesh.parent) additions.push({ parent: mesh.parent, mesh: twin });
    morphPairs.push([mesh, twin as THREE.Mesh]);
  };
  vrm.scene.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !mesh.skeleton) return;
    mesh.frustumCulled = false; // ボーン駆動で境界が動くため
    const geo = mesh.geometry;
    const skinIndex = geo.getAttribute('skinIndex');
    const skinWeight = geo.getAttribute('skinWeight');
    if (!skinIndex || !skinWeight) {
      applySilhouette(mesh);
      return;
    }
    const isHandJoint = mesh.skeleton.bones.map((b) => handBones.has(b));
    const vertCount = geo.getAttribute('position').count;
    const handVertex = (i: number): boolean => {
      let w = 0;
      for (let k = 0; k < 4; k++) {
        if (isHandJoint[skinIndex.getComponent(i, k)]) w += skinWeight.getComponent(i, k);
      }
      return w >= 0.5;
    };
    const flags = new Array<boolean>(vertCount);
    for (let i = 0; i < vertCount; i++) flags[i] = handVertex(i);
    const cls = classifyTriangles(geo, (i) => flags[i]);
    const srcMats = mesh.material;
    mesh.geometry = deriveGeometry(geo, cls.body, cls.bodyGroups);
    applySilhouette(mesh);
    if (cls.hand.length) {
      const handMesh = mesh.clone();
      handMesh.geometry = deriveGeometry(geo, cls.hand, cls.handGroups);
      handMesh.material = mapMaterials(srcMats, toHandMaterial);
      handMesh.frustumCulled = false;
      additions.push({ parent: mesh.parent!, mesh: handMesh });
    }
  });
  // スキンのない通常メッシュがあれば全部シルエットにする (このモデルには無いが、保険)
  vrm.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return;
    mesh.frustumCulled = false;
    applySilhouette(mesh);
  });
  for (const { parent, mesh } of additions) parent.add(mesh);
  return { morphPairs };
}

/** 標準キャラ。VrmAvatar と同じ顔 (profile / name / notes / scene / apply / snapshot / dispose) を持つ */
export class CharacterAvatar {
  /** 表示用 wrapper (π 回転で正面をカメラへ向ける)。中身は vrm.scene */
  readonly scene = new THREE.Group();
  /** apply の共役変換用の作業領域。毎フレーム・ボーンごとの Quaternion 生成 (clone) を避けるため使い回す */
  private readonly workSrc = new THREE.Quaternion();
  private readonly workDst = new THREE.Quaternion();

  constructor(
    private readonly vrm: VRM,
    readonly profile: AvatarProfile,
    private readonly rig: RestRig,
    readonly name: string,
    readonly notes: readonly string[],
    /** シルエットの深度ツイン (本体とモーフを同期しないと EqualDepth がずれる) */
    private readonly morphPairs: readonly [THREE.Mesh, THREE.Mesh][] = [],
  ) {
    this.scene.rotation.y = Math.PI;
    this.scene.add(vrm.scene);
  }

  /**
   * 演者座標の原点 (胸中央) に対応する表示空間の Y (この scene は y=0 に置かれる前提)。
   * retarget 比較で rigB の手首をこの高さへ揃えると、両手が同じ高さで比べられる
   * (avatar の手首は wristTarget が 胸中央 + 演者座標 × scale で置くため)。
   */
  get handBaseY(): number {
    return this.rig.chest[1];
  }

  /** 全ボーンを T-pose に戻してから、共役変換した retarget の結果をモデル本人のボーンへ書く */
  apply(pose: RetargetedPose, dt: number): Readonly<{ unreachable: readonly Side[]; armOverridden: readonly Side[] }> {
    const out = toVrmPose(pose, this.profile, this.rig);
    for (const side of ['left', 'right'] as const) {
      const b = this.profile.bones[side];
      for (const name of [b.wrist, b.shoulder, b.elbow, ...Object.values(b.fingers ?? {})]) {
        if (name) this.vrm.humanoid.getNormalizedBoneNode(name as never)?.quaternion.set(0, 0, 0, 1);
      }
    }
    for (const [name, q] of Object.entries(out.bones)) {
      const node = this.vrm.humanoid.getNormalizedBoneNode(name as never);
      if (!node) continue;
      // 共役変換 q -> R^-1 q R。R^-1 は事前計算済みの DISPLAY_ROT_INV を使い、作業用 Quaternion を使い回す
      this.workSrc.set(q[0], q[1], q[2], q[3]);
      node.quaternion.copy(this.workDst.copy(DISPLAY_ROT_INV).multiply(this.workSrc).multiply(DISPLAY_ROT));
    }
    this.vrm.update(dt);
    // 深度ツインは vrm.update のモーフ適用先に含まれないので、本体と影響度を揃える
    for (const [srcMesh, twin] of this.morphPairs) {
      const a = srcMesh.morphTargetInfluences;
      const b = twin.morphTargetInfluences;
      if (a && b) for (let i = 0; i < Math.min(a.length, b.length); i++) b[i] = a[i];
    }
    return { unreachable: out.unreachable, armOverridden: out.armOverridden };
  }

  /** 検証用: 手首のワールド位置 (表示空間) と、手の軸のワールド向き */
  snapshot(side: Side): HandSnapshot {
    const node = this.vrm.humanoid.getNormalizedBoneNode(this.profile.bones[side].wrist as never);
    if (!node) throw new Error('hand bone missing');
    node.updateWorldMatrix(true, false);
    const q = node.getWorldQuaternion(new THREE.Quaternion());
    const b = handBasis(side);
    const dir = (x: number, y: number, z: number): Vec3 => {
      const v = new THREE.Vector3(x, y, z).applyMatrix4(b).applyQuaternion(q);
      return [v.x, v.y, v.z];
    };
    const p = node.getWorldPosition(new THREE.Vector3());
    const x = dir(1, 0, 0);
    return { wrist: [p.x, p.y, p.z], finger: dir(0, 1, 0), palm: dir(0, 0, 1), thumb: side === 'right' ? x : [-x[0], -x[1], -x[2]] };
  }

  dispose(): void {
    this.scene.removeFromParent();
    // VRMUtils.deepDispose は使わない: deriveGeometry が属性を共有した派生ジオメトリを作り、
    // 深度ツインは本体と同一ジオメトリ、手メッシュは clone でスケルトンを共有するため、
    // 走査のまま dispose すると同じ資源が二重に dispose される。
    // 資源 (ジオメトリ/スケルトン/マテリアル/テクスチャ) を一意化してから各1回だけ dispose する。
    // dispose 対象に含めていないもの (実態の明記):
    // - 分割前の元ジオメトリ: シーンには残っておらず、頂点属性は派生ジオメトリと共有しているため、
    //   属性の実体は派生ジオメトリ側の dispose で解放される。元ジオメトリ自体を別途 dispose すると
    //   共有属性が二重に解放されるので含めない。
    // - 差し替え前の元マテリアル: シーンには残っていない。テクスチャは差し替え後のマテリアルが
    //   map として引き継ぐので、下のテクスチャ収集で解放される。マテリアル自体は含めていない
    //   (プログラムは材質の組み合わせごとに共有され、個別 dispose の対象にしない)。
    // - モジュール共有シングルトンのグラデーションマップ (toon.ts の getSilhouetteGradientMap /
    //   getHandGradientMap が返す DataTexture): 全マテリアルで共有され、別の CharacterAvatar や
    //   簡易手 (handModel.ts) も使うため、この個体の dispose で解放してはいけない。対象から除外する。
    // なお標準キャラの通常運用では dispose せず removeFromParent で温存する経路 (main.ts) は従来どおり。
    const geometries = new Set<THREE.BufferGeometry>();
    const skeletons = new Set<THREE.Skeleton>();
    const materials = new Set<THREE.Material>();
    this.vrm.scene.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (mesh.geometry) geometries.add(mesh.geometry);
      if (mesh.skeleton) skeletons.add(mesh.skeleton);
      if (mesh.material) for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(m);
    });
    for (const g of geometries) g.dispose();
    for (const s of skeletons) s.dispose();
    const sharedTextures: ReadonlySet<THREE.Texture> = new Set([getSilhouetteGradientMap(), getHandGradientMap()]);
    const textures = new Set<THREE.Texture>();
    for (const m of materials) {
      for (const v of Object.values(m)) {
        const t = v as THREE.Texture | null;
        if (t?.isTexture && !sharedTextures.has(t)) textures.add(t);
      }
    }
    for (const t of textures) t.dispose();
    for (const m of materials) m.dispose();
  }
}

/** 同梱モデルから標準キャラを読み込む。失敗したら null (従来の手プレビューで動き続ける) */
export async function createCharacter(url: string): Promise<CharacterAvatar | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) {
      console.warn(`標準キャラの読み込みに失敗しました: ${url} (HTTP ${res.status})。手だけのプレビューで続けます。`);
      return null;
    }
    const bytes = await res.arrayBuffer();
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    const gltf = await loader.parseAsync(bytes, '');
    const vrm = gltf.userData.vrm as VRM | undefined;
    if (!vrm) {
      console.warn('標準キャラの読み込みに失敗しました: VRM として読み込めませんでした。手だけのプレビューで続けます。');
      return null;
    }
    // このモデルは VRM 0.x なので inspectVrmGlb (1.0 専用) は通らない。
    // three-vrm が 1.0 式のボーン名へ対応付けた humanoid から、存在するボーンを集めて profile を作る
    const names: string[] = [];
    for (const side of ['left', 'right'] as const) {
      const t = vrmTable.bones[side];
      names.push(t.wrist, t.shoulder, t.elbow, ...Object.values(t.fingers));
    }
    names.push(...Object.values(vrmTable.bones.face));
    const present = names.filter((n) => vrm.humanoid.getRawBoneNode(n as never));
    const gen = generateVrmProfile(present, { id: 'builtin.avatar-sample-a' });
    if (!gen.ok) {
      console.warn(`標準キャラの profile 生成に失敗しました: ${gen.errors.join('; ')}。手だけのプレビューで続けます。`);
      return null;
    }
    // rest 位置はモデル空間で測り、rotY(π) 回したものを「仮想 rig」として toVrmPose に渡す
    vrm.scene.updateMatrixWorld(true);
    const positions: Record<string, Vec3> = {};
    for (const side of ['left', 'right'] as const) {
      const b = gen.profile.bones[side];
      for (const name of [b.wrist, b.shoulder, b.elbow]) {
        const node = name ? vrm.humanoid.getNormalizedBoneNode(name as never) : null;
        if (name && node) {
          const p = node.getWorldPosition(new THREE.Vector3()).applyQuaternion(DISPLAY_ROT);
          positions[name] = [p.x, p.y, p.z];
        }
      }
    }
    const rig = buildRestRig(positions, gen.profile);
    const { morphPairs } = splitHandMaterials(vrm);
    return new CharacterAvatar(vrm, gen.profile, rig, 'AvatarSample_A', gen.notes, morphPairs);
  } catch (e) {
    console.warn('標準キャラの読み込みに失敗しました。手だけのプレビューで続けます。', e);
    return null;
  }
}
