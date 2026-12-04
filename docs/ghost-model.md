# 標準キャラ用モデルについて (出典・ライセンス)

アプリの標準キャラ (本人の手だけ不透明・それ以外は単色の青シルエット) には、持ち込みモデル
`public/models/avatar-sample-a.vrm` を使っている。

## モデル情報

- モデル名: **AvatarSample_A**
- 作者: **VRoid Project** (pixiv Inc.)
- 入手元: https://github.com/tegnike/aituber-kit/raw/main/public/vrm/AvatarSample_A.vrm
  (VRoid Hub の公式サンプルモデルのミラー。オリジナル配布元は VRoid Hub の VRoid Project 公式サンプル)
- 形式: VRM 0.x / 24,890 三角形

## ライセンス

モデル本体のメタデータ (`extensions.VRM.meta`) が示す利用条件
(**VRM Public License 1.0**、`otherPermissionUrl`):

https://hub.vroid.com/license?allowed_to_use_user=everyone&characterization_allowed_user=everyone&corporate_commercial_use=allow&credit=unnecessary&modification=allow&personal_commercial_use=profit&redistribution=allow&sexual_expression=allow&version=1&violent_expression=allow

要点:

- 利用者: everyone(誰でも)
- **改変: allow**
- **再配布: allow**
- 商用利用: 個人 (profit)・法人とも allow
- クレジット表記: unnecessary(不要)

## このリポジトリでの改変内容

- テクスチャ軽量化: 2048×2048 のテクスチャ4枚を 1024×1024 に縮小
  (ファイルサイズ 15.1MB → 9.1MB)。ジオメトリとメタデータは変更していない。
- 表示上の加工はすべて実行時コード側 (`src/preview/character.ts`):
  手・指ボーンへ支配的にスキニングされた三角形だけを不透明トゥーンに分離し、
  それ以外を単色の青シルエットにする。シルエットは深度プリパス + EqualDepth の
  2パスで描き、一番外側の表面だけが見える (内部パーツは透けない)。
  手の動きはモデル本人の指ボーンを
  アプリの retarget で駆動する (VRM 0.x のため、1.0 規約の出力を共役変換して適用)。
  モデルファイル自体の造形は変更していない。

## 検証記録

- 2026-12-04: ダウンロードした実ファイルの GLB メタデータを読み、
  上記の許可条件 (redistribution=allow / modification=allow) を直接確認した。
- テスト (`tests/ghost-model.test.ts`) で検証しているのは、形式 (GLB / VRM 0.x)・
  メタデータ・ライセンス条件・ファイルサイズまでである。
  上記「改変内容」のテクスチャ 2048→1024 縮小は、テスト検証の範囲外であり、
  改変作業の記録として記載している (テストで縮小の実施までは確認していない)。
