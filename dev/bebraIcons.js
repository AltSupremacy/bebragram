// Draws every icon of the app from one picture: node dev/bebraIcons.js
import sharp from 'sharp';

const SOURCE = 'src/bebra/icon.svg';
const BACKGROUND = '#17212b';
const MASKABLE_SCALE = 0.72;

async function draw(name, size, { background, scale = 1 } = {}) {
  const inner = Math.round(size * scale);
  const picture = await sharp(SOURCE, { density: 300 }).resize(inner, inner, { fit: 'contain', background: '#00000000' })
    .png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 4, background: background || '#00000000' } })
    .composite([{ input: picture }]).png().toFile(`public/${name}.png`);
}

for (const suffix of ['', '-dev']) {
  for (const size of [192, 512]) {
    await draw(`icon${suffix}-${size}x${size}`, size);
    await draw(`icon-square${suffix}-${size}x${size}`, size, { background: BACKGROUND, scale: 0.9 });
  }
  await draw(`icon-maskable${suffix}-512x512`, 512, { background: BACKGROUND, scale: MASKABLE_SCALE });
  await draw(`apple-touch-icon${suffix}`, 180, { background: BACKGROUND, scale: 0.9 });
}
