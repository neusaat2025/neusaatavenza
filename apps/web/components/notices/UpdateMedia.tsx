"use client";

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText, PlayCircle, RefreshCw } from 'lucide-react';
import { updateMedia, type UpdateAttachment } from '@/lib/companyUpdates';
import { useAuthStore } from '@/stores/authStore';

export function UpdateMedia({ file }: { file: UpdateAttachment }) {
  const userId = useAuthStore(s => s.user?.id);
  const [failed, setFailed] = useState(false);
  const [videoUrl, setVideoUrl] = useState<string>();
  const q = useQuery({
    queryKey: ['update-media', file.id, userId],
    queryFn: () => updateMedia(file.id),
    enabled: file.kind === 'image',
    staleTime: 180000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  async function open() {
    // Obtain a fresh ticket when opening, not when the user first scrolled past
    // this card. Never retry from a media error event: it can loop indefinitely.
    setFailed(false);
    setVideoUrl(undefined);
    const result = await q.refetch();
    if (!result.data || result.isError) return;
    setFailed(false);
    if (file.kind === 'video') setVideoUrl(result.data);
  }

  const metadata = `${file.kind === 'video' ? 'Video' : file.kind === 'image' ? 'Image' : 'Document'} · ${(file.size / 1024 / 1024).toFixed(1)} MB`;
  return <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--pr-border)', background: 'var(--pr-surface)' }}>
    {failed || q.isError ? <div className="space-y-2 p-3 text-sm">
      <p role="alert">{file.kind === 'video' ? 'Video could not play. Retry, or open the file in your device player.' : 'Attachment could not load. Please retry.'}</p>
      <button type="button" disabled={q.isFetching} onClick={open} className="inline-flex items-center gap-2 text-blue-700 underline"><RefreshCw size={14}/>Retry attachment</button>
      {q.data && <a className="ml-3 underline" href={q.data} target="_blank" rel="noopener noreferrer">Open file</a>}
    </div> : file.kind === 'image' ? (
      q.data ? <a href={q.data} target="_blank" rel="noopener noreferrer"><img src={q.data} alt={file.filename} onError={() => setFailed(true)} className="max-h-72 w-full object-contain"/></a> : <p className="p-3 text-sm" role="status">Loading image…</p>
    ) : file.kind === 'video' && videoUrl ? (
      <video controls playsInline autoPlay preload="metadata" src={videoUrl} onError={() => setFailed(true)} className="max-h-72 w-full bg-slate-950 object-contain"/>
    ) : file.kind === 'document' && q.data ? (
      <a href={q.data} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 p-3 text-sm text-blue-700"><FileText size={20}/>Open / download attachment</a>
    ) : <button type="button" disabled={q.isFetching} onClick={open} className="flex w-full items-center gap-3 p-3 text-left text-sm hover:bg-blue-50">
      {file.kind === 'video' ? <PlayCircle size={28} className="shrink-0 text-blue-600"/> : <FileText size={24} className="shrink-0 text-blue-600"/>}
      <span>{q.isFetching ? 'Opening attachment…' : file.kind === 'video' ? 'Play video' : 'Open attachment'}</span>
    </button>}
    <div className="flex min-w-0 items-center justify-between gap-3 border-t px-3 py-2 text-xs text-slate-500" style={{ borderColor: 'var(--pr-border)' }}>
      <span className="truncate" title={file.filename}>{file.filename}</span><span className="shrink-0">{metadata}</span>
    </div>
  </div>;
}
