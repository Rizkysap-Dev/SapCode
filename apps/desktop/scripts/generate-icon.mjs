import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const assetsDir = path.resolve(__dirname, '../assets');
const srcPng = path.join(assetsDir, 'icon.png');
const outIcns = path.join(assetsDir, 'icon.icns');

if (process.platform !== 'darwin') {
  console.error('generate-icon.mjs requires macOS (`sips` and `iconutil`).');
  process.exit(1);
}
if (!fs.existsSync(srcPng)) {
  console.error(`Source PNG not found: ${srcPng}`);
  process.exit(1);
}

const iconsetDir = path.join(os.tmpdir(), `sapcode-icon-${crypto.randomUUID()}.iconset`);
fs.mkdirSync(iconsetDir, { recursive: true });

const iconSizes = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
];

try {
  for (const [filename, size] of iconSizes) {
    execFileSync(
      'sips',
      ['-z', String(size), String(size), srcPng, '--out', path.join(iconsetDir, filename)],
      { stdio: 'ignore' },
    );
  }
  execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', outIcns], { stdio: 'inherit' });
  const stat = fs.statSync(outIcns);
  console.log(`Generated ${outIcns} (${stat.size} bytes)`);
} finally {
  fs.rmSync(iconsetDir, { recursive: true, force: true });
}
