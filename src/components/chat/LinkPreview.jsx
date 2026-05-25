import React, { useEffect, useState } from 'react';
import { ExternalLink, Globe } from 'lucide-react';

// Uses the free microlink.io public API — no API key, no backend, CORS-enabled.
// Rate limit: ~100 req/day on the free plan which is ample for a small team.
const PREVIEW_API = 'https://api.microlink.io/?url=';

const cache = new Map();

export default function LinkPreview({ url }) {
  const [meta,    setMeta]    = useState(null);
  const [loading, setLoading] = useState(true);
  const [failed,  setFailed]  = useState(false);

  useEffect(() => {
    if (!url) return;
    if (cache.has(url)) {
      setMeta(cache.get(url));
      setLoading(false);
      return;
    }

    setLoading(true);
    setFailed(false);

    const controller = new AbortController();
    fetch(`${PREVIEW_API}${encodeURIComponent(url)}`, { signal: controller.signal })
      .then((r) => r.json())
      .then(({ status, data }) => {
        if (status !== 'success' || !data) { setFailed(true); return; }
        const meta = {
          title:       data.title ?? '',
          description: data.description ?? '',
          image:       data.image?.url ?? data.logo?.url ?? '',
          siteName:    data.publisher ?? new URL(url).hostname,
        };
        cache.set(url, meta);
        setMeta(meta);
      })
      .catch((err) => { if (err.name !== 'AbortError') setFailed(true); })
      .finally(() => setLoading(false));

    return () => controller.abort();
  }, [url]);

  if (loading) {
    return (
      <div
        className="mt-2 rounded-lg h-14 animate-pulse"
        style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)' }}
      />
    );
  }
  if (failed || !meta) return null;

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-2 flex rounded-lg overflow-hidden hover:opacity-90 transition-opacity group"
      style={{
        background:   'var(--bg-hover)',
        border:       '1px solid var(--border)',
        borderLeft:   '4px solid var(--accent)',
        textDecoration: 'none',
      }}
    >
      {meta.image && (
        <img
          src={meta.image}
          alt={meta.title}
          className="w-24 h-20 object-cover shrink-0"
          onError={(e) => e.currentTarget.remove()}
        />
      )}
      <div className="flex flex-col justify-center p-3 min-w-0 gap-0.5">
        <p className="text-[10px] font-semibold uppercase tracking-widest text-[var(--accent)] flex items-center gap-1">
          <Globe size={10} />
          {meta.siteName}
        </p>
        <p className="text-sm font-semibold text-[var(--text-primary)] line-clamp-1">
          {meta.title || url}
        </p>
        {meta.description && (
          <p className="text-xs text-[var(--text-muted)] line-clamp-2">{meta.description}</p>
        )}
      </div>
      <ExternalLink
        size={14}
        className="shrink-0 m-3 self-start text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity"
      />
    </a>
  );
}
