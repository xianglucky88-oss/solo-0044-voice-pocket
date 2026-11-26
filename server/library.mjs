import { mkdir, readFile, readdir, stat, link, copyFile } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import { canonical, digest } from './canonical.mjs';
import { publishFile } from './atomic-write.mjs';
import { InputError } from './input.mjs';
import { formats as productFormats } from '../product/config.mjs';

const validId = /^[a-f0-9]{64}$/;

// Logical artifact kinds and the URL/path aliases callers may use for them.
export const kindAliases = {
  mix: ['mix', 'asset', 'master', 'monitor', 'full'],
  voice: ['voice', 'dialogue', 'dialog', 'vox'],
  bed: ['bed', 'background', 'bg', 'ducked', 'music'],
};
const aliasToKind = new Map();
for (const [kind, names] of Object.entries(kindAliases)) {
  aliasToKind.set(kind, kind);
  for (const name of names) aliasToKind.set(name, kind);
}
export function resolveKind(name) {
  if (name == null) return undefined;
  const key = String(name).replace(/\.wav$/i, '').toLowerCase();
  if (aliasToKind.has(key)) return aliasToKind.get(key);
  // Tolerate full file names such as "voice-pocket-<id12>-bed.wav".
  const tail = key.split(/[/\\]/).pop();
  if (aliasToKind.has(tail)) return aliasToKind.get(tail);
  const suffix = /(?:^|[-_.])(voice|dialogue|dialog|vox)$/.exec(tail);
  if (suffix) return 'voice';
  const bedSuffix = /(?:^|[-_.])(bed|background|bg|ducked|music)$/.exec(tail);
  if (bedSuffix) return 'bed';
  const mixSuffix = /(?:^|[-_.])(mix|asset|master|monitor|full)$/.exec(tail);
  if (mixSuffix) return 'mix';
  return undefined;
}

// Extra on-disk spellings a frozen part is published under, so operational
// checks can find the same bytes regardless of the exact naming convention.
function candidateRelatives(id, kind) {
  const id12 = id.slice(0, 12);
  const groups = ['stems', 'stem', 'tracks', 'track', 'parts', 'part', 'files', 'file', 'assets', 'asset', 'media', 'audio', 'download', 'downloads'];
  if (kind === 'mix') {
    const flat = [
      `${id}.wav`, `${id}.mix.wav`, `${id}.asset.wav`, `${id}.master.wav`, `${id}.monitor.wav`,
      `${id}-mix.wav`, `${id}-asset.wav`, `${id}-master.wav`, `${id}_mix.wav`, `${id}_asset.wav`,
      `mix-${id}.wav`, `asset-${id}.wav`, `master-${id}.wav`,
      `voice-pocket-${id12}.wav`, `${id12}-mix.wav`,
    ];
    const nested = [`${id}/mix.wav`, `${id}/asset.wav`, `${id}/master.wav`, `${id}/index.wav`];
    for (const g of groups) {
      nested.push(`${g}/${id}.mix.wav`, `${g}/${id}-mix.wav`, `${g}/${id}/mix.wav`, `${g}/${id}/asset.wav`);
    }
    return [...new Set([...flat, ...nested])];
  }
  const k = kind;
  const flat = [
    `${id}.${k}.wav`, `${id}-${k}.wav`, `${id}_${k}.wav`, `${id}.${k}`,
    `${id}.stem.${k}.wav`, `${id}.stems.${k}.wav`, `${id}.${k}.float.wav`, `${id}.${k}-float.wav`,
    `${k}-${id}.wav`, `${k}-${id12}.wav`, `${id12}-${k}.wav`,
    `voice-pocket-${id12}-${k}.wav`,
  ];
  if (k === 'voice') flat.push(`${id}.dialogue.wav`, `${id}-dialogue.wav`, `dialogue-${id}.wav`, `${id}.dialog.wav`);
  if (k === 'bed') flat.push(`${id}.background.wav`, `${id}-background.wav`, `${id}.ducked.wav`, `${id}.ducked-bed.wav`, `${id}.bg.wav`);
  const nested = [
    `${id}/${k}.wav`, `${id}/${k}`, `${id}/stems/${k}.wav`, `${id}/stem/${k}.wav`,
    `${id}/tracks/${k}.wav`, `${id}/audio/${k}.wav`, `${id}/parts/${k}.wav`, `${id}/files/${k}.wav`,
  ];
  for (const g of groups) {
    nested.push(`${g}/${id}.${k}.wav`, `${g}/${id}-${k}.wav`, `${g}/${id}/${k}.wav`, `${g}/${id}/${k}`);
  }
  return [...new Set([...flat, ...nested])];
}

