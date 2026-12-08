import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');

const allowed = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm', '.gltf', '.glb']);
const modelExtensions = new Set([
  'KHR_materials_unlit', 'KHR_materials_clearcoat', 'KHR_materials_ior', 'KHR_materials_specular',
  'KHR_materials_transmission', 'KHR_materials_volume', 'KHR_materials_sheen', 'KHR_materials_anisotropy',
  'KHR_materials_emissive_strength', 'KHR_materials_variants', 'KHR_lights_punctual',
  'KHR_texture_transform', 'KHR_mesh_quantization', 'KHR_draco_mesh_compression',
  'EXT_meshopt_compression', 'EXT_mesh_gpu_instancing'
]);
const shaderKeys = new Set(['shader', 'shaders', 'vertexShader', 'fragmentShader', 'techniques', 'programs']);

function filesUnder(dir, prefix = '') {
  const files = [];
  for (const name of readdirSync(join(dir, prefix))) {
    const path = join(prefix, name);
    const stat = lstatSync(join(dir, path));
    if (stat.isSymbolicLink()) files.push({ path, symlink: true });
    else if (stat.isDirectory()) files.push(...filesUnder(dir, path));
    else files.push({ path, symlink: false });
  }
  return files;
}

function modelJson(buffer, extension) {
  if (extension === '.gltf') return JSON.parse(buffer.toString('utf8'));
  if (buffer.length < 20 || buffer.toString('ascii', 0, 4) !== 'glTF' || buffer.readUInt32LE(4) !== 2 ||
      buffer.readUInt32LE(8) !== buffer.length || buffer.readUInt32LE(16) !== 0x4e4f534a) {
    throw new Error('invalid GLB header or JSON chunk');
  }
  const jsonLength = buffer.readUInt32LE(12);
  if (jsonLength + 20 > buffer.length) throw new Error('invalid GLB JSON length');
  return JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8'));
}

function auditModel(model) {
  const failures = [];
  function inspect(value) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(inspect);
    for (const [key, child] of Object.entries(value)) {
      if (shaderKeys.has(key)) failures.push(`shader field ${key}`);
      if (key === 'extensions' && child && typeof child === 'object') {
        for (const name of Object.keys(child)) if (!modelExtensions.has(name)) failures.push(`unapproved model extension ${name}`);
      }
      if (key === 'uri' && typeof child === 'string' &&
          (/^[a-z][a-z\d+.-]*:/i.test(child) || child.startsWith('/') || child.split(/[\\/]/).includes('..'))) {
        failures.push(`external or escaping model URI ${child}`);
      }
      inspect(child);
    }
  }
  for (const name of [...(model.extensionsUsed ?? []), ...(model.extensionsRequired ?? [])]) {
    if (!modelExtensions.has(name)) failures.push(`unapproved model extension ${name}`);
  }
  inspect(model);
  return [...new Set(failures)];
}

function signatureValid(buffer, extension) {
  const ascii = (start, end) => buffer.toString('ascii', start, end);
  const hex = (end) => buffer.subarray(0, end).toString('hex');
  switch (extension) {
    case '.png': return hex(8) === '89504e470d0a1a0a';
    case '.jpg': case '.jpeg': return hex(3) === 'ffd8ff';
    case '.gif': return ['GIF87a', 'GIF89a'].includes(ascii(0, 6));
    case '.webp': return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
    case '.avif': return ascii(4, 8) === 'ftyp' && ['avif', 'avis'].includes(ascii(8, 12));
    case '.woff': return ascii(0, 4) === 'wOFF';
    case '.woff2': return ascii(0, 4) === 'wOF2';
    case '.ttf': return hex(4) === '00010000' || ascii(0, 4) === 'true';
    case '.otf': return ascii(0, 4) === 'OTTO';
    case '.mp4': return ascii(4, 8) === 'ftyp';
    case '.webm': return hex(4) === '1a45dfa3';
    case '.glb': return ascii(0, 4) === 'glTF';
    case '.gltf': return buffer.toString('utf8', 0, 64).trimStart().startsWith('{');
    default: return false;
  }
}

export function auditAssetBuffer(buffer, extension) {
  if (!allowed.has(extension)) return ['prohibited file type'];
  if (!signatureValid(buffer, extension)) return ['file signature mismatch'];
  if (extension === '.gltf' || extension === '.glb') {
    try { return auditModel(modelJson(buffer, extension)); }
    catch (error) { return [error.message]; }
  }
  return [];
}

export function auditInputAssets(dir, manifest) {
  const failures = [];
  if (!manifest || !Array.isArray(manifest.files)) return ['asset manifest needs a files array'];
  const declared = new Map();
  for (const item of manifest.files) {
    if (!item || typeof item.path !== 'string' || typeof item.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(item.sha256) || item.path.startsWith('/') ||
        item.path.split(/[\\/]/).some(part => !part || part === '.' || part === '..') || declared.has(item.path)) {
      failures.push(`invalid or duplicate manifest entry: ${item?.path ?? '(missing)'}`);
      continue;
    }
    declared.set(item.path, item.sha256);
  }
  const seen = new Set();
  for (const file of filesUnder(dir)) {
    const path = file.path.split(sep).join('/');
    seen.add(path);
    if (file.symlink) { failures.push(`${path}: symlink is prohibited`); continue; }
    if (!declared.has(path)) { failures.push(`${path}: unlisted asset`); continue; }
    const extension = extname(path).toLowerCase();
    if (!allowed.has(extension)) { failures.push(`${path}: prohibited file type`); continue; }
    const absolute = resolve(dir, path);
    const buffer = readFileSync(absolute);
    if (sha256(absolute) !== declared.get(path)) failures.push(`${path}: SHA-256 mismatch`);
    failures.push(...auditAssetBuffer(buffer, extension).map(reason => `${path}: ${reason}`));
  }
  for (const path of declared.keys()) if (!seen.has(path)) failures.push(`${path}: missing asset`);
  return failures;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [assetDir, manifestPath] = process.argv.slice(2);
  if (!assetDir || !manifestPath) throw new Error('Usage: node benchmarks/input-audit.mjs ASSET_DIR MANIFEST_JSON');
  const failures = auditInputAssets(resolve(assetDir), JSON.parse(readFileSync(resolve(manifestPath), 'utf8')));
  console.log(JSON.stringify({ passed: failures.length === 0, failures }, null, 2));
  if (failures.length) process.exitCode = 1;
}
