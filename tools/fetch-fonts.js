// Скачивает woff2-sabsets Cormorant SC и IBM Plex Sans (cyrillic/latin/ext)
// из Google Fonts CSS2 API в renderer/fonts/ и печатает @font-face блоки.
const fs = require('fs');
const path = require('path');
const OUT = path.join(__dirname, '..', 'renderer', 'fonts');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const FAMILIES = [
  { id: 'cormorant-sc', css: 'Cormorant+SC:wght@600;700' },
  { id: 'ibm-plex-sans', css: 'IBM+Plex+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400' },
];
const KEEP = new Set(['cyrillic', 'cyrillic-ext', 'latin', 'latin-ext']);

async function main() {
  let cssOut = '';
  for (const fam of FAMILIES) {
    const url = `https://fonts.googleapis.com/css2?family=${fam.css}&display=swap`;
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    const css = await res.text();
    const blocks = css.split('/*').slice(1);
    for (const block of blocks) {
      const subset = block.slice(0, block.indexOf(' */')).trim();
      if (!KEEP.has(subset)) continue;
      const face = block.slice(block.indexOf(' */') + 3).trim();
      const weight = (face.match(/font-weight:\s*(\d+)/) || [])[1];
      const style = /font-style:\s*italic/.test(face) ? 'italic' : 'normal';
      const u = (face.match(/url\((https:[^)]+\.woff2)\)/) || [])[1];
      if (!weight || !u) continue;
      const file = `${fam.id}-${subset}-${weight}${style === 'italic' ? '-italic' : ''}.woff2`;
      const r2 = await fetch(u, { headers: { 'User-Agent': UA } });
      if (!r2.ok) throw new Error(`${u}: ${r2.status}`);
      const buf = Buffer.from(await r2.arrayBuffer());
      fs.writeFileSync(path.join(OUT, file), buf);
      const ur = (face.match(/unicode-range:\s*([^;]+);/) || [])[1];
      cssOut += `@font-face {\n  font-family: '${fam.id}';\n  font-style: ${style};\n  font-weight: ${weight};\n  font-display: swap;\n  src: url('${file}') format('woff2');\n  unicode-range: ${ur};\n}\n`;
      console.log(`${file} ${buf.length}b`);
    }
  }
  fs.writeFileSync(path.join(OUT, '_new-faces.css'), cssOut);
  console.log('faces css written');
}
main().catch((e) => { console.error(e); process.exit(1); });