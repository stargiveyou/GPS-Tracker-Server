// 실제 PostgreSQL(임시 클러스터)에 붙여 API 전체를 돌려 보는 통합 테스트
import { test as baseTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startTestDb, hasPostgres, requirePostgres, pgBinDirs } from './support/testDb.mjs';
import { createApp } from '../src/app.mjs';
import { loadConfig } from '../src/config.mjs';
import { hashPassword } from '../src/auth.mjs';
import { createMediaStore } from '../src/services/media.mjs';
import { loadRules } from '../src/rules.mjs';

const rules = loadRules();

// sharp: 서버 폴더에 설치돼 있으면 그것을, 없으면 이 작업 환경의 전역 설치본을 쓴다
async function loadSharp() {
  try { return (await import('sharp')).default; } catch { /* 없음 */ }
  for (const dir of ['/opt/npm-tools/node_modules']) {
    try { return createRequire(path.join(dir, 'x.js'))('sharp'); } catch { /* 없음 */ }
  }
  return null;
}

// 예제 코스 (홍성 7곳). 6-2와 5는 25m 떨어진 묶음
const EXAMPLE = [
  ['9', 36.515313, 126.593953], ['8', 36.515538, 126.603516], ['7', 36.516687, 126.598641],
  ['6-1', 36.515262, 126.600047], ['6-2', 36.525462, 126.594953], ['5', 36.525562, 126.595203],
  ['4', 36.517937, 126.597047],
];

// PostgreSQL 바이너리(initdb, pg_ctl, createdb)가 없으면 실패 대신 skip 한다 (README '테스트').
// REQUIRE_PG=1이면 skip 하지 않고 실패한다 (맥미니에서 통합 테스트가 몰래 빠지지 않게)
const PG_READY = hasPostgres();
// test(name, fn) 와 test(name, { skip }, fn) 둘 다 받는다. 옵션을 넘긴 테스트의 본문이 빠지지 않게 한다
const test = (name, opts, fn) => {
  if (typeof opts === 'function') { fn = opts; opts = {}; }
  return baseTest(name, { ...opts, skip: PG_READY ? (opts.skip || false) : 'PostgreSQL 없음' }, fn);
};
if (requirePostgres() && !PG_READY) {
  baseTest('REQUIRE_PG=1: PostgreSQL 바이너리가 있어야 한다', () => {
    assert.fail(`initdb/pg_ctl/createdb를 찾지 못했다. PG_BIN 환경 변수로 bin 폴더를 지정한다. 찾아본 곳: ${pgBinDirs().join(', ')}, PATH`);
  });
}

const sharp = await loadSharp();
let pg; let server; let base; let app; let mediaDir;
const directionCalls = [];
let directionsMode = 'ok';
const fakeDirections = async (from, to) => {
  directionCalls.push({ from, to });
  if (directionsMode === 'fail') throw new Error('kakao down');
  const d = Math.round(Math.hypot((to.lat - from.lat) * 111000, (to.lng - from.lng) * 89000) * 1.3);
  return { distance_m: directionsMode === 'far' ? d * 10 + 5000 : d, duration_s: Math.round(d / 8),
    path: [[from.lng, from.lat], [(from.lng + to.lng) / 2, (from.lat + to.lat) / 2], [to.lng, to.lat]] };
};
const fakeFetch = async (url) => {
  const u = String(url);
  const redirect = (loc) => new Response(null, { status: 302, headers: { location: loc } });
  if (u.startsWith('https://maps.app.goo.gl/abc')) return redirect('https://www.google.com/maps/place/X/@36.51,126.59,17z/data=!3d36.515313!4d126.593953');
  if (u.startsWith('https://maps.app.goo.gl/evil')) return redirect('http://169.254.169.254/latest/meta-data');
  return new Response('ok', { status: 200 });
};

let cookie = '';
async function api(method, p, { body, headers = {}, raw, auth = true, admin = true } = {}) {
  const h = { ...headers };
  if (auth && cookie) h.cookie = cookie;
  if (admin) h['x-gps-admin'] = '1';
  let payload;
  if (raw) { payload = raw; } else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
  const res = await fetch(base + p, { method, headers: h, body: payload });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
}

