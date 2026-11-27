# 단민 앱 포털 (`danmin-apps`)

두 대의 시놀로지 NAS(**DS1019+** `192.168.0.44` · **DS920+** `192.168.0.96`)에 직접 개발·설치한 모든 웹 애플리케이션과 핵심 인프라 서비스의 **공식 HTTPS 도메인 주소** 및 **사내 보안망 우회(Vercel) 주소**를 한 페이지에서 확인·검색·복사·실행할 수 있는 초경량 통합 PWA 런처입니다.

---

## 🌐 서비스 접속 주소

| 구분 | 접속 URL | 비고 |
| --- | --- | --- |
| **🏠 공식 도메인 (외부·모바일)** | [https://apps.danminlove.com](https://apps.danminlove.com) | DS1019+ NPM · Let's Encrypt 공인 SSL (TLS 1.3 · HTTP/2) |
| **🏢 사내망 우회 준비 (Vercel)** | `vercel.json` 포함 (`apps-danminlove.vercel.app`) | Vercel Import 후 즉시 활성화 가능 |

---

## ✨ 핵심 기능

1. **DS1019+ · DS920+ 전수 앱 한눈에 보기 (총 36종)**
   - **직접 개발 앱 (17종)**: 시방서 스마트 뷰어, 도면 스마트 뷰어, 주간 시공현황 보고, 현장 엔지니어링 툴킷, 우리가족챙기기, 하루맞춤, 하루전기, AI 판례 검색(LawFinder), 업무 자동화 대시보드, 커뮤니티·위젯 프록시, 시공 리포트 분석, 로또/족보 API, P&ID 분석기, 구글포토 가족 백업, 토끼 다운로더, 단민 앱 포털.
   - **NAS 인프라·운영 도구 (19종)**: 양쪽 DSM·Portainer·NPM·n8n·Grafana·InfluxDB·Dozzle·Glances·FileBrowser·Plex·MeTube·qBittorrent·AriaNg·Authelia·VS Code·JupyterLab·ipTIME.
2. **주소 중심 UX (카드 뷰 ↔ 한눈에 주소표 뷰)**
   - 모든 카드에 실제 접속 도메인 주소를 모노스페이스로 명시하고 **원클릭 복사**, **새 창 열기**, **🏢 사내망(Vercel) 바로가기** 버튼을 함께 제공합니다.
   - `☰ 주소표` 모드(단축키 `V`)로 전환하면 스크롤을 최소화하여 한 화면에 전체 앱 주소를 표 형태로 확인할 수 있습니다.
3. **실시간 서버 헬스체크 (No Mock Data)**
   - 서버가 내부 LAN(`192.168.0.44` / `192.168.0.96`) 우선 ➔ 공인 HTTPS 폴백 방식으로 전 앱의 실제 HTTP 응답 코드와 지연시간(ms)을 병렬 측정합니다 (SSRF Allowlist 보호 + 25초 캐시).
4. **모바일·PC 반응형 듀얼 최적화 (공통 지침 원칙 15·16·17·19 준수)**
   - **상단 메뉴바 접기 (`Alt+H`)**: 40px 미니멀 1행 요약바로 전환 (`localStorage` 영속화).
   - **Zen 몰입형 전체화면 (`Alt+F` / `ESC`)**: 100vw × 100vh 전체창 + 플로팅 복귀 버튼.
   - **PC 와이드 4~5열 그리드 & 키보드 단축키 (`/`, `Alt+H`, `Alt+F`, `V`, `R`, `ESC`)**.
   - **모바일 상세 필터 자동 접힘 & 슬라이드업 바텀시트 (`90dvh`, `safe-area-inset-bottom`)**.
   - **PWA 완비**: 무캐시 `manifest.json`, Network-First `sw.js`, PNG 아이콘(`180/192/512`), 브라우저별 설치 가이드, 실시간 버전 롤오버 & `#modalWhatsNew`.
5. **웹 UI 앱 관리 (관리자 PIN + 감사 로그)**
   - 신규 시놀로지 앱을 추가 배포했을 때 코드 수정 없이 웹 UI(`[＋ 앱 추가]`)에서 바로 주소를 등록·수정·삭제할 수 있으며, 영구 도커 볼륨(`/app/data/apps.json`) 및 감사 로그(`/app/data/audit.json`)에 안전하게 기록됩니다.

---

## 🛠️ 아키텍처 & 리소스 효율

- **런타임**: Zero-Dependency Node.js 20 (`node:20-alpine`, 외부 npm 패키지 0개 ➔ 보안 취약점 0건)
- **컨테이너**: Synology DS1019+ Portainer (`8096:80`, `mem_limit: 128m`, 상시 RAM ~25MB)

## 🧪 로컬 검증

```bash
node --check server.js lib/store.js lib/health.js public/static/app.js public/sw.js
node --test tests/server.test.js
```
