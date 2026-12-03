// check-zip.mjs — ZIP の目次（セントラルディレクトリ）のつじつまを確かめる CLI
// 使い方: node check-zip.mjs <file.zip> [...]
// 終了コード: 0 = 問題なし, 1 = 疑わしい / 読めない
// 検査内容（fflate CVE-2026-142183 型の「目次に嘘の件数」対策）:
//   1. 目次の位置と大きさがファイル内に収まる
//   2. 目次に書かれた件数と、実際に並んでいる目次レコードの数が一致する
//   3. 件数が目次の大きさからあり得る上限（1件あたり最小46バイト）を超えていない
import { readFileSync } from 'node:fs';

function findEocd(buf) {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function check(path) {
  const problems = [];
  let buf;
  try { buf = readFileSync(path); } catch (e) { return { path, ok: false, problems: [`読めない: ${e.message}`] }; }
  const eocd = findEocd(buf);
  if (eocd < 0) return { path, ok: false, problems: ['EOCD（目次の末尾記録）が見つからない。ZIPではない可能性'] };

  let entries = buf.readUInt16LE(eocd + 10);
  let cdSize = buf.readUInt32LE(eocd + 12);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  let zip64 = false;

  if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    zip64 = true;
    // ZIP64 EOCD locator は EOCD の直前（20バイト）
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== 0x07064b50) {
      problems.push('ZIP64 なのに locator が無い、または壊れている');
      return { path, ok: false, problems, zip64 };
    }
    const z64off = Number(buf.readBigUInt64LE(loc + 8));
    if (z64off + 56 > buf.length || buf.readUInt32LE(z64off) !== 0x06064b50) {
      problems.push('ZIP64 EOCD が見つからない、または位置が不正');
      return { path, ok: false, problems, zip64 };
    }
    entries = Number(buf.readBigUInt64LE(z64off + 32));
    cdSize = Number(buf.readBigUInt64LE(z64off + 40));
    cdOffset = Number(buf.readBigUInt64LE(z64off + 48));
  }

  // 1. 目次がファイル内に収まる
  if (cdOffset + cdSize > buf.length) {
    problems.push(`目次がファイルをはみ出す（offset ${cdOffset} + size ${cdSize} > ファイル ${buf.length}）`);
  }
  // 3. 件数の上限（先に効くチェック）
  const maxPossible = Math.floor(cdSize / 46);
  if (entries > maxPossible) {
    problems.push(`件数の嘘の疑い: 目次は ${entries} 件と主張するが、目次領域 ${cdSize} バイトには最大 ${maxPossible} 件しか入らない`);
  }
  // 2. 目次レコードを実際に歩いて数える
  if (problems.length === 0) {
    let pos = cdOffset, count = 0;
    const end = cdOffset + cdSize;
    while (pos < end) {
      if (pos + 46 > end || buf.readUInt32LE(pos) !== 0x02014b50) {
        problems.push(`目次レコードが途中で壊れている（位置 ${pos}）`);
        break;
      }
      const n = buf.readUInt16LE(pos + 28), m = buf.readUInt16LE(pos + 30), k = buf.readUInt16LE(pos + 32);
      pos += 46 + n + m + k;
      count++;
    }
    if (problems.length === 0) {
      if (pos !== end) problems.push(`目次の歩行が末尾と一致しない（${pos} != ${end}）`);
      if (count !== entries) problems.push(`件数不一致: 目次は ${entries} 件と主張するが、実レコードは ${count} 件`);
    }
  }
  return { path, ok: problems.length === 0, problems, entries, zip64, size: buf.length };
}

const files = process.argv.slice(2);
if (files.length === 0) { console.error('使い方: node check-zip.mjs <file.zip> [...]'); process.exit(2); }
let allOk = true;
for (const f of files) {
  const r = check(f);
  if (r.ok) console.log(`OK   ${f}（${r.size} バイト、${r.entries} 件${r.zip64 ? '、ZIP64' : ''}）`);
  else { allOk = false; console.log(`NG   ${f}`); for (const p of r.problems) console.log(`     - ${p}`); }
}
process.exit(allOk ? 0 : 1);
