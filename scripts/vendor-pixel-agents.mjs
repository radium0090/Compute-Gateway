import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

import { build } from 'esbuild';

const revision = '746663cbc0a35ac7a9ed27b2e5f26f1ad5fe38bc';
const sourceSha256 =
  '8af46fdf418f005fbcde366b4b18f07b4762529e095c635fda090a6cc481b5df';
const root = fileURLToPath(new URL('../', import.meta.url));
const destination = join(root, 'apps/gateway/public/console/pixel-agents');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const [archive] = process.argv.slice(2);
if (!archive || process.argv.length !== 3) {
  throw new Error(
    `Usage: pnpm vendor:pixel-agents <source tar.gz for ${revision}>`,
  );
}
if (sha256(await readFile(archive)) !== sourceSha256) {
  throw new Error(
    'The Pixel Agents archive does not match the reviewed upstream release.',
  );
}

const source = await mkdtemp(join(tmpdir(), 'rax-pixel-import-'));
try {
  // The archive has already been authenticated against the pinned checksum.
  execFileSync('tar', ['-xzf', archive, '-C', source, '--strip-components=1']);
  const license = await readFile(join(source, 'LICENSE'), 'utf8');
  const compiled = await build({
    absWorkingDir: source,
    stdin: {
      sourcefile: 'rax-pixel-entry.js',
      resolveDir: source,
      contents: `
        export const pixelAgentsRevision = ${JSON.stringify(revision)};
        export { OfficeState } from './webview-ui/src/office/engine/officeState.ts';
        export { renderFrame } from './webview-ui/src/office/engine/renderer.ts';
        export { startGameLoop } from './webview-ui/src/office/engine/gameLoop.ts';
        export { TILE_SIZE, TileType } from './webview-ui/src/office/types.ts';
        export { setFloorSprites } from './webview-ui/src/office/floorTiles.ts';
        export { setWallSprites } from './webview-ui/src/office/wallTiles.ts';
        export { setCarpetSprites } from './webview-ui/src/office/sprites/carpetTiles.ts';
        export {
          setCharacterTemplates, speechBubbleSprite,
        } from './webview-ui/src/office/sprites/spriteData.ts';
        export { getCachedSprite } from './webview-ui/src/office/sprites/spriteCache.ts';
        export { buildDynamicCatalog } from './webview-ui/src/office/layout/furnitureCatalog.ts';
      `,
    },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    outfile: 'engine.js',
    write: false,
    metafile: true,
    minify: true,
    banner: { js: `/* Pixel Agents ${revision}\n${license}*/` },
    plugins: [
      {
        name: 'remove-unused-react-hook',
        setup(builder) {
          // The pure context gauge math shares a source file with an unused
          // React hook. Reject a residual import rather than shipping React.
          builder.onResolve({ filter: /^react$/ }, () => ({
            path: 'react',
            external: true,
            sideEffects: false,
          }));
        },
      },
    ],
  });
  const output = compiled.metafile.outputs['engine.js'];
  const unknown = Object.keys(compiled.metafile.inputs).filter(
    (file) =>
      !/^(?:core\/src\/|webview-ui\/src\/)/u.test(file) &&
      !/(?:^|\/)rax-pixel-entry\.js$/u.test(file),
  );
  if (!output || output.imports.length !== 0 || unknown.length > 0)
    throw new Error(
      `Unexpected dependency in the Pixel Agents browser engine: ${JSON.stringify({ imports: output?.imports, unknown })}`,
    );

  const packerFile = join(source, 'rax-assets.cjs');
  await build({
    absWorkingDir: source,
    stdin: {
      sourcefile: 'rax-pixel-assets.js',
      resolveDir: source,
      contents: `
        import { readFileSync, readdirSync } from 'node:fs';
        import { join } from 'node:path';
        import { PNG } from 'pngjs';
        import { buildAssetIndex, buildFurnitureCatalog } from './core/src/assets/build.ts';
        import {
          decodeAllCarpets, decodeAllFloors, decodeAllFurniture, decodeAllWalls,
        } from './core/src/assets/loader.ts';
        import { sheetToDirectionSprites } from './core/src/assets/characterSheet.ts';
        import { DEFAULT_CHARACTER_PROFILES } from './core/src/defaultCharacterProfiles.ts';
        import { CharacterRenderer } from './core/src/characters/renderer.ts';
        import { SHEET_W } from './core/src/characters/sheet.ts';
        import { canBlink, EYE_FOLDERS } from './core/src/characters/slots.ts';
        import { decodeWardrobe, parseWardrobeManifest } from './core/src/characters/wardrobe.ts';

        export function pack(source) {
          const art = join(source, 'core/src/characters/art');
          const manifest = parseWardrobeManifest(JSON.parse(readFileSync(join(art, 'wardrobe.json'), 'utf8')));
          const images = new Map();
          for (const relative of readdirSync(art, { recursive: true }).sort()) {
            if (!relative.endsWith('.png')) continue;
            const png = PNG.sync.read(readFileSync(join(art, relative)));
            images.set(relative.replaceAll('\\\\', '/').slice(0, -4), {
              width: png.width, height: png.height, data: new Uint8ClampedArray(png.data),
            });
          }
          const renderer = new CharacterRenderer(decodeWardrobe(manifest, images, EYE_FOLDERS));
          const assets = join(source, 'webview-ui/public/assets');
          const catalog = buildFurnitureCatalog(assets);
          const { defaultLayout } = buildAssetIndex(assets);
          if (!defaultLayout) throw new Error('Pixel Agents default office layout is missing.');
          const sprite = (profile) => sheetToDirectionSprites(renderer.sheet(profile), SHEET_W);
          return {
            revision: ${JSON.stringify(revision)},
            layout: JSON.parse(readFileSync(join(assets, defaultLayout), 'utf8')),
            floors: decodeAllFloors(assets),
            walls: decodeAllWalls(assets),
            carpets: decodeAllCarpets(assets),
            furniture: { catalog, sprites: decodeAllFurniture(assets, catalog) },
            characters: DEFAULT_CHARACTER_PROFILES.map(sprite),
            blink: DEFAULT_CHARACTER_PROFILES.map((profile) => canBlink(profile, false) ? sprite({ ...profile, blink: true }) : null),
          };
        }
      `,
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    nodePaths: [join(root, 'node_modules')],
    outfile: packerFile,
  });
  const { default: packer } = await import(pathToFileURL(packerFile).href);
  const assets = gzipSync(JSON.stringify(packer.pack(source)), { level: 9 });
  const engine = compiled.outputFiles?.[0]?.contents;
  if (!engine || assets.length < 5_000)
    throw new Error('Pixel Agents bundle generation was incomplete.');
  const metadata = {
    revision,
    sourceSha256,
    engineSha256: sha256(engine),
    assetsSha256: sha256(assets),
  };
  await mkdir(destination, { recursive: true });
  await Promise.all([
    writeFile(join(destination, 'engine.js'), engine),
    writeFile(join(destination, 'assets.json.gz'), assets),
    writeFile(join(destination, 'LICENSE'), license),
    writeFile(
      join(destination, 'manifest.json'),
      `${JSON.stringify(metadata, null, 2)}\n`,
    ),
  ]);
  process.stdout.write(
    `Pixel Agents ${revision}: ${engine.length} B engine, ${assets.length} B art\n`,
  );
} finally {
  await rm(source, { recursive: true, force: true });
}
