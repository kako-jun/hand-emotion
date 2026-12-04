import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createHandToonMaterial, getHandGradientMap, getSilhouetteGradientMap } from '../src/preview/toon';

// Issue #13: 単色シルエット用のグラデーションマップと手トゥーンのリム境界。
// シルエット材質そのもの (character.ts の makeSilhouetteMaterial) は非 export のため
// ここでは toon.ts の export 関数が返す範囲だけを守る。

describe('シルエット用グラデーションマップ (A-20)', () => {
  it('3段で、全段が青系 (R≦G≦B) に収まる', () => {
    const tex = getSilhouetteGradientMap();
    const { data, width, height } = tex.image as { data: Uint8Array; width: number; height: number };
    expect(width).toBe(3);
    expect(height).toBe(1);
    expect(data.length).toBe(3 * 4);
    for (let i = 0; i < 3; i++) {
      const [r, g, b, a] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]];
      expect(r, `段${i} R`).toBeLessThanOrEqual(g);
      expect(g, `段${i} G`).toBeLessThanOrEqual(b);
      expect(a).toBe(255);
    }
  });
  it('段を立たせる NearestFilter で、2回呼んでも同一インスタンスを返す', () => {
    const tex = getSilhouetteGradientMap();
    expect(tex.minFilter).toBe(THREE.NearestFilter);
    expect(tex.magFilter).toBe(THREE.NearestFilter);
    expect(getSilhouetteGradientMap()).toBe(tex);
  });
});

describe('手用グラデーションマップとの分離 (A-21)', () => {
  it('手用とシルエット用は別インスタンス', () => {
    expect(getHandGradientMap()).not.toBe(getSilhouetteGradientMap());
    expect(getHandGradientMap()).toBe(getHandGradientMap());
  });
});

describe('createHandToonMaterial のリム境界 (A-22 / B9)', () => {
  const defaultOnBeforeCompile = new THREE.MeshToonMaterial().onBeforeCompile;
  it('rimStrength=0 では rim 用 onBeforeCompile が付かない', () => {
    const mat = createHandToonMaterial({ color: 0xffffff, rimStrength: 0 });
    expect(mat.onBeforeCompile).toBe(defaultOnBeforeCompile);
    expect(mat.customProgramCacheKey()).not.toBe('hand-toon-rim');
  });
  it('rimStrength>0 で rim 用 onBeforeCompile が付き、シェーダへ uniform とリム計算が差し込まれる', () => {
    const mat = createHandToonMaterial({ color: 0xffffff, rimColor: 0x112233, rimStrength: 0.5 });
    expect(mat.onBeforeCompile).not.toBe(defaultOnBeforeCompile);
    expect(mat.customProgramCacheKey()).toBe('hand-toon-rim');
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '',
      fragmentShader: 'void main() {\n#include <opaque_fragment>\n}',
    };
    mat.onBeforeCompile(shader as never, null as never);
    expect((shader.uniforms.uRimColor.value as THREE.Color).getHex()).toBe(0x112233);
    expect(shader.uniforms.uRimStrength.value).toBe(0.5);
    expect(shader.fragmentShader).toContain('uniform vec3 uRimColor;');
    expect(shader.fragmentShader).toContain('uRimColor * rim * uRimStrength');
  });
  it('rimStrength を省略すると既定値で rim が付く', () => {
    const mat = createHandToonMaterial({ color: 0xffffff });
    expect(mat.customProgramCacheKey()).toBe('hand-toon-rim');
  });
  it('グラデーションマップは手用シングルトンを共有する', () => {
    const mat = createHandToonMaterial({ color: 0xffffff, rimStrength: 0 });
    expect(mat.gradientMap).toBe(getHandGradientMap());
  });
});
