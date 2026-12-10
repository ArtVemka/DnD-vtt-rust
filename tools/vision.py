# -*- coding: utf-8 -*-
"""Отправка изображения в локальную vision-модель (OpenAI-совместимый API).

Использование:
    python tools/vision.py <путь-к-картинке> [текст-вопроса]

Модель и адрес берутся из переменных окружения VISION_API_URL и
VISION_MODEL (иначе http://127.0.0.1:8080 и первая загруженная модель
из /v1/models). Результат печатается в stdout в UTF-8.
"""
import base64
import json
import os
import sys
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")

DEFAULT_QUESTION = (
    "Опиши, что изображено. Затем перечисли проблемы интерфейса: "
    "обрезано, наезжает, не влезает, нечитаемый текст, сломанная вёрстка. "
    "Отвечай по-русски, конкретно."
)


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: python tools/vision.py <image> [question]", file=sys.stderr)
        return 2
    image_path, question = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else DEFAULT_QUESTION)
    api_url = os.environ.get("VISION_API_URL", "http://127.0.0.1:8080")

    model = os.environ.get("VISION_MODEL")
    if not model:
        with urllib.request.urlopen(api_url + "/v1/models", timeout=15) as resp:
            models = json.loads(resp.read().decode())["data"]
        model = models[0]["id"]

    mime = "image/png" if image_path.lower().endswith(".png") else "image/jpeg"
    img = base64.b64encode(open(image_path, "rb").read()).decode()
    body = {
        "model": model,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{img}"}},
                {"type": "text", "text": question},
            ],
        }],
        "max_tokens": 1500,
    }
    req = urllib.request.Request(
        api_url + "/v1/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    resp = json.loads(urllib.request.urlopen(req, timeout=300).read().decode())
    print(resp["choices"][0]["message"]["content"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
