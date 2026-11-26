#!/usr/bin/env node
// Command line seam for marker-driven conform / handoff.
//
//   node tools/conform.mjs source.wav --ids 23,17,23 --rate 24000 --out handoff.wav
//   node tools/conform.mjs --job job.json
//
// Without --out the marked WAV is written to stdout and the JSON report to
// stderr.  Failures exit 1 with a Chinese reason and never write an output.

import { readFileSync, writeFileSync } from 'node:fs';
import { conformMarkedWav, listMarkers } from '../product/conform.mjs';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function loadJob(args) {
  if (args.job) {
    const path = args.job === '-' ? 0 : args.job;
    const text = args.job === '-' ? readFileSync(0, 'utf8') : readFileSync(path, 'utf8');
    return JSON.parse(text);
  }
  const inputPath = args._[0] ?? args.input;
  if (!inputPath) {
    throw new Error('用法: node tools/conform.mjs <source.wav> --ids 17,23 [--rate 24000] [--out out.wav]');
  }
  const ids = String(args.ids ?? args.sequence ?? '')
    .split(/[\s,>+]+/).filter(Boolean).map(value => (/^\d+$/.test(value) ? Number(value) : value));
  return {
    wav: readFileSync(inputPath),
    sequence: ids,
    rate: args.rate ? Number(args.rate) : undefined,
    timeMapping: args.mapping,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.markers || args.list) {
    const inputPath = args._[0] ?? args.input;
    if (!inputPath) throw new Error('--markers 需要一个 WAV 路径');
    const info = listMarkers(readFileSync(inputPath));
    process.stdout.write(`${JSON.stringify(info, null, 2)}\n`);
    return;
  }

  const job = loadJob(args);
  if (job.wav && typeof job.wav === 'string' && !/^[A-Za-z0-9+/=]+$/.test(job.wav.slice(0, 64))) {
    // A file path supplied inside a JSON job.
    job.wav = readFileSync(job.wav);
  }
  const result = conformMarkedWav(job.wav, job.sequence ?? job.ids, {
    rate: job.rate ?? job.targetRate,
    timeMapping: job.timeMapping,
  });

  const report = { ok: true, ...result.summary };
  if (args.out) {
    writeFileSync(args.out, result.bytes);
    if (args.report) writeFileSync(args.report, `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(result.bytes);
    process.stderr.write(`${JSON.stringify(report, null, 2)}\n`);
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error.code ? `[${error.code}] ` : ''}${error.message}\n`);
  process.exit(1);
}
