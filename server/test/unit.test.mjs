import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haversine, simplifyPath } from '../src/geo.mjs';
import { buildLegs } from '../src/services/routes.mjs';
import { extractCoords } from '../src/services/links.mjs';
import { splitSql } from '../src/migrate.mjs';
import { clientIp } from '../src/http.mjs';
import { hashPassword, verifyPassword } from '../src/auth.mjs';

test('하버사인: 6-2와 5는 약 25m', () => {
  const d = haversine({ lat: 36.525462, lng: 126.594953 }, { lat: 36.525562, lng: 126.595203 });
  assert.ok(d > 20 && d < 30, String(d));
});

test('경로선 단순화는 양 끝을 지키고 직선 위의 점을 버린다', () => {
  const line = Array.from({ length: 50 }, (_, i) => [126.59 + i * 0.0001, 36.51]);
  const s = simplifyPath(line, 5);
  assert.equal(s.length, 2);
  assert.deepEqual(s[0], [126.59, 36.51]);
});

test('묶음은 연속일 때만 한 구간', () => {
  const p = (id, k) => ({ id, lat: 0, lng: 0, cluster_key: k });
  assert.equal(buildLegs([p('a'), p('b', 'k'), p('c', 'k'), p('d')]).length, 2);
  assert.equal(buildLegs([p('a', 'k'), p('b'), p('c', 'k')]).length, 2);
  assert.deepEqual(buildLegs([p('a')]), []);
});

test('구글 주소에서 좌표와 Plus Code 뽑기', () => {
  assert.deepEqual(extractCoords('https://www.google.com/maps/place/x/@1,2,17z/data=!3d36.5!4d126.6'), { lat: 36.5, lng: 126.6 });
  assert.deepEqual(extractCoords('https://www.google.com/maps/@36.51,126.59,15z'), { lat: 36.51, lng: 126.59 });
  assert.deepEqual(extractCoords('https://www.google.com/maps/search/GH8V%2B4HG'), { plus_code: 'GH8V+4HG' });
  assert.deepEqual(extractCoords('https://www.google.com/maps'), {});
});

test('SQL 나누기는 $$ 본문 안의 ;를 건너뛴다', () => {
  const parts = splitSql(`create table a(x int); -- c;\ncreate function f() returns int language sql as $$ select 1; $$;\ninsert into a values (';');`);
  assert.equal(parts.length, 3);
});

test('접속 IP는 로컬이 아닌 마지막 X-Forwarded-For 값', () => {
  const req = (xff) => ({ headers: { 'x-forwarded-for': xff }, socket: { remoteAddress: '127.0.0.1' } });
  assert.equal(clientIp(req('1.1.1.1, 203.0.113.5, 127.0.0.1'), true), '203.0.113.5');
  assert.equal(clientIp(req('1.1.1.1'), false), '127.0.0.1');
});

test('비밀번호 해시 확인', async () => {
  const h = await hashPassword('correct-horse-battery');
  assert.ok(await verifyPassword('correct-horse-battery', h));
  assert.ok(!(await verifyPassword('wrong', h)));
  await assert.rejects(hashPassword('short'));
});
