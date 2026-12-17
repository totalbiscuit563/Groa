import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const desktopDir = path.join(rootDir, 'desktop');

/**
 * Convert `assets/icon-main.jpg` into a crisp multi-size Windows .ico
 * (48x48, 32x32, 16x16 32-bit ARGB BMP-inside-ICO) via System.Drawing.
 */
function buildIconFromImage(srcImagePath, icoOutPath) {
  const sizes = [48, 32, 16];
  const psScript = `
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Bitmap]::FromFile('${srcImagePath.replace(/'/g, "''")}')
$sizes = @(${sizes.join(',')})
$entries = @()
foreach ($s in $sizes) {
  $bmp = New-Object System.Drawing.Bitmap($s, $s, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.Clear([System.Drawing.Color]::FromArgb(255, 224, 220, 198))
  $scale = [Math]::Min($s / $src.Width, $s / $src.Height)
  $dw = [int][Math]::Round($src.Width * $scale)
  $dh = [int][Math]::Round($src.Height * $scale)
  $dx = [int](($s - $dw) / 2)
  $dy = [int](($s - $dh) / 2)
  $g.DrawImage($src, $dx, $dy, $dw, $dh)
  $g.Dispose()
  $bytes = New-Object byte[] ($s * $s * 4)
  $idx = 0
  for ($y = $s - 1; $y -ge 0; $y--) {
    for ($x = 0; $x -lt $s; $x++) {
      $c = $bmp.GetPixel($x, $y)
      $bytes[$idx++] = $c.B
      $bytes[$idx++] = $c.G
      $bytes[$idx++] = $c.R
      $bytes[$idx++] = $c.A
    }
  }
  $bmp.Dispose()
  $entries += [Convert]::ToBase64String($bytes)
}
$src.Dispose()
$entries -join '|'
`;

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  const rawB64 = execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', encoded], {
    encoding: 'utf8',
  }).trim();

  const pixelBuffers = rawB64.split('|').map((b64) => Buffer.from(b64, 'base64'));
  const images = sizes.map((size, i) => {
    const pixelBuf = pixelBuffers[i];
    const andRowBytes = Math.ceil(size / 32) * 4;
    const andBytes = size * andRowBytes;
    const headerSize = 40;
    const buf = Buffer.alloc(headerSize + pixelBuf.length + andBytes);

    buf.writeUInt32LE(headerSize, 0);
    buf.writeInt32LE(size, 4);
    buf.writeInt32LE(size * 2, 8);
    buf.writeUInt16LE(1, 12);
    buf.writeUInt16LE(32, 14);
    buf.writeUInt32LE(0, 16);
    buf.writeUInt32LE(pixelBuf.length + andBytes, 20);
    pixelBuf.copy(buf, headerSize);
    return { size, data: buf };
  });

  const dirSize = 6 + images.length * 16;
  const totalSize = dirSize + images.reduce((s, img) => s + img.data.length, 0);
  const ico = Buffer.alloc(totalSize);

  ico.writeUInt16LE(0, 0);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(images.length, 4);

  let dataOffset = dirSize;
  images.forEach((img, i) => {
    const entryOff = 6 + i * 16;
    ico[entryOff + 0] = img.size;
    ico[entryOff + 1] = img.size;
    ico[entryOff + 2] = 0;
    ico[entryOff + 3] = 0;
    ico.writeUInt16LE(1, entryOff + 4);
    ico.writeUInt16LE(32, entryOff + 6);
    ico.writeUInt32LE(img.data.length, entryOff + 8);
    ico.writeUInt32LE(dataOffset, entryOff + 12);
    img.data.copy(ico, dataOffset);
    dataOffset += img.data.length;
  });

  return fs.writeFile(icoOutPath, ico);
}

async function collectFiles(dir, relBase = '') {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = relBase ? `${relBase}/${e.name}` : e.name;
    if (e.isDirectory()) {
      results.push(...(await collectFiles(full, rel)));
    } else if (e.isFile()) {
      results.push({ full, rel });
    }
  }
  return results;
}

function findCscExe() {
  const candidates = [
    'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
    'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
  ];
  for (const c of candidates) {
    try {
      execFileSync(c, ['-?'], { stdio: 'ignore' });
      return c;
    } catch {
      // csc -? exits 0 or non-zero; check existence with fs below
    }
  }
  return candidates[0];
}

async function main() {
  await fs.mkdir(distDir, { recursive: true });
  await fs.mkdir(desktopDir, { recursive: true });

  const icoPath = path.join(desktopDir, 'groa.ico');
  const mainIconSrc = path.join(rootDir, 'assets', 'icon-main.jpg');
  await buildIconFromImage(mainIconSrc, icoPath);

  const assetFiles = [
    { full: path.join(rootDir, 'index.html'), rel: 'index.html' },
    ...(await collectFiles(path.join(rootDir, 'styles'), 'styles')),
    ...(await collectFiles(path.join(rootDir, 'src'), 'src')),
    ...(await collectFiles(path.join(rootDir, 'assets'), 'assets')),
  ];

  const wvDir = path.join(desktopDir, 'webview2');
  const wvCore = path.join(wvDir, 'Microsoft.Web.WebView2.Core.dll');
  const wvWinForms = path.join(wvDir, 'Microsoft.Web.WebView2.WinForms.dll');
  const wvLoader = path.join(wvDir, 'WebView2Loader.dll');

  const binResourceArgs = [
    `/resource:${wvCore},__bin/Microsoft.Web.WebView2.Core.dll`,
    `/resource:${wvWinForms},__bin/Microsoft.Web.WebView2.WinForms.dll`,
    `/resource:${wvLoader},__bin/WebView2Loader.dll`,
  ];

  const resourceArgs = [
    ...binResourceArgs,
    ...assetFiles.map((a) => `/resource:${a.full},${a.rel}`),
  ];
  const outExe = path.join(distDir, 'Groa.exe');
  const csFile = path.join(desktopDir, 'GroaHost.cs');
  const csc = findCscExe();

  const args = [
    '/nologo',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    `/win32icon:${icoPath}`,
    `/out:${outExe}`,
    '/reference:System.dll',
    '/reference:System.Drawing.dll',
    '/reference:System.Web.Extensions.dll',
    '/reference:System.Windows.Forms.dll',
    `/reference:${wvCore}`,
    `/reference:${wvWinForms}`,
    ...resourceArgs,
    csFile,
  ];

  execFileSync(csc, args, { stdio: 'inherit' });
  const stat = await fs.stat(outExe);
  console.log(`Built standalone Windows executable: ${outExe} (${(stat.size / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
