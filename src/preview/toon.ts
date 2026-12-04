// 手プレビュー用のトゥーン表現。アニメ調のNPRシェーディング:
// 3段のくっきりしたセル影 + 色味のある影色 + リムライト + 反転ハル輪郭線。
// 追加コストは DataTexture 1枚(3x1px)と onBeforeCompile の小さいシェーダ差し替えのみ。
// ポストプロセス・シャドウマップは使わない。VRM(ユーザーが読み込む外部モデル)には触らない。
import * as THREE from 'three';

let sharedGradient: THREE.DataTexture | null = null;

/**
 * トゥーン用のグラデーションマップ(3段: 影・中間・明部)。NearestFilter で段を立たせる。
 * 影の段は無彩色の黒ずみではなく、青紫がかった色味を付ける。
 */
export function getHandGradientMap(): THREE.DataTexture {
  if (sharedGradient) return sharedGradient;
  // [R, G, B]（0〜255）。影: 青紫がかったモーブ / 中間: わずかに暖かいグレー / 明部: 白
  const steps: [number, number, number][] = [
    [110, 92, 140],
    [200, 192, 196],
    [255, 255, 255],
  ];
  const data = new Uint8Array(steps.length * 4);
  steps.forEach(([r, g, b], i) => {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  });
  const tex = new THREE.DataTexture(data, steps.length, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  sharedGradient = tex;
  return tex;
}

let sharedSilhouetteGradient: THREE.DataTexture | null = null;

/**
 * 単色シルエット用のグラデーションマップ(3段)。素の色に掛けても青の同系色の範囲に
 * 収まるよう、影・中間・明部すべてを青み寄りに寄せてある(元の肌・服の色は出さない)。
 * 段差は意図的に弱くしてある: 目や口のような小さな造形の陰影が浮いて見えないようにしつつ、
 * 腕と胴のような大きな面の向きの違いだけが読める程度に留める。
 */
export function getSilhouetteGradientMap(): THREE.DataTexture {
  if (sharedSilhouetteGradient) return sharedSilhouetteGradient;
  const steps: [number, number, number][] = [
    [148, 166, 208],
    [198, 210, 234],
    [255, 255, 255],
  ];
  const data = new Uint8Array(steps.length * 4);
  steps.forEach(([r, g, b], i) => {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  });
  const tex = new THREE.DataTexture(data, steps.length, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  sharedSilhouetteGradient = tex;
  return tex;
}

export interface HandToonOptions {
  color: THREE.ColorRepresentation;
  /** リムライトの色 */
  rimColor?: THREE.ColorRepresentation;
  /** リムライトの強さ（0 で無効） */
  rimStrength?: number;
}

/** MeshToonMaterial にリムライトを足したもの。縁が柔らかく光ることで立体感を出す */
export function createHandToonMaterial(opts: HandToonOptions): THREE.MeshToonMaterial {
  const mat = new THREE.MeshToonMaterial({
    color: opts.color,
    gradientMap: getHandGradientMap(),
  });
  const rimColor = new THREE.Color(opts.rimColor ?? 0xd6ecff);
  const rimStrength = opts.rimStrength ?? 0.4;
  if (rimStrength > 0) {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uRimColor = { value: rimColor };
      shader.uniforms.uRimStrength = { value: rimStrength };
      shader.fragmentShader = shader.fragmentShader
        .replace(
          'void main() {',
          'uniform vec3 uRimColor;\nuniform float uRimStrength;\nvoid main() {',
        )
        .replace(
          '#include <opaque_fragment>',
          `{
            vec3 viewDir = normalize(vViewPosition);
            float rim = 1.0 - max(dot(normal, viewDir), 0.0);
            rim = smoothstep(0.55, 0.9, rim);
            outgoingLight += uRimColor * rim * uRimStrength;
          }
          #include <opaque_fragment>`,
        );
    };
    mat.customProgramCacheKey = () => 'hand-toon-rim';
  }
  return mat;
}

/** 輪郭線の色。左右の手で共通の濃いスレート色 */
export const HAND_OUTLINE_COLOR = 0x2b2b3a;

/**
 * 反転ハル方式の輪郭線マテリアル。
 * 裏面だけを法線方向に少し膨らませて描き、細く薄い縁取りにする。
 */
export function createHandOutlineMaterial(width = 0.0016): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({ color: HAND_OUTLINE_COLOR, side: THREE.BackSide });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uOutlineWidth = { value: width };
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'uniform float uOutlineWidth;\nvoid main() {')
      .replace(
        '#include <begin_vertex>',
        'vec3 transformed = vec3(position) + normalize(normal) * uOutlineWidth;',
      );
  };
  mat.customProgramCacheKey = () => 'hand-outline-hull';
  return mat;
}

/** メッシュと同じジオメトリで輪郭線メッシュを作る（レイキャスト対象外） */
export function createHandOutlineMesh(
  source: THREE.Mesh,
  material: THREE.Material,
): THREE.Mesh {
  const outline = new THREE.Mesh(source.geometry, material);
  outline.position.copy(source.position);
  outline.quaternion.copy(source.quaternion);
  outline.scale.copy(source.scale);
  outline.raycast = () => {};
  return outline;
}
