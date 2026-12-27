# Deploying PixelRepro Publicly (Live Through 9 Apr 2027 Judging)

PixelRepro ships with a production `Dockerfile` (Ubuntu + Node.js 24 + Python Playwright Chromium + FFmpeg) and built-in SSRF protection + per-IP rate limiting (`15 live runs/hr/IP`, `2 concurrent runs`).

---

## Option A — Nebius AI Cloud VM (Docker) *(Recommended once Builder AI Cloud credits clear)*
1. Launch a small CPU VM (2 vCPU, 4 GB RAM, Ubuntu 24.04) in **Nebius AI Cloud** with port `80`/`3000` open.
2. SSH into the VM and run:
   ```bash
   git clone https://github.com/<your-username>/pixelrepro.git
   cd pixelrepro
   docker build -t pixelrepro .
   docker run -d --name pixelrepro --restart unless-stopped \
     -p 80:3000 \
     -e NEBIUS_API_KEY="YOUR_KEY" \
     -e PIXELREPRO_MAX_RUNS_PER_HOUR=15 \
     pixelrepro
   ```
3. Verify health: `curl http://<YOUR_VM_IP>/api/health` → `{"ok":true,"cachedRuns":2,"presets":7}`.

## Option B — Railway (1-Minute HTTPS Deploy using installed `railway` CLI)
```bash
railway login
railway init
railway variables set NEBIUS_API_KEY="YOUR_KEY" PIXELREPRO_MAX_RUNS_PER_HOUR=15
railway up
railway domain
```
Railway builds directly from `Dockerfile` + `railway.json` and provisions a public HTTPS URL automatically with health checks on `/api/health`.
