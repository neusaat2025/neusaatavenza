"use client";
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { RightDrawer } from '@/components/ui/RightDrawer';
import { api, apiForm, ApiError } from '@/lib/apiClient';
import { updateFeed, updateTime, type CompanyUpdate, type UpdateAttachment, type UpdateComment, type UpdateLike } from '@/lib/companyUpdates';
import { UpdateMedia as Media } from '@/components/notices/UpdateMedia';
import { Paperclip, FileCheck2, Upload, Users } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
const categories = ['announcement', 'news', 'offer', 'circular'];
const label = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const message = (e: unknown) => e instanceof Error ? e.message : 'Unable to complete this action. Please retry.';
const surface = { background: 'var(--pr-surface)', borderColor: 'var(--pr-border)' };
const pageSize = 10;
function useConnected() {
    const [online, setOnline] = useState(true);
    useEffect(() => {
        const update = () => setOnline(navigator.onLine);
        update(); window.addEventListener('online', update); window.addEventListener('offline', update);
        return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
    }, []);
    return online;
}
function Text({ value }: {
    value: string;
}) { return <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{value.split(/(https?:\/\/[^\s]+)/g).map((s, i) => /^https?:\/\//.test(s) ? <a key={i} href={s} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline">{s}</a> : s)}</p>; }
export default function NoticesPage() {
    const online = useConnected();
    const qc = useQueryClient();
    const user = useAuthStore(s => s.user);
    const params = useSearchParams();
    const [filter, setFilter] = useState('all');
    const [search, setSearch] = useState('');
    const [category, setCategory] = useState('');
    const [post, setPost] = useState<string | null>(params.get('post'));
    const [likes, setLikes] = useState<{ id: string; title: string; count: number } | null>(null);
    const [editing, setEditing] = useState<CompanyUpdate | null | undefined>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [pageIndex, setPageIndex] = useState(0);
    useEffect(() => { setPost(params.get('post')); }, [params]);
    useEffect(() => { setPageIndex(0); }, [filter, search, category]);
    const q = useInfiniteQuery({ queryKey: ['company-updates', user?.id, filter, search, category], initialPageParam: null as string | null, queryFn: ({ pageParam }) => updateFeed({ filter, search, category: category || undefined, cursor: pageParam, limit: pageSize }), getNextPageParam: p => p.nextCursor, refetchOnWindowFocus: true });
    const count = useQuery({ queryKey: ['company-updates-count', user?.id], queryFn: () => updateFeed({ limit: 1 }), refetchInterval: 60000 });
    const currentPage = q.data?.pages[pageIndex];
    const total = currentPage?.total ?? q.data?.pages[0]?.total ?? 0;
    const rangeStart = total === 0 ? 0 : pageIndex * pageSize + 1;
    const rangeEnd = Math.min(pageIndex * pageSize + (currentPage?.rows.length ?? 0), total);
    async function nextPage() {
        if (q.data?.pages[pageIndex + 1]) { setPageIndex(pageIndex + 1); return; }
        if (!q.hasNextPage) return;
        const result = await q.fetchNextPage();
        if (!result.isError && result.data?.pages[pageIndex + 1]) setPageIndex(pageIndex + 1);
    }
    const refresh = () => { qc.invalidateQueries({ queryKey: ['company-updates'] }); qc.invalidateQueries({ queryKey: ['company-updates-count'] }); qc.invalidateQueries({ queryKey: ['update-detail'] }); qc.invalidateQueries({ queryKey: ['notifications'] }); qc.invalidateQueries({ queryKey: ['alerts'] }); };
    async function run(fn: () => Promise<unknown>) { setBusy(true); setError(''); try {
        if (!navigator.onLine)
            throw new Error('Connect to the internet to make changes.');
        await fn();
        refresh();
    }
    catch (e) {
        setError(message(e));
    }
    finally {
        setBusy(false);
    } }
    return <main className="mx-auto max-w-3xl space-y-5 pb-10">
    <header className="flex items-center justify-between gap-3"><div><h1 className="text-2xl font-semibold">Company Updates</h1><p className="mt-1 text-sm text-slate-500">News, offers and what’s happening across your company.</p></div>{q.data?.pages[0]?.canManage && <Button onClick={() => setEditing(null)}>New update</Button>}</header>
    <div className="flex flex-wrap gap-2">{['all', 'unread', 'pinned', 'archive', ...(q.data?.pages[0]?.canManage ? ['drafts'] : [])].map(f => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)} className={`rounded-full border px-4 py-2 text-sm ${filter === f ? 'border-blue-200 bg-blue-50 text-blue-700' : 'border-slate-200'}`}>{label(f)}{f === 'unread' ? ` (${count.data?.unreadCount ?? 0})` : ''}</button>)}<Button variant="ghost" size="sm" disabled={busy} onClick={() => run(() => api('/announcements/read-all', { method: 'PATCH' }))}>Mark all read</Button></div>
    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_190px]"><input type="search" className="pr-input min-w-0" aria-label="Search updates" placeholder="Search company updates" value={search} onChange={e => setSearch(e.target.value)}/><select aria-label="Category" className="pr-input" value={category} onChange={e => setCategory(e.target.value)}><option value="">All categories</option>{categories.map(c => <option key={c} value={c}>{label(c)}</option>)}</select></div>
    {!online && <p role="status">Showing cached updates. Reconnect to like, comment, or publish.</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {q.isLoading && <p role="status">Loading company updates…</p>}
    {q.isError && <div role="alert">{q.data ? 'Showing cached updates. ' : ''}{message(q.error)} <button className="underline" onClick={() => q.refetch()}>Retry</button></div>}
    {currentPage?.rows.map(p => <article key={p.id} className={`space-y-4 rounded-2xl border p-5 ${p.unread ? 'border-l-4 border-l-blue-400' : ''}`} style={surface}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500"><span className="font-medium">{p.authorName}</span><span>· {label(p.category)}</span><span>· {updateTime(p.publishedAt ?? p.createdAt)}</span>{p.pinned && !p.archived && <span>📌 Pinned</span>}{p.unread && <span className="rounded-full bg-blue-50 px-2 py-1 text-blue-700">{p.publicationRevision > 1 ? 'Updated' : 'New'}</span>}{!p.isPublished && <span>Draft</span>}</div>
      <button onClick={() => setPost(p.id)} className="block w-full text-left"><h2 className="text-lg font-semibold">{p.title}</h2><p className="mt-2 line-clamp-3 whitespace-pre-wrap text-sm leading-relaxed text-slate-600">{p.body}</p></button>
      {p.attachments.length > 0 && <Media file={p.attachments.find(a => a.kind === 'image') ?? p.attachments[0]!}/>}
      <div className="flex flex-wrap items-center gap-2 border-t pt-3" style={{ borderColor: 'var(--pr-border)' }}><Button variant="ghost" size="sm" disabled={busy || !p.capabilities.like} onClick={() => run(() => api(`/announcements/${p.id}/like`, { method: p.liked ? 'DELETE' : 'PUT' }))}>{p.liked ? '♥ Liked' : '♡ Like'}</Button>{p.likeCount > 0 && <Button variant="ghost" size="sm" onClick={() => setLikes({ id: p.id, title: p.title, count: p.likeCount })}>{p.likeCount} {p.likeCount === 1 ? 'like' : 'likes'}</Button>}<Button variant="ghost" size="sm" onClick={() => setPost(p.id)}>Comment · {p.commentCount}</Button><Button variant="ghost" size="sm" onClick={() => setPost(p.id)}>Read update</Button>{p.capabilities.manage && <Button variant="ghost" size="sm" onClick={() => setEditing(p)}>Edit</Button>}</div>
    </article>)}
    {currentPage?.rows.length === 0 && <p className="rounded-xl border p-8 text-center text-slate-500">No updates here yet.</p>}
    {currentPage && total > 0 && <nav aria-label="Company updates pagination" className="flex items-center justify-between gap-3 rounded-xl border p-3" style={surface}><p className="text-sm text-slate-500">Showing {rangeStart}–{rangeEnd} of {total} · Page {pageIndex + 1}</p><div className="flex gap-2"><Button variant="secondary" size="sm" disabled={pageIndex === 0 || q.isFetchingNextPage} onClick={() => setPageIndex(i => Math.max(0, i - 1))}>Previous</Button><Button variant="secondary" size="sm" loading={q.isFetchingNextPage} disabled={!q.data?.pages[pageIndex + 1] && !q.hasNextPage} onClick={nextPage}>Next</Button></div></nav>}
    {post && <Detail key={post} id={post} cached={q.data?.pages.flatMap(p => p.rows).find(p => p.id === post)} onClose={() => setPost(null)} onChange={refresh} onShowLikes={p => setLikes({ id: p.id, title: p.title, count: p.likeCount })}/>}
    {likes && <LikesDialog post={likes} onClose={() => setLikes(null)}/>}
    {editing !== undefined && <Composer existing={editing} onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); refresh(); }}/>}
  </main>;
}
function Detail({ id, cached, onClose, onChange, onShowLikes }: {
    id: string;
    cached?: CompanyUpdate;
    onClose: () => void;
    onChange: () => void;
    onShowLikes: (post: CompanyUpdate) => void;
}) {
    const qc = useQueryClient();
    const userId = useAuthStore(s => s.user?.id);
    const online = useConnected();
    const [text, setText] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const key = useRef(crypto.randomUUID());
    const read = useRef(-1);
    const q = useQuery({ queryKey: ['update-detail', id, userId], queryFn: () => api<CompanyUpdate>(`/announcements/${id}`), initialData: cached, staleTime: 0 });
    const comments = useInfiniteQuery({ queryKey: ['update-comments', id, userId], initialPageParam: null as string | null, queryFn: ({ pageParam }) => api<{
            rows: UpdateComment[];
            nextCursor: string | null;
        }>(`/announcements/${id}/comments`, { query: { cursor: pageParam } }), getNextPageParam: p => p.nextCursor });
    useEffect(() => { const p = q.data; if (!online || !q.isFetchedAfterMount || q.isError || !p || !p.isPublished || read.current === p.publicationRevision)
        return; read.current = p.publicationRevision; api(`/announcements/${id}/read`, { method: 'PATCH', body: { revision: p.publicationRevision } }).then(onChange).catch(e => { read.current = -1; setError('Read state could not be saved. ' + message(e)); }); }, [q.data, q.isFetchedAfterMount, q.isError, online, id, onChange]);
    async function action(fn: () => Promise<unknown>) { setBusy(true); setError(''); try {
        if (!navigator.onLine)
            throw new Error('Connect to comment.');
        await fn();
        qc.invalidateQueries({ queryKey: ['update-comments', id] });
        onChange();
    }
    catch (e) {
        setError(message(e));
    }
    finally {
        setBusy(false);
    } }
    const p = q.error instanceof ApiError && [401, 403, 404].includes(q.error.status ?? 0) ? undefined : q.data;
    return <RightDrawer open title={p?.title ?? 'Company update'} width={760} onClose={() => { if (!text.trim() || confirm('Discard your unsent comment?'))
        onClose(); }}><div className="space-y-5">
    {!online && <p role="status">Cached update · read state is saved when reopened online.</p>}
    {q.isLoading && <p>Loading update…</p>}{q.isError && <p role="alert">{message(q.error)} <button onClick={() => q.refetch()}>Retry</button></p>}
    {p && <><p className="text-xs text-slate-500">{p.authorName} · {updateTime(p.publishedAt ?? p.createdAt)}{p.archived ? ' · Archived' : ''}</p><Text value={p.body}/>{p.attachments.map(a => <Media key={a.id} file={a}/>)}{p.likeCount > 0 && <button className="inline-flex items-center gap-2 text-sm font-medium text-blue-700" onClick={() => onShowLikes(p)}><Users size={16}/>{p.likeCount} {p.likeCount === 1 ? 'person likes' : 'people like'} this update</button>}<h3 className="font-semibold">Comments ({p.commentCount})</h3>
      {comments.isError && <button onClick={() => comments.refetch()}>Could not load comments. Retry</button>}
      {comments.data?.pages.flatMap(pg => pg.rows).map(c => <div key={c.id} className="space-y-2 rounded-xl border p-3" style={surface}><p className="text-xs text-slate-500">{c.authorName} · {updateTime(c.createdAt)}{c.updatedAt !== c.createdAt ? ' · Edited' : ''}</p><Text value={c.body}/><div className="flex gap-3 text-xs">{c.canEdit && <button disabled={busy} onClick={() => { const body = prompt('Edit comment', c.body); if (body?.trim())
            action(() => api(`/announcements/${id}/comments/${c.id}`, { method: 'PATCH', body: { body } })); }}>Edit</button>}{c.canDelete && <button disabled={busy} onClick={() => { if (confirm('Remove this comment?'))
            action(() => api(`/announcements/${id}/comments/${c.id}`, { method: 'DELETE' })); }}>Remove</button>}</div></div>)}
      {comments.hasNextPage && <Button variant="ghost" onClick={() => comments.fetchNextPage()}>More comments</Button>}
      {p.capabilities.comment ? <div className="sticky bottom-0 space-y-2 border-t p-3" style={surface}><textarea className="pr-input" aria-label="Comment" placeholder="Write a comment…" maxLength={1000} value={text} onChange={e => setText(e.target.value)}/>{error && <p role="alert" className="text-red-700">{error}</p>}<Button disabled={!text.trim()} loading={busy} onClick={() => action(async () => { await api(`/announcements/${id}/comments`, { method: 'POST', body: { body: text, mutationId: key.current } }); setText(''); key.current = crypto.randomUUID(); })}>Post comment</Button></div> : <p>Comments are closed for this update.</p>}
    </>}{error && !p?.capabilities.comment && <p role="alert">{error}</p>}
  </div></RightDrawer>;
}
function LikesDialog({ post, onClose }: {
    post: { id: string; title: string; count: number };
    onClose: () => void;
}) {
    const q = useInfiniteQuery({
        queryKey: ['update-likes', post.id],
        initialPageParam: null as string | null,
        queryFn: ({ pageParam }) => api<{ rows: UpdateLike[]; nextCursor: string | null; total: number }>(`/announcements/${post.id}/likes`, { query: { limit: 20, cursor: pageParam } }),
        getNextPageParam: page => page.nextCursor,
    });
    const rows = q.data?.pages.flatMap(page => page.rows) ?? [];
    const total = q.data?.pages[0]?.total ?? post.count;
    return <Modal open title="Liked by" description={`${total} ${total === 1 ? 'person likes' : 'people like'} “${post.title}”`} maxWidth={460} onClose={onClose}>
      <div className="space-y-2">
        {q.isLoading && <p role="status" className="py-6 text-center text-sm text-slate-500">Loading people…</p>}
        {q.isError && <p role="alert" className="rounded-lg border p-3 text-sm text-red-700">{message(q.error)} <button className="underline" onClick={() => q.refetch()}>Retry</button></p>}
        {rows.map(like => <div key={like.id} className="flex items-center gap-3 rounded-xl border p-3" style={surface}><span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-blue-50 font-semibold text-blue-700">{like.name.trim().charAt(0).toUpperCase() || '?'}</span><div className="min-w-0"><p className="truncate text-sm font-semibold">{like.name}</p><p className="truncate text-xs text-slate-500">{like.designation || label(like.role.replaceAll('_', ' '))}</p></div></div>)}
        {!q.isLoading && !q.isError && rows.length === 0 && <p className="py-6 text-center text-sm text-slate-500">No likes yet.</p>}
        {q.hasNextPage && <Button variant="secondary" className="w-full" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Load more</Button>}
      </div>
    </Modal>;
}
function Composer({ existing, onClose, onSaved }: {
    existing: CompanyUpdate | null;
    onClose: () => void;
    onSaved: () => void;
}) {
    const [saved, setSaved] = useState(existing);
    const [title, setTitle] = useState(existing?.title ?? '');
    const [body, setBody] = useState(existing?.body ?? '');
    const [category, setCategory] = useState(existing?.category ?? 'announcement');
    const [audience, setAudience] = useState(existing?.audience ?? 'all');
    const [expiry, setExpiry] = useState(existing?.expiresOn ?? '');
    const [enabled, setEnabled] = useState(existing?.commentsEnabled ?? true);
    const [pinned, setPinned] = useState(existing?.pinned ?? false);
    const [files, setFiles] = useState(existing?.attachments ?? []);
    const [preview, setPreview] = useState(false);
    const [busy, setBusy] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [uploadName, setUploadName] = useState('');
    const fileInput = useRef<HTMLInputElement>(null);
    const [error, setError] = useState('');
    const [dirty, setDirty] = useState(false);
    const mutation = useRef(crypto.randomUUID());
    async function save(publish: boolean, archive = false) {
        setError('');
        setBusy(true);
        try {
            if (!navigator.onLine)
                throw new Error('Connect before publishing.');
            const data = { title, body, category, audience, expiresOn: expiry || null, commentsEnabled: enabled, pinned, attachmentIds: files.map(f => f.id), ...(archive ? { archived: true } : {}) };
            let p = saved;
            if (p)
                p = await api<CompanyUpdate>(`/announcements/${p.id}`, { method: 'PATCH', body: { ...data, expectedVersion: p.version } });
            else
                p = await api<CompanyUpdate>('/announcements', { method: 'POST', body: { ...data, isPublished: false } });
            setSaved(p);
            if (publish)
                await api(`/announcements/${p.id}/publish`, { method: 'POST', body: { expectedVersion: p.version, mutationId: mutation.current } });
            setDirty(false);
            onSaved();
        }
        catch (e) {
            setError(message(e));
        }
        finally {
            setBusy(false);
        }
    }
    async function remove() {
        if (!saved)
            return;
        const warning = saved.isPublished
            ? 'Permanently delete this update, including its comments and reactions? This cannot be undone.'
            : 'Permanently delete this draft? This cannot be undone.';
        if (!confirm(warning))
            return;
        setError('');
        setBusy(true);
        try {
            if (!navigator.onLine)
                throw new Error('Connect before deleting.');
            await api(`/announcements/${saved.id}`, { method: 'DELETE' });
            setDirty(false);
            onSaved();
        }
        catch (e) {
            setError(message(e));
        }
        finally {
            setBusy(false);
        }
    }
    async function upload(selected: FileList | null) { if (!selected)
        return; setUploading(true); setError(''); try {
        if (files.length + selected.length > 5)
            throw new Error('Choose up to five attachments.');
        const next = [...files];
        if (files.filter(f => f.kind === 'video').length + Array.from(selected).filter(f => /\.mp4$/i.test(f.name)).length > 1)
            throw new Error('Choose at most one video.');
        for (const f of Array.from(selected)) {
            setUploadName(f.name);
            const form = new FormData();
            form.append('file', f);
            next.push(await apiForm<UpdateAttachment>('/announcements/attachments/upload', form));
            setFiles([...next]);
            setDirty(true);
        }
        setDirty(true);
    }
    catch (e) {
        setError(message(e));
    }
    finally {
        setUploading(false);
        setUploadName('');
    } }
    return <Modal open title={existing ? 'Edit company update' : 'New company update'} maxWidth={800} onClose={() => { if (!busy && !uploading && (!dirty || confirm('Discard unsaved changes?')))
        onClose(); }}><div className="space-y-4" onChange={() => setDirty(true)}>
    <input className="pr-input" aria-label="Title" placeholder="Title" maxLength={160} value={title} onChange={e => setTitle(e.target.value)}/><textarea className="pr-input min-h-40" aria-label="Message" placeholder="Message" maxLength={8000} value={body} onChange={e => setBody(e.target.value)}/>
    <div className="grid gap-3 sm:grid-cols-2"><label>Category<select className="pr-input" value={category} onChange={e => setCategory(e.target.value)}>{categories.map(c => <option key={c} value={c}>{label(c)}</option>)}</select></label><label>Audience<select className="pr-input" value={audience} onChange={e => setAudience(e.target.value)}><option value="all">Everyone</option><option value="managers">Managers</option><option value="mrs">Field reps</option></select></label><label>Expires after (IST)<input type="date" className="pr-input" value={expiry} onChange={e => setExpiry(e.target.value)}/></label><div className="space-y-2"><label className="block"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> Allow comments</label><label><input type="checkbox" checked={pinned} onChange={e => setPinned(e.target.checked)}/> Pin update</label></div></div>
    <section className="space-y-3 rounded-xl border border-dashed p-3" style={{ borderColor: 'var(--pr-border)' }} aria-label="Attachments">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-sm font-medium">Attachments <span className="text-slate-500">({files.length}/5)</span></p><p className="mt-1 text-xs text-slate-500">Images up to 10 MB · One MP4 up to 100 MB · PDF / PowerPoint up to 25 MB</p></div><Button variant="secondary" size="sm" disabled={uploading || busy || files.length >= 5} onClick={() => fileInput.current?.click()}><Paperclip size={16}/> Choose files</Button></div>
      <input ref={fileInput} type="file" className="hidden" aria-label="Choose attachments" accept=".jpg,.jpeg,.png,.webp,.mp4,.pdf,.ppt,.pptx" multiple disabled={uploading || busy} onChange={e => { upload(e.target.files); e.target.value = ''; }}/>
      {uploading && <p role="status" className="flex items-center gap-2 rounded-lg bg-blue-50 p-2 text-sm text-blue-700"><Upload size={16}/><span className="min-w-0 break-all">Uploading {uploadName}… Keep this window open.</span></p>}
      {files.map(f => <div key={f.id} className="flex items-center gap-3 rounded-lg bg-blue-50/60 px-3 py-2 text-sm"><FileCheck2 size={18} className="shrink-0 text-teal-600"/><div className="min-w-0 flex-1"><p className="truncate font-medium" title={f.filename}>{f.filename}</p><p className="text-xs text-slate-500">{label(f.kind)} · {(f.size / 1024 / 1024).toFixed(1)} MB · Ready</p></div><button className="text-slate-600 underline" disabled={busy || uploading} aria-label={`Remove ${f.filename}`} onClick={() => { setFiles(files.filter(a => a.id !== f.id)); setDirty(true); }}>Remove</button></div>)}
    </section>
    {preview && <section className="space-y-3 rounded-xl border p-4"><h2>{title}</h2><Text value={body}/>{files.map(f => <Media key={f.id} file={f}/>)}</section>}
    {error && <p role="alert" className="text-red-700">{error}</p>}<div className="flex flex-wrap justify-end gap-2">{saved && <Button className="mr-auto" variant="destructive" disabled={busy || uploading} onClick={remove}>Delete</Button>}<Button variant="ghost" onClick={() => setPreview(!preview)}>Preview</Button>{saved?.isPublished && <Button variant="secondary" disabled={busy || uploading} onClick={() => save(false, true)}>Archive</Button>}<Button variant="secondary" disabled={busy || uploading || !title.trim() || !body.trim()} onClick={() => save(false)}>{saved?.isPublished ? 'Save correction' : 'Save draft'}</Button><Button loading={busy} disabled={uploading || !title.trim() || !body.trim()} onClick={() => save(true)}>{saved?.isPublished ? 'Publish update & notify everyone' : 'Publish & notify'}</Button></div>
  </div></Modal>;
}
