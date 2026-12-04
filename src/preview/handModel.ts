// 描画だけ: retarget の結果(ボーン名 -> 回転)を簡易手モデルへ適用する。マッピングの判断はしない。
// 手の造形 (v2): 掌は手のひらの輪郭を持つ押し出し形状 + 母指球/小指球の膨らみ、
// 指は関節ごとに太さの変わるカプセル + ナックルの膨らみ + 爪で組み立てる。
// 第1ラウンドの「楕円の掌 + 一様な円柱の指」が手に見えなかったことへの作り直し。
// 関節階層・ボーン名対応・apply() の回転適用方式は従来どおり (可動要件は引き継ぐ)。
// 手の見た目はトゥーン表現(3段セル影・色味のある影色・リムライト・輪郭線)で描く。
// 前腕と手首のつなぎは不透明にせず半透明にする (主役は掌と指だけ)。
// 通常の表示は character.ts の標準キャラ (本人の手だけ不透明・他はゴースト) が担い、
// この簡易手は標準キャラを読み込めなかった場合のフォールバックとして残してある。
import * as THREE from 'three';
import type { RetargetedPose, BoneHandPose } from '../retarget';
import type { AvatarProfile, FingerJoint, Side } from '../types/definition';
import { createHandOutlineMaterial, createHandOutlineMesh, createHandToonMaterial, getHandGradientMap } from './toon';

const DEG = Math.PI / 180;

export type RigStyle = Readonly<{ colors: Readonly<Record<Side, number>>; fingerScale: number; palmScale: number }>;

type Joint = { obj: THREE.Object3D; rest: THREE.Quaternion; bone: string | undefined };

/**
 * 手のひらの輪郭 (右手・母指が -x 側) を押し出した掌ジオメトリ。
 * 手首は細く、母指側に母指球の張り出し、指の付け根側はナックルの山なりにする。
 * 左手はメッシュの scale.x = -1 で鏡像にする (描画側で表裏は処理される)。
 */
function buildPalmGeometry(ps: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.024, -0.012);
  // 母指側: 母指球の外側の膨らみ
  s.bezierCurveTo(-0.034, 0.004, -0.046, 0.018, -0.047, 0.034);
  s.bezierCurveTo(-0.048, 0.052, -0.044, 0.07, -0.041, 0.084);
  // ナックルライン: 人差し指→中指 (少し高い) →小指側へ下がる
  s.quadraticCurveTo(-0.039, 0.094, -0.03, 0.0955);
  s.quadraticCurveTo(-0.018, 0.0985, -0.006, 0.097);
  s.quadraticCurveTo(0.006, 0.0985, 0.018, 0.0955);
  s.quadraticCurveTo(0.03, 0.094, 0.036, 0.088);
  // 小指側: なだらかに手首へ
  s.bezierCurveTo(0.042, 0.07, 0.04, 0.045, 0.034, 0.022);
  s.bezierCurveTo(0.029, 0.002, 0.026, -0.006, 0.024, -0.012);
  s.quadraticCurveTo(0, -0.016, -0.024, -0.012);
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 0.01,
    steps: 1,
    bevelEnabled: true,
    bevelThickness: 0.005,
    bevelSize: 0.0045,
    bevelSegments: 3,
    curveSegments: 10,
  });
  geo.translate(0, 0, -0.005);
  geo.scale(ps, ps, ps);
  return geo;
}

class HandRig {
  readonly root = new THREE.Group();
  private readonly wrist = new THREE.Group();
  private readonly wristBone: string;
  private readonly joints: Joint[] = [];
  private readonly wristJoint: Joint;

