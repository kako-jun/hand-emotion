import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { classifyTriangles, isFaceMesh, silhouetteCutoff } from '../src/preview/character';

// Issue #13: character.ts の export 済み純粋関数の単体テスト。
// 対象は三角形分類 (classifyTriangles)・顔メッシュ判定 (isFaceMesh)・
// アルファ抜き閾値 (silhouetteCutoff) の3つ。いずれも実装の契約どおりに守る:
// - classifyTriangles: 三角形の3頂点のうち手側が2つ以上 (2/3 以上) で hand、1つ以下で body。
//   なお手頂点かどうかの重み判定 (skinWeight 合計 >= 0.5) は splitHandMaterials 内部の
//   非 export ロジックで、ここでは isHandVertex コールバックとして与える側の契約だけを見る。
// - isFaceMesh: メッシュ名が 'Face' で始まるか、マテリアル名が /Face|Eye|Brow/ (大文字小文字区別あり) に当たる。
// - silhouetteCutoff: alphaTest が真値ならそれを優先し、0 (falsy) なら transparent ? 0.5 : 0 に落ちる。

/** 頂点数だけを持つ最小ジオメトリを作る (座標値は分類に無関係なので全部 0) */
function makeGeometry(vertexCount: number, index?: readonly number[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3));
  if (index) geo.setIndex([...index]);
  return geo;
}

/** 手側頂点の集合から isHandVertex を作る */
const handSet =
  (set: ReadonlySet<number>) =>
  (i: number): boolean =>
    set.has(i);

describe('classifyTriangles: 2/3 境界 (手側頂点の数)', () => {
  it('3頂点すべて手側なら hand', () => {
    const out = classifyTriangles(makeGeometry(3), () => true);
    expect(out.hand).toEqual([0, 1, 2]);
    expect(out.body).toEqual([]);
    expect(out.handGroups).toEqual([{ start: 0, count: 3, materialIndex: 0 }]);
    expect(out.bodyGroups).toEqual([]);
  });

  it('ちょうど2頂点 (閾値ちょうど) が手側なら hand', () => {
    const out = classifyTriangles(makeGeometry(3), handSet(new Set([0, 1])));
    expect(out.hand).toEqual([0, 1, 2]);
    expect(out.body).toEqual([]);
  });

  it('手側がどの2頂点でも (末尾2つでも) hand になる', () => {
    const out = classifyTriangles(makeGeometry(3), handSet(new Set([1, 2])));
    expect(out.hand).toEqual([0, 1, 2]);
    expect(out.body).toEqual([]);
  });

  it('1頂点だけ (閾値のわずかに下) 手側なら body', () => {
    const out = classifyTriangles(makeGeometry(3), handSet(new Set([0])));
    expect(out.hand).toEqual([]);
    expect(out.body).toEqual([0, 1, 2]);
    expect(out.handGroups).toEqual([]);
    expect(out.bodyGroups).toEqual([{ start: 0, count: 3, materialIndex: 0 }]);
  });

  it('手側頂点が0なら body', () => {
    const out = classifyTriangles(makeGeometry(3), () => false);
    expect(out.hand).toEqual([]);
    expect(out.body).toEqual([0, 1, 2]);
  });

  it('複数三角形では三角形ごとに振り分け、hand / body それぞれ出現順を保つ', () => {
    // 三角形0: 頂点0,1,2 (手側2) -> hand / 三角形1: 頂点3,4,5 (手側1) -> body / 三角形2: 頂点6,7,8 (手側3) -> hand
    const out = classifyTriangles(makeGeometry(9), handSet(new Set([0, 1, 3, 6, 7, 8])));
    expect(out.hand).toEqual([0, 1, 2, 6, 7, 8]);
    expect(out.body).toEqual([3, 4, 5]);
    expect(out.handGroups).toEqual([{ start: 0, count: 6, materialIndex: 0 }]);
    expect(out.bodyGroups).toEqual([{ start: 0, count: 3, materialIndex: 0 }]);
  });
});