before(async () => {
  if (!PG_READY) return;
  pg = await startTestDb();
  mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gps-media-'));
  const config = { ...loadConfig({}), cookieSecure: false, routeDebounceMs: 0, loginMaxFailures: 3, mediaDir };
  app = createApp({
    db: pg.db, config, rules, directions: fakeDirections, fetchImpl: fakeFetch, log: (m) => { if (process.env.DEBUG_LOG) console.error('LOG', m); },
    media: createMediaStore({ mediaDir, maxEdge: 1600, quality: 80, sharpImpl: sharp ?? undefined }),
  });
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await pg.db.query('insert into admins (email, password_hash) values ($1, $2)',
    ['husky@example.com', await hashPassword('correct-horse-battery')]);
});

after(async () => {
  if (!PG_READY) return;
  await app?.idle();
  server?.close();
  await pg?.stop();
  fs.rmSync(mediaDir, { recursive: true, force: true });
});

const version = async () => (await api('GET', '/api/version', { auth: false, admin: false })).body.version;
const bundle = async () => (await api('GET', '/api/bundle', { auth: false, admin: false })).body;

let groupId; const spotIds = {};

test('공개 API는 로그인 없이 열리고, 처음 버전은 1', async () => {
  assert.equal((await api('GET', '/api/health', { auth: false, admin: false })).status, 200);
  const v = await api('GET', '/api/version', { auth: false, admin: false });
  assert.deepEqual(v.body, { version: 1, min_app_version: '1.0.0' });
  assert.deepEqual((await bundle()).groups, []);
});

test('관리자 API는 로그인과 X-GPS-Admin 헤더가 필요하다', async () => {
  assert.equal((await api('GET', '/api/admin/groups', { auth: false })).status, 401);
  const noHeader = await api('POST', '/api/admin/groups', { body: { title: 'x' }, admin: false });
  assert.equal(noHeader.status, 403);
});

test('로그인 실패가 쌓이면 그 IP는 잠긴다', async () => {
  const h = { 'x-forwarded-for': '203.0.113.9' };
  for (let i = 0; i < 3; i++) {
    const r = await api('POST', '/api/admin/login', { body: { email: 'husky@example.com', password: 'wrong-password' }, headers: h, auth: false });
    assert.equal(r.status, 401);
  }
  const locked = await api('POST', '/api/admin/login', { body: { email: 'husky@example.com', password: 'correct-horse-battery' }, headers: h, auth: false });
  assert.equal(locked.status, 429);
});

test('로그인하면 HttpOnly 세션 쿠키를 받는다', async () => {
  const r = await api('POST', '/api/admin/login', {
    body: { email: 'HUSKY@example.com', password: 'correct-horse-battery' }, auth: false });
  assert.equal(r.status, 200);
  const set = r.headers.get('set-cookie');
  assert.match(set, /gps_session=.+; HttpOnly; Path=\/api\/admin; SameSite=Strict/);
  cookie = set.split(';')[0];
  assert.equal((await api('GET', '/api/admin/me')).body.email, 'husky@example.com');
  const sessions = (await pg.db.query('select token_hash from sessions')).rows;
  assert.ok(sessions.every((s) => !cookie.includes(s.token_hash)), 'DB에는 토큰 원문이 없다');
});

test('코스와 지점을 만들면 draft로 시작하고 앱에는 안 보인다', async () => {
  const g = await api('POST', '/api/admin/groups', { body: { title: '예제 코스', road_profile: 'national', status: 'active' } });
  assert.equal(g.status, 201);
  assert.equal(g.body.status, 'draft');
  groupId = g.body.id;
  for (const [code, lat, lng] of EXAMPLE) {
    const s = await api('POST', `/api/admin/groups/${groupId}/spots`, {
      body: { code, name: `지점 ${code}`, lat, lng, summary: `${code} 설명`, cluster_key: ['6-2', '5'].includes(code) ? 'c65' : null } });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    assert.equal(s.body.status, 'draft');
    spotIds[code] = s.body.id;
  }
  assert.equal(await version(), 1);
  assert.deepEqual((await bundle()).groups, []);
});

