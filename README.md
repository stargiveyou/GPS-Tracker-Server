# GPS 근접 안내 앱 - 맥미니 서버

관리자가 등록한 지점에 차로 다가가면 그 지점의 안내를 보여 주는 앱의 서버 쪽이다. 맥미니에서 돌리는 부분만 담았다.

| 폴더 | 내용 |
| --- | --- |
| `server/` | API 서버(Node 22+, PostgreSQL), nginx 설정 예시, launchd, 백업·복원 시험 |
| `admin-web/` | 관리자 웹(React + Vite + 카카오맵). nginx가 `/` 에서 빌드 결과를 서빙 |
| `contracts/` | DB 스키마, API 형식, 판정 상수(`rules.json`). 서버가 `../contracts/rules.json`을 읽으므로 `server/` 옆에 있어야 한다 |
| `docs/tasks/` | 맥미니 설정 체크리스트, M1 확인 체크리스트 |

## 시작

```bash
git clone https://github.com/stargiveyou/GPS-Tracker-Server.git ~/gps
```

그다음 [docs/tasks/macmini-server-checklist.md](docs/tasks/macmini-server-checklist.md)를 위에서부터 따라 한다.

## 지키는 것

- 공개 저장소다. `.env`, `backup.env`, `.env.local`, 카카오 키, DB 비밀번호를 커밋하지 않는다.
- DB(5432)와 API(8787)는 127.0.0.1에서만 듣는다. 밖으로 나가는 길은 nginx → ngrok 하나뿐이다.
- 서버 코드는 Windows 개발 PC에서 고치고 테스트한 뒤 이 저장소로 올린다. 맥미니는 `git pull`로 받는다.

## 예제 코스 (홍성 7곳, 시험용)

관리자 웹 기능 점검(M1-W6 체크리스트 3장)에 쓴다. 실제 운영 코스가 아니다. 6-2와 5는 25m 떨어져 있어 같은 묶음(cluster_key)으로 둔다.

| 지점 | Plus Code | 위도 | 경도 |
| --- | --- | --- | --- |
| 9 | GH8V+4HG | 36.515313 | 126.593953 |
| 8 | GJ83+6C6 | 36.515538 | 126.603516 |
| 7 | GH8X+MFC | 36.516687 | 126.598641 |
| 6-1 | GJ82+423 | 36.515262 | 126.600047 |
| 6-2 | GHGV+5XP | 36.525462 | 126.594953 |
| 5 | GHGW+63G | 36.525562 | 126.595203 |
| 4 | GH9W+5RF | 36.517937 | 126.597047 |
