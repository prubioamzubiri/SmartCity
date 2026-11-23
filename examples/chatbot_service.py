#!/usr/bin/env python3
"""«Cerebro» de ejemplo para el chatbot de la ciudad (motor «Servicio propio» / provider "custom").

La ciudad le envía cada pregunta y muestra en el visor lo que responda. Solo usa la biblioteca estándar:

    python3 examples/chatbot_service.py                  # escucha en 0.0.0.0:5000, ruta /chat
    PORT=6000 CHATBOT_KEY=secreto python3 examples/chatbot_service.py

Después, en la página de configuración del chatbot (o con PUT /api/chat/config): motor «Servicio propio», dirección
http://<equipo donde corre esto>:5000/chat vista DESDE LA CIUDAD (si la ciudad corre en Docker en este mismo equipo:
http://host.docker.internal:5000/chat) y, si pusiste CHATBOT_KEY, la misma clave.

Lo que recibe (POST, JSON):
    {"messages": [{"role": "user" | "assistant", "content": "..."}, ...],   # la conversación; la última, del usuario
     "instructions": "...",                                                 # las instrucciones de la configuración
     "city": "Hora simulada: ...\\nCoches circulando: ..." | null}          # el estado de la ciudad, si se pide
Lo que tiene que responder: {"reply": "texto"}

Es un punto de partida: cambia `answer()` por lo vuestro (vuestros datos, vuestras predicciones, un modelo de lenguaje…).
"""
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "5000"))
KEY = os.environ.get("CHATBOT_KEY", "")  # opcional: la «Clave» de la configuración del chatbot


def answer(question, messages, instructions, city):
    """Respuesta a la última pregunta. Aquí va vuestra inteligencia."""
    q = question.lower()
    if city and any(word in q for word in ("tráfico", "trafico", "coches", "trafikoa", "autoak", "traffic", "cars")):
        # `city` es un texto con una línea por dato (hora, coches, tiempo, eventos…): la configuración debe tener
        # activado «Darle el estado actual de la ciudad».
        return city.splitlines()[1] if len(city.splitlines()) > 1 else city
    if city and any(word in q for word in ("hora", "ordua", "time")):
        return city.splitlines()[0]
    return "Todavía no sé responder a eso. / Oraindik ez dakit horri erantzuten. / I can't answer that yet."


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path.split("?")[0] != "/chat":
            return self.send(404, {"error": "not found"})
        if KEY and self.headers.get("Authorization") != f"Bearer {KEY}":
            return self.send(401, {"error": "bad key"})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            messages = body.get("messages") or []
            question = messages[-1]["content"] if messages else ""
            reply = answer(question, messages, body.get("instructions") or "", body.get("city"))
        except Exception as err:  # noqa: BLE001 — que un fallo no tumbe el servicio
            return self.send(500, {"error": str(err)})
        self.send(200, {"reply": reply})

    def send(self, status, data):
        payload = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, fmt, *args):
        print(f"{self.address_string()} {fmt % args}", flush=True)


if __name__ == "__main__":
    # 0.0.0.0 y no 127.0.0.1: la ciudad llama desde fuera (otro contenedor u otro equipo).
    print(f"Chatbot en http://0.0.0.0:{PORT}/chat", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
