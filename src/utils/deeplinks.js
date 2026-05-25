/**
 * Generate a shareable deep-link to a specific channel.
 * Encodes serverId + channelId in the URL hash so Firebase Hosting's
 * SPA rewrite can resolve it client-side without a backend.
 */
export function generateChannelLink(serverId, channelId) {
  const base = `${window.location.protocol}//${window.location.host}`;
  return `${base}/channel/${channelId}`;
}

export function generateServerLink(serverId) {
  const base = `${window.location.protocol}//${window.location.host}`;
  return `${base}/server/${serverId}`;
}

/**
 * Copy text to clipboard with fallback.
 * Returns a promise that resolves on success.
 */
export async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  // Fallback for older browsers / non-secure contexts
  const el = document.createElement('textarea');
  el.value = text;
  el.style.position = 'fixed';
  el.style.opacity  = '0';
  document.body.appendChild(el);
  el.select();
  document.execCommand('copy');
  document.body.removeChild(el);
}
