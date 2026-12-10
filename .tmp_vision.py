
import base64, json, urllib.request
img_path = r"C:\Users\328F~1\AppData\Local\Temp\pi-clipboard-8453abc7-c2c8-4ca4-bc0f-5e6cd46bf023.png"
b64 = base64.b64encode(open(img_path,'rb').read()).decode()
payload = {
  "model": "qwen4-35b-a3b-ud-iq4_xs",
  "max_tokens": 1200,
  "messages": [{"role":"user","content":[
    {"type":"text","text":"Это скриншот приложения DnD VTT (Tauri/WebView2, тёмный интерфейс). Опиши подробно: что на экране видно, есть ли модальное окно/диалог/панель, которые не должны быть открыты. Перечисли заголовки, кнопки и текст на русском, который виден. Особенно интересует любое окно 'журнал'/'приключение'/'заметки' и всё, что перекрывает основной интерфейс."},
    {"type":"image_url","image_url":{"url":"data:image/png;base64,"+b64}}
  ]}]
}
req = urllib.request.Request("http://127.0.0.1:8080/v1/chat/completions", data=json.dumps(payload).encode(), headers={"Content-Type":"application/json"})
resp = json.load(urllib.request.urlopen(req, timeout=120))
print(resp["choices"][0]["message"]["content"])
