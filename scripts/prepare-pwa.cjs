const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { generateImageAsync, generateImageBackgroundAsync, compositeImagesAsync } = require('@expo/image-utils');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'dist');

async function listFiles(directory, relative = '') {
  const entries = await fs.readdir(path.join(directory, relative), { withFileTypes: true });
  const files = await Promise.all(entries.map((entry) => {
    const name = path.join(relative, entry.name);
    return entry.isDirectory() ? listFiles(directory, name) : [name];
  }));
  return files.flat();
}

async function main() {
  const iconDir = path.join(output, 'icons');
  await fs.mkdir(iconDir, { recursive: true });
  const master = path.join(root, 'assets', 'images', 'pwa-master.png');
  for (const size of [32, 48, 180, 192, 512]) {
    const image = await generateImageAsync(
      { projectRoot: root },
      { src: master, width: size, height: size, resizeMode: 'cover' }
    );
    await fs.writeFile(path.join(iconDir, `${size < 100 ? 'favicon' : 'icon'}-${size}.png`), image.source);
  }
  const foreground = await generateImageAsync(
    { projectRoot: root },
    { src: master, width: 288, height: 288, resizeMode: 'cover' }
  );
  const background = await generateImageBackgroundAsync({ width: 512, height: 512, backgroundColor: '#080f1e', resizeMode: 'cover' });
  const maskable = await compositeImagesAsync({ foreground: foreground.source, background, x: 112, y: 112 });
  await fs.writeFile(path.join(iconDir, 'icon-maskable-512.png'), maskable);

  const files = (await listFiles(output)).filter((file) => file !== 'sw.js').sort();
  const hash = crypto.createHash('sha256');
  for (const file of files) {
    hash.update(file);
    hash.update(await fs.readFile(path.join(output, file)));
  }
  const urls = files.map((file) => '/' + file.split(path.sep).map(encodeURIComponent).join('/'));
  const template = await fs.readFile(path.join(root, 'scripts', 'service-worker.js'), 'utf8');
  const worker = template
    .replace('__BUILD_HASH__', JSON.stringify(hash.digest('hex').slice(0, 16)))
    .replace('__PRECACHE_FILES__', JSON.stringify(urls));
  await fs.writeFile(path.join(output, 'sw.js'), worker);
  console.log(`PWA prepared: ${files.length} files available offline.`);
}

main().catch((error) => {
  console.error('PWA preparation failed:', error);
  process.exitCode = 1;
});
