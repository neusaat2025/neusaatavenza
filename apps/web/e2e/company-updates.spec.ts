import { test, expect } from '@playwright/test';
test('company feed opens the exact revision and keeps failed comments in the drawer', async ({ page, context }) => {
    test.setTimeout(180000); // Includes the first cold Next.js compilation on Windows.
    const user = { id: 'reader', tenantId: 'tenant', tenantName: 'Example Company', name: 'Reader', email: 'reader@example.test', role: 'manager', permissions: [] };
    await context.addCookies([{ name: 'pr_sess', value: 'test', url: 'http://localhost:3000' }]);
    await page.addInitScript(user => localStorage.setItem('pr_auth', JSON.stringify({ state: { user, accessToken: null }, version: 0 })), user);
    let read = false;
    let readBody: unknown;
    const post = { id: 'post1', title: 'September company news', body: 'Offers and updates for our team.\nPlease review the attached circular.', category: 'news', authorName: 'Company Admin', audience: 'all', pinned: true, isPublished: true, archived: false, commentsEnabled: true, version: 2, publicationRevision: 2, publishedAt: '2026-09-26T20:00:00Z', createdAt: '2026-09-26T20:00:00Z', expiresOn: null, liked: false, likeCount: 2, commentCount: 0, attachments: [], capabilities: { manage: false, like: true, comment: true } };
    await page.route('**/api/v1/**', async (route) => {
        const url = new URL(route.request().url());
        const path = url.pathname.replace('/api/v1', '');
        let body: unknown = {};
        if (path === '/auth/refresh')
            body = { accessToken: 'test-access', user };
        else if (path === '/rbac/effective')
            body = { permissions: { dashboard: 'read' }, workspace: 'standard' };
        else if (path === '/announcements/feed')
            body = { rows: [{ ...post, unread: !read }], nextCursor: null, total: 1, unreadCount: read ? 0 : 1, canManage: false };
        else if (path === '/announcements/post1')
            body = { ...post, unread: !read };
        else if (path === '/announcements/post1/likes')
            body = { rows: [
                { id: 'like1', name: 'Anita Rao', role: 'mr', designation: 'Medical Representative', likedAt: '2026-09-26T10:00:00Z' },
                { id: 'like2', name: 'Suresh Kumar', role: 'manager', designation: null, likedAt: '2026-09-26T09:00:00Z' },
            ], nextCursor: null, total: 2 };
        else if (path === '/announcements/post1/read') {
            read = true;
            readBody = route.request().postDataJSON();
            body = { unreadCount: 0 };
        }
        else if (path === '/announcements/post1/comments') {
            if (route.request().method() === 'POST')
                return route.fulfill({ status: 503, json: { message: 'Service unavailable. Please retry.' } });
            body = { rows: [], nextCursor: null };
        }
        else if (path === '/notifications')
            body = { rows: [], unreadCount: 0 };
        await route.fulfill({ json: body });
    });
    await page.goto('/notices');
    await expect(page.getByRole('heading', { name: 'Company Updates' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Unread (1)', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New update', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '2 likes', exact: true }).click();
    const likes = page.getByRole('dialog', { name: 'Liked by' });
    await expect(likes.getByText('Anita Rao', { exact: true })).toBeVisible();
    await expect(likes.getByText('Medical Representative', { exact: true })).toBeVisible();
    await expect(likes.getByText('Suresh Kumar', { exact: true })).toBeVisible();
    await likes.getByRole('button', { name: 'Close dialog' }).click();
    await page.getByRole('button', { name: 'Read update', exact: true }).click();
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    await expect.poll(() => readBody).toEqual({ revision: 2 });
    await drawer.getByRole('textbox', { name: 'Comment', exact: true }).fill('Please keep this comment after a failed save.');
    await drawer.getByRole('button', { name: 'Post comment' }).click();
    await expect(drawer.getByRole('alert')).toContainText('Service unavailable');
    await expect(drawer.getByRole('textbox', { name: 'Comment', exact: true })).toHaveValue('Please keep this comment after a failed save.');
    await expect(page.getByRole('button', { name: 'Unread (0)', exact: true })).toBeVisible();
});

test('attachments are compact, uploads are visible and failed videos cannot loop ticket requests', async ({ page, context }, testInfo) => {
    test.setTimeout(180000);
    const user = { id: 'admin', tenantId: 'tenant', name: 'Admin', email: 'admin@example.test', role: 'admin', permissions: [] };
    await context.addCookies([{ name: 'pr_sess', value: 'test', url: 'http://localhost:3000' }]);
    await page.addInitScript(user => localStorage.setItem('pr_auth', JSON.stringify({ state: { user, accessToken: null }, version: 0 })), user);
    const file = { id: 'video1', filename: 'company-news.mp4', kind: 'video', contentType: 'video/mp4', size: 1048576 };
    const post = { id: 'post1', title: 'Video announcement', body: 'Watch the company news.', category: 'news', authorName: 'Admin', audience: 'all', pinned: false, isPublished: true, archived: false, commentsEnabled: true, version: 1, publicationRevision: 1, publishedAt: '2026-09-26T10:00:00Z', createdAt: '2026-09-26T10:00:00Z', expiresOn: null, unread: false, liked: false, likeCount: 0, commentCount: 0, attachments: [file], capabilities: { manage: true, like: true, comment: true } };
    let tickets = 0;
    let streams = 0;
    await page.route('**/api/v1/**', async route => {
        const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
        let body: unknown = {};
        if (path === '/auth/refresh') body = { accessToken: 'test-access', user };
        else if (path === '/rbac/effective') body = { permissions: { dashboard: 'full' }, workspace: 'standard' };
        else if (path === '/announcements/feed') body = { rows: [post], nextCursor: null, total: 1, unreadCount: 0, canManage: true };
        else if (path === '/notifications') body = { rows: [], unreadCount: 0 };
        else if (path.endsWith('/ticket')) { tickets++; body = { path: `/announcements/attachments/video1/file?ticket=${tickets}`, expiresIn: 300 }; }
        else if (path.endsWith('/file')) { streams++; return route.fulfill({ status: 503, json: { message: 'Storage temporarily unavailable' } }); }
        else if (path === '/announcements/attachments/upload') body = { id: 'image1', filename: 'offer.png', kind: 'image', contentType: 'image/png', size: 2000 };
        await route.fulfill({ json: body });
    });
    const response = await page.goto('/notices');
    expect(response?.headers()['content-security-policy']).toContain('media-src');
    await expect(page.getByRole('button', { name: 'Play video' })).toBeVisible();
    expect(tickets).toBe(0); // No autoplay, media requests or short-lived tickets while scrolling.
    const search = await page.getByRole('searchbox').boundingBox();
    expect(search!.width).toBeGreaterThan(200);
    await page.screenshot({ path: testInfo.outputPath('compact-feed.png') });
    await page.getByRole('button', { name: 'Play video' }).click();
    await expect(page.getByRole('article').getByRole('alert')).toContainText('Video could not play');
    expect(streams).toBeGreaterThan(0); // CSP allowed the API media request to reach the server.
    expect(tickets).toBe(1);
    await page.getByRole('button', { name: 'Retry attachment' }).click();
    await expect(page.getByRole('article').getByRole('alert')).toContainText('Video could not play');
    expect(tickets).toBe(2);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const composer = page.getByRole('dialog');
    await expect(composer.getByRole('button', { name: 'Choose files' })).toBeVisible();
    await expect(composer.getByText('company-news.mp4', { exact: true })).toBeVisible();
    await expect(composer.getByText('Video · 1.0 MB · Ready')).toBeVisible();
    await composer.getByLabel('Choose attachments').setInputFiles({ name: 'offer.png', mimeType: 'image/png', buffer: Buffer.from('test upload') });
    await expect(composer.getByText('offer.png', { exact: true })).toBeVisible();
    await expect(composer.getByText('(2/5)', { exact: true })).toBeVisible();
    await expect(composer.getByText('No file chosen')).toHaveCount(0);
    expect(tickets).toBe(2); // Opening/editing/uploading did not restart a failed player.
    await page.screenshot({ path: testInfo.outputPath('attachments-composer.png') });
});

test('web shows one ten-item page and navigates with server cursors', async ({ page, context }) => {
    test.setTimeout(180000);
    const user = { id: 'reader', tenantId: 'tenant', name: 'Reader', email: 'reader@example.test', role: 'mr', permissions: [] };
    await context.addCookies([{ name: 'pr_sess', value: 'test', url: 'http://localhost:3000' }]);
    await page.addInitScript(user => localStorage.setItem('pr_auth', JSON.stringify({ state: { user, accessToken: null }, version: 0 })), user);
    const makePost = (i: number) => ({ id: `post${i}`, title: `Update ${i}`, body: `Body ${i}`, category: 'news', authorName: 'Admin', audience: 'all', pinned: false, isPublished: true, archived: false, commentsEnabled: true, version: 1, publicationRevision: 1, publishedAt: '2026-09-26T10:00:00Z', createdAt: '2026-09-26T10:00:00Z', expiresOn: null, unread: false, liked: false, likeCount: 0, commentCount: 0, attachments: [], capabilities: { manage: false, like: true, comment: true } });
    const cursors: Array<string | null> = [];
    await page.route('**/api/v1/**', async route => {
        const url = new URL(route.request().url());
        const path = url.pathname.replace('/api/v1', '');
        let body: unknown = {};
        if (path === '/auth/refresh') body = { accessToken: 'test-access', user };
        else if (path === '/rbac/effective') body = { permissions: { dashboard: 'read' }, workspace: 'standard' };
        else if (path === '/announcements/feed') {
            if (url.searchParams.get('limit') === '1') body = { rows: [], nextCursor: null, total: 11, unreadCount: 0, canManage: false };
            else {
                const cursor = url.searchParams.get('cursor');
                cursors.push(cursor);
                body = cursor === 'post10'
                    ? { rows: [makePost(11)], nextCursor: null, total: 11, unreadCount: 0, canManage: false }
                    : { rows: Array.from({ length: 10 }, (_, i) => makePost(i + 1)), nextCursor: 'post10', total: 11, unreadCount: 0, canManage: false };
            }
        } else if (path === '/notifications') body = { rows: [], unreadCount: 0 };
        await route.fulfill({ json: body });
    });
    await page.goto('/notices');
    await expect(page.getByText('Showing 1–10 of 11 · Page 1')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Update 1', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Update 11', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByText('Showing 11–11 of 11 · Page 2')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Update 11', exact: true })).toBeVisible();
    expect(cursors).toEqual([null, 'post10']);
    await page.getByRole('button', { name: 'Previous', exact: true }).click();
    await expect(page.getByText('Showing 1–10 of 11 · Page 1')).toBeVisible();
    expect(cursors).toEqual([null, 'post10']); // Previous uses the cached page.
});