describe('classifyTriangles: インデックス付きジオメトリ', () => {
  it('頂点の参照はインデックス経由で解決し、並びもインデックス順のまま返す', () => {
    // インデックス [2,1,0]: 頂点2,1 が手側 -> hand。非インデックス時の連番とは扱いが違うことの確認
    const out = classifyTriangles(makeGeometry(3, [2, 1, 0]), handSet(new Set([1, 2])));
    expect(out.hand).toEqual([2, 1, 0]);
    expect(out.body).toEqual([]);
  });

  it('isHandVertex には生の頂点番号 (インデックスの値) が渡る', () => {
    const seen: number[] = [];
    classifyTriangles(makeGeometry(4, [3, 0, 2]), (i) => {
      seen.push(i);
      return false;
    });
    expect(seen).toEqual([3, 0, 2]);
  });
});

describe('classifyTriangles: グループ (マテリアル) 単位の組み直し', () => {
  it('複数グループではグループごとに振り分け、出力グループの start は出力配列内の累積位置になる', () => {
    const geo = makeGeometry(12, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    geo.clearGroups();
    geo.addGroup(0, 6, 5); // 三角形0: hand (頂点0,1 が手側) / 三角形1: body
    geo.addGroup(6, 6, 7); // 三角形2: body / 三角形3: hand (頂点9,10,11 が手側)
    const out = classifyTriangles(geo, handSet(new Set([0, 1, 9, 10, 11])));
    expect(out.hand).toEqual([0, 1, 2, 9, 10, 11]);
    expect(out.body).toEqual([3, 4, 5, 6, 7, 8]);
    expect(out.handGroups).toEqual([
      { start: 0, count: 3, materialIndex: 5 },
      { start: 3, count: 3, materialIndex: 7 },
    ]);
    expect(out.bodyGroups).toEqual([
      { start: 0, count: 3, materialIndex: 5 },
      { start: 3, count: 3, materialIndex: 7 },
    ]);
  });

  it('グループ内に hand (または body) しか無ければ、反対側のグループは作らない', () => {
    const geo = makeGeometry(6, [0, 1, 2, 3, 4, 5]);
    geo.clearGroups();
    geo.addGroup(0, 3, 2); // 全部 hand
    geo.addGroup(3, 3, 4); // 全部 body
    const out = classifyTriangles(geo, handSet(new Set([0, 1, 2])));
    expect(out.handGroups).toEqual([{ start: 0, count: 3, materialIndex: 2 }]);
    expect(out.bodyGroups).toEqual([{ start: 0, count: 3, materialIndex: 4 }]);
  });

  it('グループの materialIndex が未指定なら 0 として扱う', () => {
    const geo = makeGeometry(3);
    geo.groups.push({ start: 0, count: 3 } as THREE.BufferGeometry['groups'][number]);
    const out = classifyTriangles(geo, () => true);
    expect(out.handGroups).toEqual([{ start: 0, count: 3, materialIndex: 0 }]);
  });
});

describe('classifyTriangles: 空・退化した入力', () => {
  it('頂点数0 (空ジオメトリ) では hand / body / 両グループとも空', () => {
    const out = classifyTriangles(makeGeometry(0), () => true);
    expect(out).toEqual({ hand: [], body: [], handGroups: [], bodyGroups: [] });
  });

  it('頂点数が3未満では三角形を作らず空', () => {
    const out = classifyTriangles(makeGeometry(2), () => true);
    expect(out).toEqual({ hand: [], body: [], handGroups: [], bodyGroups: [] });
  });

  it('3で割り切れない末尾の余り頂点は無視する (三角形1つ + 余り1頂点)', () => {
    const out = classifyTriangles(makeGeometry(4), () => true);
    expect(out.hand).toEqual([0, 1, 2]);
    expect(out.body).toEqual([]);
  });

  it('グループの count が3で割り切れない場合も、グループ内の余りは無視し次のグループへ漏らさない', () => {
    const geo = makeGeometry(5, [0, 1, 2, 3, 4, 0, 1, 2]);
    geo.clearGroups();
    geo.addGroup(0, 4, 1); // 三角形 [0,1,2] のみ有効、要素3 は余り
    geo.addGroup(4, 4, 2); // 三角形 [4,0,1] のみ有効、要素7 は余り
    const out = classifyTriangles(geo, () => false);
    expect(out.body).toEqual([0, 1, 2, 4, 0, 1]);
    expect(out.bodyGroups).toEqual([
      { start: 0, count: 3, materialIndex: 1 },
      { start: 3, count: 3, materialIndex: 2 },
    ]);
  });

  it('グループの count が3未満ならそのグループからは三角形も出力グループも出ない', () => {
    const geo = makeGeometry(3, [0, 1, 2]);
    geo.clearGroups();
    geo.addGroup(0, 2, 9);
    const out = classifyTriangles(geo, () => true);
    expect(out).toEqual({ hand: [], body: [], handGroups: [], bodyGroups: [] });
  });
});

/** メッシュ名とマテリアル名 (単体または配列) から isFaceMesh 用メッシュを作る */
function makeMesh(name: string, materialNames: string | string[]): THREE.Mesh {
  const geo = new THREE.BufferGeometry();
  const make = (n: string): THREE.Material => {
    const m = new THREE.MeshBasicMaterial();
    m.name = n;
    return m;
  };
  const material: THREE.Material | THREE.Material[] = Array.isArray(materialNames) ? materialNames.map(make) : make(materialNames);
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = name;
  return mesh;
}

describe('isFaceMesh: メッシュ名の前方一致', () => {
  it.each(['Face', 'FaceMouth', 'FaceEyeline', 'FaceEyelash', 'FaceBrow', 'FaceSkin'])(
    'メッシュ名 %s はマテリアルが対象外 (Body) でも true',
    (name) => {
      expect(isFaceMesh(makeMesh(name, 'Body'))).toBe(true);
    },
  );

  it('前方一致なので Face を含んでいても先頭でなければ (MyFace) メッシュ名だけでは true にならない', () => {
    expect(isFaceMesh(makeMesh('MyFace', 'Body'))).toBe(false);
  });

  it('大文字小文字を区別する: 先頭が小文字 face では true にならない', () => {
    expect(isFaceMesh(makeMesh('faceMouth', 'Body'))).toBe(false);
  });

  it('先頭に空白がある Face は前方一致しない', () => {
    expect(isFaceMesh(makeMesh(' Face', 'Body'))).toBe(false);
  });

  it('空名のメッシュはマテリアル次第 (対象外マテリアルなら false)', () => {
    expect(isFaceMesh(makeMesh('', 'Body'))).toBe(false);
  });
});

describe('isFaceMesh: マテリアル名の正規表現 /Face|Eye|Brow/', () => {
  it.each(['Face', 'FaceSkin', 'Eye', 'EyeIris', 'EyeWhite', 'Brow', 'FaceBrow'])(
    'メッシュ名が対象外でもマテリアル名 %s なら true',
    (matName) => {
      expect(isFaceMesh(makeMesh('BodyMesh', matName))).toBe(true);
    },
  );

  it.each(['EyeWhite', 'EyeIris', 'EyeHighlight', 'EyeExtra'])(
    '名前に Face を含まない目のメッシュ %s もマテリアル名 (同名) 経由で true',
    (name) => {
      expect(isFaceMesh(makeMesh(name, name))).toBe(true);
    },
  );

  it('部分一致でよい: 語が途中にある (Mat_Eye_01 / xxBrowxx) でも true', () => {
    expect(isFaceMesh(makeMesh('BodyMesh', 'Mat_Eye_01'))).toBe(true);
    expect(isFaceMesh(makeMesh('BodyMesh', 'xxBrowxx'))).toBe(true);
  });

  it.each(['Body', 'Hair', 'Skin', 'Mouth', 'Nose', 'Lip', 'Cloth', ''])(
    'マテリアル名 %o は対象外で false (Mouth は語に含まれない)',
    (matName) => {
      expect(isFaceMesh(makeMesh('BodyMesh', matName))).toBe(false);
    },
  );

  it('正規表現も大文字小文字を区別する: face / eye / brow / FACE / EYE / BROW は false', () => {
    for (const matName of ['face', 'eye', 'brow', 'FACE', 'EYE', 'BROW', 'eyeWhite']) {
      expect(isFaceMesh(makeMesh('BodyMesh', matName)), matName).toBe(false);
    }
  });

  it('マテリアル配列では1つでも当たれば true、全部外れれば false', () => {
    expect(isFaceMesh(makeMesh('BodyMesh', ['Body', 'EyeIris']))).toBe(true);
    expect(isFaceMesh(makeMesh('BodyMesh', ['Body', 'Hair']))).toBe(false);
  });

  it('マテリアル配列が空なら false (メッシュ名も対象外の場合)', () => {
    expect(isFaceMesh(makeMesh('BodyMesh', []))).toBe(false);
  });

  it('マテリアル名が未設定 (undefined) でも例外なく false', () => {
    const mesh = makeMesh('BodyMesh', 'Body');
    (mesh.material as THREE.Material).name = undefined as unknown as string;
    expect(isFaceMesh(mesh)).toBe(false);
  });
});

/** alphaTest / transparent を指定したマテリアルを作る */
function makeMaterial(opts: { alphaTest?: number; transparent?: boolean }): THREE.Material {
  const m = new THREE.MeshStandardMaterial();
  if (opts.alphaTest !== undefined) m.alphaTest = opts.alphaTest;
  if (opts.transparent !== undefined) m.transparent = opts.transparent;
  return m;
}

describe('silhouetteCutoff: alphaTest の優先とフォールバック', () => {
  it('alphaTest が真値ならそれをそのまま返す (不透明でも透明でも)', () => {
    expect(silhouetteCutoff(makeMaterial({ alphaTest: 0.25 }))).toBe(0.25);
    expect(silhouetteCutoff(makeMaterial({ alphaTest: 0.25, transparent: true }))).toBe(0.25);
    expect(silhouetteCutoff(makeMaterial({ alphaTest: 1 }))).toBe(1);
    expect(silhouetteCutoff(makeMaterial({ alphaTest: 0.01 }))).toBe(0.01);
  });

  it('alphaTest = 0 (境界: falsy) では transparent=true なら 0.5 に落ちる', () => {
    expect(silhouetteCutoff(makeMaterial({ alphaTest: 0, transparent: true }))).toBe(0.5);
  });

  it('alphaTest = 0 かつ transparent=false なら 0', () => {
    expect(silhouetteCutoff(makeMaterial({ alphaTest: 0, transparent: false }))).toBe(0);
  });

  it('既定マテリアル (alphaTest=0 / transparent=false) は 0、transparent のみ true なら 0.5', () => {
    expect(silhouetteCutoff(new THREE.MeshStandardMaterial())).toBe(0);
    expect(silhouetteCutoff(makeMaterial({ transparent: true }))).toBe(0.5);
  });

  it('alphaTest / transparent を持たない素のオブジェクトでも例外なく判定できる', () => {
    expect(silhouetteCutoff({} as THREE.Material)).toBe(0);
    expect(silhouetteCutoff({ transparent: true } as unknown as THREE.Material)).toBe(0.5);
    expect(silhouetteCutoff({ alphaTest: 0.3 } as unknown as THREE.Material)).toBe(0.3);
  });
});
