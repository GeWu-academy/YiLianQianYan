"""Local-only evaluation bridge for an installed Transformers-compatible GGUF and tokenizer."""
import argparse
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer, TextIteratorStreamer

parser = argparse.ArgumentParser()
parser.add_argument("model", type=Path)
parser.add_argument("--port", type=int, default=19475)
args = parser.parse_args()
device = "cuda" if torch.cuda.is_available() else "cpu"
torch.set_num_threads(4)
options = dict(gguf_file=args.model.name, local_files_only=True)
tokenizer = AutoTokenizer.from_pretrained(str(args.model.parent), **options)
model = AutoModelForCausalLM.from_pretrained(str(args.model.parent), torch_dtype=torch.float16 if device=="cuda" else torch.float32, **options).to(device).eval()
guard = threading.Lock()

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *unused):
        pass

    def reply(self, status, data):
        payload = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        self.reply(200, {"data":[{"id":"yilian-local-qa","owned_by":"local"}]})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        messages = body["messages"]
        tokenized = tokenizer.apply_chat_template(messages, tools=body.get("tools") or None, add_generation_prompt=True, return_tensors="pt", tokenize=True).to(device)
        prompt_tokens = tokenized.shape[1]
        # Drop no prompt data. If a scenario is too large for the real model, report it as an error.
        limit = min(body.get("max_tokens",192),192)
        if prompt_tokens + limit > model.config.max_position_embeddings:
            return self.reply(400,{"error":{"message":"request exceeds local context window"}})
        with guard:
            streamer = TextIteratorStreamer(tokenizer,skip_prompt=True,skip_special_tokens=True)
            generated = {}
            def run():
                try:
                    with torch.inference_mode():
                        generated["output"] = model.generate(input_ids=tokenized,attention_mask=torch.ones_like(tokenized),max_new_tokens=limit,
                            streamer=streamer,do_sample=False,pad_token_id=tokenizer.eos_token_id)
                except Exception as exc:
                    generated["error"] = str(exc)
                    streamer.end()
            streaming = body.get("stream",False)
            if streaming:
                self.send_response(200)
                self.send_header("Content-Type","text/event-stream")
                self.end_headers()
            worker = threading.Thread(target=run)
            worker.start()
            text = ""
            try:
                for piece in streamer:
                    text += piece
                    if streaming and piece:
                        self.emit({"id":"local-qa","choices":[{"index":0,"delta":{"content":piece},"finish_reason":None}]})
                worker.join()
                if "error" in generated:
                    if streaming: self.emit({"error":{"message":generated["error"]}})
                    else: self.reply(500,{"error":{"message":generated["error"]}})
                    return
                count = int(generated["output"].shape[1] - prompt_tokens)
                usage = {"prompt_tokens":prompt_tokens,"completion_tokens":count,"total_tokens":prompt_tokens+count}
                if streaming:
                    self.emit({"id":"local-qa","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":usage})
                    self.wfile.write(b"data: [DONE]\n\n")
                else:
                    self.reply(200,{"id":"local-qa","choices":[{"index":0,"message":{"role":"assistant","content":text},"finish_reason":"stop"}],"usage":usage})
                print(json.dumps({"input":prompt_tokens,"output":count,"stream":streaming,"tools":len(body.get("tools") or []),"system_chars":sum(len(m.get("content") or "") for m in messages if m["role"]=="system")}),flush=True)
            except (ConnectionError, OSError):
                pass
            finally:
                worker.join()

    def emit(self, payload):
        self.wfile.write(("data: "+json.dumps(payload,ensure_ascii=False)+"\n\n").encode())
        self.wfile.flush()

print("ready "+device,flush=True)
ThreadingHTTPServer(("127.0.0.1",args.port),Handler).serve_forever()
