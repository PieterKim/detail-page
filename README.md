# Detail Page Transformer

쇼핑몰 상품 상세페이지를 Chrome 확장 프로그램으로 가져와, 이미지 안의 텍스트를 한글·영문으로 번역하고 편집 가능한 캔버스로 변환하는 로컬 도구입니다.

## 핵심 흐름

1. Chrome에서 상품 상세페이지를 열고 확장 프로그램으로 가져옵니다.
2. 상품 관련 이미지를 선별합니다.
3. 번역 방향을 선택해 이미지 번역·배경 복원을 실행합니다.
4. 복원된 이미지와 번역 텍스트가 완료되는 순서대로 캔버스에 표시됩니다.
5. 필요하면 AI 최종 배치 최적화를 실행하거나 직접 편집합니다.
6. PNG/JPG 또는 HTML ZIP으로 내보냅니다.

## 실행

Node.js 20 이상이 필요합니다.

```bash
npm install
npm run dev
```

별도 터미널에서 API 서버를 실행합니다.

```bash
npm run server
```

프론트엔드는 Vite 주소(기본 `http://localhost:5173`), API 서버는 `http://localhost:4174`를 사용합니다.

## 환경 변수

`.env.example`을 참고해 프로젝트 루트에 `.env`를 만듭니다. 실제 API 키는 저장소에 포함하지 않습니다.

```env
OPENAI_API_KEY=your_api_key_here
OPENAI_MODEL=gpt-5-mini
OPENAI_VISION_MODEL=gpt-5.2
OPENAI_IMAGE_MODEL=gpt-image-1.5
TRANSLATION_CONCURRENCY=2
```

`TRANSLATION_CONCURRENCY`는 1~3 범위이며, 기본값은 2입니다.

## Chrome 확장 프로그램 설치

1. Chrome에서 `chrome://extensions`를 엽니다.
2. 개발자 모드를 켭니다.
3. `압축해제된 확장 프로그램을 로드합니다`를 선택합니다.
4. 이 프로젝트의 `chrome-extension` 폴더를 선택합니다.
5. 상세페이지 탭에서 확장 프로그램의 `원본 페이지로 가져오기`를 누릅니다.

## 제한 사항

- 텍스트가 제품 패키지에 직접 인쇄된 경우에는 번역 대상에서 제외할 수 있습니다.
- 배경 복원 속도와 결과 품질은 이미지 복잡도와 이미지 편집 API 응답 시간에 영향을 받습니다.
- 생성 결과는 자동 초안이므로 최종 내보내기 전에 캔버스에서 검토하는 것을 권장합니다.

## 검증 명령

```bash
npm run build
node --check server.mjs
node --check chrome-extension/popup.js
```
