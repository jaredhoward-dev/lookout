# Infrastructure

Terraform configuration for the project's AWS resources.

## What it creates

- **S3 bucket** hosting the prerendered SvelteKit site
- **CloudFront distribution** with Origin Access Control in front of the bucket, attached to a per-IP rate-limit WAF
- **WAFv2 Web ACL** (us-east-1, CloudFront scope) — first-line per-IP rate limit
- **ACM certificate** (in us-east-1, as CloudFront requires) with DNS validation
- **Route 53 records** for the apex domain, `www`, and cert validation
- **No compute.** The backend is Supabase (hosted), which the browser talks to
  directly. This stack is purely static hosting — adapted from the estate's
  `web-minimal` template with its Lambda origin, `/api/*` behaviour and
  CloudFront→origin shared secret removed.
- **Project-scoped deploy policy** attached to the bootstrap-created OIDC role (no provider or role creation here)
- **AWS Budget** + **SNS topic** + CloudWatch alarm on CloudFront 5xx

## Architecture note: Supabase is reached directly

Because there is no API origin on this distribution, the WAF and its per-IP
rate limit cover everything this stack serves. Supabase is reached directly by
the browser and is protected by its own RLS policies and rate limits, not by
anything here — the security boundary for data access is the database, which is
why every table carries both a policy and a grant.

## Bootstrap workflow

This template assumes the **cross-project bootstrap** has already run for this project's AWS account. The bootstrap (in `~/github/templates/scripts/new-project-account.sh`) creates:

- The AWS sub-account itself (under your org)
- Tfstate S3 bucket + KMS for sops + Route 53 child zone
- GitHub OIDC provider + scoped deploy role (named `<bootstrap-slug>-deploy`, trust policy pinned to this repo's `production` environment; see § Deploy role trust)
- GitHub `production` environment with you as required reviewer
- Branch protection on `main` (PR required, linear history, no force-push, no deletions, conversation resolution)

This Terraform stack **looks up** that deploy role via `data "aws_iam_role" "github_deploy"` and attaches the per-resource policy — it does NOT create the OIDC provider or role.

If the bootstrap hasn't run yet:

```bash
cd ~/github/templates
mkdir -p ../infra-secrets/lookout
cp infra/bootstrap/projects/example.tfvars ../infra-secrets/lookout/bootstrap.tfvars
$EDITOR ../infra-secrets/lookout/bootstrap.tfvars   # then commit and push it there
AWS_PROFILE=mgmt ./scripts/new-project-account.sh lookout --plan   # dry-run
AWS_PROFILE=mgmt ./scripts/new-project-account.sh lookout          # apply (~3-5 min)
```

In that file set `github_repo` and `github_subject_prefix` to the values in
`terraform.tfvars.example`, and `deploy_role_can_use_sops = false` (this repo's
CI decrypts nothing).

The script's final summary prints the account ID, tfstate bucket, KMS alias, and deploy role ARN — you'll need the tfstate bucket name for `backend.config` below.

## Deploy role trust

AWS lets a workflow assume the deploy role only if the token's subject equals
the one in the role's trust policy, character for character. GitHub sends this
repo's subject with numeric owner and repo IDs, not just names:

```
repo:jaredhoward-dev@357177875/lookout@1339971673:environment:production
```

A role that trusts the name-only form, or the repo's name from before a rename
or transfer, fails every deploy with `Not authorized to perform
sts:AssumeRoleWithWebIdentity`, and neither side says which subject it wanted.
So the prefix is an input here, `github_subject_prefix`, and `terraform plan`
fails unless the live role trusts exactly that subject and the
`sts.amazonaws.com` audience under `StringEquals`. This stack only checks the
trust; the bootstrap stack in `templates` owns it.

These commands assume an SSO profile named `lookout` for the project's account.

1. Read what GitHub sends:

   ```bash
   gh api repos/jaredhoward-dev/lookout/actions/oidc/customization/sub --jq .sub_claim_prefix
   ```

2. Read what the role trusts:

   ```bash
   aws iam get-role --role-name lookout-deploy --profile lookout --query 'Role.AssumeRolePolicyDocument.Statement' --output json
   ```

3. If they differ, set `github_subject_prefix` in
   `infra-secrets/lookout/bootstrap.tfvars`, commit and push it, then plan the
   bootstrap. This plan covers only its first stage, the account, and must show
   no changes. If it wants to create an account, stop: the role was made under
   another slug, and applying would mint a second account.

   ```bash
   cd ~/github/templates && AWS_PROFILE=mgmt ./scripts/new-project-account.sh lookout --plan
   ```

   Then apply. It doesn't ask for confirmation; it updates the role in place.

   ```bash
   cd ~/github/templates && AWS_PROFILE=mgmt ./scripts/new-project-account.sh lookout
   ```

4. Put the same prefix in `infra/terraform.tfvars` here, repeat step 2, and plan.

Keep `StringEquals`: `StringLike` turns an identity into a pattern.

## Prerequisites

- Terraform `~> 1.10` (the pin in `main.tf`)
- AWS CLI v2 configured with credentials for the project sub-account (`aws sso login --profile lookout`)
- Bootstrap has been run for this project (see above)
- IAM "Billing access" enabled on the member account (one-time root toggle; required for `aws_budgets_budget`)

## First-time setup

```bash
# 1. Configure the partial backend (bucket name embeds account ID).
cp infra/backend.config.example infra/backend.config
$EDITOR infra/backend.config        # fill in <bootstrap-slug>-tfstate-<account-id>

# 2. Configure project variables.
cp infra/terraform.tfvars.example infra/terraform.tfvars
$EDITOR infra/terraform.tfvars
#    bootstrap_slug MUST match the slug new-project-account.sh was run with.
#    domain_name + route53_zone_id come from the bootstrap output (child zone).

# 3. Init + apply.
cd infra
export AWS_PROFILE=lookout
terraform init -backend-config=backend.config
terraform plan
terraform apply
```

First apply takes ~15 minutes (CloudFront propagation + ACM validation).

## Wire CI

After `terraform apply` succeeds, push the outputs into GitHub repo variables + secrets so the deploy workflows can read them:

```bash
# From repo root.
AWS_PROFILE=lookout ~/github/templates/scripts/export-tf-vars.sh infra/
```

The script splits Terraform outputs: anything marked `sensitive = true` (currently just `aws_deploy_role_arn`) goes to GitHub *secrets*; the rest go to *variables*. Re-run after any apply that renames resources.

Four values Terraform doesn't have are set by hand: the variables
`SUPABASE_PROJECT_REF` and `PUBLIC_SUPABASE_ANON_KEY` (the publishable key), and
the secrets `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD`. The deploy stops
before it touches the database if anything it needs is unset.

## Tests

`terraform test` runs `tests/` against mocked providers: no AWS account, no
state. It covers the subject input, the trust check and the deploy permissions.

```bash
cd infra
AWS_PROFILE=lookout terraform init -backend=false
terraform test
```

## Updating

```bash
cd infra
export AWS_PROFILE=lookout
terraform plan        # always; CloudFront drift can be subtle
terraform apply
~/github/templates/scripts/export-tf-vars.sh .   # if any output value changed
```

## Tearing down

```bash
cd infra
AWS_PROFILE=lookout terraform destroy
```

Removes everything this Terraform created. The tfstate bucket itself lives in the bootstrap and survives — remove via `~/github/templates/infra/bootstrap/2-baseline` (with `prevent_destroy` loosened first).
