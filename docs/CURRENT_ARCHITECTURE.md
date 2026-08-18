# 현재 아키텍처

## 제품 목적

사용자가 열린 쇼핑몰 상세페이지에서 상품 관련 이미지를 가져와, 이미지 안의 원문 텍스트를 다른 언어의 편집 가능한 텍스트 레이어로 변환한다.

## 처리 흐름

```text
Chrome 확장 프로그램
→ 현재 탭의 텍스트·이미지 후보 수집
→ Node API의 상품 콘텐츠 선별
→ 이미지별 OCR·비전 번역·배경 복원
→ 스트리밍으로 이미지별 결과 전달
→ Fabric.js 캔버스 편집
→ PNG/JPG/HTML ZIP 내보내기
```

## 구성 요소

- `src/`: React/Fabric.js 편집기
- `server.mjs`: 로컬 API, OpenAI 호출, OCR 실행, 생성 이미지 제공
- `chrome-extension/`: 열린 Chrome 탭에서 후보 에셋을 가져오는 확장 프로그램
- `ocr/rapid_ocr.py`: RapidOCR 기반 로컬 OCR 실행기
- `ocr/models/`: 한글 OCR 모델과 사전
- `generated/`: 런타임에 만들어지는 복원 배경 이미지. Git에 포함하지 않는다.

## 제외한 레거시 범위

- 기준 상세페이지 URL 수집 및 스타일 복제
- Playwright 기반 원격 페이지 수집
- 기준 테마 기반 자동 디자인 API
- PaddleOCR 런타임