  constructor(side: Side, profile: AvatarProfile, style: RigStyle) {
    const sx = side === 'right' ? 1 : -1; // 右手規約のモデルを左手では x 反転(母指側が逆になる)
    const mat = createHandToonMaterial({ color: style.colors[side], rimStrength: 0.4 });
    const nailMat = createHandToonMaterial({
      color: new THREE.Color(style.colors[side]).lerp(new THREE.Color(0xffffff), 0.38),
      rimStrength: 0.25,
    });
    const outlineMat = createHandOutlineMaterial();
    /** メッシュと、その輪郭線を同じ親に足す */
    const addPart = (parent: THREE.Object3D, mesh: THREE.Mesh): void => {
      parent.add(mesh);
      parent.add(createHandOutlineMesh(mesh, outlineMat));
    };
    this.wristBone = profile.bones[side].wrist;
    this.root.add(this.wrist);
    const ps = style.palmScale;
    const fs = style.fingerScale;
    // 掌: 輪郭を持つ押し出し形状 (左手は鏡像)
    const palm = new THREE.Mesh(buildPalmGeometry(ps), mat);
    palm.scale.x = sx;
    addPart(this.wrist, palm);
    // 母指球・小指球: 掌の前面に筋肉の膨らみを足す
    const thenar = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), mat);
    thenar.scale.set(0.021 * ps, 0.03 * ps, 0.011 * ps);
    thenar.position.set(-0.028 * sx * ps, 0.03 * ps, 0.006 * ps);
    thenar.rotation.z = -0.35 * sx;
    addPart(this.wrist, thenar);
    const hypothenar = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 9), mat);
    hypothenar.scale.set(0.015 * ps, 0.026 * ps, 0.009 * ps);
    hypothenar.position.set(0.027 * sx * ps, 0.032 * ps, 0.005 * ps);
    hypothenar.rotation.z = 0.25 * sx;
    addPart(this.wrist, hypothenar);
    // 前腕 + 手首のつなぎ: v4 からは半透明のゴーストにする (全身ゴーストの腕へつながる部分)。
    // 輪郭線は付けない (付けると棒だけが濃く浮いて見えるため)
    const ghostArmMat = new THREE.MeshToonMaterial({
      color: new THREE.Color(style.colors[side]).lerp(new THREE.Color(0xffffff), 0.45),
      gradientMap: getHandGradientMap(),
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
    });
    const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.0235, 0.15, 4, 12), ghostArmMat);
    forearm.position.y = -0.1;
    forearm.scale.set(1, 1, 0.85);
    forearm.renderOrder = 2;
    this.wrist.add(forearm);
    const wristBlend = new THREE.Mesh(new THREE.SphereGeometry(0.0245, 14, 10), ghostArmMat);
    wristBlend.position.y = -0.008;
    wristBlend.scale.set(1.05, 0.75, 0.88);
    wristBlend.renderOrder = 2;
    this.wrist.add(wristBlend);
    this.wristJoint = { obj: this.wrist, rest: new THREE.Quaternion(), bone: this.wristBone };

    const fingers = profile.bones[side].fingers ?? {};
    const chain = (
      names: readonly [FingerJoint, FingerJoint, FingerJoint],
      baseX: number,
      baseY: number,
      baseZ: number,
      lens: readonly [number, number, number],
      radii: readonly [number, number, number],
      restZ: number,
      restX = 0,
    ): void => {
      let parent: THREE.Object3D = this.wrist;
      names.forEach((n, i) => {
        const g = new THREE.Group();
        const len = lens[i] * fs;
        const r = radii[i] * fs;
        if (i === 0) g.position.set(baseX * sx, baseY, baseZ);
        else g.position.y = lens[i - 1] * fs;
        // 関節の膨らみ (ナックル)
        const knuckle = new THREE.Mesh(new THREE.SphereGeometry(r * 1.12, 12, 9), mat);
        knuckle.scale.set(1, 0.9, 0.85);
        addPart(g, knuckle);
        // 指の節: 先へ少し細くなるカプセル。前後に薄くして指らしくする
        const seg = new THREE.Mesh(
          new THREE.CapsuleGeometry(r, Math.max(len - r * 0.5, 0.002), 3, 10),
          mat,
        );
        seg.position.y = len / 2;
        seg.scale.set(1, 1, 0.82);
        addPart(g, seg);
        const rest = new THREE.Quaternion().setFromEuler(
          new THREE.Euler(i === 0 ? restX * DEG : 0, 0, i === 0 ? restZ * sx * DEG : 0),
        );
        g.quaternion.copy(rest);
        parent.add(g);
        this.joints.push({ obj: g, rest, bone: fingers[n] });
        parent = g;
      });
      // 指先: 丸みのあるチップ + 爪 (末節の前面に小さく)
      const tipR = radii[2] * fs;
      const tip = new THREE.Mesh(new THREE.SphereGeometry(tipR * 0.95, 12, 9), mat);
      tip.position.y = lens[2] * fs;
      tip.scale.set(1, 1.2, 0.85);
      addPart(parent, tip);
      const nail = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), nailMat);
      nail.scale.set(tipR * 0.6, tipR * 0.85, tipR * 0.3);
      nail.position.set(0, lens[2] * fs * 0.88, tipR * 0.72);
      parent.add(nail);
    };
    const top = 0.092 * ps;
    // 右手: 母指は -x 側(橈側)。付け根は母指球の中から生やし、前面へ倒して対向させる
    chain(['thumbCmc', 'thumbMcp', 'thumbIp'], -0.04 * ps, 0.03 * ps, 0.004 * ps, [0.03, 0.027, 0.023], [0.0125, 0.0115, 0.01], 38, 20);
    chain(['indexMcp', 'indexPip', 'indexDip'], -0.0285 * ps, top, 0, [0.04, 0.026, 0.02], [0.0105, 0.0095, 0.0082], 5);
    chain(['middleMcp', 'middlePip', 'middleDip'], -0.0095 * ps, top, 0, [0.045, 0.029, 0.021], [0.0108, 0.0098, 0.0084], 1.5);
    chain(['ringMcp', 'ringPip', 'ringDip'], 0.0095 * ps, top, 0, [0.041, 0.026, 0.02], [0.0102, 0.0092, 0.008], -2.5);
    chain(['littleMcp', 'littlePip', 'littleDip'], 0.0285 * ps, top, 0, [0.031, 0.02, 0.017], [0.0088, 0.008, 0.007], -6);
  }

  apply(p: BoneHandPose): void {
    this.root.position.set(p.wristPosition[0], p.wristPosition[1], p.wristPosition[2]);
    for (const j of [this.wristJoint, ...this.joints]) {
      const r = (j.bone && p.bones[j.bone]) || [0, 0, 0];
      j.obj.quaternion.setFromEuler(new THREE.Euler(r[0] * DEG, r[1] * DEG, r[2] * DEG, 'XYZ')).multiply(j.rest);
    }
  }
}

/** 1つの骨格(profile)に対応する両手モデル。 */
export class HandRigPair {
  readonly group = new THREE.Group();
  private readonly hands: Record<Side, HandRig>;

  constructor(readonly profile: AvatarProfile, style: RigStyle) {
    this.hands = { left: new HandRig('left', profile, style), right: new HandRig('right', profile, style) };
    this.group.add(this.hands.left.root, this.hands.right.root);
  }

  apply(pose: RetargetedPose): void {
    this.hands.left.apply(pose.left);
    this.hands.right.apply(pose.right);
  }

  /** 検証用: 手首のワールド位置と、指定ボーンの回転(度) */
  snapshot(side: Side): { wrist: [number, number, number] } {
    const v = new THREE.Vector3();
    this.hands[side].root.getWorldPosition(v);
    return { wrist: [v.x, v.y, v.z] };
  }
}
