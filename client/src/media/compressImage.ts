// Client-side photo optimizer for chat uploads. Decoding to pixels and re-encoding drops ALL metadata
// (EXIF, GPS, camera serial, ICC/XMP), applies the EXIF rotation, and shrinks the file to fit the database cap.

export const MAX_SIDE = 1600
const WEBP_QUALITY = 0.82
const JPEG_QUALITY = 0.85
const COMPRESSIBLE = /^image\/(jpeg|jpg|png|webp|heic|heif)$/i

export interface CompressOptions {
  maxSide?: number
}

/** True for the types we re-encode (animated GIFs and everything else pass through untouched). */
export function isCompressible(file: File): boolean {
  return COMPRESSIBLE.test(file.type)
}

/** Animated WebP ("ANIM" chunk) and APNG ("acTL" chunk) would lose their frames: skip them. */
async function isAnimated(file: File): Promise<boolean> {
  if (!/^image\/(png|webp)$/i.test(file.type)) return false
  try {
    const head = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer())
    const text = new TextDecoder('latin1').decode(head)
    return file.type === 'image/webp' ? text.includes('ANIM') : text.includes('acTL')
  } catch {
    return false
  }
}

async function encode(canvas: OffscreenCanvas | HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  if ('convertToBlob' in canvas) {
    try {
      return await canvas.convertToBlob({ type, quality })
    } catch {
      return null
    }
  }
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

const stemOf = (name: string) => (name.replace(/\.[^./\\]+$/, '') || 'photo')

/**
 * Returns a metadata-free, downscaled copy of the image (WebP q0.82, JPEG q0.85 fallback), or the original
 * file when it is not a compressible still image, cannot be decoded, or re-encoding would only make it bigger.
 * JPEGs are always re-encoded so GPS and other EXIF never leave the device.
 */
export async function compressImageForUpload(file: File, opts: CompressOptions = {}): Promise<File> {
  if (!isCompressible(file) || (await isAnimated(file))) return file
  const maxSide = opts.maxSide ?? MAX_SIDE
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    return file // e.g. HEIC the browser cannot decode
  }
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = makeCanvas(w, h)
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
    if (!ctx) return file
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, w, h)

    let blob = await encode(canvas, 'image/webp', WEBP_QUALITY)
    if (!blob || blob.type !== 'image/webp') {
      // No WebP encoder: JPEG has no alpha, so flatten onto white first.
      ctx.globalCompositeOperation = 'destination-over'
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, w, h)
      blob = await encode(canvas, 'image/jpeg', JPEG_QUALITY)
    }
    if (!blob || blob.size === 0) return file
    const isJpeg = /^image\/jpe?g$/i.test(file.type)
    if (!isJpeg && scale === 1 && blob.size >= file.size) return file
    const ext = blob.type === 'image/webp' ? 'webp' : 'jpg'
    return new File([blob], `${stemOf(file.name)}.${ext}`, { type: blob.type, lastModified: Date.now() })
  } catch {
    return file
  } finally {
    bitmap.close()
  }
}