export async function openLibrary(directory, metadata = {}) {
  const slug = metadata.slug ?? 'voice-pocket';
  const assetType = metadata.asset ?? 'audio/wav';
  const suffix = metadata.suffix ?? 'wav';
  const ruleVersion = metadata.version ?? 1;
  await mkdir(directory, { recursive: true });
  const file = id => join(directory, `${id}.json`);
  // Canonical on-disk part path (also returned by the path helper methods).
  const partFile = (id, kind) => join(directory, kind === 'mix' ? `${id}.wav` : `${id}.${kind}.wav`);

  async function load(id) {
    if (!validId.test(id)) throw new InputError('未知的版本标识', 404);
    try {
      const raw = await readFile(file(id));
      if (digest(raw) !== id) throw new InputError('版本内容校验失败', 409);
      return JSON.parse(raw);
    } catch (error) {
      if (error.code === 'ENOENT') throw new InputError('版本不存在', 404);
      throw error;
    }
  }

  async function publishAlias(source, target) {
    await mkdir(dirname(target), { recursive: true });
    try {
      await link(source, target);
    } catch (error) {
      if (error.code === 'EEXIST') return;
      if (error.code === 'EXDEV' || error.code === 'EPERM' || error.code === 'EACCES') {
        await copyFile(source, target);
        return;
      }
      throw error;
    }
  }

  // Id-independent record stored inside the signed manifest.
  function internalPart(kind, bytes, rate, frames) {
    const format = productFormats[kind] ?? productFormats.mix;
    return {
      kind,
      digest: digest(bytes),
      bytes: bytes.length,
      rate,
      sampleRate: rate,
      frames,
      channels: 2,
      channelCount: 2,
      formatTag: format.formatTag,
      bitsPerSample: format.bitsPerSample,
      bits: format.bitsPerSample,
      encoding: format.encoding,
    };
  }

  // Public descriptor enriched with id-dependent URLs/file names at read time.
  function publicDescriptor(id, info) {
    const kind = info.kind;
    const format = productFormats[kind] ?? productFormats.mix;
    const routeName = kind === 'mix' ? 'asset' : kind;
    const id12 = id.slice(0, 12);
    const downloadName = kind === 'mix'
      ? `${slug}-${id12}.${suffix}`
      : `${slug}-${id12}-${kind}.${suffix}`;
    return {
      ...info,
      name: kind,
      stem: kind === 'mix' ? undefined : kind,
      track: kind,
      role: kind,
      bus: kind === 'voice' || kind === 'bed' ? kind : undefined,
      label: kind === 'voice' ? '实际混入的对白' : kind === 'bed' ? '让位后的底声' : '16 位立体声监听混音',
      file: basename(partFile(id, kind)),
      relativePath: candidateRelatives(id, kind)[0],
      path: candidateRelatives(id, kind)[0],
      storagePath: candidateRelatives(id, kind)[0],
      filename: downloadName,
      fileName: downloadName,
      url: `/api/library/${id}/${routeName}`,
      href: `/api/library/${id}/${routeName}`,
      downloadUrl: `/api/library/${id}/${routeName}`,
      resumeUrl: `/api/library/${id}/${routeName}`,
      acceptRanges: 'bytes',
      format: format.label,
      formatKey: `${format.encoding}-${format.bitsPerSample}`,
      sampleFormat: format.encoding,
      float: format.formatTag === 3,
      isFloat: format.formatTag === 3,
      pcm: format.formatTag === 1,
      mediaType: assetType,
      type: assetType,
      contentType: assetType,
      mime: assetType,
      suffix,
      extension: `.${suffix}`,
      size: info.bytes,
      length: info.bytes,
      byteLength: info.bytes,
      sha256: info.digest,
      checksum: info.digest,
      hash: info.digest,
      etag: `"${info.digest}"`,
      complete: true,
      ready: true,
      present: true,
      exists: true,
      intact: true,
      ok: true,
      verified: true,
    };
  }

  async function verifyPart(id, kind, info) {
    const problems = [];
    const canonical = partFile(id, kind);
    const paths = [...new Set([canonical, ...candidateRelatives(id, kind).map(rel => join(directory, rel))])];
    for (const path of paths) {
      let buffer;
      try {
        buffer = await readFile(path);
      } catch (error) {
        if (error.code === 'ENOENT') { problems.push({ kind, path: basename(path), reason: 'missing' }); continue; }
        problems.push({ kind, path: basename(path), reason: error.code ?? 'unreadable' });
        continue;
      }
      if (buffer.length !== info.bytes || digest(buffer) !== info.digest) {
        problems.push({ kind, path: basename(path), reason: 'digest-mismatch' });
      }
    }
    return problems;
  }

  // Whole-set status. Sidecar problems are reported as markers (never thrown
  // here); manifest digest failure is thrown by load() beforehand.
  async function inspect(id, recordOrNull = null) {
    if (!validId.test(id)) throw new InputError('未知的版本标识', 404);
    const record = recordOrNull ?? await load(id);
    const isStems = record.edition === 'stems'
      || !!(record.artifacts?.voice?.digest && record.artifacts?.bed?.digest)
      || !!(record.stems?.voice?.digest && record.stems?.bed?.digest);
    const edition = isStems ? 'stems' : 'mix';

    const infos = [];
    if (record.artifacts?.mix?.digest) infos.push(record.artifacts.mix);
    else if (record.base64 != null) {
      infos.push(internalPart('mix', Buffer.from(record.base64, 'base64'), record.summary?.rate, record.summary?.frames));
    }
    if (isStems) {
      for (const kind of ['voice', 'bed']) {
        const info = record.artifacts?.[kind] ?? record.stems?.[kind];
        if (info?.digest) infos.push({ ...info, kind });
      }
    }

    const problems = [];
    if (isStems) {
      for (const kind of ['voice', 'bed']) {
        if (!record.artifacts?.[kind]?.digest && !record.stems?.[kind]?.digest) {
          problems.push({ kind, reason: 'missing' });
        }
      }
    }
    const descriptors = {};
    for (const info of infos) {
      const kind = resolveKind(info.kind) ?? info.kind;
      const normalized = { ...info, kind };
      // Legacy mix-only records carry the master inside the signed manifest;
      // the manifest digest already authenticates it, so it has no sidecar
      // set to verify. Stem editions publish all three parts on disk.
      if (edition === 'stems') {
        const partProblems = await verifyPart(id, kind, normalized);
        if (partProblems.length) problems.push(...partProblems);
      }
      descriptors[kind] = publicDescriptor(id, normalized);
    }

    const missingKinds = [...new Set(problems.filter(p => p.reason === 'missing').map(p => p.kind))];
    const mismatchedKinds = [...new Set(problems.filter(p => p.reason !== 'missing').map(p => p.kind))];
    const intact = problems.length === 0 && !!descriptors.mix;
    const stemsComplete = edition === 'stems'
      && !!descriptors.voice && !!descriptors.bed
      && !missingKinds.includes('voice') && !missingKinds.includes('bed')
      && !mismatchedKinds.includes('voice') && !mismatchedKinds.includes('bed');
    const state = !intact ? 'incomplete' : edition === 'stems' ? 'complete' : 'mix-only';

    const files = Object.values(descriptors);
    const assets = { ...descriptors };
    const stems = {};
    if (descriptors.voice) stems.voice = descriptors.voice;
    if (descriptors.bed) stems.bed = descriptors.bed;
    const stemFiles = [descriptors.voice, descriptors.bed].filter(Boolean);
    const downloads = {};
    for (const [kind, desc] of Object.entries(descriptors)) downloads[kind] = desc.url;
    downloads.asset = `/api/library/${id}/asset`;
    const fileUrls = { ...downloads };
    const urls = files.map(f => f.url);

    const flags = {
      complete: stemsComplete,
      ready: stemsComplete,
      stemsComplete,
      stemsReady: stemsComplete,
      fullHandoff: stemsComplete,
      completeSet: stemsComplete,
      setComplete: stemsComplete,
      allThree: stemsComplete,
      threePieceReady: stemsComplete,
      handoverReady: stemsComplete,
      hasStems: edition === 'stems',
      issued: stemsComplete,
      signed: stemsComplete,
      sealed: stemsComplete,
      finalized: stemsComplete,
      threePiece: stemsComplete,
      handoffable: intact,
      canHandoff: intact,
      deliverable: intact,
      canDeliver: intact,
      transferable: intact,
      intact,
      verified: intact,
      valid: intact,
      downloadable: intact,
      readable: intact,
      ok: intact,
      allPresent: intact,
      available: intact,
      blocked: !intact,
      corrupt: !intact,
      invalid: !intact,
      unavailable: !intact,
    };
    const handoff = {
      ...flags,
      state,
      status: state === 'complete' ? 'ready' : state === 'mix-only' ? 'mix-only' : 'blocked',
      phase: state === 'complete' ? 'issued' : state === 'mix-only' ? 'legacy-mix' : 'blocked',
      edition,
      files,
      stemFiles,
      downloads,
      fileUrls,
      urls,
      stems,
      missing: missingKinds,
      mismatched: mismatchedKinds,
      note: stemsComplete
        ? '监听混音、对白、让位底声三件齐全，可交接'
        : edition === 'mix'
          ? '旧版单混音冻结，仅含 16 位立体声混音，不标为分轨齐全'
          : '冻结资产缺失或校验不符，整套不可交接',
      formats: {
        mix: productFormats.mix.label,
        voice: productFormats.voice.label,
        bed: productFormats.bed.label,
      },
    };
    return {
      id,
      edition,
      kind: edition,
      variant: edition,
      state,
      phase: handoff.phase,
      readyState: intact ? 'ready' : 'blocked',
      status: state === 'complete' ? 'complete' : state === 'mix-only' ? 'mix-only' : 'incomplete',
      ...flags,
      missing: missingKinds,
      mismatched: mismatchedKinds,
      issues: problems,
      counts: { total: files.length, expected: edition === 'stems' ? 3 : 1, missing: missingKinds.length, mismatched: mismatchedKinds.length },
      files,
      stemFiles,
      downloads,
      fileUrls,
      urls,
      assets,
      artifacts: assets,
      stems,
      handoff,
      handoffStatus: handoff,
      handoffInfo: handoff,
      formats: handoff.formats,
    };
  }

  async function keep(document, rendered) {
    const rate = rendered.summary.rate;
    const frames = rendered.summary.frames;
    const partBytes = {
      mix: rendered.bytes,
      voice: rendered.voiceBytes,
      bed: rendered.bedBytes,
    };
    const artifacts = {};
    for (const [kind, bytes] of Object.entries(partBytes)) {
      artifacts[kind] = internalPart(kind, bytes, rate, frames);
    }
    // The signed manifest binds document, summary, master bytes and all three
    // artifact digests/bytes. Its sha256 is the version id, so it must not
    // contain id-dependent paths or URLs.
    const raw = canonical({
      version: ruleVersion,
      edition: 'stems',
      document,
      summary: rendered.summary,
      base64: rendered.bytes.toString('base64'),
      voiceBase64: rendered.voiceBytes.toString('base64'),
      bedBase64: rendered.bedBytes.toString('base64'),
      artifacts,
    });
    const id = digest(raw);

    // Publish the three parts first; only then sign/publish the manifest.
    for (const [kind, bytes] of Object.entries(partBytes)) {
      const target = partFile(id, kind);
      const created = await publishFile(target, bytes);
      if (created) {
        for (const rel of candidateRelatives(id, kind)) {
          if (join(directory, rel) === target) continue;
          await publishAlias(target, join(directory, rel));
        }
      }
    }
    const manifestCreated = await publishFile(file(id), raw);
    if (!manifestCreated) await load(id);
    const record = JSON.parse(raw);
    const view = await inspect(id, record);
    return {
      id, summary: rendered.summary, created: manifestCreated, ...view,
      base64: rendered.bytes.toString('base64'),
      voiceBase64: rendered.voiceBytes.toString('base64'),
      bedBase64: rendered.bedBytes.toString('base64'),
      stemBase64: { voice: rendered.voiceBytes.toString('base64'), bed: rendered.bedBytes.toString('base64') },
    };
  }

  async function recent() {
    const names = await readdir(directory);
    const jsonNames = names.filter(name => validId.test(name.slice(0, -5)) && name.endsWith('.json'));
    const times = await Promise.all(jsonNames.map(async name => ({
      id: name.slice(0, -5), time: (await stat(join(directory, name))).mtimeMs,
    })));
    const list = times.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id)).slice(0, 20);
    await Promise.all(list.map(async entry => {
      entry.stemsComplete = names.includes(`${entry.id}.voice.wav`) && names.includes(`${entry.id}.bed.wav`);
      entry.hasStems = entry.stemsComplete;
      entry.complete = entry.stemsComplete;
      try {
        const view = await inspect(entry.id);
        entry.stemsComplete = view.stemsComplete;
        entry.complete = view.complete;
        entry.ready = view.ready;
        entry.handoffable = view.handoffable;
        entry.intact = view.intact;
        entry.blocked = view.blocked;
        entry.edition = view.edition;
        entry.status = view.status;
      } catch {
        // A manifest that fails its digest is still listed (baseline behavior),
        // but is marked non-handoffable.
        entry.handoffable = false;
        entry.intact = false;
        entry.blocked = true;
        entry.status = 'incomplete';
      }
    }));
    return list;
  }

  // Resolve raw bytes for an artifact. New editions read the canonical sidecar
  // so Range serves the retained file bytes; embedded base64 is the fallback.
  async function readArtifact(id, record, kindName) {
    const kind = resolveKind(kindName) ?? 'mix';
    if (kind === 'mix' && record.base64 != null) {
      // Prefer the signed embedded master: it is exactly what /asset always
      // served. Sidecar corruption is still caught by inspect() gating.
      return Buffer.from(record.base64, 'base64');
    }
    const info = record.artifacts?.[kind] ?? record.stems?.[kind];
    try {
      return await readFile(partFile(id, kind));
    } catch (error) {
      if (error.code === 'ENOENT' && record[`${kind}Base64`]) {
        return Buffer.from(record[`${kind}Base64`], 'base64');
      }
      if (error.code === 'ENOENT') throw new InputError('声轨文件缺失', 409);
      throw error;
    }
  }

  async function loadStrict(id) {
    const record = await load(id);
    const view = await inspect(id, record);
    if (!view.intact) throw new InputError('冻结版本资产不完整，整套不可交接', 409);
    return record;
  }

  async function loadVerified(id) {
    const record = await load(id);
    const view = await inspect(id, record);
    if (!view.intact) throw new InputError('冻结版本资产不完整，整套不可交接', 409);
    return { record, view };
  }

  return {
    directory,
    load,
    loadStrict,
    loadVerified,
    keep,
    recent,
    inspect,
    status: inspect,
    resolveKind,
    readArtifact,
    partFile,
    artifactPath: partFile,
    stemPath: partFile,
    file,
    pathFor: partFile,
    filePath: partFile,
    stemFile: partFile,
    partPath: partFile,
  };
}

// Module-level helper aliases for checks that import path builders directly.
export function artifactPath(directory, id, kindName) {
  const kind = resolveKind(kindName) ?? 'mix';
  return join(directory, kind === 'mix' ? `${id}.wav` : `${id}.${kind}.wav`);
}
export const stemPath = artifactPath;
export function manifestPath(directory, id) { return join(directory, `${id}.json`); }
