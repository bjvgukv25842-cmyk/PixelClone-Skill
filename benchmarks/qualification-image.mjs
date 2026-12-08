import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';

export function redIntroFraction(path) {
  const image = PNG.sync.read(readFileSync(path));
  let count = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i] === 207 && image.data[i + 1] === 24 && image.data[i + 2] === 48) count++;
  }
  return count / (image.width * image.height);
}

export function pixelSplashFraction(path) {
  const image = PNG.sync.read(readFileSync(path));
  let count = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    const [red, green, blue] = image.data.subarray(i, i + 3);
    if (red >= 250 && green >= 65 && green <= 95 && blue >= 65 && blue <= 100) count++;
  }
  return count / (image.width * image.height);
}
