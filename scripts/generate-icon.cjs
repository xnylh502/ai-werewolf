// SVG → 多分辨率 PNG → ICO 打包。
// 把 scripts/icon.svg 栅格化为 7 档尺寸,塞进一个 .ico 文件给 Windows 快捷方式用。

const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const toIco = require('to-ico');

const SVG_PATH = path.join(__dirname, 'icon.svg');
const ICO_PATH = path.join(__dirname, '..', 'assets', 'icon.ico');
// 同时导出一份 256×256 的 PNG,方便其他地方(future 打包)直接用
const PNG_PATH = path.join(__dirname, '..', 'assets', 'icon-256.png');

// Windows ICO 推荐尺寸。小于 64 的尺寸非常关键 —— 任务栏/资源管理器小图标都是用低分辨率位图渲染的。
const SIZES = [16, 24, 32, 48, 64, 128, 256];

async function main() {
  if (!fs.existsSync(SVG_PATH)) {
    throw new Error(`SVG source missing: ${SVG_PATH}`);
  }

  fs.mkdirSync(path.dirname(ICO_PATH), { recursive: true });

  const svgBuffer = fs.readFileSync(SVG_PATH);

  console.log(`Rasterizing SVG at sizes: ${SIZES.join(', ')}`);
  const pngBuffers = await Promise.all(
    SIZES.map((size) =>
      sharp(svgBuffer, { density: 384 }) // 384 dpi 让小尺寸下细节也清晰
        .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png({ compressionLevel: 9 })
        .toBuffer(),
    ),
  );

  // 单独写一份 256 PNG
  fs.writeFileSync(PNG_PATH, pngBuffers[pngBuffers.length - 1]);
  console.log(`PNG written: ${PNG_PATH}`);

  console.log('Packing into ICO...');
  const ico = await toIco(pngBuffers);
  fs.writeFileSync(ICO_PATH, ico);
  console.log(`ICO written: ${ICO_PATH} (${ico.length} bytes)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