test('입력 검증: 반경, 번호 중복, 모르는 필드', async () => {
  const bad = await api('PATCH', `/api/admin/spots/${spotIds['9']}`, { body: { enter_radius: 200, exit_radius: 150 } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /이탈 반경은 진입 반경보다/);
  const range = await api('PATCH', `/api/admin/spots/${spotIds['9']}`, { body: { enter_radius: 10 } });
  assert.equal(range.status, 400);
  const dup = await api('POST', `/api/admin/groups/${groupId}/spots`, { body: { code: '9', name: 'x', lat: 36.5, lng: 126.6 } });
  assert.equal(dup.status, 409);
  const unknown = await api('PATCH', `/api/admin/spots/${spotIds['9']}`, { body: { group_id: groupId } });
  assert.equal(unknown.status, 400);
  const notFound = await api('GET', '/api/admin/spots/not-a-uuid');
  assert.equal(notFound.status, 404);
});

test('이탈 반경 검사: 진입 반경을 비운 지점은 코스 도로 유형 프리셋과 비교한다 (api.md 2026-12-13)', async () => {
  const preset = (p) => rules.road_profiles[p].enter_radius_m;
  const n = preset('national'); const h = preset('highway'); const c = preset('city');
  const minR = rules.enter_radius_range_m.min;
  assert.ok(c < n && n + 30 < h, '시험 데이터 전제');
  const g = await api('POST', '/api/admin/groups', { body: { title: '반경 검사 코스', road_profile: 'national' } });
  assert.equal(g.status, 201);
  const gid = g.body.id;
  const at = { lat: 36.52, lng: 126.6 };

  // POST spots: 진입 반경이 비어 있으면 프리셋(국도)과 비교
  const badPost = await api('POST', `/api/admin/groups/${gid}/spots`, { body: { code: 'A', name: 'a', ...at, exit_radius: n } });
  assert.equal(badPost.status, 400, JSON.stringify(badPost.body));
  assert.equal(badPost.body.field, 'exit_radius');
  assert.equal(badPost.body.constraint, 'exit_gt_enter');
  assert.match(badPost.body.error, /이탈 반경은 진입 반경보다/);
  assert.match(badPost.body.error, new RegExp(rules.road_profiles.national.label));
  const a = await api('POST', `/api/admin/groups/${gid}/spots`, { body: { code: 'A', name: 'a', ...at, exit_radius: n + 30 } });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  // 진입 반경을 정하면 그 값과 비교한다
  const b = await api('POST', `/api/admin/groups/${gid}/spots`, { body: { code: 'B', name: 'b', ...at, enter_radius: minR, exit_radius: n } });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  const cSpot = await api('POST', `/api/admin/groups/${gid}/spots`, { body: { code: 'C', name: 'c', ...at } });
  assert.equal(cSpot.status, 201, '반경을 모두 비우면 항상 통과');

  // PATCH spots: 저장될 값(요청 + 지금 값)으로 검사
  const badPatch = await api('PATCH', `/api/admin/spots/${a.body.id}`, { body: { exit_radius: n } });
  assert.equal(badPatch.status, 400);
  assert.equal(badPatch.body.field, 'exit_radius');
  assert.equal(badPatch.body.constraint, 'exit_gt_enter');
  const clearEnter = await api('PATCH', `/api/admin/spots/${b.body.id}`, { body: { enter_radius: null } });
  assert.equal(clearEnter.status, 400, '진입 반경을 비우면 남은 이탈 반경을 프리셋과 비교');
  assert.equal(clearEnter.body.constraint, 'exit_gt_enter');
  assert.equal((await api('GET', `/api/admin/spots/${b.body.id}`)).body.enter_radius, minR, '막힌 변경은 저장되지 않는다');
  assert.equal((await api('PATCH', `/api/admin/spots/${a.body.id}`, { body: { name: 'a2' } })).status, 200);
  assert.equal((await api('PATCH', `/api/admin/spots/${cSpot.body.id}`, { body: { exit_radius: n + 1 } })).status, 200);

  // PATCH groups road_profile: 새 프리셋 기준 위반 지점이 있으면 막고 지점을 알려 준다
  const badProfile = await api('PATCH', `/api/admin/groups/${gid}`, { body: { road_profile: 'highway' } });
  assert.equal(badProfile.status, 400, JSON.stringify(badProfile.body));
  assert.equal(badProfile.body.field, 'road_profile');
  assert.equal(badProfile.body.constraint, 'exit_gt_enter');
  assert.deepEqual(badProfile.body.spots, [
    { id: a.body.id, code: 'A', exit_radius: n + 30, enter_radius: h },
    { id: cSpot.body.id, code: 'C', exit_radius: n + 1, enter_radius: h },
  ]);
  assert.match(badProfile.body.error, /A\(이탈/);
  assert.match(badProfile.body.error, /C\(이탈/);
  assert.equal((await api('GET', `/api/admin/groups/${gid}`)).body.road_profile, 'national', '막힌 변경은 저장되지 않는다');
  const withTitle = await api('PATCH', `/api/admin/groups/${gid}`, { body: { title: '바뀌면 안 됨', road_profile: 'highway' } });
  assert.equal(withTitle.status, 400);
  assert.equal((await api('GET', `/api/admin/groups/${gid}`)).body.title, '반경 검사 코스', '같은 요청의 다른 필드도 저장되지 않는다');
  // 같은 도로 유형을 다시 보내거나, 더 작은 프리셋으로 바꾸는 것은 통과
  assert.equal((await api('PATCH', `/api/admin/groups/${gid}`, { body: { road_profile: 'national', title: '반경 검사 코스' } })).status, 200);
  assert.equal((await api('PATCH', `/api/admin/groups/${gid}`, { body: { road_profile: 'city' } })).status, 200);

  // 위반 지점을 고치면 바꿀 수 있다
  assert.equal((await api('PATCH', `/api/admin/spots/${a.body.id}`, { body: { exit_radius: null } })).status, 200);
  assert.equal((await api('PATCH', `/api/admin/spots/${cSpot.body.id}`, { body: { exit_radius: h + 1 } })).status, 200);
  const okProfile = await api('PATCH', `/api/admin/groups/${gid}`, { body: { road_profile: 'highway' } });
  assert.equal(okProfile.status, 200, JSON.stringify(okProfile.body));
  assert.equal(okProfile.body.road_profile, 'highway');
  const badHighway = await api('POST', `/api/admin/groups/${gid}/spots`, { body: { code: 'D', name: 'd', ...at, exit_radius: h } });
  assert.equal(badHighway.status, 400);
  assert.match(badHighway.body.error, new RegExp(`진입 ${h}m`));

  // 코스 복제는 도로 유형과 반경을 그대로 옮기므로 위반이 생기지 않는다
  const dup = await api('POST', `/api/admin/groups/${gid}/duplicate`, { body: {} });
  assert.equal(dup.status, 201);
  await app.idle();
  const copy = (await api('GET', `/api/admin/groups/${dup.body.id}`)).body;
  assert.equal(copy.road_profile, 'highway');
  assert.deepEqual(copy.spots.map((s) => [s.code, s.enter_radius, s.exit_radius]),
    [['A', null, null], ['B', minR, n], ['C', null, h + 1]]);
});

test('공개 지점이 2곳 미만이면 코스를 공개할 수 없다', async () => {
  await api('PATCH', `/api/admin/spots/${spotIds['9']}`, { body: { status: 'active' } });
  const r = await api('PATCH', `/api/admin/groups/${groupId}`, { body: { status: 'active' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /2곳 이상/);
});

test('지점과 코스를 공개하면 버전이 오르고 묶음에 공개 지점만 담긴다', async () => {
  for (const code of ['8', '7', '6-1', '6-2', '5', '4']) {
    const r = await api('PATCH', `/api/admin/spots/${spotIds[code]}`, { body: { status: 'active' } });
    assert.equal(r.status, 200);
  }
  const before = await version();
  const r = await api('PATCH', `/api/admin/groups/${groupId}`, { body: { status: 'active' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await app.idle();
  assert.ok((await version()) > before);
  const b = await bundle();
  assert.equal(b.groups.length, 1);
  assert.deepEqual(b.groups[0].spots.map((s) => s.code), EXAMPLE.map((e) => e[0]));
  assert.equal(b.groups[0].road_profile, 'national');
});

test('경로: 묶음(6-2·5)은 한 구간으로 보고, 7곳이면 구간은 5개', async () => {
  await app.idle();
  const b = await bundle();
  const legs = b.groups[0].route_legs;
  assert.equal(legs.length, 5);
  assert.ok(legs.every((l) => l.status === 'ok'));
  assert.ok(legs.some((l) => l.to_spot === spotIds['6-2']), '묶음에는 첫 지점(6-2)으로 들어간다');
  assert.ok(legs.some((l) => l.from_spot === spotIds['5']), '묶음에서는 마지막 지점(5)에서 나온다');
  assert.ok(!legs.some((l) => l.from_spot === spotIds['6-2'] && l.to_spot === spotIds['5']));
});

test('ETag가 같으면 304로 본문 없이 답한다 (ngrok 데이터 한도)', async () => {
  const first = await fetch(`${base}/api/bundle`);
  const etag = first.headers.get('etag');
  await first.text();
  const second = await fetch(`${base}/api/bundle`, { headers: { 'if-none-match': etag } });
  assert.equal(second.status, 304);
  assert.equal(await second.text(), '');
});

test('순서 저장: 묶음이 떨어지면 막고, 정상 저장은 버전을 한 번만 올린다', async () => {
  const ids = EXAMPLE.map((e) => spotIds[e[0]]);
  const broken = [ids[4], ids[0], ids[5], ids[1], ids[2], ids[3], ids[6]];
  const r1 = await api('PUT', `/api/admin/groups/${groupId}/order`, { body: { ids: broken } });
  assert.equal(r1.status, 400);
  assert.match(r1.body.error, /묶음/);
  const missing = await api('PUT', `/api/admin/groups/${groupId}/order`, { body: { ids: ids.slice(1) } });
  assert.equal(missing.status, 400);
  await app.idle();
  const before = await version();
  const reordered = [ids[6], ids[4], ids[5], ids[0], ids[1], ids[2], ids[3]];
  const r2 = await api('PUT', `/api/admin/groups/${groupId}/order`, { body: { ids: reordered } });
  assert.equal(r2.status, 200);
  assert.equal(await version(), before + 1, '여러 행이 바뀌어도 한 트랜잭션이면 +1');
  await app.idle();
  const b = await bundle();
  assert.deepEqual(b.groups[0].spots.map((s) => s.code), ['4', '6-2', '5', '9', '8', '7', '6-1']);
  assert.equal(b.groups[0].route_legs.length, 5);
});

test('길찾기가 실패하거나 직선의 3배를 넘으면 "needs_check"', async () => {
  directionsMode = 'far';
  let r = await api('POST', `/api/admin/groups/${groupId}/routes/recompute`, { body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.needs_check, 5);
  directionsMode = 'fail';
  r = await api('POST', `/api/admin/groups/${groupId}/routes/recompute`, { body: {} });
  assert.equal(r.body.needs_check, 5);
  directionsMode = 'ok';
  r = await api('POST', `/api/admin/groups/${groupId}/routes/recompute`, { body: {} });
  assert.equal(r.body.needs_check, 0);
});

test('해제한 지점은 묶음에서 빠지고, 완전 삭제는 해제 + 번호 확인이 필요하다', async () => {
  const active = await api('DELETE', `/api/admin/spots/${spotIds['4']}`, { body: { confirm: '4' } });
  assert.equal(active.status, 400);
  await api('PATCH', `/api/admin/spots/${spotIds['4']}`, { body: { status: 'inactive' } });
  await app.idle();
  assert.ok(!(await bundle()).groups[0].spots.some((s) => s.code === '4'));
  const wrong = await api('DELETE', `/api/admin/spots/${spotIds['4']}`, { body: { confirm: '5' } });
  assert.equal(wrong.status, 400);
  const ok = await api('DELETE', `/api/admin/spots/${spotIds['4']}`, { body: { confirm: '4' } });
  assert.equal(ok.status, 200);
  assert.equal((await api('GET', `/api/admin/spots/${spotIds['4']}`)).status, 404);
});

test('사진: 줄여서 저장하고 촬영 위치(EXIF)는 지운다', { skip: !sharp && 'sharp 없음' }, async () => {
  const src = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#3a6' } })
    .jpeg().withExif({ IFD0: { Copyright: 'test' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '36/1 30/1 0/1' } })
    .toBuffer();
  assert.ok((await sharp(src).metadata()).exif, '원본에는 EXIF가 있다');
  const r = await api('POST', `/api/admin/spots/${spotIds['9']}/images?caption=정면`, { raw: src, headers: { 'content-type': 'image/jpeg' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.width, 1600);
  const file = path.join(mediaDir, r.body.path);
  assert.ok(fs.existsSync(file));
  const meta = await sharp(fs.readFileSync(file)).metadata();
  assert.equal(meta.exif, undefined, '저장본에 EXIF가 없다');
  await app.idle();
  const b = await bundle();
  const spot9 = b.groups[0].spots.find((s) => s.code === '9');
  assert.equal(spot9.images[0].caption, '정면');

  const notImage = await api('POST', `/api/admin/spots/${spotIds['9']}/images`, { raw: Buffer.from('hello'), headers: { 'content-type': 'image/png' } });
  assert.equal(notImage.status, 400);
  const notImageType = await api('POST', `/api/admin/spots/${spotIds['9']}/images`, { raw: Buffer.from('hello'), headers: { 'content-type': 'text/plain' } });
  assert.equal(notImageType.status, 415);
});

test('코스 복제는 draft로 만들고 사진 파일을 함께 쓴다. 원본을 지워도 복제본 사진은 남는다', { skip: !sharp && 'sharp 없음' }, async () => {
  const dup = await api('POST', `/api/admin/groups/${groupId}/duplicate`, { body: {} });
  assert.equal(dup.status, 201);
  await app.idle();
  const copy = (await api('GET', `/api/admin/groups/${dup.body.id}`)).body;
  assert.equal(copy.status, 'draft');
  assert.match(copy.title, /복사본/);
  assert.equal(copy.spots.length, 6);
  const imgPath = copy.spots.find((s) => s.code === '9').images[0].path;

  const notInactive = await api('DELETE', `/api/admin/groups/${groupId}`, { body: { confirm: '예제 코스' } });
  assert.equal(notInactive.status, 400);
  await api('PATCH', `/api/admin/groups/${groupId}`, { body: { status: 'inactive' } });
  const wrongTitle = await api('DELETE', `/api/admin/groups/${groupId}`, { body: { confirm: '예제' } });
  assert.equal(wrongTitle.status, 400);
  const del = await api('DELETE', `/api/admin/groups/${groupId}`, { body: { confirm: '예제 코스' } });
  assert.equal(del.status, 200);
  assert.ok(fs.existsSync(path.join(mediaDir, imgPath)), '복제본이 쓰는 사진 파일은 남는다');

  const img = copy.spots.find((s) => s.code === '9').images[0];
  await api('DELETE', `/api/admin/images/${img.id}`);
  assert.ok(!fs.existsSync(path.join(mediaDir, imgPath)), '마지막으로 쓰던 행이 지워지면 파일도 지운다');
  assert.deepEqual((await bundle()).groups, []);
});

test('변경 이력에는 관리자 이메일이 남는다', async () => {
  const r = await api('GET', '/api/admin/changes?limit=5');
  assert.equal(r.status, 200);
  assert.ok(r.body.length > 0);
  assert.ok(r.body.every((c) => c.actor === 'husky@example.com'));
});

test('구글 링크 해석: 구글 호스트만 따라가고 좌표를 뽑는다', async () => {
  const ok = await api('POST', '/api/admin/resolve-link', { body: { url: 'https://maps.app.goo.gl/abc' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.lat, 36.515313);
  assert.equal(ok.body.lng, 126.593953);
  const notGoogle = await api('POST', '/api/admin/resolve-link', { body: { url: 'http://127.0.0.1:5432/' } });
  assert.equal(notGoogle.status, 400);
  const evil = await api('POST', '/api/admin/resolve-link', { body: { url: 'https://maps.app.goo.gl/evil' } });
  assert.equal(evil.status, 200);
  assert.equal(evil.body.lat, undefined, '구글 밖으로 넘어가는 주소는 요청하지 않는다');
});

test('로그아웃하면 세션이 사라진다', async () => {
  assert.equal((await api('POST', '/api/admin/logout', { body: {} })).status, 200);
  assert.equal((await api('GET', '/api/admin/me')).status, 401);
});
