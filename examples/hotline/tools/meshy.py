"""Run Meshy API jobs (text/image to 3D, optionally textured) and download their GLBs.
   MESHY_API_KEY comes from the environment (or a .env file in the current directory); it is
   never printed.
   python3 tools/meshy.py tools/payphone.jobs.json out_dir    # the payphone this example ships"""
import base64, json, os, sys, time, urllib.request

def key():
    k = os.environ.get("MESHY_API_KEY")
    if not k:
        if os.path.exists(".env"):
            for line in open(".env"):
                if line.startswith("MESHY_API_KEY="):
                    k = line.split("=", 1)[1].strip().strip('"').strip("'")
    if not k:
        sys.exit("MESHY_API_KEY is not set")
    return k

API = "https://api.meshy.ai/openapi"
H = {"Authorization": f"Bearer {key()}", "Content-Type": "application/json"}

def call(method, path, body=None):
    req = urllib.request.Request(API + path, method=method, headers=H, data=json.dumps(body).encode() if body else None)
    for attempt in range(6 if method == "GET" else 1):  # polls retry through flaky TLS; POSTs never (they cost credits)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read())
        except OSError as e:
            if method != "GET" or attempt == 5: raise
            print(f"  (retry {path}: {e})", flush=True)
            time.sleep(5 * (attempt + 1))

def data_uri(path):
    mime = "image/png" if path.endswith(".png") else "image/jpeg"
    return f"data:{mime};base64," + base64.b64encode(open(path, "rb").read()).decode()

jobs, out = json.load(open(sys.argv[1])), sys.argv[2]
os.makedirs(out, exist_ok=True)
tasks = {}
# resume: --resume name=task_id ... polls existing tasks instead of creating new ones
if "--resume" in sys.argv:
    jobs = []
    for a in sys.argv[sys.argv.index("--resume") + 1:]:
        n, t = a.split("=", 1)
        tasks[n] = t
for j in jobs:
    body = {k: v for k, v in j.items() if k not in ("name", "kind", "image")}
    if j["kind"] == "image":
        body["image_url"] = data_uri(j["image"])
        r = call("POST", "/v2/image-to-3d", body)
    else:
        r = call("POST", "/v2/text-to-3d", body)
    tasks[j["name"]] = r.get("result") or r.get("id")
    print(f"{j['name']}: task {tasks[j['name']]}", flush=True)

pending = dict(tasks)
while pending:
    time.sleep(8)
    for name, tid in list(pending.items()):
        t = call("GET", f"/v2/tasks/{tid}")
        st = t.get("status")
        if st == "SUCCEEDED":
            o = t.get("output") or t
            urls = o.get("model_urls", {})
            for attempt in range(5):
                try: urllib.request.urlretrieve(urls["glb"], os.path.join(out, f"{name}.glb")); break
                except OSError as e:
                    if attempt == 4: raise
                    time.sleep(5)
            thumb = o.get("thumbnail_url")
            if thumb:
                urllib.request.urlretrieve(thumb, os.path.join(out, f"{name}.png"))
            print(f"{name}: SUCCEEDED → {name}.glb", flush=True)
            del pending[name]
        elif st in ("FAILED", "CANCELED", "EXPIRED"):
            print(f"{name}: {st} {json.dumps(t.get('task_error') or t.get('error'))}", flush=True)
            del pending[name]
        else:
            print(f"{name}: {st} {t.get('progress')}%", flush=True)
