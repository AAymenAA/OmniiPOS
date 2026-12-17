#!/usr/bin/env node
/**
 * Compiles OmniPOS backend (`server.ts`) into a V8 bytecode snapshot (`server.jsc`)
 * with a minimal integrity-checked CommonJS loader (`server.cjs`).
 * Zero readable TypeScript/JavaScript backend source is left behind.
 *
 * Usage:
 *   node scripts/build-bytecode.mjs
 *   ELECTRON_RUN_AS_NODE=1 electron scripts/build-bytecode.mjs
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const ENTRY_FILE = path.join(PROJECT_ROOT, 'server.ts');
const TMP_DIR = path.join(PROJECT_ROOT, 'dist-server');
const BUNDLE_FILE = path.join(TMP_DIR, 'server.bundle.cjs');
const OUT_JSC = path.join(PROJECT_ROOT, 'server.jsc');
const OUT_CJS = path.join(PROJECT_ROOT, 'server.cjs');

async function buildBytecode() {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });

  try {
    await esbuild.build({
      entryPoints: [ENTRY_FILE],
      bundle: true,
      minify: true,
      platform: 'node',
      target: 'node22',
      format: 'cjs',
      external: ['vite', 'pg-native'],
      define: {
        'import.meta.url': '""',
      },
      outfile: BUNDLE_FILE,
      logLevel: 'silent',
    });

    const bundledCode = fs.readFileSync(BUNDLE_FILE, 'utf8');
    const wrappedSource = Module.wrap(bundledCode);
    const wrappedLength = wrappedSource.length;

    // Force eager compilation of every function body so V8 bytecode requires no JS fallback source
    v8.setFlagsFromString('--no-lazy');
    v8.setFlagsFromString('--no-flush-bytecode');

    const compilerScript = new vm.Script(wrappedSource, {
      filename: 'server.jsc',
      produceCachedData: true,
    });
    const bytecodeBuffer = compilerScript.createCachedData();

    if (!Buffer.isBuffer(bytecodeBuffer) || bytecodeBuffer.length === 0) {
      throw new Error('V8 failed to produce non-empty cached bytecode data');
    }

    // Immediate self-verification using only blank dummy source of matching length
    const verifyScript = new vm.Script(' '.repeat(wrappedLength), {
      filename: 'server.jsc',
      cachedData: bytecodeBuffer,
    });
    if (verifyScript.cachedDataRejected) {
      throw new Error('Generated V8 bytecode was rejected during build self-verification');
    }
    const verifyFn = verifyScript.runInThisContext();
    if (typeof verifyFn !== 'function') {
      throw new Error('Compiled V8 bytecode wrapper did not evaluate to a module function');
    }

    const jscSha256 = crypto.createHash('sha256').update(bytecodeBuffer).digest('hex');
    fs.writeFileSync(OUT_JSC, bytecodeBuffer);

    const loaderSource = `'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const v8 = require('node:v8');
const vm = require('node:vm');

v8.setFlagsFromString('--no-lazy');
v8.setFlagsFromString('--no-flush-bytecode');

const EXPECTED_SHA256 = '${jscSha256}';
const WRAPPED_LENGTH = ${wrappedLength};
const jscPath = path.join(__dirname, 'server.jsc');

if (!fs.existsSync(jscPath)) {
  console.error('[OmniPOS] Missing compiled backend bytecode file: server.jsc');
  process.exit(1);
}

const cachedData = fs.readFileSync(jscPath);
const actualSha256 = crypto.createHash('sha256').update(cachedData).digest('hex');
if (actualSha256 !== EXPECTED_SHA256) {
  console.error('[OmniPOS] Integrity verification failed for server.jsc');
  process.exit(1);
}

const dummySource = ' '.repeat(WRAPPED_LENGTH);
const script = new vm.Script(dummySource, {
  filename: jscPath,
  cachedData,
});

if (script.cachedDataRejected) {
  console.error('[OmniPOS] V8 bytecode rejected (runtime V8 mismatch or corrupted server.jsc)');
  process.exit(1);
}

const compiledWrapper = script.runInThisContext();
compiledWrapper.call(exports, exports, require, module, __filename, __dirname);
`;

    fs.writeFileSync(OUT_CJS, loaderSource, 'utf8');

    console.log(
      `[build-bytecode] Compiled server.ts -> server.jsc (${(bytecodeBuffer.length / 1024).toFixed(1)} KB bytecode, V8 ${process.versions.v8}, sha256=${jscSha256.slice(0, 12)}...)`
    );
  } finally {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

buildBytecode().catch((err) => {
  console.error('[build-bytecode] Failed:', err);
  process.exit(1);
});
