import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { glbJson } from './vrm-fixture';

// Issue #13: 同梱モデル public/models/avatar-sample-a.vrm が
// docs/ghost-model.md の記載どおりの実物であることを守る。

const modelPath = new URL('../public/models/avatar-sample-a.vrm', import.meta.url).pathname;
const bytes = new Uint8Array(readFileSync(modelPath));
const json = glbJson(bytes);
const meta = json.extensions.VRM.meta as Record<string, string>;

describe('同梱モデルの形式 (G-78)', () => {
  it('GLB マジックと JSON チャンクが読める', () => {
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('glTF');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(new TextDecoder().decode(bytes.subarray(16, 20))).toBe('JSON');
    expect(view.getUint32(8, true)).toBe(bytes.byteLength);
    expect(json.asset).toBeDefined();
  });
  it('extensions.VRM.meta を持ち、VRMC_vrm (VRM 1.0) ではない VRM 0.x 形式である', () => {
    expect(json.extensions.VRM).toBeDefined();
    expect(json.extensions.VRMC_vrm).toBeUndefined();
    expect(meta.title).toBe('AvatarSample_A');
    expect(meta.author).toBe('VRoid Project');
  });
});

describe('ライセンス条件と docs の一致 (G-79)', () => {
  it('メタの許可 URL が再配布 allow・改変 allow を示し、docs の記載と一致する', () => {
    const params = new URL(meta.otherPermissionUrl).searchParams;
    expect(params.get('redistribution')).toBe('allow');
    expect(params.get('modification')).toBe('allow');
    const doc = readFileSync(new URL('../docs/ghost-model.md', import.meta.url).pathname, 'utf8');
    expect(doc).toContain('再配布: allow');
    expect(doc).toContain('改変: allow');
    expect(doc).toContain('VRM Public License 1.0');
  });
});

describe('ファイルサイズ (G-80)', () => {
  it('docs 記載の実測 9,338,696 bytes から大きく乖離しない', () => {
    const size = statSync(modelPath).size;
    expect(size).toBe(bytes.byteLength);
    expect(Math.abs(size - 9_338_696)).toBeLessThanOrEqual(9_338_696 * 0.01);
  });
});
