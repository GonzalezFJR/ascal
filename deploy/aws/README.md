# Public web app on AWS: https://ascal.allandestars.com

The static build of the TypeScript port (`ts/web`): calibration runs in the visitor's browser, and AWS only serves
files and keeps an anonymous usage record.

```
browser ──https──> CloudFront (ascal.allandestars.com, ACM certificate, security headers)
                     ├─ /*          ──OAC──> S3 bucket (private): index.html, assets/, examples/
                     └─ /api/usage  ──OAC──> Lambda function URL (ascal-usage) ──> DynamoDB ascal_usage
```

Region eu-north-1. The certificate lives in us-east-1, as CloudFront requires.
DNS is Route 53, zone allandestars.com.

| File | Content |
| --- | --- |
| `certificate-stack.yaml` | stack `ascal-web-certificate` (us-east-1): ACM certificate validated through Route 53 |
| `site-stack.yaml` | stack `ascal-web` (eu-north-1): S3 bucket, CloudFront with OAC for S3 and Lambda, response headers (CSP, HSTS), Lambda + IAM role + log group (14 days), DynamoDB table, A/AAAA alias records |
| `usage_lambda.py` | the Lambda; `deploy.sh` inlines it into the template (keep it under 4 KB) |
| `deploy.sh` | `infra` (both stacks), `site` (build + upload + invalidation), `all` |
| `usage_report.py` | summary of the usage record |

## Deploying

```bash
# once, or after changing the templates or the Lambda
deploy/aws/deploy.sh infra
# every new version of the web app
cd ts && node web/scripts/precompute.ts --sources /path/to/example/frames   # only if ts/web/public/examples is missing
deploy/aws/deploy.sh site
```

The scripts use the AWS CLI with the profile in `AWS_PROFILE` (default `AS`). Both stacks are tagged
`proyecto=ascal`, the tag the cost budget filters on.

`site` builds with `ASCAL_USAGE_ENDPOINT=api/usage`, so only this build sends usage records. Local builds, the
smoke test and copies hosted elsewhere send nothing. The upload sets the cache headers:

| Files | Cache |
| --- | --- |
| hashed `assets/` (`.wasm` as `application/wasm`) | one year, immutable; old files are kept |
| `index.html` | revalidated on every visit |
| everything else | one hour |

After the upload it invalidates `/*`.

## Usage record

The page sends one record per finished job (`ts/web/src/usage.ts`). The Lambda keeps only the fields below,
after checking their type and range, and drops anything else:

| Group | Fields |
| --- | --- |
| Job | `mode` (single or joint), `n_frames`, `example` (one of the example cards) |
| Outcome | `outcome` (success, error, cancelled), `error_kind` (calibration, input, internal) |
| Input | `format` (jpeg, png, tiff, fits, fits-fz, raw, mixed, other), `mpx` |
| Quality | `n_detections`, `n_pairs`, `median_px`, `rms_px`, `within_1px` |
| Timings | `detection_s`, `calibration_s`, `total_s`, `wall_s` (from start to end, as seen by the page) |
| Context | `browser` family, `mobile`, `cores`, `app` version, schema version `v` |

The server adds the time (`month` as partition key, `ts` as sort key). Nothing identifies the visitor or the frame.
There is no IP, user agent, file name, site, frame time, image, cookie or identifier. The Lambda never reads the
request headers and never logs the event, and CloudFront access logs are off.

```bash
python3 deploy/aws/usage_report.py            # this month
python3 deploy/aws/usage_report.py --all --jsonl
```

### Abuse

- CloudFront refuses requests to `/api/usage` without a valid `x-amz-content-sha256` header (403).
- The Lambda rejects anything that is not a POST, or whose JSON is malformed, larger than 2 KB, or lacks `mode`
  and `outcome` (400).
- Reserved concurrency cannot be set: the account limit is 10. A flood would only add junk records and a few cents.

## Costs

A few cents a month: a few MB in S3, CloudFront traffic inside the free tier, and Lambda and DynamoDB (on demand)
at this volume. The only large files are the example frames, about 15 MB in total.
An AWS Budgets alert (`ascal-web`, 1.75 USD a month, created outside the stacks) filters on the `proyecto=ascal`
tag and emails at 80 % and 100 % of actual spend and at 100 % of the forecast.

## Removing it

```bash
aws cloudformation delete-stack --stack-name ascal-web --region eu-north-1
aws cloudformation delete-stack --stack-name ascal-web-certificate --region us-east-1
```

The bucket and the table have `DeletionPolicy: Retain`; empty and delete them by hand.
