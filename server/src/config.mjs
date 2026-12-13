// 환경 변수에서 설정을 읽는다. 비밀 값은 .env에만 두고 커밋하지 않는다 (.env.example 참고).
import { resolveRulesPath } from './rules.mjs';

export function loadConfig(env = process.env) {
  const num = (k, d) => (env[k] === undefined || env[k] === '' ? d : Number(env[k]));
  const bool = (k, d) => (env[k] === undefined || env[k] === '' ? d : env[k] === 'true' || env[k] === '1');
  return {
    host: env.HOST || '127.0.0.1',
    port: num('PORT', 8787),
    databaseUrl: env.DATABASE_URL || 'postgres:///gps',
    mediaDir: env.MEDIA_DIR || './media',
    kakaoRestKey: env.KAKAO_REST_KEY || '',
    sessionTtlDays: num('SESSION_TTL_DAYS', 14),
    cookieSecure: bool('COOKIE_SECURE', true),       // ngrok은 https라 운영에서는 true
    trustProxy: bool('TRUST_PROXY', true),           // nginx 뒤에서만 돈다
    maxUploadMb: num('MAX_UPLOAD_MB', 15),
    imageMaxEdge: num('IMAGE_MAX_EDGE', 1600),
    imageQuality: num('IMAGE_QUALITY', 80),
    routeDebounceMs: num('ROUTE_DEBOUNCE_MS', 2000),
    loginMaxFailures: num('LOGIN_MAX_FAILURES', 5),
    loginWindowMin: num('LOGIN_WINDOW_MIN', 15),
    rulesPath: resolveRulesPath(env.RULES_PATH),   // 판정 상수, 기본 ../contracts/rules.json (server/ 기준)
  };
}
