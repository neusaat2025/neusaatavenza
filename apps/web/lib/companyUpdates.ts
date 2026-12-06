import { api, API_BASE_URL } from './apiClient';
export type UpdateAttachment = {
    id: string;
    filename: string;
    contentType: string;
    kind: string;
    size: number;
};
export type CompanyUpdate = {
    id: string;
    title: string;
    body: string;
    category: string;
    authorName: string;
    audience: string;
    pinned: boolean;
    isPublished: boolean;
    archived: boolean;
    commentsEnabled: boolean;
    version: number;
    publicationRevision: number;
    publishedAt: string | null;
    createdAt: string;
    expiresOn: string | null;
    unread: boolean;
    liked: boolean;
    likeCount: number;
    commentCount: number;
    attachments: UpdateAttachment[];
    capabilities: {
        manage: boolean;
        like: boolean;
        comment: boolean;
    };
};
export type UpdateFeed = {
    rows: CompanyUpdate[];
    nextCursor: string | null;
    total: number;
    unreadCount: number;
    canManage: boolean;
};
export type UpdateComment = {
    id: string;
    body: string;
    authorName: string;
    createdAt: string;
    updatedAt: string;
    canEdit: boolean;
    canDelete: boolean;
};
export type UpdateLike = {
    id: string;
    name: string;
    role: string;
    designation: string | null;
    likedAt: string;
};
export const updateTime = (v: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(v)) + ' IST';
export const updateFeed = (query: Record<string, string | number | undefined | null> = {}) => api<UpdateFeed>('/announcements/feed', { query });
export async function updateMedia(id: string) { const r = await api<{
    path: string;
}>(`/announcements/attachments/${id}/ticket`); return API_BASE_URL.replace(/\/$/, '') + r.path; }
