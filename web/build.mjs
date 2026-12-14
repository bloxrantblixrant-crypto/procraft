// Packs the browser app the publish serves: dist/, with the page and its two files.
//
// The repository is far bigger than the app (its brushes and stock pictures alone come to
// hundreds of megabytes), and the publish packs what the build writes, not the repository. So
// this script copies only the app's few files, and it stays under a hundred kilobytes. Run it
// with `npm run build`.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)
const dist = join(root, 'dist')

// The page, its icon and its two files, and the app's own type (the ones the page reaches).
const FILES = [
  ['index.html', 'index.html'],
  ['icon.png', 'icon.png'],
  ['web/style.css', 'web/style.css'],
  ['web/app.js', 'web/app.js'],
  ['android/assets/fonts/Inter-Regular.ttf', 'android/assets/fonts/Inter-Regular.ttf'],
  ['android/assets/fonts/Inter-SemiBold.ttf', 'android/assets/fonts/Inter-SemiBold.ttf'],
]

await rm(dist, { recursive: true, force: true })

let bytes = 0
const missing = []

for (const [from, to] of FILES) {
  let data
  try {
    data = await readFile(join(root, from))
  } catch {
    missing.push(from)
    continue
  }
  const path = join(dist, to)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, data)
  bytes += data.byteLength
}

if (missing.length) {
  console.error(`The build could not find:\n  ${missing.join('\n  ')}`)
  process.exitCode = 1
} else {
  console.log(`The app: ${FILES.length} files, ${(bytes / 1000).toFixed(1)} kB, in dist/`)
}
