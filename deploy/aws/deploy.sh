#!/usr/bin/env bash
# Deploy the static web app to ascal.allandestars.com (see README.md in this folder).
#
#   deploy/aws/deploy.sh infra     # CloudFormation: certificate (us-east-1) + site stack (S3, CloudFront, Lambda, DynamoDB, DNS)
#   deploy/aws/deploy.sh site      # build ts/web with the usage endpoint and upload it (S3 sync + CloudFront invalidation)
#   deploy/aws/deploy.sh all       # both
#
# Environment: AWS_PROFILE (default AS), REGION (default eu-north-1), DOMAIN (default ascal.allandestars.com),
# ZONE (Route 53 zone name, default allandestars.com). The example frames must be in ts/web/public/examples
# (node web/scripts/precompute.ts --sources DIR, see ts/web/README.md); they are not in git.
set -euo pipefail
export AWS_PROFILE="${AWS_PROFILE:-AS}"
REGION="${REGION:-eu-north-1}"
DOMAIN="${DOMAIN:-ascal.allandestars.com}"
ZONE="${ZONE:-allandestars.com}"
CERT_STACK=ascal-web-certificate
SITE_STACK=ascal-web
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

zone_id() {
  aws route53 list-hosted-zones-by-name --dns-name "$ZONE" --query "HostedZones[?Name=='$ZONE.'].Id | [0]" --output text \
    | sed 's#/hostedzone/##'
}
output() { aws cloudformation describe-stacks --region "$1" --stack-name "$2" --query "Stacks[0].Outputs[?OutputKey=='$3'].OutputValue" --output text; }

infra() {
  local zid tpl cert
  zid="$(zone_id)"
  echo "== certificate ($DOMAIN, zone $zid, us-east-1)"
  aws cloudformation deploy --region us-east-1 --stack-name "$CERT_STACK" --template-file "$HERE/certificate-stack.yaml" \
    --parameter-overrides DomainName="$DOMAIN" HostedZoneId="$zid" --tags proyecto=ascal --no-fail-on-empty-changeset
  cert="$(output us-east-1 "$CERT_STACK" CertificateArn)"
  echo "== site stack ($REGION)"
  tpl="$(mktemp --suffix .yaml)"
  python3 - "$HERE/site-stack.yaml" "$HERE/usage_lambda.py" "$tpl" <<'EOF'
import sys
tpl, src, out = (open(sys.argv[1]).read(), open(sys.argv[2]).read(), sys.argv[3])
if len(src) > 4096:
    sys.exit("usage_lambda.py is over the 4 KB limit of inline Lambda code")
indented = "\n".join(("          " + l) if l.strip() else "" for l in src.splitlines())
open(out, "w").write(tpl.replace("#LAMBDA_SOURCE#", indented))
EOF
  aws cloudformation deploy --region "$REGION" --stack-name "$SITE_STACK" --template-file "$tpl" \
    --parameter-overrides DomainName="$DOMAIN" HostedZoneId="$zid" CertificateArn="$cert" \
    --capabilities CAPABILITY_IAM --tags proyecto=ascal --no-fail-on-empty-changeset
  rm -f "$tpl"
}

site() {
  local bucket dist
  bucket="$(output "$REGION" "$SITE_STACK" BucketName)"
  dist="$(output "$REGION" "$SITE_STACK" DistributionId)"
  [[ -f "$ROOT/ts/web/public/examples/examples.json" ]] || { echo "ts/web/public/examples is missing (see the header)"; exit 1; }
  echo "== build"
  (cd "$ROOT/ts" && ASCAL_USAGE_ENDPOINT=api/usage npm run web:build)
  local dist_dir="$ROOT/ts/web/dist"
  echo "== upload to s3://$bucket"
  # hashed assets: cached for a year; old ones are kept for pages still open with the previous index.html
  aws s3 sync "$dist_dir/assets" "s3://$bucket/assets" --exclude "*.wasm" \
    --cache-control "public, max-age=31536000, immutable"
  aws s3 sync "$dist_dir/assets" "s3://$bucket/assets" --exclude "*" --include "*.wasm" \
    --content-type application/wasm --cache-control "public, max-age=31536000, immutable"
  # everything else: short cache; index.html revalidated on every visit
  aws s3 sync "$dist_dir" "s3://$bucket" --exclude "assets/*" --exclude "index.html" --delete \
    --cache-control "public, max-age=3600"
  aws s3 cp "$dist_dir/index.html" "s3://$bucket/index.html" --content-type "text/html; charset=utf-8" \
    --cache-control "no-cache"
  echo "== invalidate CloudFront $dist"
  aws cloudfront create-invalidation --distribution-id "$dist" --paths "/*" --query "Invalidation.Id" --output text
  echo "done: https://$DOMAIN/"
}

case "${1:-}" in
  infra) infra ;;
  site) site ;;
  all) infra; site ;;
  *) sed -n '2,11p' "$0"; exit 2 ;;
esac
