import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_PROBE_PATHS, verifyAccess } from '../src/access.mjs';
import { fakeFetch } from './helpers.mjs';

const redirectTo = (location) => () => new Response(null, { status: 302, headers: { location } });

test('全パスが Access のログインへ転送されれば合格。Cookie なし・リダイレクトは追わない', async () => {
  const { impl, calls } = fakeFetch(redirectTo('https://yamamon.cloudflareaccess.com/cdn-cgi/access/login/x'));
  const r = await verifyAccess({ hostnames: ['demo.example.com'] }, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(calls.length, DEFAULT_PROBE_PATHS.length);
  assert.equal(calls[0].url, 'https://demo.example.com/');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.headers.cookie, undefined);
});

test('中身が返ってきたら不合格', async () => {
  const { impl } = fakeFetch(() => new Response('secret', { status: 200 }));
  const r = await verifyAccess({ hostnames: ['demo.example.com'], probePaths: ['/'] }, { fetchImpl: impl });
  assert.equal(r.ok, false);
  assert.match(r.results[0].detail, /保護されていません/);
});

test('一部のパスだけ漏れていても不合格', async () => {
  const { impl } = fakeFetch((url) =>
    url.endsWith('/index.html')
      ? new Response('x', { status: 200 })
      : new Response(null, { status: 302, headers: { location: 'https://t.cloudflareaccess.com/login' } }),
  );
  const r = await verifyAccess({ hostnames: ['demo.example.com'] }, { fetchImpl: impl });
  assert.equal(r.ok, false);
  assert.equal(r.results.filter((x) => !x.ok).length, 1);
});

test('Access 以外への転送・Location なし・似せたドメインは不合格', async () => {
  for (const location of ['https://example.com/login', 'https://cloudflareaccess.com.evil.example/', 'https://cloudflareaccess.com/']) {
    const { impl } = fakeFetch(redirectTo(location));
    const r = await verifyAccess({ hostnames: ['a.example.com'], probePaths: ['/'] }, { fetchImpl: impl });
    assert.equal(r.ok, false, location);
  }
  const { impl } = fakeFetch(() => new Response(null, { status: 302 }));
  const r = await verifyAccess({ hostnames: ['a.example.com'], probePaths: ['/'] }, { fetchImpl: impl });
  assert.match(r.results[0].detail, /Location なし/);
});

test('403 などリダイレクト以外は保護を確認できないので不合格', async () => {
  const { impl } = fakeFetch(() => new Response(null, { status: 403 }));
  const r = await verifyAccess({ hostnames: ['a.example.com'], probePaths: ['/'] }, { fetchImpl: impl });
  assert.equal(r.ok, false);
  assert.match(r.results[0].detail, /確認できません/);
});

test('接続エラーと不正なホスト名は不合格。対象が空なら合格にしない', async () => {
  const { impl } = fakeFetch(() => {
    throw new Error('ENOTFOUND');
  });
  const r = await verifyAccess({ hostnames: ['a.example.com', 'bad host'], probePaths: ['/'] }, { fetchImpl: impl });
  assert.equal(r.ok, false);
  assert.match(r.results[0].detail, /ENOTFOUND/);
  assert.match(r.results[1].detail, /不正/);
  assert.equal((await verifyAccess({ hostnames: [] }, { fetchImpl: impl })).ok, false);
});
