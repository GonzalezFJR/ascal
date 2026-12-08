# Python web service (fallback)

**Status: fallback.** Since December 2026 the public web app is the static browser build at
<https://ascal.allandestars.com> (`aws/README.md`), and <https://lumaria.allandestars.com/ascal/> redirects there
(302 in the EC2 nginx). The Python service described here keeps running so that the switch can be undone by putting
`nginx-ascal.conf` back; retiring it is Xuan's decision.

The service was `ascal.web.app` (the same app as `ascal web`) running in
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

## Usage record

To see whether the service is being used and working, every upload is recorded in the `ascal-web-log` volume
(`/log/submissions.jsonl`, `ASCAL_WEB_LOG`) with only its time, job id and outcome: calibrated, or failed with the kind
of failure (calibration, input or internal); submissions rejected before running are recorded with their HTTP status.
Nothing entered in the form, no client data, no image and no result is kept, and the record is not served over HTTP.
Read it from your own computer through SSH:

```
python deploy/submissions.py                    # one line per upload and a count; local copy in ~/.ascal-web/
python deploy/submissions.py --since 2026-10-20
```

## Tunnel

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
