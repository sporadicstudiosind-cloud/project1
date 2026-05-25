/**
 * Media upload via Cloudinary (free tier).
 *
 * Setup (one-time, free):
 *  1. Create account at https://cloudinary.com
 *  2. Dashboard → Settings → Upload → Add upload preset → set to "Unsigned"
 *  3. Copy your Cloud Name and the preset name into .env.local:
 *       VITE_CLOUDINARY_CLOUD_NAME=your_cloud_name
 *       VITE_CLOUDINARY_UPLOAD_PRESET=nexus_chat_uploads
 *
 * If these vars are missing the upload button is simply hidden — the app
 * works fine as a text-only chat without any additional setup.
 */

const CLOUD_NAME    = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME;
const UPLOAD_PRESET = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET;

export function isUploadEnabled() {
  return !!(CLOUD_NAME && UPLOAD_PRESET);
}

/**
 * Upload a file to Cloudinary with progress tracking.
 * Returns { url, publicId }.
 *
 * @param {File}     file        File object to upload
 * @param {string}   folder      Cloudinary folder path (e.g. 'nexus-chat/messages/channelId')
 * @param {function} onProgress  Called with 0–100 integer
 */
export function uploadFile(file, folder = 'nexus-chat/media', onProgress) {
  if (!isUploadEnabled()) {
    return Promise.reject(
      new Error('Media uploads are not configured. See README for Cloudinary free-tier setup.'),
    );
  }

  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file);
    form.append('upload_preset', UPLOAD_PRESET);
    form.append('folder', folder);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/auto/upload`);

    if (onProgress) {
      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
      });
    }

    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText);
          resolve({ url: data.secure_url, publicId: data.public_id });
        } catch {
          reject(new Error('Unexpected response from Cloudinary'));
        }
      } else {
        reject(new Error(`Upload failed (HTTP ${xhr.status})`));
      }
    });

    xhr.addEventListener('error', () => reject(new Error('Network error during upload')));
    xhr.addEventListener('abort', () => reject(new Error('Upload cancelled')));
    xhr.send(form);
  });
}

/**
 * Derive a human-readable media type from a MIME type string.
 */
export function getMediaType(mimeType) {
  if (!mimeType) return 'file';
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  return 'file';
}

/**
 * Build a Cloudinary folder path for message attachments.
 * publicId-based deletion requires admin API secret (server-side only)
 * so on the free plan we rely on Cloudinary's storage limits / manual cleanup.
 */
export function messageMediaFolder(channelId) {
  return `nexus-chat/messages/${channelId}`;
}

/**
 * Build a Cloudinary folder path for user profile assets.
 */
export function userAssetFolder(uid, type) {
  return `nexus-chat/users/${uid}/${type}`;
}
