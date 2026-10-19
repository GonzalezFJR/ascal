# Public web app

The service at <https://lumaria.allandestars.com/ascal/> is `ascal.web.app` (the same app as `ascal web`) running in
Docker on a machine with enough CPU and memory, reached by the public web server through a reverse SSH tunnel:

```
browser ──https──> nginx (EC2, lumaria.allandestars.com) ── /ascal/ ──> 127.0.0.1:8790 (EC2)
                                                                            │ reverse SSH tunnel
                                                                            ▼
                                                    compute host: 127.0.0.1:8790 -> container ascal-web:8000
```

## Compute host

```bash
rsync -az --delete --exclude .git --exclude notebooks ./ host:~/ascal-web/     # from the repository root
ssh host 'cd ~/ascal-web/deploy && docker compose up -d --build'
```

Limits are set in `docker-compose.yml` (upload size, jobs per IP and hour, queue length, how long results are kept,
largest time budget; see the docstring of `ascal/web/app.py`). One job runs at a time, each in its own process; a
77-Mpx FITS frame needs about 2.6 GB and 65 s on a 4-core machine. Uploaded images are deleted as soon as the job
ends; results after `ASCAL_WEB_TTL_H` hours.

## Examples

The page offers precomputed examples (no calibration is run when one is opened). They are listed, with their
metadata and data sources, in `examples/web/examples.json`; their results live in `examples/web/precomputed/<id>/`,
which is not tracked by git (about 25 MB). Regenerate them before deploying, pointing `--sources` to the directories
that hold the original images (the ZRO frame is in the repository):

```bash
python deploy/precompute_examples.py --sources /path/to/images     # --only zro,dfn to redo some; --thumbs-only
```

## Submission record

Every upload is recorded in the `ascal-web-log` volume (`/log/submissions.jsonl`, `ASCAL_WEB_LOG`): time, client IP
and user agent, file name and size, the values entered in the form, and the outcome (calibrated, with the number of
stars, the median residual, the model and the accepted hypothesis; or failed, with the reason). Submissions rejected
before running are recorded with the HTTP status and the message. The image is not kept, and the record is not served
over HTTP. Read it from your own computer through SSH:

```
python deploy/submissions.py                    # table of all submissions; local copy in ~/.ascal-web/
python deploy/submissions.py --since 2026-10-20 --html report.html
```



A dedicated key that can only open the listening port 127.0.0.1:8790 on the web server:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/ascal_tunnel -N "" -C ascal-tunnel@host
# on the web server, in ~/.ssh/authorized_keys:
restrict,port-forwarding,permitlisten="127.0.0.1:8790",command="/bin/false" ssh-ed25519 AAAA... ascal-tunnel@host
```

Then install `ascal-tunnel.service` as a user unit on the compute host (`~/.config/systemd/user/`),
`systemctl --user enable --now ascal-tunnel` and `loginctl enable-linger $USER`.

## Web server

Add `nginx-ascal.conf` to the `server` block of the site and reload nginx. The app uses relative URLs only, so the
prefix is stripped by `proxy_pass http://127.0.0.1:8790/;`.
