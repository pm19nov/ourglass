/**
 * Draws the phone app's icons (phone/public/*.png) from one SVG: an hourglass of warm light on deep blue glass.
 * Run once after changing the design: node scripts/phone-icons.mjs
 */
import sharp from 'sharp';

const art = (pad) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <radialGradient id="bg" cx="30%" cy="20%" r="95%">
      <stop offset="0" stop-color="#3a3f7a"/><stop offset="0.55" stop-color="#171a36"/><stop offset="1" stop-color="#0b0d18"/>
    </radialGradient>
    <linearGradient id="sand" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffd59a"/><stop offset="1" stop-color="#ff9f6b"/>
    </linearGradient>
    <linearGradient id="glass" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.55"/><stop offset="1" stop-color="#ffffff" stop-opacity="0.12"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" fill="url(#bg)"/>
  <g transform="translate(256 256) scale(${1 - pad}) translate(-256 -256)">
    <path d="M160 110h192M160 402h192" stroke="#e9ecff" stroke-width="22" stroke-linecap="round"/>
    <path d="M182 122c0 70 74 96 74 134s-74 64-74 134h148c0-70-74-96-74-134s74-64 74-134z" fill="url(#glass)" stroke="#e9ecff" stroke-opacity="0.85" stroke-width="10" stroke-linejoin="round"/>
    <path d="M214 176c18 30 42 44 42 64 0-20 24-34 42-64z" fill="url(#sand)"/>
    <path d="M200 382c10-42 56-58 56-82 0 24 46 40 56 82z" fill="url(#sand)"/>
    <circle cx="256" cy="268" r="6" fill="#ffd59a"/>
  </g>
</svg>`;

const out = async (file, size, pad) => {
  await sharp(Buffer.from(art(pad)))
    .resize(size, size)
    .png()
    .toFile(`phone/public/${file}`);
  console.log(`phone/public/${file}`);
};
await out('icon-192.png', 192, 0.1);
await out('icon-512.png', 512, 0.1);
await out('icon-maskable-512.png', 512, 0.28);
await out('apple-touch-icon.png', 180, 0.12);
