import json
import os
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def fail(message):
    print(json.dumps({"ok": False, "error": message}, ensure_ascii=False))
    sys.exit(1)


def to_texts(results, scale=1.0):
    texts = []
    for line in results or []:
        box, value, score = line
        value = str(value).strip()
        if not value:
            continue
        xs = [point[0] for point in box]
        ys = [point[1] for point in box]
        texts.append({
            "text": value,
            "confidence": round(float(score), 4),
            "bounds": {
                "x": int(min(xs) / scale),
                "y": int(min(ys) / scale),
                "width": int((max(xs) - min(xs)) / scale),
                "height": int((max(ys) - min(ys)) / scale),
            },
        })
    return texts


def main():
    image_paths = sys.argv[1:]
    if not image_paths:
        fail("이미지 경로가 필요합니다.")

    try:
        from rapidocr_onnxruntime import RapidOCR
    except ImportError:
        fail("RapidOCR가 설치되지 않았습니다.")

    try:
        # 모델을 한 번만 로드하고, 선택한 모든 이미지를 같은 엔진으로 처리한다.
        model_dir = os.path.join(os.path.dirname(__file__), "models")
        engine = RapidOCR(
            rec_model_path=os.path.join(
                model_dir, "korean_mobile_v2.0_rec_infer.onnx"
            ),
            rec_keys_path=os.path.join(model_dir, "korean_dict.txt"),
        )
        items = []
        for image_path in image_paths:
            if not os.path.isfile(image_path):
                items.append({"ok": False, "error": "OCR 대상 이미지를 찾을 수 없습니다."})
                continue
            try:
                import cv2

                image = cv2.imread(image_path)
                if image is None:
                    raise ValueError("이미지 파일을 읽지 못했습니다.")
                # 상세페이지 배너의 작은 한글을 더 안정적으로 감지한다.
                scale = 2.5
                image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
                # 약한 대비의 상세페이지 문구를 읽기 위해 국소 대비를 보강한다.
                lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB)
                l, a, b = cv2.split(lab)
                l = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(l)
                enhanced = cv2.cvtColor(cv2.merge((l, a, b)), cv2.COLOR_LAB2BGR)
                results, _ = engine(enhanced, box_thresh=0.18, text_score=0.22)
                items.append({"ok": True, "texts": to_texts(results, scale)})
            except Exception as error:
                items.append({"ok": False, "error": str(error)})
        # 기존 Node 서버의 단일 이미지 응답 형식도 유지한다.
        if len(image_paths) == 1:
            item = items[0]
            if not item["ok"]:
                fail(item["error"])
            print(json.dumps({"ok": True, "texts": item["texts"]}, ensure_ascii=False))
            return
        print(json.dumps({"ok": True, "items": items}, ensure_ascii=False))
    except Exception as error:
        fail(f"RapidOCR 실행 실패: {error}")


if __name__ == "__main__":
    main()
